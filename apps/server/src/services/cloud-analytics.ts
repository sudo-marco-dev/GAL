import type { SupabaseClient } from "@supabase/supabase-js";
import {
  evaluateMetricForPlayerOrTeam,
  normalizeIgn,
  type CachedReplayAnalysis,
  type LoadoutMetaEntry,
  type MultiMatchUtilitySummary,
  type ObjectiveMetricKey,
  type OpponentScoutingReport,
  type ScoutingAnalysis,
  type ScoutingConfidence,
  type ScoutingMapBreakdown,
  type ScoutingOpeningRoute,
  type ScoutingPlayerThreat,
  type UtilityAnalysis,
  type UtilityLoadoutMeta,
} from "@codm/analytics";
import { getTacticalMapById } from "@codm/maps";
import {
  isReplayEffectivelyFlagged,
  lookupWeapon,
  type GameMode,
  type MatchReplayV1,
  type ReplayFlagOverride,
  type ReplayQualityFlag,
  type TeamId,
} from "@codm/replay-parser";
import type { CachedReplayAnalyticsV1, ReplaySummary } from "../types.js";

export interface CloudMatchRow {
  id: string;
  team_id?: string;
  scrim_id: string | null;
  room_type: string | null;
  mode: string;
  map_id: number;
  map_name: string;
  score_team0: number;
  score_team1: number;
  focus_team: number | null;
  team_tag: string | null;
  recorded_at: number | string;
  created_at?: string;
  crep_version?: number;
  crep_storage_path?: string;
  pov_count?: number;
  notes?: string | null;
  filename?: string;
  region?: string | null;
  package_name?: string | null;
  match_session_id?: string | null;
  primary_sha256?: string | null;
  duration_ms?: number;
  quality_flags?: string[] | null;
  flag_override?: ReplayFlagOverride | null;
  is_flagged_effective?: boolean | null;
  uploaded_by?: string | null;
  summary_json: ReplaySummary;
  analytics_json?: CachedReplayAnalyticsV1 | null;
}

export interface CloudScrimRow {
  id: string;
  name: string;
  opponent: string | null;
  team_tag: string | null;
  played_at: number | null;
  notes: string | null;
  created_at: string;
}

export interface CloudRosterRow {
  id: string;
  name: string;
  anchor_player_id: string | null;
  member_ids: string[] | null;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface CloudFilterOptions {
  mapId?: number;
  mode?: string;
  roomType?: "custom" | "ranked" | "training" | "all";
  scrimId?: string;
  teamTag?: string;
  rosterId?: string;
  opponent?: string;
  focusPlayerId?: string;
  fromMs?: number;
  toMs?: number;
  includeTraining?: boolean;
  includeFlagged?: boolean;
  onlyFlagged?: boolean;
  requireHuman?: boolean;
}

export interface CloudFocusContext {
  focusPlayerIds: string[];
  focusClanTag?: string;
  focusRosterName?: string;
  activeRoster: CloudRosterRow | null;
  rosters: CloudRosterRow[];
  defaultRosterId: string | null;
  perspectivePlayerId: string | null;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export async function loadTeamAliasMap(
  admin: SupabaseClient,
  teamId: string,
): Promise<Map<string, string>> {
  const { data } = await admin
    .from("player_aliases")
    .select("player_key, canonical_name")
    .eq("team_id", teamId)
    .not("canonical_name", "is", null);
  const map = new Map<string, string>();
  for (const r of data ?? []) {
    const key = String(r.player_key ?? "").trim();
    const val = String(r.canonical_name ?? "").trim();
    if (key && val) map.set(key, val);
  }
  return map;
}

export function applyAliasesToSummary(
  summary: ReplaySummary,
  aliasMap?: Map<string, string>,
): ReplaySummary {
  if (!aliasMap || aliasMap.size === 0) return summary;
  return {
    ...summary,
    players: (summary.players ?? []).map((p) => {
      const override = aliasMap.get(p.id);
      return override ? { ...p, ign: override } : p;
    }),
  };
}

export function applyAliasesToList<T extends { playerId?: string; id?: string; ign: string }>(
  items: T[],
  aliasMap?: Map<string, string>,
): T[] {
  if (!aliasMap || aliasMap.size === 0) return items;
  return items.map((item) => {
    const uid = item.playerId ?? item.id ?? "";
    const override = uid ? aliasMap.get(uid) : undefined;
    return override ? { ...item, ign: override } : item;
  });
}

export function parseTimestampFilter(raw?: string): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const asNum = Number(trimmed);
  if (Number.isFinite(asNum) && asNum > 0) return asNum;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Paginates PostgREST `.select()` queries past the default 1,000-row cap.
 */
export async function fetchAllRows<T>(
  buildPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
  maxRows = 100_000,
): Promise<T[]> {
  const out: T[] = [];
  let offset = 0;
  while (offset < maxRows) {
    const { data, error } = await buildPage(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < pageSize) break;
    offset += data.length;
  }
  return out;
}

export function toPrecomputed(snap: CachedReplayAnalyticsV1 | null | undefined): CachedReplayAnalysis | undefined {
  if (!snap) return undefined;
  return {
    gunfights: snap.gunfights,
    rating: snap.rating,
    utility: snap.utility,
    hardpoint: snap.hardpoint ?? null,
    snd: snap.snd ?? null,
    control: snap.control ?? null,
    mapControl: snap.mapControl ?? null,
    spawnRelay: snap.spawnRelay ?? null,
  };
}

export function normalizeCloudSummary(row: CloudMatchRow): ReplaySummary {
  const s = (row.summary_json ?? {}) as ReplaySummary & { crepVersion?: number; povCount?: number };
  const recordedAt = Number(row.recorded_at || s.recordedAt || 0);
  const createdAt = s.createdAt || (row.created_at ? Date.parse(row.created_at) : 0) || recordedAt || Date.now();
  const roomType = (row.room_type as "custom" | "ranked" | "training" | null) ?? s.roomType ?? (row.mode === "training" ? "training" : "custom");
  const qualityFlags = (row.quality_flags ?? s.qualityFlags ?? []) as ReplayQualityFlag[];
  const flagOverride = (row.flag_override !== undefined ? row.flag_override : (s.flagOverride ?? null)) as ReplayFlagOverride | null;
  const isFlagged =
    row.is_flagged_effective !== undefined && row.is_flagged_effective !== null
      ? Boolean(row.is_flagged_effective)
      : isReplayEffectivelyFlagged(qualityFlags, flagOverride);
  return {
    ...s,
    id: row.id,
    scrimId: row.scrim_id !== undefined ? row.scrim_id : (s.scrimId ?? null),
    teamTag: row.team_tag !== undefined ? row.team_tag : (s.teamTag ?? null),
    mapId: row.map_id ?? s.mapId,
    mapName: row.map_name ?? s.mapName,
    mode: (row.mode as GameMode) ?? s.mode,
    roomType,
    recordedAt,
    createdAt,
    durationMs: row.duration_ms ?? s.durationMs ?? 0,
    finalScore: [Number(row.score_team0 ?? s.finalScore?.[0] ?? 0), Number(row.score_team1 ?? s.finalScore?.[1] ?? 0)],
    focusTeam: row.focus_team === 1 ? 1 : row.focus_team === 0 ? 0 : (s.focusTeam ?? 0),
    notes: row.notes !== undefined ? row.notes : (s.notes ?? null),
    players: s.players ?? [],
    povPlayerIds: s.povPlayerIds ?? [],
    qualityFlags,
    flagOverride,
    isFlagged,
    uploadedByUserId: row.uploaded_by !== undefined ? row.uploaded_by : (s.uploadedByUserId ?? null),
    crepVersion: row.crep_version ?? s.crepVersion,
    povCount: row.pov_count ?? s.povCount,
  } as ReplaySummary & { crepVersion?: number; povCount?: number };
}

export function summaryToShellReplay(summary: ReplaySummary, focusTeam: TeamId): MatchReplayV1 {
  return {
    schemaVersion: 1,
    parserPlugin: "garena-v1",
    meta: {
      replayHash: summary.sha256,
      matchSessionId: summary.matchSessionId,
      region: summary.region,
      recordedAt: summary.recordedAt,
      mapId: summary.mapId,
      mapName: summary.mapName,
      mode: summary.mode,
      durationMs: summary.durationMs,
      finalScore: summary.finalScore,
      povPlayerIds: summary.povPlayerIds ?? [],
      formatVersion: 5002,
      bounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
      roomType: summary.roomType ?? "custom",
      hasRules: summary.hasRules,
      liveStartMs: summary.liveStartMs ?? 0,
    },
    players: (summary.players ?? []).map((p, idx) => ({
      id: p.id,
      entityId: idx + 1,
      ign: p.ign,
      team: p.team,
      slot: idx % 5,
      isBot: Boolean(p.isBot),
      isSpectator: Boolean(p.isSpectator),
      isPov: Boolean(p.isPov || focusTeam === p.team),
      weaponLoadouts: [],
      stats: {
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        score: p.score,
        damage: p.damage,
        objectiveTicks: p.objectiveTicks ?? 0,
      },
      movement: p.movement,
    })),
    ticks: [],
    events: [],
    rounds: [],
  };
}

function extractClanTag(ign: string): string | null {
  const clean = normalizeIgn(ign);
  const bracket = clean.match(/^\[([A-Za-z0-9_-]{2,8})\]/);
  if (bracket) return bracket[1];
  const parts = clean.split(" ");
  if (parts.length >= 2 && parts[0].length >= 2 && parts[0].length <= 8) {
    return parts[0];
  }
  return null;
}

export function inferOpponentLabel(
  players: Array<{ ign: string; team: TeamId; isBot?: boolean; isSpectator?: boolean }>,
  focusTeam: TeamId,
): string | null {
  const oppTeam: TeamId = focusTeam === 0 ? 1 : 0;
  const oppHumans = players.filter((p) => !p.isSpectator && !p.isBot && p.team === oppTeam);
  if (oppHumans.length === 0) return null;
  const counts = new Map<string, number>();
  for (const p of oppHumans) {
    const clean = normalizeIgn(p.ign);
    const m = clean.match(/^([A-Za-z0-9_.]{2,6})[\s._-]/);
    const token = m ? m[1] : clean.split(/\s+/)[0] ?? "";
    if (token.length >= 2) counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0];
  if (top && top[1] >= 2) return top[0];
  return oppHumans[0]?.ign ?? null;
}

export async function loadUserPerspective(
  admin: SupabaseClient,
  teamId: string,
  userId: string,
): Promise<{ playerId: string | null; rosterId: string | null }> {
  const [teamRes, prefRes] = await Promise.all([
    admin.from("teams").select("default_roster_id").eq("id", teamId).maybeSingle(),
    admin.from("platform_settings").select("value_json").eq("key", `perspective:${teamId}:${userId}`).maybeSingle(),
  ]);
  const stored = (prefRes.data?.value_json as { playerId?: string | null; rosterId?: string | null } | null) ?? null;
  return {
    playerId: stored?.playerId ?? null,
    rosterId: stored?.rosterId ?? (teamRes.data?.default_roster_id ? String(teamRes.data.default_roster_id) : null),
  };
}

export async function saveUserPerspective(
  admin: SupabaseClient,
  teamId: string,
  userId: string,
  patch: { playerId?: string | null; rosterId?: string | null },
  canSetTeamDefault: boolean,
): Promise<{ playerId: string | null; rosterId: string | null }> {
  const cur = await loadUserPerspective(admin, teamId, userId);
  const next = {
    playerId: patch.playerId !== undefined ? patch.playerId : cur.playerId,
    rosterId: patch.rosterId !== undefined ? patch.rosterId : cur.rosterId,
  };
  await admin.from("platform_settings").upsert({
    key: `perspective:${teamId}:${userId}`,
    value_json: next,
  });
  if (canSetTeamDefault && patch.rosterId !== undefined) {
    await admin.from("teams").update({ default_roster_id: patch.rosterId }).eq("id", teamId);
  }
  return next;
}

export async function resolveCloudFocusContext(
  admin: SupabaseClient,
  teamId: string,
  userId: string,
  opts?: { teamTag?: string; rosterId?: string; focusPlayerId?: string },
): Promise<CloudFocusContext> {
  const [rostersRes, persp] = await Promise.all([
    admin
      .from("team_rosters")
      .select("id, name, anchor_player_id, member_ids, is_default, created_at, updated_at")
      .eq("team_id", teamId)
      .order("is_default", { ascending: false }),
    loadUserPerspective(admin, teamId, userId),
  ]);

  const rosters = (rostersRes.data ?? []) as CloudRosterRow[];
  const explicitRoster = opts?.rosterId ? rosters.find((r) => r.id === opts.rosterId) ?? null : null;
  const tagRoster = opts?.teamTag?.startsWith("roster:")
    ? rosters.find((r) => r.id === opts.teamTag!.slice("roster:".length)) ?? null
    : null;
  const perspRoster = persp.rosterId ? rosters.find((r) => r.id === persp.rosterId) ?? null : null;
  const activeRoster = explicitRoster ?? tagRoster ?? perspRoster ?? rosters.find((r) => r.is_default) ?? null;

  const focusPlayerIds = Array.from(
    new Set(
      [
        ...(activeRoster?.anchor_player_id ? [activeRoster.anchor_player_id] : []),
        ...(activeRoster?.member_ids ?? []),
        ...(opts?.focusPlayerId ? [opts.focusPlayerId] : []),
        ...(persp.playerId ? [persp.playerId] : []),
      ].filter(Boolean),
    ),
  );

  const focusClanTag = opts?.teamTag && !opts.teamTag.startsWith("roster:") ? opts.teamTag : undefined;

  return {
    focusPlayerIds,
    focusClanTag,
    focusRosterName: activeRoster?.name ?? focusClanTag,
    activeRoster,
    rosters,
    defaultRosterId: persp.rosterId ?? rosters.find((r) => r.is_default)?.id ?? null,
    perspectivePlayerId: persp.playerId,
  };
}

export function resolveSummaryFocusTeam(
  summary: ReplaySummary,
  focusPlayerIds: string[],
  focusClanTag?: string,
  explicitFocusTeam?: TeamId,
): TeamId {
  if (explicitFocusTeam === 0 || explicitFocusTeam === 1) return explicitFocusTeam;
  if (focusPlayerIds.length > 0) {
    const wanted = new Set(focusPlayerIds);
    let t0 = 0;
    let t1 = 0;
    for (const p of summary.players ?? []) {
      if (!p.isSpectator && wanted.has(p.id)) {
        if (p.team === 0) t0 += 1;
        else t1 += 1;
      }
    }
    if (t0 !== t1) return t0 > t1 ? 0 : 1;
  }
  if (focusClanTag) {
    const needle = focusClanTag.toLowerCase();
    const matched = (summary.players ?? []).find(
      (p) => !p.isSpectator && normalizeIgn(p.ign).toLowerCase().includes(needle),
    );
    if (matched) return matched.team;
  }
  return summary.focusTeam === 1 ? 1 : 0;
}

export function rosterPlayerIdSet(roster: CloudRosterRow | null | undefined): Set<string> | null {
  if (!roster) return null;
  const ids = [
    ...(roster.anchor_player_id ? [roster.anchor_player_id] : []),
    ...(roster.member_ids ?? []),
  ].filter(Boolean);
  return ids.length > 0 ? new Set(ids) : null;
}

export function filterCloudMatchRows(
  rows: CloudMatchRow[],
  filter: CloudFilterOptions,
  opts?: { scrimMap?: Map<string, CloudScrimRow>; rosters?: CloudRosterRow[] },
): CloudMatchRow[] {
  const rosterId =
    filter.rosterId ??
    (filter.teamTag?.startsWith("roster:") ? filter.teamTag.slice("roster:".length) : undefined);
  const targetRoster = rosterId ? opts?.rosters?.find((r) => r.id === rosterId) ?? null : null;
  const rosterIds = rosterPlayerIdSet(targetRoster);
  const clanTagFilter = filter.teamTag && !filter.teamTag.startsWith("roster:") ? filter.teamTag.toLowerCase() : null;
  const oppNeedle = filter.opponent?.trim().toLowerCase() || null;

  return rows.filter((row) => {
    const s = normalizeCloudSummary(row);
    const rt = s.roomType ?? (s.mode === "training" ? "training" : "custom");

    if (filter.mode && s.mode !== filter.mode) return false;
    if (!filter.includeTraining && !filter.mode && s.mode === "training" && filter.roomType !== "training") {
      return false;
    }
    const isFlagged = Boolean(s.isFlagged);
    if (filter.onlyFlagged && !isFlagged) return false;
    if (!filter.onlyFlagged && !filter.includeFlagged && isFlagged) return false;
    if (filter.mapId !== undefined && s.mapId !== filter.mapId) return false;
    if (filter.roomType && filter.roomType !== "all" && rt !== filter.roomType) return false;
    if (filter.scrimId && s.scrimId !== filter.scrimId) return false;
    if (filter.requireHuman && !s.players.some((p) => !p.isSpectator && !p.isBot)) return false;

    const ts = s.recordedAt > 0 ? s.recordedAt : s.createdAt;
    if (filter.fromMs !== undefined && ts < filter.fromMs) return false;
    if (filter.toMs !== undefined && ts > filter.toMs) return false;

    if (filter.focusPlayerId && !s.players.some((p) => !p.isSpectator && p.id === filter.focusPlayerId)) {
      return false;
    }
    if (rosterIds && !s.players.some((p) => !p.isSpectator && rosterIds.has(p.id))) {
      return false;
    }
    if (clanTagFilter) {
      const tagMatch = (s.teamTag ?? "").trim().toLowerCase() === clanTagFilter;
      const ignMatch = s.players.some(
        (p) => !p.isSpectator && normalizeIgn(p.ign).toLowerCase().includes(clanTagFilter),
      );
      if (!tagMatch && !ignMatch) return false;
    }
    if (oppNeedle) {
      const scrim = s.scrimId ? opts?.scrimMap?.get(s.scrimId) : undefined;
      const inferred = inferOpponentLabel(s.players, s.focusTeam ?? 0) ?? "";
      const hay = `${scrim?.opponent ?? ""} ${inferred}`.toLowerCase();
      if (!hay.includes(oppNeedle)) return false;
    }
    return true;
  });
}

export function computeRoomCounts(rows: CloudMatchRow[]): { custom: number; ranked: number; training: number } {
  const counts = { custom: 0, ranked: 0, training: 0 };
  for (const r of rows) {
    const rt = (r.room_type ?? r.summary_json?.roomType ?? (r.mode === "training" ? "training" : "custom")) as
      | "custom"
      | "ranked"
      | "training";
    if (rt === "ranked") counts.ranked += 1;
    else if (rt === "training") counts.training += 1;
    else counts.custom += 1;
  }
  return counts;
}

export function buildOverviewFromSnapshots(
  rows: CloudMatchRow[],
  roomCounts: { custom: number; ranked: number; training: number },
  opts: {
    includeTraining: boolean;
    includeBots: boolean;
    roomType: "custom" | "ranked" | "training" | "all";
    focusPlayerIds?: string[];
    focusClanTag?: string;
  },
) {
  let wins = 0;
  let losses = 0;
  let draws = 0;

  const modeMap = new Map<GameMode, { mode: GameMode; matches: number; wins: number; winRate: number }>();
  const mapMap = new Map<number, { mapId: number; mapName: string; matches: number; wins: number; winRate: number }>();
  const zoneMap = new Map<
    string,
    {
      mapId: number;
      mapName: string;
      mode: "hardpoint" | "control";
      zoneLabel: string;
      played: number;
      wins: number;
      losses: number;
      winRate: number;
    }
  >();
  const playerAgg = new Map<
    string,
    {
      playerId: string;
      ign: string;
      matches: number;
      wins: number;
      kills: number;
      deaths: number;
      assists: number;
      kd: number;
      damage: number;
      weaponDamage: number;
      shotsHit: number;
      headshots: number;
      headshotPct: number;
      weakEscapes: number;
      adr: number;
      adrSum: number;
      trades: number;
      tradedDeaths: number;
      untradedIsolatedDeaths: number;
      spawnKills: number;
      noGunDeaths: number;
      objectiveTicks: number;
      hillTimeMs: number;
      avgRating: number;
      avgMapControlPct: number;
      ratingSum: number;
      ratingN: number;
      mcSum: number;
      mcN: number;
    }
  >();

  let processed = 0;
  for (const row of rows) {
    const snap = row.analytics_json;
    if (!snap) continue;
    processed += 1;

    const summary = normalizeCloudSummary(row);
    const povTeam = resolveSummaryFocusTeam(summary, opts.focusPlayerIds ?? [], opts.focusClanTag);
    const oppTeam: TeamId = povTeam === 0 ? 1 : 0;
    const won = summary.finalScore[povTeam] > summary.finalScore[oppTeam];
    const lost = summary.finalScore[povTeam] < summary.finalScore[oppTeam];
    if (won) wins += 1;
    else if (lost) losses += 1;
    else draws += 1;

    const modeEntry = modeMap.get(summary.mode) ?? { mode: summary.mode, matches: 0, wins: 0, winRate: 0 };
    modeEntry.matches += 1;
    if (won) modeEntry.wins += 1;
    modeMap.set(summary.mode, modeEntry);

    const canonicalTac = getTacticalMapById(summary.mapId);
    const canonicalMapId = canonicalTac?.mapId ?? summary.mapId;
    const canonicalMapName = canonicalTac?.displayName ?? summary.mapName;
    const mapEntry = mapMap.get(canonicalMapId) ?? {
      mapId: canonicalMapId,
      mapName: canonicalMapName,
      matches: 0,
      wins: 0,
      winRate: 0,
    };
    mapEntry.matches += 1;
    if (won) mapEntry.wins += 1;
    mapMap.set(canonicalMapId, mapEntry);

    const rawObjectiveTicksByPlayer = new Map<string, number>();
    if (snap.objectiveTicksByPlayer) {
      for (const [pid, ticks] of Object.entries(snap.objectiveTicksByPlayer)) {
        rawObjectiveTicksByPlayer.set(pid, ticks);
      }
    } else {
      for (const sp of summary.players) {
        if (sp.objectiveTicks !== undefined) rawObjectiveTicksByPlayer.set(sp.id, sp.objectiveTicks);
      }
    }

    const hpZonePresenceByPlayer = new Map(
      (snap.hardpoint?.playerZonePresence ?? []).map((pz) => [pz.playerId, pz.onHillMs]),
    );
    const ratingByPlayer = new Map(snap.rating.players.map((rp) => [rp.playerId, rp.rating]));

    if (snap.hardpoint) {
      for (const rot of snap.hardpoint.rotations) {
        const zKey = `${canonicalMapId}|hardpoint|${rot.label}`;
        const ze = zoneMap.get(zKey) ?? {
          mapId: canonicalMapId,
          mapName: canonicalMapName,
          mode: "hardpoint" as const,
          zoneLabel: rot.label,
          played: 0,
          wins: 0,
          losses: 0,
          winRate: 0,
        };
        const pts0 = rot.pointsScored[povTeam];
        const pts1 = rot.pointsScored[oppTeam];
        if (pts0 !== pts1) {
          ze.played += 1;
          if (pts0 > pts1) ze.wins += 1;
          else ze.losses += 1;
          zoneMap.set(zKey, ze);
        }
      }
    } else if (snap.control) {
      for (const cr of snap.control.rounds) {
        for (const z of [cr.zoneA, cr.zoneB]) {
          const zKey = `${canonicalMapId}|control|Zone ${z.zone}`;
          const ze = zoneMap.get(zKey) ?? {
            mapId: canonicalMapId,
            mapName: canonicalMapName,
            mode: "control" as const,
            zoneLabel: `Zone ${z.zone}`,
            played: 0,
            wins: 0,
            losses: 0,
            winRate: 0,
          };
          ze.played += 1;
          const zWon = z.captured ? cr.atkTeam === povTeam : cr.defTeam === povTeam;
          if (zWon) ze.wins += 1;
          else ze.losses += 1;
          zoneMap.set(zKey, ze);
        }
      }
    }

    for (const pm of snap.gunfights.players) {
      if (!opts.includeBots && pm.isBot) continue;
      const existing = playerAgg.get(pm.playerId) ?? {
        playerId: pm.playerId,
        ign: pm.ign,
        matches: 0,
        wins: 0,
        kills: 0,
        deaths: 0,
        assists: 0,
        kd: 0,
        damage: 0,
        weaponDamage: 0,
        shotsHit: 0,
        headshots: 0,
        headshotPct: 0,
        weakEscapes: 0,
        adr: 0,
        adrSum: 0,
        trades: 0,
        tradedDeaths: 0,
        untradedIsolatedDeaths: 0,
        spawnKills: 0,
        noGunDeaths: 0,
        objectiveTicks: 0,
        hillTimeMs: 0,
        avgRating: 0,
        avgMapControlPct: 0,
        ratingSum: 0,
        ratingN: 0,
        mcSum: 0,
        mcN: 0,
      };
      const pWon = summary.finalScore[pm.team] > summary.finalScore[pm.team === 0 ? 1 : 0];
      existing.ign = pm.ign || existing.ign;
      existing.matches += 1;
      if (pWon) existing.wins += 1;
      existing.kills += pm.kills;
      existing.deaths += pm.deaths;
      existing.assists += pm.assists;
      existing.damage += pm.damage;
      existing.weaponDamage = round2(existing.weaponDamage + pm.weaponDamage);
      existing.shotsHit += pm.shotsHit;
      existing.headshots += pm.headshots;
      existing.weakEscapes += pm.weakEscapes;
      existing.adrSum += pm.adr;
      existing.trades += pm.trades;
      existing.tradedDeaths += pm.tradedDeaths;
      existing.untradedIsolatedDeaths += pm.untradedIsolatedDeaths;
      existing.spawnKills += pm.spawnKills;
      existing.noGunDeaths += pm.noGunDeaths;
      existing.objectiveTicks += rawObjectiveTicksByPlayer.get(pm.playerId) ?? 0;
      existing.hillTimeMs += hpZonePresenceByPlayer.get(pm.playerId) ?? 0;
      const rVal = ratingByPlayer.get(pm.playerId);
      if (rVal !== undefined) {
        existing.ratingSum += rVal;
        existing.ratingN += 1;
      }
      if (snap.mapControl?.hasAxis) {
        existing.mcSum += snap.mapControl.teamSharePct[pm.team];
        existing.mcN += 1;
      }
      playerAgg.set(pm.playerId, existing);
    }
  }

  return {
    matchCount: processed,
    wins,
    losses,
    draws,
    winRate: processed > 0 ? round2((wins / processed) * 100) : 0,
    includeTraining: opts.includeTraining,
    includeBots: opts.includeBots,
    roomType: opts.roomType,
    roomCounts,
    modeBreakdown: Array.from(modeMap.values()).map((m) => ({
      ...m,
      winRate: m.matches > 0 ? round2((m.wins / m.matches) * 100) : 0,
    })),
    mapBreakdown: Array.from(mapMap.values()).map((m) => ({
      ...m,
      winRate: m.matches > 0 ? round2((m.wins / m.matches) * 100) : 0,
    })),
    zoneBreakdown: Array.from(zoneMap.values())
      .map((z) => ({
        ...z,
        winRate: z.played > 0 ? round2((z.wins / z.played) * 100) : 0,
      }))
      .sort((a, b) => a.mapName.localeCompare(b.mapName) || a.zoneLabel.localeCompare(b.zoneLabel)),
    players: Array.from(playerAgg.values())
      .map(({ adrSum, ratingSum, ratingN, mcSum, mcN, ...rest }) => ({
        ...rest,
        kd: rest.deaths > 0 ? round2(rest.kills / rest.deaths) : rest.kills,
        headshotPct: rest.shotsHit > 0 ? round2((rest.headshots / rest.shotsHit) * 100) : 0,
        adr: rest.matches > 0 ? round2(adrSum / rest.matches) : 0,
        avgRating: ratingN > 0 ? round2(ratingSum / ratingN) : 0,
        avgMapControlPct: mcN > 0 ? round2(mcSum / mcN) : 0,
      }))
      .sort((a, b) => b.kills - a.kills || b.kd - a.kd),
  };
}

function mergeLoadoutMetaFromUtilities(
  analyses: Array<{ utility: UtilityAnalysis }>,
): UtilityLoadoutMeta {
  const mergeEntries = (pickList: (u: UtilityAnalysis) => LoadoutMetaEntry[]): LoadoutMetaEntry[] => {
    const map = new Map<string, LoadoutMetaEntry>();
    for (const item of analyses) {
      for (const entry of pickList(item.utility)) {
        const clean = entry.name.trim().toLowerCase();
        const isGeneric = clean.startsWith("#") || clean === "unknown" || /^unknown\s*#/.test(clean);
        const key = isGeneric ? `id:${entry.itemId}` : `${entry.category.toLowerCase()}:${clean}`;
        const cur = map.get(key);
        if (cur) {
          cur.picks += entry.picks;
          cur.kills += entry.kills;
        } else {
          map.set(key, { ...entry });
        }
      }
    }
    const totalPicks = Array.from(map.values()).reduce((s, v) => s + Math.max(v.picks, 1), 0);
    return Array.from(map.values())
      .map((e) => ({
        ...e,
        sharePct: totalPicks > 0 ? round2((Math.max(e.picks, 1) / totalPicks) * 100) : 0,
      }))
      .sort((a, b) => b.kills - a.kills || b.picks - a.picks);
  };

  const presets: UtilityLoadoutMeta["playerPresets"] = [];
  for (const item of analyses) {
    presets.push(...(item.utility.loadoutMeta?.playerPresets ?? []));
  }

  return {
    primaryWeapons: mergeEntries((u) => u.loadoutMeta?.primaryWeapons ?? []),
    lethals: mergeEntries((u) => u.loadoutMeta?.lethals ?? []),
    tacticals: mergeEntries((u) => u.loadoutMeta?.tacticals ?? []),
    perks: mergeEntries((u) => u.loadoutMeta?.perks ?? []),
    playerPresets: presets,
  };
}

export function aggregateCachedUtilityMeta(
  items: Array<{ mode: GameMode; utility: UtilityAnalysis }>,
): MultiMatchUtilitySummary {
  const nonTraining = items.filter((i) => i.mode !== "training");
  const source = nonTraining.length > 0 ? nonTraining : items;

  let totalProjectiles = 0;
  let directTotal = 0;
  let pressureTotal = 0;
  let interceptedTotal = 0;
  let wastedTotal = 0;
  let trophyInterceptsTotal = 0;

  const byPlayer = new Map<
    string,
    {
      playerId: string;
      ign: string;
      throws: number;
      direct: number;
      pressure: number;
      wasted: number;
      utilityKills: number;
      trophyIntercepts: number;
    }
  >();

  for (const { utility } of source) {
    totalProjectiles += utility.totalProjectiles;
    for (const p of utility.players) {
      directTotal += p.direct;
      pressureTotal += p.pressure;
      interceptedTotal += p.intercepted;
      wastedTotal += p.wasted;
      trophyInterceptsTotal += p.trophyIntercepts;

      const cur = byPlayer.get(p.playerId) ?? {
        playerId: p.playerId,
        ign: p.ign,
        throws: 0,
        direct: 0,
        pressure: 0,
        wasted: 0,
        utilityKills: 0,
        trophyIntercepts: 0,
      };
      cur.throws += p.throwsTotal;
      cur.direct += p.direct;
      cur.pressure += p.pressure;
      cur.wasted += p.wasted;
      cur.utilityKills += p.utilityKills;
      cur.trophyIntercepts += p.trophyIntercepts;
      byPlayer.set(p.playerId, cur);
    }
  }

  const topThrowers = Array.from(byPlayer.values())
    .map((p) => ({
      ...p,
      pressurePct: p.throws > 0 ? round2(((p.direct + p.pressure) / p.throws) * 100) : 0,
    }))
    .sort((a, b) => b.direct + b.pressure - (a.direct + a.pressure) || b.throws - a.throws);

  return {
    replaysAnalyzed: source.length,
    totalProjectiles,
    pressurePct: totalProjectiles > 0 ? round2(((directTotal + pressureTotal) / totalProjectiles) * 100) : 0,
    directTotal,
    pressureTotal,
    interceptedTotal,
    wastedTotal,
    trophyInterceptsTotal,
    topThrowers,
    loadoutMeta: mergeLoadoutMetaFromUtilities(source),
  };
}

export interface DebriefSessionGroup {
  sessionKey: string;
  label: string;
  date: string;
  scrimId: string | null;
  roomType: "custom" | "ranked" | "training";
  opponent: string | null;
  latestAt: number;
  items: Array<{
    replayId: string;
    recordedAt: number;
    opponent: string | null;
    roomType: "custom" | "ranked" | "training";
    focusTeam: TeamId;
    finalScore: [number, number];
    mode: GameMode;
    row: CloudMatchRow;
  }>;
}

export function buildDebriefGroups(
  rows: CloudMatchRow[],
  scrimMap: Map<string, CloudScrimRow>,
  focusPlayerIds: string[],
  focusClanTag?: string,
): DebriefSessionGroup[] {
  const groups = new Map<string, DebriefSessionGroup>();
  for (const row of rows) {
    const s = normalizeCloudSummary(row);
    if (!s.players.some((p) => !p.isSpectator && !p.isBot)) continue;
    const rt = s.roomType ?? (s.mode === "training" ? "training" : "custom");
    const recordedAt = s.recordedAt > 0 ? s.recordedAt : s.createdAt;
    const date = new Date(recordedAt).toISOString().slice(0, 10);
    const scrim = s.scrimId ? scrimMap.get(s.scrimId) : undefined;
    const focusTeam = resolveSummaryFocusTeam(s, focusPlayerIds, focusClanTag);
    const inferredOpp = scrim?.opponent ?? inferOpponentLabel(s.players, focusTeam);

    const sessionKey = scrim ? `scrim:${scrim.id}` : `date:${date}:${rt}`;
    const label = scrim
      ? scrim.opponent
        ? `${scrim.name} vs ${scrim.opponent}`
        : scrim.name
      : `${date} · ${rt === "ranked" ? "Ranked Matches" : rt === "training" ? "Training" : "Scrim Block"}`;

    let g = groups.get(sessionKey);
    if (!g) {
      g = {
        sessionKey,
        label,
        date,
        scrimId: scrim?.id ?? null,
        roomType: rt,
        opponent: inferredOpp,
        latestAt: recordedAt,
        items: [],
      };
      groups.set(sessionKey, g);
    } else {
      if (recordedAt > g.latestAt) g.latestAt = recordedAt;
      if (!g.opponent && inferredOpp) g.opponent = inferredOpp;
    }

    g.items.push({
      replayId: row.id,
      recordedAt,
      opponent: inferredOpp,
      roomType: rt,
      focusTeam,
      finalScore: s.finalScore,
      mode: s.mode,
      row,
    });
  }
  return Array.from(groups.values()).sort((a, b) => b.latestAt - a.latestAt);
}

export function evaluateObjectiveFromRows(
  obj: {
    id: string;
    title: string;
    metric_key: string;
    target_value: number;
    comparator: string;
    scope_mode: string;
    notes: string | null;
    active: boolean;
    created_at: string;
  },
  rows: CloudMatchRow[],
  focusPlayerId?: string,
) {
  const candidates = rows
    .filter((r) => {
      if (r.mode === "training") return false;
      if (obj.scope_mode !== "all" && r.mode !== obj.scope_mode) return false;
      if (focusPlayerId && !(r.summary_json?.players ?? []).some((p) => !p.isSpectator && p.id === focusPlayerId)) {
        return false;
      }
      return Boolean(r.analytics_json);
    })
    .slice(0, 5)
    .reverse();

  const points: Array<{
    replayId: string;
    mapName: string;
    mode: string;
    recordedAt: number;
    value: number;
    met: boolean;
  }> = [];

  for (const r of candidates) {
    const s = normalizeCloudSummary(r);
    const ft: TeamId = s.focusTeam === 1 ? 1 : 0;
    const val = evaluateMetricForPlayerOrTeam(
      summaryToShellReplay(s, ft),
      obj.metric_key as ObjectiveMetricKey,
      { playerId: focusPlayerId, focusTeam: ft },
      toPrecomputed(r.analytics_json),
    );
    if (val === null) continue;
    const met = obj.comparator === "lte" ? val <= obj.target_value : val >= obj.target_value;
    points.push({
      replayId: s.id,
      mapName: s.mapName,
      mode: s.mode,
      recordedAt: s.recordedAt,
      value: val,
      met,
    });
  }

  const metCount = points.filter((p) => p.met).length;
  const currentAvg = points.length > 0 ? round2(points.reduce((s, p) => s + p.value, 0) / points.length) : null;

  return {
    id: obj.id,
    title: obj.title,
    metricKey: obj.metric_key,
    targetValue: obj.target_value,
    comparator: obj.comparator,
    scopeMode: obj.scope_mode,
    notes: obj.notes,
    active: Boolean(obj.active),
    createdAt: Date.parse(obj.created_at) || Date.now(),
    points,
    metCount,
    evaluatedMaps: points.length,
    currentAvg,
  };
}

function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  if (xs.length < 2 || xs.length !== ys.length) return null;
  const meanX = xs.reduce((s, v) => s + v, 0) / xs.length;
  const meanY = ys.reduce((s, v) => s + v, 0) / ys.length;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (den === 0) return null;
  return round2(num / den);
}

export function computeMentalStats(
  logs: Array<{
    id: string;
    loggedDate: string;
    energy: number;
    sleep: number;
    stress: number;
    mood: number;
    notes: string | null;
    createdAt: number;
  }>,
  matchRows: CloudMatchRow[],
  perspPlayerId?: string | null,
) {
  const last7 = logs.slice(0, 7);
  const rolling7d =
    last7.length > 0
      ? {
          daysLogged: last7.length,
          avgEnergy: round2(last7.reduce((s, l) => s + l.energy, 0) / last7.length),
          avgSleep: round2(last7.reduce((s, l) => s + l.sleep, 0) / last7.length),
          avgStress: round2(last7.reduce((s, l) => s + l.stress, 0) / last7.length),
          avgMood: round2(last7.reduce((s, l) => s + l.mood, 0) / last7.length),
          avgReadiness: round2(
            last7.reduce((s, l) => s + (l.energy + l.sleep + l.mood + (11 - l.stress)) / 4, 0) / last7.length,
          ),
        }
      : null;

  const ratingByDate = new Map<string, number[]>();
  for (const r of matchRows) {
    if (r.mode === "training" || !r.analytics_json?.rating?.players?.length) continue;
    const s = normalizeCloudSummary(r);
    const dateStr = new Date(s.recordedAt || s.createdAt).toISOString().slice(0, 10);
    const rp = r.analytics_json.rating.players;
    const target =
      (perspPlayerId ? rp.find((p) => p.playerId === perspPlayerId) : undefined) ??
      rp.find((p) => s.povPlayerIds.includes(p.playerId));
    const val =
      target?.rating ??
      (() => {
        const ft: TeamId = s.focusTeam === 1 ? 1 : 0;
        const teamPlayers = rp.filter((p) => p.team === ft);
        return teamPlayers.length > 0
          ? round2(teamPlayers.reduce((sum, p) => sum + p.rating, 0) / teamPlayers.length)
          : null;
      })();
    if (val !== null) {
      const arr = ratingByDate.get(dateStr) ?? [];
      arr.push(val);
      ratingByDate.set(dateStr, arr);
    }
  }

  const correlationSeries = [...logs].reverse().map((l) => {
    const ratings = ratingByDate.get(l.loggedDate) ?? [];
    const avgMatchRating = ratings.length > 0 ? round2(ratings.reduce((sum, v) => sum + v, 0) / ratings.length) : null;
    const readiness = round2((l.energy + l.sleep + l.mood + (11 - l.stress)) / 4);
    return {
      loggedDate: l.loggedDate,
      readiness,
      energy: l.energy,
      sleep: l.sleep,
      stress: l.stress,
      mood: l.mood,
      matchCount: ratings.length,
      avgMatchRating,
    };
  });

  const paired = correlationSeries.filter((p) => p.avgMatchRating !== null);
  const correlationR = pearsonCorrelation(
    paired.map((p) => p.readiness),
    paired.map((p) => p.avgMatchRating!),
  );

  return { logs, rolling7d, correlationR, correlationSeries };
}

function confidenceLabel(n: number): ScoutingConfidence {
  if (n >= 5) return "solid";
  if (n >= 2) return "to_confirm";
  return "first_lead";
}

/**
 * Extracts compact opening-25s player routes (~12 samples/player) so cloud scouting
 * never needs to download full .crep tick arrays across dozens of matches.
 */
export function extractOpening25sRoutes(replay: MatchReplayV1): ScoutingOpeningRoute[] {
  if (!replay.ticks || replay.ticks.length === 0) return [];
  const routeStartMs = replay.rounds[0]?.startMs ?? replay.ticks[0]?.tMs ?? 0;
  const routeEndMs = routeStartMs + 25_000;
  const playerById = new Map(replay.players.map((p) => [p.id, p]));
  const routePts = new Map<string, Array<{ tOffsetMs: number; x: number; z: number }>>();
  let lastSampledMs = -Infinity;

  for (const tk of replay.ticks) {
    if (tk.tMs < routeStartMs) continue;
    if (tk.tMs > routeEndMs) break;
    if (tk.tMs - lastSampledMs < 2000) continue;
    lastSampledMs = tk.tMs;
    for (const ent of tk.entities) {
      if (!ent.alive) continue;
      const pl = playerById.get(ent.playerId);
      if (!pl || pl.isSpectator || pl.isBot) continue;
      let arr = routePts.get(ent.playerId);
      if (!arr) {
        arr = [];
        routePts.set(ent.playerId, arr);
      }
      arr.push({ tOffsetMs: tk.tMs - routeStartMs, x: round2(ent.x), z: round2(ent.z) });
    }
  }

  const out: ScoutingOpeningRoute[] = [];
  const roundLabel = replay.rounds[0]?.label ?? "Opening 25s";
  const mapName = getTacticalMapById(replay.meta.mapId)?.displayName ?? replay.meta.mapName;
  for (const [pid, pts] of routePts.entries()) {
    if (pts.length < 2) continue;
    const pl = playerById.get(pid);
    out.push({
      replayHash: replay.meta.replayHash,
      mapId: replay.meta.mapId,
      mapName,
      roundLabel,
      playerId: pid,
      ign: pl ? normalizeIgn(pl.ign) : pid,
      points: pts,
    });
  }
  return out;
}

export function computeScoutingFromSnapshots(
  rows: CloudMatchRow[],
  options: {
    opponentKey?: string;
    mapId?: number;
    focusTeam?: TeamId;
    focusPlayerIds?: string[];
    focusClanTag?: string;
    includeBots?: boolean;
    weaponKillsByMatchPlayer?: Map<string, Map<number, number>>;
  },
): ScoutingAnalysis {
  const filtered = rows.filter((r) => {
    if (r.mode === "training") return false;
    if (options.mapId !== undefined && r.map_id !== options.mapId) return false;
    return true;
  });

  const groups = new Map<
    string,
    {
      opponentKey: string;
      displayName: string;
      entries: Array<{ row: CloudMatchRow; summary: ReplaySummary; focusTeam: TeamId; oppTeam: TeamId }>;
    }
  >();

  for (const row of filtered) {
    const summary = normalizeCloudSummary(row);
    const focusTeam = resolveSummaryFocusTeam(summary, options.focusPlayerIds ?? [], options.focusClanTag, options.focusTeam);
    const oppTeam: TeamId = focusTeam === 0 ? 1 : 0;
    const oppPlayers = summary.players.filter((p) => !p.isSpectator && !p.isBot && p.team === oppTeam);

    const tagCounts = new Map<string, number>();
    for (const p of oppPlayers) {
      const inferred = extractClanTag(p.ign);
      if (inferred) tagCounts.set(inferred, (tagCounts.get(inferred) ?? 0) + 1);
    }
    let bestTag: string | null = null;
    let bestCount = 0;
    for (const [tag, cnt] of tagCounts.entries()) {
      if (cnt >= 2 && cnt > bestCount) {
        bestTag = tag;
        bestCount = cnt;
      }
    }

    let opponentKey = "unknown-opponent";
    let opponentDisplay = "Opponent Squad";
    if (bestTag) {
      opponentKey = `clan:${bestTag.toLowerCase()}`;
      opponentDisplay = `${bestTag} Squad`;
    } else if (oppPlayers.length > 0) {
      const sortedIgns = oppPlayers.map((p) => normalizeIgn(p.ign)).sort();
      opponentKey = `roster:${sortedIgns.slice(0, 3).join("|").toLowerCase()}`;
      opponentDisplay = sortedIgns.slice(0, 2).join(", ");
    }

    if (options.opponentKey && opponentKey !== options.opponentKey) continue;
    let grp = groups.get(opponentKey);
    if (!grp) {
      grp = { opponentKey, displayName: opponentDisplay, entries: [] };
      groups.set(opponentKey, grp);
    }
    grp.entries.push({ row, summary, focusTeam, oppTeam });
  }

  const opponents: OpponentScoutingReport[] = [];

  for (const grp of groups.values()) {
    const n = grp.entries.length;
    const confidence = confidenceLabel(n);
    let focusWins = 0;
    let focusLosses = 0;
    const mapAgg = new Map<
      string,
      {
        mapId: number;
        mapName: string;
        mode: GameMode;
        matches: number;
        focusWins: number;
        focusLosses: number;
        sumFocusScore: number;
        sumOppScore: number;
      }
    >();
    const threatMap = new Map<
      string,
      {
        playerId: string;
        ign: string;
        matches: number;
        sumRating: number;
        kills: number;
        deaths: number;
        weaponKills: Map<number, number>;
        lethals: Map<number, number>;
        tacticals: Map<number, number>;
      }
    >();
    const opening25sRoutes: ScoutingOpeningRoute[] = [];
    const hpFirstArrivals: number[] = [];
    const hpThirdArrivals: number[] = [];
    let sndRoundsTotal = 0;
    let sndOppFirstBloods = 0;

    for (const { row, summary, focusTeam, oppTeam } of grp.entries) {
      const fs = summary.finalScore[focusTeam] ?? 0;
      const os = summary.finalScore[oppTeam] ?? 0;
      const won = fs > os;
      if (won) focusWins += 1;
      else if (os > fs) focusLosses += 1;

      const mKey = `${summary.mapId}:${summary.mode}`;
      const ma = mapAgg.get(mKey) ?? {
        mapId: summary.mapId,
        mapName: getTacticalMapById(summary.mapId)?.displayName ?? summary.mapName,
        mode: summary.mode,
        matches: 0,
        focusWins: 0,
        focusLosses: 0,
        sumFocusScore: 0,
        sumOppScore: 0,
      };
      ma.matches += 1;
      if (won) ma.focusWins += 1;
      else if (os > fs) ma.focusLosses += 1;
      ma.sumFocusScore += fs;
      ma.sumOppScore += os;
      mapAgg.set(mKey, ma);

      const snap = row.analytics_json as (CachedReplayAnalyticsV1 & { openingRoutes?: ScoutingOpeningRoute[] }) | null | undefined;
      const gfById = new Map((snap?.gunfights?.players ?? []).map((p) => [p.playerId, p]));
      const ratById = new Map((snap?.rating?.players ?? []).map((p) => [p.playerId, p]));
      const oppPlayers = summary.players.filter(
        (p) => !p.isSpectator && (options.includeBots || !p.isBot) && p.team === oppTeam,
      );
      const oppIds = new Set(oppPlayers.map((p) => p.id));

      if (Array.isArray(snap?.openingRoutes) && opening25sRoutes.length < 25) {
        for (const rt of snap.openingRoutes) {
          if (oppIds.has(rt.playerId)) {
            opening25sRoutes.push(rt);
            if (opening25sRoutes.length >= 25) break;
          }
        }
      }

      for (const p of oppPlayers) {
        const cleanIgn = normalizeIgn(p.ign);
        const key = cleanIgn.toLowerCase();
        const gf = gfById.get(p.id);
        const rat = ratById.get(p.id);
        let t = threatMap.get(key);
        if (!t) {
          t = {
            playerId: p.id,
            ign: cleanIgn,
            matches: 0,
            sumRating: 0,
            kills: 0,
            deaths: 0,
            weaponKills: new Map(),
            lethals: new Map(),
            tacticals: new Map(),
          };
          threatMap.set(key, t);
        }
        t.matches += 1;
        t.sumRating += rat?.rating ?? 1.0;
        t.kills += gf?.kills ?? p.kills;
        t.deaths += gf?.deaths ?? p.deaths;

        const wk = options.weaponKillsByMatchPlayer?.get(`${row.id}:${p.id}`);
        if (wk) {
          for (const [wid, cnt] of wk.entries()) {
            t.weaponKills.set(wid, (t.weaponKills.get(wid) ?? 0) + cnt);
          }
        }
      }

      for (const playerPreset of snap?.utility?.loadoutMeta?.playerPresets ?? []) {
        if (!oppIds.has(playerPreset.playerId)) continue;
        const pl = oppPlayers.find((x) => x.id === playerPreset.playerId);
        const tr = pl ? threatMap.get(normalizeIgn(pl.ign).toLowerCase()) : undefined;
        if (tr) {
          for (const preset of playerPreset.presets ?? []) {
            if (preset.primaryId) tr.weaponKills.set(preset.primaryId, tr.weaponKills.get(preset.primaryId) ?? 0);
            if (preset.lethalId) tr.lethals.set(preset.lethalId, (tr.lethals.get(preset.lethalId) ?? 0) + 1);
            if (preset.tacticalId) tr.tacticals.set(preset.tacticalId, (tr.tacticals.get(preset.tacticalId) ?? 0) + 1);
          }
        }
      }

      if (summary.mode === "hardpoint" && snap?.hardpoint) {
        if (snap.hardpoint.avgFirstArrivalMs[oppTeam] !== null) {
          hpFirstArrivals.push(snap.hardpoint.avgFirstArrivalMs[oppTeam]!);
        }
        if (snap.hardpoint.avgThirdArrivalMs[oppTeam] !== null) {
          hpThirdArrivals.push(snap.hardpoint.avgThirdArrivalMs[oppTeam]!);
        }
      } else if (summary.mode === "snd" && snap?.snd) {
        sndRoundsTotal += snap.snd.rounds.length;
        sndOppFirstBloods += snap.snd.firstBloodByTeam[oppTeam];
      }
    }

    const standoutPlayers: ScoutingPlayerThreat[] = Array.from(threatMap.values())
      .map((t) => {
        const topWeapons = Array.from(t.weaponKills.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([wid]) => lookupWeapon(wid).name);
        const topLethal = Array.from(t.lethals.entries()).sort((a, b) => b[1] - a[1])[0];
        const topTact = Array.from(t.tacticals.entries()).sort((a, b) => b[1] - a[1])[0];
        return {
          playerId: t.playerId,
          ign: t.ign,
          matches: t.matches,
          avgRating: round2(t.sumRating / Math.max(1, t.matches)),
          kills: t.kills,
          deaths: t.deaths,
          kd: t.deaths > 0 ? round2(t.kills / t.deaths) : t.kills,
          primaryWeapons: topWeapons,
          preferredLethal: topLethal ? lookupWeapon(topLethal[0]).name : undefined,
          preferredTactical: topTact ? lookupWeapon(topTact[0]).name : undefined,
        };
      })
      .sort((a, b) => b.avgRating - a.avgRating || b.kd - a.kd);

    const mapBreakdown: ScoutingMapBreakdown[] = Array.from(mapAgg.values())
      .map((m) => ({
        mapId: m.mapId,
        mapName: m.mapName,
        mode: m.mode,
        matches: m.matches,
        focusWins: m.focusWins,
        focusLosses: m.focusLosses,
        winRatePct: m.matches > 0 ? round2((m.focusWins / m.matches) * 100) : 0,
        avgFocusScore: round2(m.sumFocusScore / Math.max(1, m.matches)),
        avgOppScore: round2(m.sumOppScore / Math.max(1, m.matches)),
      }))
      .sort((a, b) => b.matches - a.matches);

    const avgFirstSec =
      hpFirstArrivals.length > 0 ? round2(hpFirstArrivals.reduce((s, v) => s + v, 0) / hpFirstArrivals.length / 1000) : null;
    const avgThirdSec =
      hpThirdArrivals.length > 0 ? round2(hpThirdArrivals.reduce((s, v) => s + v, 0) / hpThirdArrivals.length / 1000) : null;
    const sndFbRate = sndRoundsTotal > 0 ? round2((sndOppFirstBloods / sndRoundsTotal) * 100) : null;

    const star = standoutPlayers[0];
    const bestOppMap = [...mapBreakdown].sort((a, b) => a.winRatePct - b.winRatePct)[0];
    const threeLineGamePlan: string[] = [
      star
        ? `Respect ${star.ign} (${star.avgRating.toFixed(2)} MR, ${star.kd.toFixed(2)} K/D${star.primaryWeapons[0] ? ` on ${star.primaryWeapons[0]}` : ""}) — track their lane early (${star.matches}/${n} matches, ${confidence}).`
        : `Track opponent entry timings across the opening 25s (${n}/${n} matches, ${confidence}).`,
      avgThirdSec !== null
        ? avgThirdSec <= 2.5
          ? `Opponent 3-man rotates quickly (+${avgThirdSec}s avg); stack early P1->P2 anchor lanes instead of over-challing old hill (${hpThirdArrivals.length}/${n} HP maps).`
          : `Opponent 3-man setup arrives at +${avgThirdSec}s avg; pre-rotate 12s before unlock to punish staggered breaks (${hpThirdArrivals.length}/${n} HP maps).`
        : sndFbRate !== null
          ? `Opponent secures First Blood in ${sndFbRate}% of S&D rounds (${sndOppFirstBloods}/${sndRoundsTotal} rounds); trade mid/site peeks in pairs (${confidence}).`
          : `Hold crossfires on primary choke lanes during the opening 25s break (${n}/${n} matches).`,
      bestOppMap
        ? `Prioritize ${bestOppMap.mapName} (${bestOppMap.mode.toUpperCase()}): focus team is ${bestOppMap.focusWins}-${bestOppMap.focusLosses} (${bestOppMap.winRatePct}% WR across ${bestOppMap.matches} map${bestOppMap.matches > 1 ? "s" : ""}).`
        : `Review map pool vetoes once >= 2 matches are logged against this squad.`,
    ];

    opponents.push({
      opponentKey: grp.opponentKey,
      displayName: grp.displayName,
      matchesAnalyzed: n,
      focusWins,
      focusLosses,
      focusWinRatePct: n > 0 ? round2((focusWins / n) * 100) : 0,
      confidence,
      threeLineGamePlan,
      mapBreakdown,
      opening25sRoutes: opening25sRoutes.slice(0, 25),
      standoutPlayers,
      setupTendencies: {
        avgHpFirstArrivalSec: avgFirstSec,
        avgHpThirdArrivalSec: avgThirdSec,
        sndFirstBloodRatePct: sndFbRate,
        sndOpeningElimRounds: sndOppFirstBloods,
      },
    });
  }

  opponents.sort((a, b) => b.matchesAnalyzed - a.matchesAnalyzed);
  return { totalMatches: filtered.length, opponents };
}
