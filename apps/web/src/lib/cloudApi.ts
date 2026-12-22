import type { MatchReplayV1, ReplayRegion } from "@codm/replay-parser";
import { getPrismAuthHeaders, refreshPrismAuthToken } from "../context/AuthContext";
import type { ReplaySummary } from "./api";
import { computeFileSha256Hex, fetchAndDecodeCrep } from "./crepClient";
import { supabase } from "./supabaseClient";

export interface HealthResponse {
  ok: boolean;
  brand?: string;
  runtime?: "cloud" | "local";
  cloudEnabled?: boolean;
  nodeVersion: string;
  dbReady: boolean;
}

export interface CloudUploadFileResult {
  filename: string;
  status: "imported" | "merged" | "duplicate" | "error";
  matchId?: string;
  crepVersion?: number;
  povCount?: number;
  error?: string;
}

export interface CloudPlayerStatRow {
  playerUid: string;
  ign: string;
  matches: number;
  kills: number;
  deaths: number;
  assists: number;
  kd: number;
  adr: number;
  shotsHit: number;
  headshots: number;
  headshotPct: number;
  avgRating: number | null;
  tradesMade: number;
  untradedDeaths: number;
  noGunDeaths: number;
  slidesPerMatch: number;
  jumpsPerMatch: number;
  avgPingMs: number | null;
  ispCarrier: string | null;
  deviceModel: string | null;
}

export interface CloudEventRow {
  id: number;
  match_id: string;
  t_ms: number;
  round_index: number | null;
  event_type: string;
  actor_uid: string | null;
  target_uid: string | null;
  weapon_id: number | null;
  is_headshot: boolean;
  damage_amount: number | null;
  distance_m: number | null;
  death_reason: string | null;
  x: number | null;
  y: number | null;
  z: number | null;
}

export interface CloudTeamRecord {
  id: string;
  slug: string;
  name: string;
  clan_tag: string | null;
  created_at: string;
  member_count?: number;
  match_count?: number;
  active_invite_count?: number;
}

export interface CloudInviteRecord {
  id: string;
  team_id: string;
  code: string;
  role: "captain" | "coach" | "player";
  max_uses: number | null;
  uses_count: number;
  expires_at: string | null;
  revoked: boolean;
  created_at: string;
}

async function cloudJson<T>(url: string, init?: RequestInit): Promise<T> {
  const buildHeaders = (overrideToken?: string) => {
    const headers = new Headers(init?.headers);
    const auth = getPrismAuthHeaders();
    for (const [k, v] of Object.entries(auth)) {
      if (!headers.has(k)) headers.set(k, v);
    }
    if (overrideToken) {
      headers.set("Authorization", `Bearer ${overrideToken}`);
    }
    return headers;
  };
  let res = await fetch(url, { ...init, headers: buildHeaders() });
  if (res.status === 401) {
    const freshToken = await refreshPrismAuthToken();
    if (freshToken) {
      res = await fetch(url, { ...init, headers: buildHeaders(freshToken) });
    }
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    const msg =
      typeof parsed === "object" && parsed !== null && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return parsed as T;
}

export async function fetchHealthStatus(): Promise<HealthResponse> {
  return cloudJson<HealthResponse>("/api/health");
}

/**
 * Direct-to-Supabase-Storage signed upload + decode-once ingest (bypasses Vercel's 4.5 MB limit).
 * Automatically skips exact SHA-256 duplicates and merges distinct teammate POVs server-side.
 */
export async function uploadCloudReplaysDirect(
  files: File[],
  opts?: {
    scrimId?: string | null;
    teamTag?: string | null;
    targetTeamId?: string | null;
    region?: ReplayRegion;
    packageName?: string | null;
    onProgress?: (done: number, total: number, currentFile: string) => void;
  },
): Promise<CloudUploadFileResult[]> {
  if (!supabase) {
    throw new Error("Supabase client is not configured");
  }
  if (files.length === 0) return [];

  const teamHeaders: Record<string, string> = opts?.targetTeamId
    ? { "X-Team-Id": opts.targetTeamId }
    : {};

  const fileMeta = await Promise.all(
    files.map(async (file) => ({
      file,
      filename: file.name,
      sizeBytes: file.size,
      sha256: await computeFileSha256Hex(file),
    })),
  );

  const { uploads } = await cloudJson<{
    uploads: Array<{
      filename: string;
      sha256: string;
      duplicate: boolean;
      matchId?: string;
      storagePath?: string;
      signedUrl?: string;
      token?: string;
    }>;
  }>("/api/cloud/replays/upload-urls", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...teamHeaders },
    body: JSON.stringify({
      files: fileMeta.map((f) => ({
        filename: f.filename,
        sha256: f.sha256,
        sizeBytes: f.sizeBytes,
      })),
    }),
  });

  const results: CloudUploadFileResult[] = [];
  let done = 0;

  for (let i = 0; i < uploads.length; i++) {
    const slot = uploads[i];
    const meta = fileMeta[i];
    opts?.onProgress?.(done, uploads.length, slot.filename);

    if (slot.duplicate) {
      results.push({
        filename: slot.filename,
        status: "duplicate",
        matchId: slot.matchId,
      });
      done += 1;
      continue;
    }

    try {
      if (!slot.storagePath || !slot.token) {
        throw new Error("Server did not return a signed upload token");
      }
      const { error: upErr } = await supabase.storage
        .from("raw-uploads")
        .uploadToSignedUrl(slot.storagePath, slot.token, meta.file, {
          contentType: "application/octet-stream",
        });
      if (upErr) throw new Error(upErr.message);

      const ingested = await cloudJson<{
        duplicate: boolean;
        merged: boolean;
        matchId: string;
        crepVersion: number;
        povCount: number;
      }>("/api/cloud/replays/ingest-uploaded", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...teamHeaders },
        body: JSON.stringify({
          storagePath: slot.storagePath,
          filename: slot.filename,
          sha256: slot.sha256,
          scrimId: opts?.scrimId ?? null,
          teamTag: opts?.teamTag ?? null,
          region: opts?.region,
          packageName: opts?.packageName ?? null,
        }),
      });

      results.push({
        filename: slot.filename,
        status: ingested.duplicate ? "duplicate" : ingested.merged ? "merged" : "imported",
        matchId: ingested.matchId,
        crepVersion: ingested.crepVersion,
        povCount: ingested.povCount,
      });
    } catch (err) {
      results.push({
        filename: slot.filename,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      done += 1;
    }
  }

  opts?.onProgress?.(uploads.length, uploads.length, "Done");
  return results;
}

export async function fetchCloudReplays(): Promise<{
  replays: Array<ReplaySummary & { crepVersion?: number; povCount?: number }>;
}> {
  return cloudJson("/api/cloud/replays");
}

export async function fetchCloudReplayInstant(
  matchId: string,
  signal?: AbortSignal,
): Promise<{
  replay: MatchReplayV1;
  cacheHit: boolean;
  crepVersion: number;
  povCount: number;
  summary: ReplaySummary;
  analytics: unknown;
  forensics?: unknown;
  povs: Array<{ id: string; sha256: string; filename: string; pov_player_uid: string | null }>;
}> {
  const meta = await cloudJson<{
    matchId: string;
    teamId: string;
    crepVersion: number;
    povCount: number;
    crepSignedUrl: string;
    summary: ReplaySummary;
    analytics: unknown;
    forensics?: unknown;
    povs: Array<{ id: string; sha256: string; filename: string; pov_player_uid: string | null }>;
  }>(`/api/cloud/replays/${encodeURIComponent(matchId)}`, signal ? { signal } : undefined);

  const { replay, cacheHit } = await fetchAndDecodeCrep({
    teamId: meta.teamId,
    matchId: meta.matchId,
    crepVersion: meta.crepVersion,
    crepSignedUrl: meta.crepSignedUrl,
    signal,
  });

  return {
    replay,
    cacheHit,
    crepVersion: meta.crepVersion,
    povCount: meta.povCount,
    summary: meta.summary,
    analytics: meta.analytics,
    forensics: meta.forensics,
    povs: meta.povs,
  };
}

export async function deleteCloudReplay(matchId: string): Promise<{ ok: boolean; id: string }> {
  return cloudJson(`/api/cloud/replays/${encodeURIComponent(matchId)}`, { method: "DELETE" });
}

export async function fetchCloudPlayerStats(): Promise<{ players: CloudPlayerStatRow[] }> {
  return cloudJson("/api/cloud/stats/players");
}

export async function fetchCloudEvents(params?: {
  matchId?: string;
  eventType?: string;
  actorUid?: string;
  targetUid?: string;
  deathReason?: string;
  headshotOnly?: boolean;
  limit?: number;
}): Promise<{ events: CloudEventRow[] }> {
  const sp = new URLSearchParams();
  if (params?.matchId) sp.set("matchId", params.matchId);
  if (params?.eventType) sp.set("eventType", params.eventType);
  if (params?.actorUid) sp.set("actorUid", params.actorUid);
  if (params?.targetUid) sp.set("targetUid", params.targetUid);
  if (params?.deathReason) sp.set("deathReason", params.deathReason);
  if (params?.headshotOnly) sp.set("headshotOnly", "true");
  if (params?.limit) sp.set("limit", String(params.limit));
  const qs = sp.toString();
  return cloudJson(`/api/cloud/stats/events${qs ? `?${qs}` : ""}`);
}

export async function fetchAdminTeams(): Promise<{ teams: CloudTeamRecord[] }> {
  return cloudJson("/api/admin/teams");
}

export async function createAdminTeam(input: {
  name: string;
  slug: string;
  clanTag?: string | null;
}): Promise<{ team: CloudTeamRecord; initialCaptainInviteCode: string }> {
  return cloudJson("/api/admin/teams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function fetchPlatformSettings(): Promise<{
  retainRawBinArchive: boolean;
  totalMatches: number;
}> {
  return cloudJson("/api/admin/platform-settings");
}

export async function updatePlatformSettings(retainRawBinArchive: boolean): Promise<{
  retainRawBinArchive: boolean;
}> {
  return cloudJson("/api/admin/platform-settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ retainRawBinArchive }),
  });
}

export async function fetchTeamInvites(teamId: string): Promise<{ invites: CloudInviteRecord[] }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/invites`);
}

export async function createTeamInvite(
  teamId: string,
  input: { role: "captain" | "coach" | "player"; maxUses?: number | null; expiresInDays?: number | null },
): Promise<{ invite: CloudInviteRecord }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function revokeTeamInvite(teamId: string, inviteId: string): Promise<{ ok: boolean }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/invites/${encodeURIComponent(inviteId)}`, {
    method: "DELETE",
  });
}

export interface TeamAuditLogEntry {
  id: string;
  teamId: string;
  actorUserId: string | null;
  actorName: string;
  actorEmail: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export async function fetchTeamAuditLogs(
  teamId: string,
  params?: { actionPrefix?: string; entityType?: string; search?: string; limit?: number; offset?: number },
): Promise<{ logs: TeamAuditLogEntry[]; total: number }> {
  const sp = new URLSearchParams();
  if (params?.actionPrefix) sp.set("actionPrefix", params.actionPrefix);
  if (params?.entityType) sp.set("entityType", params.entityType);
  if (params?.search) sp.set("search", params.search);
  if (params?.limit) sp.set("limit", String(params.limit));
  if (params?.offset) sp.set("offset", String(params.offset));
  const qs = sp.toString();
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/audit-logs${qs ? `?${qs}` : ""}`);
}

export async function updateTeamMemberRole(
  teamId: string,
  userId: string,
  role: "captain" | "coach" | "player",
): Promise<{ ok: boolean; role: string }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role }),
  });
}

export async function removeTeamMember(teamId: string, userId: string): Promise<{ ok: boolean }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
}

export async function linkOwnCodmUid(codmPlayerUid: string | null): Promise<{ profile: unknown }> {
  return cloudJson("/api/me", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ codmPlayerUid }),
  });
}

export async function setPlayerAlias(
  playerUid: string,
  input: { canonicalName: string; alias?: string; notes?: string | null },
): Promise<{ alias: { id: string; playerUid: string; canonicalName: string } }> {
  return cloudJson(`/api/players/${encodeURIComponent(playerUid)}/alias`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function resetPlayerAlias(playerUid: string): Promise<{ deleted: boolean; playerUid: string }> {
  return cloudJson(`/api/players/${encodeURIComponent(playerUid)}/alias`, {
    method: "DELETE",
  });
}

export async function updateTeamWorkspace(
  teamId: string,
  input: { name?: string; clanTag?: string | null },
): Promise<{ team: { teamId: string; slug: string; name: string; clanTag: string | null } }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function deleteAdminTeam(
  teamId: string,
): Promise<{ ok: boolean; deletedTeamId: string; deletedName: string }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}`, {
    method: "DELETE",
  });
}
