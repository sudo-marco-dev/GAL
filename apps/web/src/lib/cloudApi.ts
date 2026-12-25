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
  status: "imported" | "merged" | "duplicate" | "rejected" | "error";
  matchId?: string;
  crepVersion?: number;
  povCount?: number;
  qualityFlags?: string[];
  reasons?: string[];
  error?: string;
}

class CloudHttpError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly reasons?: string[];

  constructor(message: string, status: number, code?: string, reasons?: string[]) {
    super(message);
    this.name = "CloudHttpError";
    this.status = status;
    this.code = code;
    this.reasons = reasons;
  }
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
  logo_url?: string | null;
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
    const errCode =
      parsed && typeof parsed === "object" && "code" in parsed && typeof (parsed as { code: unknown }).code === "string"
        ? (parsed as { code: string }).code
        : undefined;
    const errReasons =
      parsed && typeof parsed === "object" && "reasons" in parsed && Array.isArray((parsed as { reasons: unknown }).reasons)
        ? (parsed as { reasons: unknown[] }).reasons.filter((x): x is string => typeof x === "string")
        : undefined;
    throw new CloudHttpError(msg, res.status, errCode, errReasons);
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

  const batchId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : undefined;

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
    batchId?: string;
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
      ...(batchId ? { batchId } : {}),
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
        qualityFlags?: string[];
      }>("/api/cloud/replays/ingest-uploaded", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...teamHeaders },
        body: JSON.stringify({
          ...(batchId ? { batchId } : {}),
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
        qualityFlags: ingested.qualityFlags,
      });
    } catch (err) {
      if (
        err instanceof CloudHttpError &&
        (err.code === "REPLAY_QUALITY_REJECTED" || err.code === "NON_CUSTOM_ROOM_REJECTED")
      ) {
        results.push({
          filename: slot.filename,
          status: "rejected",
          reasons: err.reasons,
          error: err.message,
        });
      } else {
        results.push({
          filename: slot.filename,
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      done += 1;
    }
  }

  opts?.onProgress?.(uploads.length, uploads.length, "Done");
  return results;
}

export async function fetchCloudReplays(): Promise<{
  flaggedCount?: number;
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
  povs: Array<{
    id: string;
    sha256: string;
    filename: string;
    pov_player_uid: string | null;
    uploadedByUserId?: string | null;
    uploadedByName?: string | null;
    created_at?: string;
  }>;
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
    povs: Array<{
      id: string;
      sha256: string;
      filename: string;
      pov_player_uid: string | null;
      uploadedByUserId?: string | null;
      uploadedByName?: string | null;
      created_at?: string;
    }>;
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

export interface ImportHistoryActor {
  userId: string;
  name: string;
  role: string;
}

export async function fetchReplayImportHistory(params?: {
  action?: string;
  actorUserId?: string;
  batchId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<{ logs: TeamAuditLogEntry[]; total: number; actors: ImportHistoryActor[] }> {
  const sp = new URLSearchParams();
  if (params?.action) sp.set("action", params.action);
  if (params?.actorUserId) sp.set("actorUserId", params.actorUserId);
  if (params?.batchId) sp.set("batchId", params.batchId);
  if (params?.search) sp.set("search", params.search);
  if (params?.limit) sp.set("limit", String(params.limit));
  if (params?.offset) sp.set("offset", String(params.offset));
  const qs = sp.toString();
  return cloudJson(`/api/replays/import-history${qs ? `?${qs}` : ""}`);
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
): Promise<{
  team: { teamId: string; slug: string; name: string; clanTag: string | null; logoUrl: string | null };
}> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function uploadTeamLogo(
  teamId: string,
  input: { mimeType: "image/png" | "image/jpeg" | "image/webp"; dataBase64: string },
): Promise<{ logoUrl: string }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/logo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function removeTeamLogo(
  teamId: string,
): Promise<{ ok: boolean; logoUrl: null }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/logo`, {
    method: "DELETE",
  });
}

export async function deleteAdminTeam(
  teamId: string,
): Promise<{ ok: boolean; deletedTeamId: string; deletedName: string }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}`, {
    method: "DELETE",
  });
}

export interface PublicPrismStats {
  replaysImported: number;
  teamsCount: number;
  playersTracked: number;
  teams: Array<{ name: string; clanTag: string | null; logoUrl?: string | null }>;
  updatedAt: string;
}

/** Unauthenticated public stats for onboarding page (cached 60s at edge). */
export async function fetchPublicPrismStats(): Promise<PublicPrismStats> {
  const res = await fetch("/api/public/stats", {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as PublicPrismStats;
}

export type TeamApplicationStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface TeamApplicationSummary {
  id: string;
  status: TeamApplicationStatus;
  requestedRole: "player" | "coach";
  grantedRole: "player" | "coach" | "captain" | null;
  ign: string;
  note: string | null;
  decisionNote: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface TeamDirectoryEntry {
  teamId: string;
  name: string;
  slug: string;
  clanTag: string | null;
  logoUrl?: string | null;
  memberCount: number;
  captainNames: string[];
  myRole: "captain" | "coach" | "player" | null;
  myApplication: TeamApplicationSummary | null;
}

export interface MyTeamApplicationRecord extends TeamApplicationSummary {
  teamId: string;
  teamName: string;
  teamSlug: string;
  teamClanTag: string | null;
}

export interface TeamApplicationRecord extends TeamApplicationSummary {
  teamId: string;
  userId: string;
  applicantName: string;
  applicantEmail: string | null;
  reviewedByName: string | null;
}

export async function fetchTeamDirectory(query = ""): Promise<{ teams: TeamDirectoryEntry[] }> {
  const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  return cloudJson(`/api/teams/directory${qs}`);
}

export async function fetchMyTeamApplications(): Promise<{ applications: MyTeamApplicationRecord[] }> {
  return cloudJson("/api/team-applications/mine");
}

export async function submitTeamApplication(
  teamId: string,
  input: { ign: string; requestedRole: "player" | "coach"; note?: string | null },
): Promise<{ application: MyTeamApplicationRecord }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/applications`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export async function cancelTeamApplication(
  applicationId: string,
): Promise<{ ok: boolean; id: string; status: "cancelled" }> {
  return cloudJson(`/api/team-applications/${encodeURIComponent(applicationId)}`, {
    method: "DELETE",
  });
}

export async function fetchTeamApplications(
  teamId: string,
  status: "pending" | "all" = "pending",
): Promise<{ pendingCount: number; applications: TeamApplicationRecord[] }> {
  return cloudJson(`/api/teams/${encodeURIComponent(teamId)}/applications?status=${status}`);
}

export async function reviewTeamApplication(
  teamId: string,
  applicationId: string,
  input: {
    decision: "approve" | "reject";
    grantedRole?: "player" | "coach" | "captain";
    decisionNote?: string | null;
  },
): Promise<{ application: TeamApplicationRecord }> {
  return cloudJson(
    `/api/teams/${encodeURIComponent(teamId)}/applications/${encodeURIComponent(applicationId)}/review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

