import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  analyzeHardpointSpawns,
  analyzePlayerProfile,
  analyzeSessionDebrief,
  buildHeatmap,
  formatDebriefMarkdown,
  type ObjectiveMetricKey,
  type ReplayInputEntry,
} from "@codm/analytics";
import type { GameMode, MatchReplayV1, ReplayEvent, TeamId } from "@codm/replay-parser";
import { decodeCrepV1 } from "@codm/replay-parser/crep";
import zlib from "node:zlib";
import type { CachedReplayAnalyticsV1 } from "../types.js";
import {
  aggregateCachedUtilityMeta,
  applyAliasesToList,
  applyAliasesToSummary,
  buildDebriefGroups,
  buildOverviewFromSnapshots,
  computeRoomCounts,
  computeScoutingFromSnapshots,
  fetchAllRows,
  filterCloudMatchRows,
  inferOpponentLabel,
  loadTeamAliasMap,
  normalizeCloudSummary,
  parseTimestampFilter,
  resolveCloudFocusContext,
  resolveSummaryFocusTeam,
  summaryToShellReplay,
  toPrecomputed,
  type CloudMatchRow,
  type CloudScrimRow,
} from "../services/cloud-analytics.js";
import {
  getAdminSupabaseClient,
  isCloudSupabaseEnabled,
  verifySupabaseRequestUser,
  type AuthenticatedUser,
} from "../services/supabase.js";

const uuidSchema = z.string().uuid();

interface TeamCtx {
  user: AuthenticatedUser;
  teamId: string;
  role: "captain" | "coach" | "player" | "admin";
}

async function resolveTeamCtx(
  authHeader: unknown,
  teamIdHeader: unknown,
): Promise<TeamCtx | { status: number; error: string }> {
  if (!isCloudSupabaseEnabled()) {
    return { status: 503, error: "Supabase cloud backend is not configured" };
  }
  const user = await verifySupabaseRequestUser(authHeader);
  if (!user) return { status: 401, error: "Authentication required" };

  const admin = getAdminSupabaseClient();
  let teamId = uuidSchema.safeParse(teamIdHeader).success ? String(teamIdHeader) : "";

  if (!teamId) {
    const { data: firstMembership } = await admin
      .from("team_members")
      .select("team_id")
      .eq("user_id", user.userId)
      .limit(1)
      .maybeSingle();
    if (firstMembership?.team_id) {
      teamId = String(firstMembership.team_id);
    } else if (user.isPlatformAdmin) {
      const { data: firstTeam } = await admin.from("teams").select("id").limit(1).maybeSingle();
      if (firstTeam?.id) teamId = String(firstTeam.id);
    }
  }
  if (!teamId) return { status: 400, error: "No active team workspace selected" };

  const { data: membership } = await admin
    .from("team_members")
    .select("role")
    .eq("team_id", teamId)
    .eq("user_id", user.userId)
    .maybeSingle();

  if (!membership && !user.isPlatformAdmin) {
    return { status: 403, error: "Forbidden: not a member of this team" };
  }
  const role = (membership?.role as "captain" | "coach" | "player" | undefined) ?? "admin";
  return { user, teamId, role };
}

const objectiveMetricEnum = [
  "untraded_isolated_pct",
  "utility_pressure_pct",
  "no_gun_deaths",
  "hp_3rd_arrival_sec",
  "snd_first_blood_win_pct",
  "match_rating",
  "kd",
  "late_rotations_pct",
  "died_rotating_pct",
  "caught_sprinting_pct",
  "nade_void_pct",
  "trades_per_map",
  "duel_close_pct",
  "duel_mid_pct",
  "skill_wasted",
] as const;

const MATCH_META_COLS =
  "id, scrim_id, room_type, mode, map_id, map_name, score_team0, score_team1, focus_team, team_tag, recorded_at, created_at, crep_version, crep_storage_path, pov_count, notes, duration_ms, quality_flags, flag_override, is_flagged_effective, summary_json";

const OVERVIEW_SNAP_COLS = [
  MATCH_META_COLS,
  "gfPlayers:analytics_json->gunfights->players",
  "rtPlayers:analytics_json->rating->players",
  "mcHasAxis:analytics_json->mapControl->hasAxis",
  "mcShare:analytics_json->mapControl->teamSharePct",
  "hpRotations:analytics_json->hardpoint->rotations",
  "hpPresence:analytics_json->hardpoint->playerZonePresence",
  "ctrlRounds:analytics_json->control->rounds",
  "objTicks:analytics_json->objectiveTicksByPlayer",
].join(", ");

const UTILITY_SNAP_COLS = [
  MATCH_META_COLS,
  "utilTotal:analytics_json->utility->totalProjectiles",
  "utilPlayers:analytics_json->utility->players",
  "utilLoadout:analytics_json->utility->loadoutMeta",
].join(", ");

const SCOUTING_SNAP_COLS = [
  MATCH_META_COLS,
  "gfPlayers:analytics_json->gunfights->players",
  "rtPlayers:analytics_json->rating->players",
  "utilPresets:analytics_json->utility->loadoutMeta->playerPresets",
  "hpFirst:analytics_json->hardpoint->avgFirstArrivalMs",
  "hpThird:analytics_json->hardpoint->avgThirdArrivalMs",
  "sndRounds:analytics_json->snd->rounds",
  "sndFb:analytics_json->snd->firstBloodByTeam",
  "openingRoutes:analytics_json->openingRoutes",
].join(", ");

const MY_STATS_SNAP_COLS = [
  MATCH_META_COLS,
  "gfPlayers:analytics_json->gunfights->players",
  "gfTeams:analytics_json->gunfights->teams",
  "rtFull:analytics_json->rating",
  "utilFull:analytics_json->utility",
  "hpFull:analytics_json->hardpoint",
  "sndFull:analytics_json->snd",
  "ctrlFull:analytics_json->control",
  "mcHasAxis:analytics_json->mapControl->hasAxis",
  "mcShare:analytics_json->mapControl->teamSharePct",
].join(", ");

function hydrateOverviewRow(r: Record<string, unknown>): CloudMatchRow {
  return {
    ...(r as unknown as CloudMatchRow),
    analytics_json: {
      gunfights: { players: (r.gfPlayers as unknown[]) ?? [], teams: [{}, {}] },
      rating: { players: (r.rtPlayers as unknown[]) ?? [] },
      mapControl: {
        hasAxis: Boolean(r.mcHasAxis),
        teamSharePct: (r.mcShare as [number, number]) ?? [50, 50],
      },
      hardpoint:
        r.hpRotations || r.hpPresence
          ? {
              rotations: (r.hpRotations as unknown[]) ?? [],
              playerZonePresence: (r.hpPresence as unknown[]) ?? [],
            }
          : null,
      control: r.ctrlRounds ? { rounds: (r.ctrlRounds as unknown[]) ?? [] } : null,
      objectiveTicksByPlayer: (r.objTicks as Record<string, number>) ?? undefined,
    } as unknown as CachedReplayAnalyticsV1,
  };
}

function hydrateUtilityRow(r: Record<string, unknown>): CloudMatchRow {
  return {
    ...(r as unknown as CloudMatchRow),
    analytics_json:
      r.utilPlayers !== null && r.utilPlayers !== undefined
        ? ({
            utility: {
              totalProjectiles: Number(r.utilTotal ?? 0),
              players: (r.utilPlayers as unknown[]) ?? [],
              loadoutMeta: (r.utilLoadout as Record<string, unknown>) ?? {
                primaryWeapons: [],
                lethals: [],
                tacticals: [],
                perks: [],
                playerPresets: [],
              },
            },
          } as unknown as CachedReplayAnalyticsV1)
        : null,
  };
}

function hydrateScoutingRow(r: Record<string, unknown>): CloudMatchRow {
  return {
    ...(r as unknown as CloudMatchRow),
    analytics_json: {
      gunfights: { players: (r.gfPlayers as unknown[]) ?? [], teams: [{}, {}] },
      rating: { players: (r.rtPlayers as unknown[]) ?? [] },
      utility: {
        loadoutMeta: { playerPresets: (r.utilPresets as unknown[]) ?? [] },
      },
      hardpoint:
        r.hpFirst || r.hpThird
          ? {
              avgFirstArrivalMs: (r.hpFirst as [number | null, number | null]) ?? [null, null],
              avgThirdArrivalMs: (r.hpThird as [number | null, number | null]) ?? [null, null],
            }
          : null,
      snd:
        r.sndRounds || r.sndFb
          ? {
              rounds: (r.sndRounds as unknown[]) ?? [],
              firstBloodByTeam: (r.sndFb as [number, number]) ?? [0, 0],
            }
          : null,
      openingRoutes: (r.openingRoutes as unknown[]) ?? [],
    } as unknown as CachedReplayAnalyticsV1,
  };
}

function hydrateMyStatsRow(r: Record<string, unknown>): CloudMatchRow {
  return {
    ...(r as unknown as CloudMatchRow),
    analytics_json: {
      gunfights: {
        players: (r.gfPlayers as unknown[]) ?? [],
        teams: (r.gfTeams as unknown[]) ?? [{}, {}],
        gunfightLogs: [],
        matrix5v5: [],
      },
      rating: (r.rtFull as Record<string, unknown>) ?? { players: [] },
      utility: (r.utilFull as Record<string, unknown>) ?? null,
      hardpoint: (r.hpFull as Record<string, unknown>) ?? null,
      snd: (r.sndFull as Record<string, unknown>) ?? null,
      control: (r.ctrlFull as Record<string, unknown>) ?? null,
      mapControl: {
        hasAxis: Boolean(r.mcHasAxis),
        teamSharePct: (r.mcShare as [number, number]) ?? [50, 50],
      },
    } as unknown as CachedReplayAnalyticsV1,
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

async function fetchAnalyticsByIds(
  teamId: string,
  ids: string[],
): Promise<Map<string, CachedReplayAnalyticsV1 | null>> {
  const admin = getAdminSupabaseClient();
  const out = new Map<string, CachedReplayAnalyticsV1 | null>();
  if (ids.length === 0) return out;
  const chunks = chunkArray(ids, 20);
  const results = await Promise.all(
    chunks.map((c) =>
      admin.from("matches").select("id, analytics_json").eq("team_id", teamId).in("id", c),
    ),
  );
  for (const res of results) {
    if (res.error) throw new Error(res.error.message);
    for (const r of res.data ?? []) {
      out.set(String(r.id), (r.analytics_json as CachedReplayAnalyticsV1 | null) ?? null);
    }
  }
  return out;
}

async function fetchScrimMap(teamId: string): Promise<Map<string, CloudScrimRow>> {
  const admin = getAdminSupabaseClient();
  const { data } = await admin
    .from("scrims")
    .select("id, name, opponent, team_tag, played_at, notes, created_at")
    .eq("team_id", teamId);
  return new Map(((data ?? []) as CloudScrimRow[]).map((s) => [s.id, s]));
}

export const cloudCompatAnalyticsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/api/analytics/overview", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z
      .object({
        mapId: z.coerce.number().int().optional(),
        mode: z.enum(["hardpoint", "snd", "control", "training", "unknown"]).optional(),
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional(),
        opponent: z.string().trim().min(1).optional(),
        scrimId: z.string().trim().min(1).optional(),
        teamTag: z.string().trim().min(1).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        includeTraining: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => v === "true" || v === "1"),
        includeBots: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
      })
      .parse(request.query);

    const includeTraining = Boolean(q.includeTraining || q.mode === "training");
    const includeBots = q.includeBots ?? includeTraining;
    const admin = getAdminSupabaseClient();

    let matchQuery = admin
      .from("matches")
      .select(OVERVIEW_SNAP_COLS)
      .eq("team_id", ctx.teamId)
      .order("recorded_at", { ascending: false });
    if (q.mode) matchQuery = matchQuery.eq("mode", q.mode);
    if (q.mapId !== undefined) matchQuery = matchQuery.eq("map_id", q.mapId);
    if (q.roomType && q.roomType !== "all") matchQuery = matchQuery.eq("room_type", q.roomType);
    if (q.scrimId) matchQuery = matchQuery.eq("scrim_id", q.scrimId);
    if (!includeTraining && !q.mode && q.roomType !== "training") {
      matchQuery = matchQuery.neq("mode", "training");
    }

    const [matchRes, roomRes, scrimMap, focusCtx, aliasMap] = await Promise.all([
      matchQuery,
      admin.from("matches").select("room_type, mode").eq("team_id", ctx.teamId).eq("is_flagged_effective", false),
      fetchScrimMap(ctx.teamId),
      resolveCloudFocusContext(admin, ctx.teamId, ctx.user.userId, { teamTag: q.teamTag }),
      loadTeamAliasMap(admin, ctx.teamId),
    ]);
    if (matchRes.error) return reply.code(500).send({ error: matchRes.error.message });

    const allRows = ((matchRes.data ?? []) as unknown as Record<string, unknown>[]).map(hydrateOverviewRow);
    const roomCounts = computeRoomCounts((roomRes.data ?? []) as unknown as CloudMatchRow[]);
    const filtered = filterCloudMatchRows(
      allRows,
      {
        mapId: q.mapId,
        mode: q.mode,
        roomType: q.roomType,
        scrimId: q.scrimId,
        teamTag: q.teamTag,
        opponent: q.opponent,
        fromMs: parseTimestampFilter(q.from),
        toMs: parseTimestampFilter(q.to),
        includeTraining,
        requireHuman: !includeBots,
      },
      { scrimMap, rosters: focusCtx.rosters },
    );

    const overview = buildOverviewFromSnapshots(filtered, roomCounts, {
      includeTraining,
      includeBots,
      roomType: q.roomType ?? "all",
      focusPlayerIds: focusCtx.focusPlayerIds,
      focusClanTag: focusCtx.focusClanTag,
    });
    return {
      ...overview,
      players: applyAliasesToList(overview.players, aliasMap),
    };
  });

  fastify.get("/api/analytics/utility", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z
      .object({
        mapId: z.coerce.number().int().optional(),
        mode: z.enum(["hardpoint", "snd", "control", "training", "unknown"]).optional(),
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional(),
        scrimId: z.string().trim().min(1).optional(),
        teamTag: z.string().trim().min(1).optional(),
        opponent: z.string().trim().min(1).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        includeBots: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
      })
      .parse(request.query);

    const admin = getAdminSupabaseClient();
    let uQuery = admin
      .from("matches")
      .select(UTILITY_SNAP_COLS)
      .eq("team_id", ctx.teamId)
      .neq("mode", "training")
      .order("recorded_at", { ascending: false });
    if (q.mode) uQuery = uQuery.eq("mode", q.mode);
    if (q.mapId !== undefined) uQuery = uQuery.eq("map_id", q.mapId);
    if (q.roomType && q.roomType !== "all") uQuery = uQuery.eq("room_type", q.roomType);
    if (q.scrimId) uQuery = uQuery.eq("scrim_id", q.scrimId);

    const [matchRes, scrimMap, focusCtx, aliasMap] = await Promise.all([
      uQuery,
      fetchScrimMap(ctx.teamId),
      resolveCloudFocusContext(admin, ctx.teamId, ctx.user.userId, { teamTag: q.teamTag }),
      loadTeamAliasMap(admin, ctx.teamId),
    ]);
    if (matchRes.error) return reply.code(500).send({ error: matchRes.error.message });

    const filtered = filterCloudMatchRows(
      ((matchRes.data ?? []) as unknown as Record<string, unknown>[]).map(hydrateUtilityRow),
      {
        mapId: q.mapId,
        mode: q.mode,
        roomType: q.roomType,
        scrimId: q.scrimId,
        teamTag: q.teamTag,
        opponent: q.opponent,
        fromMs: parseTimestampFilter(q.from),
        toMs: parseTimestampFilter(q.to),
        includeTraining: false,
      },
      { scrimMap, rosters: focusCtx.rosters },
    );

    const items = filtered
      .filter((r) => r.analytics_json?.utility)
      .map((r) => ({
        mode: r.mode as GameMode,
        utility: r.analytics_json!.utility,
      }));

    const utilMeta = aggregateCachedUtilityMeta(items);
    return {
      ...utilMeta,
      topThrowers: applyAliasesToList(utilMeta.topThrowers, aliasMap),
      loadoutMeta: {
        ...utilMeta.loadoutMeta,
        playerPresets: applyAliasesToList(utilMeta.loadoutMeta.playerPresets, aliasMap),
      },
    };
  });

  fastify.get("/api/analytics/my-stats", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z
      .object({
        playerId: z.string().trim().min(1).optional(),
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional().default("custom"),
        mapId: z.coerce.number().int().optional(),
        mode: z.enum(["hardpoint", "snd", "control", "training", "unknown"]).optional(),
        teamTag: z.string().trim().min(1).optional(),
        rosterId: z.string().trim().min(1).optional(),
        lastN: z.coerce.number().int().min(1).max(500).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        progressionMetric: z.enum(objectiveMetricEnum).optional(),
        includeBots: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
      })
      .parse(request.query);

    const admin = getAdminSupabaseClient();
    let msQuery = admin
      .from("matches")
      .select(MY_STATS_SNAP_COLS)
      .eq("team_id", ctx.teamId)
      .neq("mode", "training")
      .order("recorded_at", { ascending: false });
    if (q.roomType && q.roomType !== "all") msQuery = msQuery.eq("room_type", q.roomType);

    const [matchRes, scrimMap, focusCtx, objRes, mentalRes, aliasMap] = await Promise.all([
      msQuery,
      fetchScrimMap(ctx.teamId),
      resolveCloudFocusContext(admin, ctx.teamId, ctx.user.userId, {
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: q.playerId,
      }),
      admin
        .from("objectives")
        .select("id, title, metric_key, target_value, comparator, active, created_at")
        .eq("team_id", ctx.teamId)
        .eq("user_id", ctx.user.userId),
      admin
        .from("mental_logs")
        .select("logged_date, energy, sleep, stress, mood")
        .eq("team_id", ctx.teamId)
        .eq("user_id", ctx.user.userId),
      loadTeamAliasMap(admin, ctx.teamId),
    ]);
    if (matchRes.error) return reply.code(500).send({ error: matchRes.error.message });

    const resolvedPlayerId = q.playerId ?? focusCtx.perspectivePlayerId ?? undefined;
    const filtered = filterCloudMatchRows(
      ((matchRes.data ?? []) as unknown as Record<string, unknown>[]).map(hydrateMyStatsRow),
      {
        roomType: q.roomType,
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: resolvedPlayerId,
        includeTraining: false,
        requireHuman: true,
      },
      { scrimMap, rosters: focusCtx.rosters },
    );

    const entries: ReplayInputEntry[] = filtered.map((row) => {
      const s = applyAliasesToSummary(normalizeCloudSummary(row), aliasMap);
      const scrim = s.scrimId ? scrimMap.get(s.scrimId) : undefined;
      const ft = resolveSummaryFocusTeam(s, focusCtx.focusPlayerIds, focusCtx.focusClanTag);
      return {
        replayId: row.id,
        recordedAt: s.recordedAt > 0 ? s.recordedAt : s.createdAt,
        opponent: scrim?.opponent ?? inferOpponentLabel(s.players, ft),
        roomType: s.roomType ?? "custom",
        replay: summaryToShellReplay(s, ft),
        precomputed: toPrecomputed(row.analytics_json),
      };
    });

    const mentalLogs = (mentalRes.data ?? []).map((l) => ({
      loggedDate: String(l.logged_date),
      energy: Number(l.energy),
      sleep: Number(l.sleep),
      stress: Number(l.stress),
      mood: Number(l.mood),
    }));
    const objectives = (objRes.data ?? []).map((o) => ({
      id: String(o.id),
      title: String(o.title),
      metricKey: String(o.metric_key) as ObjectiveMetricKey,
      targetValue: Number(o.target_value),
      comparator: (o.comparator === "lte" ? "lte" : "gte") as "lte" | "gte",
      active: Boolean(o.active),
      createdAt: Date.parse(String(o.created_at)) || Date.now(),
    }));

    const profile = analyzePlayerProfile(entries, {
      playerId: resolvedPlayerId,
      mapId: q.mapId,
      mode: q.mode,
      lastN: q.lastN,
      fromMs: parseTimestampFilter(q.from),
      toMs: parseTimestampFilter(q.to),
      includeBots: q.includeBots,
      objectives,
      mentalLogs,
      progressionMetric: q.progressionMetric,
    });

    return { roomType: q.roomType, profile };
  });

  fastify.post("/api/analytics/heatmap", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        replayIds: z.array(z.string().min(1)).optional(),
        kind: z.enum(["deaths", "kills", "positions"]),
        playerIds: z.array(z.string().min(1)).optional(),
        team: z.union([z.literal(0), z.literal(1)]).optional(),
        roundLabels: z.array(z.string()).optional(),
        excludeTraining: z.boolean().optional(),
        excludeBots: z.boolean().optional(),
        epsM: z.number().positive().max(100).optional(),
        cellSizeM: z.number().positive().max(100).optional(),
        minPoints: z.number().int().min(1).max(100).optional(),
      })
      .parse(request.body ?? {});

    const admin = getAdminSupabaseClient();
    let mQuery = admin.from("matches").select(MATCH_META_COLS).eq("team_id", ctx.teamId);
    if (body.replayIds && body.replayIds.length > 0) {
      mQuery = mQuery.in("id", body.replayIds);
    } else {
      mQuery = mQuery.eq("is_flagged_effective", false);
    }
    const { data: matchData, error: mErr } = await mQuery;
    if (mErr) return reply.code(500).send({ error: mErr.message });
    let rows = (matchData ?? []) as CloudMatchRow[];
    if (body.excludeTraining !== false && rows.some((r) => r.mode !== "training")) {
      rows = rows.filter((r) => r.mode !== "training");
    }
    if (rows.length === 0) {
      return { kind: body.kind, totalPoints: 0, clusteredPoints: 0, noisePoints: 0, clusters: [] };
    }

    // Fast path for exact position heatmaps when 1–3 matches are selected: decode .crep directly
    if (body.kind === "positions" && rows.length <= 3) {
      const replays: MatchReplayV1[] = [];
      for (const r of rows) {
        if (!r.crep_storage_path) continue;
        const { data: blob } = await admin.storage.from("replays-crep").download(r.crep_storage_path);
        if (!blob) continue;
        const buf = new Uint8Array(await blob.arrayBuffer());
        replays.push(decodeCrepV1(buf, (c) => new Uint8Array(zlib.gunzipSync(c))));
      }
      if (replays.length > 0) {
        return buildHeatmap(replays, {
          kind: body.kind,
          playerIds: body.playerIds,
          team: body.team,
          roundLabels: body.roundLabels,
          excludeTraining: body.excludeTraining ?? true,
          excludeBots: body.excludeBots,
          epsM: body.epsM ?? body.cellSizeM,
          minPoints: body.minPoints,
        });
      }
    }

    const ids = rows.map((r) => r.id);
    const eventTypes = body.kind === "positions" ? ["spawn", "kill", "utility_use"] : ["kill"];
    const idChunks = chunkArray(ids, 20);
    const [evChunks, roundChunks] = await Promise.all([
      Promise.all(
        idChunks.map((c) =>
          fetchAllRows<{
            match_id: string;
            t_ms: number;
            event_type: string;
            actor_uid: string | null;
            target_uid: string | null;
            team_slot: number | null;
            x: number | null;
            z: number | null;
          }>((from, to) =>
            admin
              .from("match_events")
              .select("match_id, t_ms, event_type, actor_uid, target_uid, team_slot, x, z")
              .eq("team_id", ctx.teamId)
              .in("match_id", c)
              .in("event_type", eventTypes)
              .not("x", "is", null)
              .not("z", "is", null)
              .range(from, to),
          ),
        ),
      ),
      body.roundLabels && body.roundLabels.length > 0
        ? Promise.all(
            idChunks.map((c) =>
              fetchAllRows<{ match_id: string; label: string; start_ms: number; end_ms: number }>((from, to) =>
                admin
                  .from("match_rounds")
                  .select("match_id, label, start_ms, end_ms")
                  .eq("team_id", ctx.teamId)
                  .in("match_id", c)
                  .range(from, to),
              ),
            ),
          )
        : Promise.resolve([]),
    ]);

    const evByMatch = new Map<string, ReplayEvent[]>();
    const posTicksByMatch = new Map<
      string,
      Array<{ tMs: number; entities: Array<{ playerId: string; x: number; y: number; z: number; yawDeg: number; hp: number; alive: boolean }> }>
    >();

    for (const chunk of evChunks) {
      for (const e of chunk) {
        if (e.x === null || e.z === null) continue;
        if (body.kind === "positions") {
          const pid = e.actor_uid ?? e.target_uid ?? "";
          if (!pid) continue;
          const list = posTicksByMatch.get(e.match_id) ?? [];
          list.push({
            tMs: Number(e.t_ms),
            entities: [{ playerId: pid, x: Number(e.x), y: 0, z: Number(e.z), yawDeg: 0, hp: 100, alive: true }],
          });
          posTicksByMatch.set(e.match_id, list);
        } else {
          const list = evByMatch.get(e.match_id) ?? [];
          list.push({
            tMs: Number(e.t_ms),
            type: "kill",
            actorId: e.actor_uid ?? undefined,
            targetId: e.target_uid ?? undefined,
            team: e.team_slot === 0 || e.team_slot === 1 ? e.team_slot : undefined,
            x: Number(e.x),
            z: Number(e.z),
          });
          evByMatch.set(e.match_id, list);
        }
      }
    }

    const roundsByMatch = new Map<
      string,
      Array<{ label: string; startMs: number; endMs: number }>
    >();
    for (const chunk of roundChunks) {
      for (const rd of chunk) {
        const list = roundsByMatch.get(rd.match_id) ?? [];
        list.push({ label: rd.label, startMs: Number(rd.start_ms), endMs: Number(rd.end_ms) });
        roundsByMatch.set(rd.match_id, list);
      }
    }

    const replays: MatchReplayV1[] = rows.map((row) => {
      const s = normalizeCloudSummary(row);
      const ft: TeamId = s.focusTeam === 1 ? 1 : 0;
      const shell = summaryToShellReplay(s, ft);
      shell.events = evByMatch.get(row.id) ?? [];
      shell.ticks = posTicksByMatch.get(row.id) ?? [];
      shell.rounds = (roundsByMatch.get(row.id) ?? []).map((rd, idx) => ({
        index: idx,
        label: rd.label,
        startMs: rd.startMs,
        endMs: rd.endMs,
      }));
      return shell;
    });

    return buildHeatmap(replays, {
      kind: body.kind,
      playerIds: body.playerIds,
      team: body.team,
      roundLabels: body.roundLabels,
      excludeTraining: body.excludeTraining ?? true,
      excludeBots: body.excludeBots,
      epsM: body.epsM ?? body.cellSizeM,
      minPoints: body.minPoints,
    });
  });

  fastify.post("/api/analytics/spawns", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        replayIds: z.array(z.string().min(1)).optional(),
        mapId: z.coerce.number().int().optional(),
        hillIndex: z.coerce.number().int().min(1).max(6).optional(),
        timing: z.enum(["all", "first_15s", "mid", "last_15s"]).optional().default("all"),
        team: z.union([z.literal(0), z.literal(1), z.literal("all")]).optional().default("all"),
        teamTag: z.string().trim().min(1).optional(),
        opponent: z.string().trim().min(1).optional(),
        scrimId: z.string().trim().min(1).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional(),
        includeBots: z.boolean().optional(),
      })
      .parse(request.body ?? {});

    const admin = getAdminSupabaseClient();
    let mQuery = admin.from("matches").select(MATCH_META_COLS).eq("team_id", ctx.teamId).eq("mode", "hardpoint");
    if (body.replayIds && body.replayIds.length > 0) mQuery = mQuery.in("id", body.replayIds);
    if (body.mapId !== undefined) mQuery = mQuery.eq("map_id", body.mapId);

    const [matchRes, scrimMap, focusCtx] = await Promise.all([
      mQuery,
      fetchScrimMap(ctx.teamId),
      resolveCloudFocusContext(admin, ctx.teamId, ctx.user.userId, { teamTag: body.teamTag }),
    ]);
    if (matchRes.error) return reply.code(500).send({ error: matchRes.error.message });

    const rows = filterCloudMatchRows(
      (matchRes.data ?? []) as CloudMatchRow[],
      {
        mode: "hardpoint",
        mapId: body.mapId,
        teamTag: body.teamTag,
        opponent: body.opponent,
        scrimId: body.scrimId,
        fromMs: parseTimestampFilter(body.from),
        toMs: parseTimestampFilter(body.to),
        roomType: body.roomType,
      },
      { scrimMap, rosters: focusCtx.rosters },
    );

    if (rows.length === 0) {
      return {
        mapId: body.mapId ?? null,
        hillIndex: body.hillIndex ?? null,
        timing: body.timing,
        replayCount: 0,
        totalSpawns: 0,
        availableHills: [],
        clusters: [],
      };
    }

    const idChunks = chunkArray(rows.map((r) => r.id), 20);
    const [spawnChunks, roundChunks] = await Promise.all([
      Promise.all(
        idChunks.map((c) =>
          fetchAllRows<{
            match_id: string;
            t_ms: number;
            actor_uid: string | null;
            team_slot: number | null;
            x: number | null;
            z: number | null;
          }>((from, to) =>
            admin
              .from("match_events")
              .select("match_id, t_ms, actor_uid, team_slot, x, z")
              .eq("team_id", ctx.teamId)
              .in("match_id", c)
              .eq("event_type", "spawn")
              .not("x", "is", null)
              .not("z", "is", null)
              .range(from, to),
          ),
        ),
      ),
      Promise.all(
        idChunks.map((c) =>
          fetchAllRows<{
            match_id: string;
            round_index: number;
            label: string;
            start_ms: number;
            unlock_ms: number | null;
            end_ms: number;
            hill_index: number | null;
            hill_x: number | null;
            hill_z: number | null;
          }>((from, to) =>
            admin
              .from("match_rounds")
              .select("match_id, round_index, label, start_ms, unlock_ms, end_ms, hill_index, hill_x, hill_z")
              .eq("team_id", ctx.teamId)
              .in("match_id", c)
              .order("round_index", { ascending: true })
              .range(from, to),
          ),
        ),
      ),
    ]);

    const spawnsByMatch = new Map<string, ReplayEvent[]>();
    for (const chunk of spawnChunks) {
      for (const e of chunk) {
        if (e.x === null || e.z === null) continue;
        const list = spawnsByMatch.get(e.match_id) ?? [];
        list.push({
          tMs: Number(e.t_ms),
          type: "spawn",
          actorId: e.actor_uid ?? undefined,
          team: e.team_slot === 0 || e.team_slot === 1 ? e.team_slot : undefined,
          x: Number(e.x),
          z: Number(e.z),
        });
        spawnsByMatch.set(e.match_id, list);
      }
    }

    const roundsByMatch = new Map<string, MatchReplayV1["rounds"]>();
    for (const chunk of roundChunks) {
      for (const rd of chunk) {
        const list = roundsByMatch.get(rd.match_id) ?? [];
        list.push({
          index: Number(rd.round_index),
          label: rd.label,
          startMs: Number(rd.start_ms),
          unlockMs: rd.unlock_ms !== null ? Number(rd.unlock_ms) : undefined,
          endMs: Number(rd.end_ms),
          hillIndex: rd.hill_index !== null ? Number(rd.hill_index) : undefined,
          hillCentroid:
            rd.hill_x !== null && rd.hill_z !== null
              ? { x: Number(rd.hill_x), z: Number(rd.hill_z) }
              : undefined,
        });
        roundsByMatch.set(rd.match_id, list);
      }
    }

    const replays: MatchReplayV1[] = rows.map((row) => {
      const s = normalizeCloudSummary(row);
      const ft: TeamId = s.focusTeam === 1 ? 1 : 0;
      const shell = summaryToShellReplay(s, ft);
      shell.events = spawnsByMatch.get(row.id) ?? [];
      shell.rounds = roundsByMatch.get(row.id) ?? [];
      return shell;
    });

    return analyzeHardpointSpawns(replays, {
      mapId: body.mapId,
      hillIndex: body.hillIndex,
      timing: body.timing,
      team: body.team,
      includeBots: body.includeBots,
    });
  });

  fastify.get("/api/analytics/scouting", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z
      .object({
        opponentKey: z.string().trim().min(1).optional(),
        opponent: z.string().trim().min(1).optional(),
        mapId: z.coerce.number().int().optional(),
        mode: z.enum(["hardpoint", "snd", "control", "training", "unknown"]).optional(),
        scrimId: z.string().trim().min(1).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        focusTeam: z.coerce.number().int().min(0).max(1).optional(),
        focusClanTag: z.string().trim().min(1).optional(),
        teamTag: z.string().trim().min(1).optional(),
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional(),
        includeBots: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
      })
      .parse(request.query);

    const admin = getAdminSupabaseClient();
    let scQuery = admin
      .from("matches")
      .select(SCOUTING_SNAP_COLS)
      .eq("team_id", ctx.teamId)
      .neq("mode", "training")
      .order("recorded_at", { ascending: false });
    if (q.mode) scQuery = scQuery.eq("mode", q.mode);
    if (q.mapId !== undefined) scQuery = scQuery.eq("map_id", q.mapId);
    if (q.roomType && q.roomType !== "all") scQuery = scQuery.eq("room_type", q.roomType);
    if (q.scrimId) scQuery = scQuery.eq("scrim_id", q.scrimId);

    const [matchRes, scrimMap, focusCtx, aliasMap] = await Promise.all([
      scQuery,
      fetchScrimMap(ctx.teamId),
      resolveCloudFocusContext(admin, ctx.teamId, ctx.user.userId, { teamTag: q.teamTag }),
      loadTeamAliasMap(admin, ctx.teamId),
    ]);
    if (matchRes.error) return reply.code(500).send({ error: matchRes.error.message });

    const filtered = filterCloudMatchRows(
      ((matchRes.data ?? []) as unknown as Record<string, unknown>[]).map(hydrateScoutingRow),
      {
        includeTraining: false,
        mapId: q.mapId,
        mode: q.mode,
        scrimId: q.scrimId,
        opponent: q.opponent,
        fromMs: parseTimestampFilter(q.from),
        toMs: parseTimestampFilter(q.to),
        teamTag: q.teamTag,
        roomType: q.roomType,
      },
      { scrimMap, rosters: focusCtx.rosters },
    );

    const weaponKillsByMatchPlayer = new Map<string, Map<number, number>>();
    if (filtered.length > 0) {
      const idChunks = chunkArray(filtered.map((r) => r.id), 20);
      const wChunks = await Promise.all(
        idChunks.map((c) =>
          fetchAllRows<{ match_id: string; player_uid: string; weapon_id: number; kills: number }>((from, to) =>
            admin
              .from("match_player_weapons")
              .select("match_id, player_uid, weapon_id, kills")
              .eq("team_id", ctx.teamId)
              .in("match_id", c)
              .gt("kills", 0)
              .range(from, to),
          ),
        ),
      );
      for (const chunk of wChunks) {
        for (const w of chunk) {
          const key = `${w.match_id}:${w.player_uid}`;
          let mp = weaponKillsByMatchPlayer.get(key);
          if (!mp) {
            mp = new Map();
            weaponKillsByMatchPlayer.set(key, mp);
          }
          mp.set(Number(w.weapon_id), (mp.get(Number(w.weapon_id)) ?? 0) + Number(w.kills));
        }
      }
    }

    const scouting = computeScoutingFromSnapshots(filtered, {
      opponentKey: q.opponentKey,
      mapId: q.mapId,
      focusTeam: q.focusTeam as TeamId | undefined,
      focusPlayerIds: focusCtx.focusPlayerIds.length > 0 ? focusCtx.focusPlayerIds : undefined,
      focusClanTag: q.focusClanTag ?? focusCtx.focusClanTag,
      includeBots: q.includeBots,
      weaponKillsByMatchPlayer,
    });
    return {
      ...scouting,
      opponents: scouting.opponents.map((opp) => ({
        ...opp,
        standoutPlayers: applyAliasesToList(opp.standoutPlayers, aliasMap),
        opening25sRoutes: applyAliasesToList(opp.opening25sRoutes, aliasMap),
      })),
    };
  });

  fastify.get("/api/analytics/debrief/sessions", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z
      .object({
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional().default("custom"),
        teamTag: z.string().trim().min(1).optional(),
        rosterId: z.string().trim().min(1).optional(),
        focusPlayerId: z.string().trim().min(1).optional(),
        includeTraining: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => v === "true" || v === "1"),
      })
      .parse(request.query);

    const admin = getAdminSupabaseClient();
    const [matchRes, scrimMap, focusCtx] = await Promise.all([
      admin
        .from("matches")
        .select(MATCH_META_COLS)
        .eq("team_id", ctx.teamId)
        .order("recorded_at", { ascending: false }),
      fetchScrimMap(ctx.teamId),
      resolveCloudFocusContext(admin, ctx.teamId, ctx.user.userId, {
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: q.focusPlayerId,
      }),
    ]);
    if (matchRes.error) return reply.code(500).send({ error: matchRes.error.message });

    const filtered = filterCloudMatchRows(
      (matchRes.data ?? []) as CloudMatchRow[],
      {
        roomType: q.roomType,
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: q.focusPlayerId,
        includeTraining: Boolean(q.includeTraining),
        requireHuman: true,
      },
      { scrimMap, rosters: focusCtx.rosters },
    );

    const groups = buildDebriefGroups(filtered, scrimMap, focusCtx.focusPlayerIds, focusCtx.focusClanTag);
    return {
      sessions: groups.map((g) => {
        let wins = 0;
        let losses = 0;
        let draws = 0;
        const modes = new Set<GameMode>();
        const replayIds: string[] = [];
        for (const item of g.items) {
          replayIds.push(item.replayId);
          modes.add(item.mode);
          const opp: TeamId = item.focusTeam === 0 ? 1 : 0;
          if (item.finalScore[item.focusTeam] > item.finalScore[opp]) wins += 1;
          else if (item.finalScore[item.focusTeam] < item.finalScore[opp]) losses += 1;
          else draws += 1;
        }
        return {
          sessionKey: g.sessionKey,
          label: g.label,
          date: g.date,
          scrimId: g.scrimId,
          roomType: g.roomType,
          opponent: g.opponent,
          mapCount: g.items.length,
          wins,
          losses,
          draws,
          modes: Array.from(modes),
          replayIds,
          latestAt: g.latestAt,
        };
      }),
    };
  });

  fastify.get("/api/analytics/debrief/session", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z
      .object({
        sessionKey: z.string().trim().min(1).optional(),
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional().default("custom"),
        teamTag: z.string().trim().min(1).optional(),
        rosterId: z.string().trim().min(1).optional(),
        focusPlayerId: z.string().trim().min(1).optional(),
        focusTeam: z.coerce.number().int().min(0).max(1).optional(),
        focusSide: z.enum(["us", "opponent"]).optional().default("us"),
        includeBots: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
      })
      .parse(request.query);

    const admin = getAdminSupabaseClient();
    const [matchRes, scrimMap, focusCtx] = await Promise.all([
      admin
        .from("matches")
        .select(MATCH_META_COLS)
        .eq("team_id", ctx.teamId)
        .order("recorded_at", { ascending: false }),
      fetchScrimMap(ctx.teamId),
      resolveCloudFocusContext(admin, ctx.teamId, ctx.user.userId, {
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: q.focusPlayerId,
      }),
    ]);
    if (matchRes.error) return reply.code(500).send({ error: matchRes.error.message });

    const filtered = filterCloudMatchRows(
      (matchRes.data ?? []) as CloudMatchRow[],
      {
        roomType: q.roomType,
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: q.focusPlayerId,
        includeTraining: false,
        requireHuman: true,
      },
      { scrimMap, rosters: focusCtx.rosters },
    );

    const groups = buildDebriefGroups(filtered, scrimMap, focusCtx.focusPlayerIds, focusCtx.focusClanTag);
    const targetGroup = q.sessionKey
      ? groups.find((g) => g.sessionKey === q.sessionKey) ?? groups[0] ?? null
      : groups[0] ?? null;

    if (!targetGroup) {
      const emptyDebrief = analyzeSessionDebrief([], {
        focusPlayerId: q.focusPlayerId,
        focusTeam: q.focusTeam as TeamId | undefined,
        focusSide: q.focusSide,
        focusPlayerIds: focusCtx.focusPlayerIds,
        focusClanTag: focusCtx.focusClanTag,
        focusRosterName: focusCtx.focusRosterName,
        includeBots: q.includeBots,
      });
      return { sessionKey: q.sessionKey ?? null, session: null, debrief: emptyDebrief, reviews: [] };
    }

    const minSessionTs =
      targetGroup.items.length > 0
        ? Math.min(...targetGroup.items.map((e) => e.recordedAt))
        : Number.POSITIVE_INFINITY;

    const baselineCandidates = groups
      .filter((g) => g.sessionKey !== targetGroup.sessionKey)
      .flatMap((g) => g.items)
      .filter((item) => item.recordedAt <= minSessionTs)
      .sort((a, b) => b.recordedAt - a.recordedAt)
      .slice(0, 15);

    const neededIds = Array.from(
      new Set([...targetGroup.items.map((i) => i.replayId), ...baselineCandidates.map((i) => i.replayId)]),
    );

    // Fetch analytics_json ONLY for target + baseline matches (much faster than fetching all 44!)
    const [analyticsById, reviewsRes, aliasMap] = await Promise.all([
      fetchAnalyticsByIds(ctx.teamId, neededIds),
      admin.from("session_reviews").select("*").eq("team_id", ctx.teamId).eq("session_key", targetGroup.sessionKey),
      loadTeamAliasMap(admin, ctx.teamId),
    ]);

    const toEntry = (item: (typeof targetGroup.items)[number]): ReplayInputEntry => {
      const s = applyAliasesToSummary(normalizeCloudSummary(item.row), aliasMap);
      return {
        replayId: item.replayId,
        recordedAt: item.recordedAt,
        opponent: item.opponent,
        roomType: item.roomType,
        replay: summaryToShellReplay(s, item.focusTeam),
        precomputed: !q.includeBots ? toPrecomputed(analyticsById.get(item.replayId)) : undefined,
      };
    };

    const sessionEntries = targetGroup.items.map(toEntry);
    const baselineEntries = baselineCandidates.map(toEntry);

    const rawDebrief = analyzeSessionDebrief(sessionEntries, {
      focusPlayerId: q.focusPlayerId,
      focusTeam: q.focusTeam as TeamId | undefined,
      focusSide: q.focusSide,
      focusPlayerIds: focusCtx.focusPlayerIds,
      focusClanTag: focusCtx.focusClanTag,
      focusRosterName: focusCtx.focusRosterName,
      baselineEntries,
      includeBots: q.includeBots,
    });
    const debrief = {
      ...rawDebrief,
      playerCards: applyAliasesToList(rawDebrief.playerCards, aliasMap),
    };

    const reviews = (reviewsRes.data ?? []).map((r) => ({
      id: r.id,
      sessionKey: r.session_key,
      scrimId: r.scrim_id,
      reviewerName: r.reviewer_name,
      focusPlayerId: r.focus_player_id,
      stars: r.stars,
      comms: r.comms,
      teamwork: r.teamwork,
      mental: r.mental,
      aim: r.aim,
      notes: r.notes,
      createdAt: Date.parse(r.created_at) || Date.now(),
      updatedAt: Date.parse(r.updated_at) || Date.now(),
    }));

    return {
      sessionKey: targetGroup.sessionKey,
      session: {
        sessionKey: targetGroup.sessionKey,
        label: targetGroup.label,
        date: targetGroup.date,
        scrimId: targetGroup.scrimId,
        roomType: targetGroup.roomType,
        opponent: targetGroup.opponent,
        mapCount: targetGroup.items.length,
        latestAt: targetGroup.latestAt,
      },
      debrief,
      reviews,
    };
  });

  fastify.get<{ Params: { id: string } }>("/api/analytics/debrief/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z.object({ format: z.string().optional() }).parse(request.query);
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("matches")
      .select("id, analytics_json")
      .eq("id", request.params.id)
      .eq("team_id", ctx.teamId)
      .maybeSingle();
    if (!data?.analytics_json) return reply.code(404).send({ error: "Replay debrief not found" });
    const snap = data.analytics_json as CachedReplayAnalyticsV1;
    if (q.format === "markdown") {
      return reply.type("text/markdown; charset=utf-8").send(formatDebriefMarkdown(snap.debrief));
    }
    return { id: data.id, debrief: snap.debrief };
  });

  fastify.get<{ Params: { id: string } }>("/api/analytics/replay/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("matches")
      .select("id, mode, room_type, analytics_json")
      .eq("id", request.params.id)
      .eq("team_id", ctx.teamId)
      .maybeSingle();
    if (!data?.analytics_json) return reply.code(404).send({ error: "Replay analytics not found" });
    const snap = data.analytics_json as CachedReplayAnalyticsV1;
    return {
      id: data.id,
      mode: data.mode,
      roomType: data.room_type,
      gunfights: snap.gunfights,
      coaching: snap.coaching,
      mapControl: snap.mapControl,
      spawnRelay: snap.spawnRelay,
      rating: snap.rating,
      utility: snap.utility,
      modeAnalytics: snap.hardpoint ?? snap.snd ?? snap.control ?? null,
    };
  });

  fastify.get<{ Params: { id: string } }>("/api/analytics/utility/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("matches")
      .select("id, analytics_json")
      .eq("id", request.params.id)
      .eq("team_id", ctx.teamId)
      .maybeSingle();
    if (!data?.analytics_json) return reply.code(404).send({ error: "Utility analytics not found" });
    return { id: data.id, utility: (data.analytics_json as CachedReplayAnalyticsV1).utility };
  });

  // Cloud headless Chromium PDF/PNG is unavailable on Vercel -> signal browser print-to-PDF fallback
  for (const ep of [
    "/api/analytics/debrief/pdf",
    "/api/analytics/debrief/png",
    "/api/analytics/debrief/png-chunks",
  ]) {
    fastify.post(ep, async (_request, reply) =>
      reply.code(501).send({
        error: "Server PDF/PNG rendering is not available in serverless mode — use browser Print-to-PDF.",
        code: "PDF_BROWSER_NOT_FOUND",
      }),
    );
  }
};
