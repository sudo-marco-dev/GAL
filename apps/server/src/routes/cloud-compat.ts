import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  analyzeSessionDebrief,
  formatDebriefMarkdown,
  type CachedReplayAnalysis,
  type ReplayInputEntry,
} from "@codm/analytics";
import { getTacticalMapById, listTacticalMaps } from "@codm/maps";
import type { GameMode, MatchReplayV1, TeamId } from "@codm/replay-parser";
import type { CachedReplayAnalyticsV1, MapCalibrationRecord, ReplaySummary } from "../types.js";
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

async function resolveUser(authHeader: unknown): Promise<AuthenticatedUser | null> {
  if (!isCloudSupabaseEnabled()) return null;
  return verifySupabaseRequestUser(authHeader);
}

async function resolveTeamCtx(
  authHeader: unknown,
  teamIdHeader: unknown,
  allowedRoles?: Array<"captain" | "coach" | "player">,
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
  if (allowedRoles && !user.isPlatformAdmin && !allowedRoles.includes(role as "captain" | "coach" | "player")) {
    return { status: 403, error: `Forbidden: requires role ${allowedRoles.join(" or ")}` };
  }
  return { user, teamId, role };
}

function toPrecomputed(snap: CachedReplayAnalyticsV1 | null | undefined): CachedReplayAnalysis | undefined {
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

function summaryToShellReplay(summary: ReplaySummary, focusTeam: TeamId): MatchReplayV1 {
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

function inferOpponentLabel(
  players: Array<{ ign: string; team: TeamId; isBot?: boolean; isSpectator?: boolean }>,
  focusTeam: TeamId,
): string | null {
  const oppTeam: TeamId = focusTeam === 0 ? 1 : 0;
  const oppHumans = players.filter((p) => !p.isSpectator && !p.isBot && p.team === oppTeam);
  if (oppHumans.length === 0) return null;
  const counts = new Map<string, number>();
  for (const p of oppHumans) {
    const clean = p.ign.trim();
    const m = clean.match(/^([A-Za-z0-9_.]{2,6})[\s._-]/);
    const token = m ? m[1] : clean.split(/\s+/)[0] ?? "";
    if (token.length >= 2) counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0];
  if (top && top[1] >= 2) return top[0];
  return oppHumans[0]?.ign ?? null;
}

function mapCalibrationRow(row: {
  map_id: string;
  mode: string;
  world_to_pixel: unknown;
  reflect_z: boolean;
  p1: unknown;
  p2: unknown;
  w1: unknown;
  w2: unknown;
  image_storage_path: string | null;
  transform: unknown;
  notes: string | null;
  updated_at: string;
}): MapCalibrationRecord {
  return {
    mapId: row.map_id,
    mode:
      row.mode === "local_image" ||
      row.mode === "blueprint" ||
      row.mode === "tactical" ||
      row.mode === "ingame" ||
      row.mode === "v1" ||
      row.mode === "v2"
        ? row.mode
        : "svg",
    worldToPixel: row.world_to_pixel as MapCalibrationRecord["worldToPixel"],
    reflectZ: Boolean(row.reflect_z),
    p1: (row.p1 as MapCalibrationRecord["p1"]) ?? null,
    p2: (row.p2 as MapCalibrationRecord["p2"]) ?? null,
    w1: (row.w1 as MapCalibrationRecord["w1"]) ?? null,
    w2: (row.w2 as MapCalibrationRecord["w2"]) ?? null,
    imageFilename: row.image_storage_path ?? null,
    notes: row.notes ?? null,
    transform: (row.transform as MapCalibrationRecord["transform"]) ?? null,
    updatedAt: Date.parse(row.updated_at) || Date.now(),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export const cloudCompatRoutes: FastifyPluginAsync = async (fastify) => {
  // --- Global Maps & Calibrations (Developer writes, everyone reads) ---
  fastify.get("/api/maps", async () => {
    const admin = getAdminSupabaseClient();
    const [calRes, nameRes] = await Promise.all([
      admin.from("global_map_calibrations").select("*"),
      admin.from("global_map_names").select("map_id, display_name"),
    ]);
    const calibrations = (calRes.data ?? []).map(mapCalibrationRow);
    const customNames = new Map<number, string>();
    for (const r of nameRes.data ?? []) {
      customNames.set(Number(r.map_id), String(r.display_name));
    }
    const calById = new Map(calibrations.map((c) => [c.mapId, c]));
    const maps = listTacticalMaps().map((m) => {
      const cal = calById.get(String(m.mapId)) ?? calById.get(m.slug) ?? null;
      return {
        ...m,
        displayName: customNames.get(m.mapId) ?? m.displayName,
        calibration: cal,
        userImageUrl: cal?.imageFilename ?? null,
      };
    });
    return {
      maps,
      calibrations,
      customNames: Object.fromEntries(customNames.entries()),
    };
  });

  fastify.get("/api/maps/point-geometry", async () => {
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("platform_settings")
      .select("key, value_json")
      .like("key", "map_point_geometry:%");
    const records: Record<string, unknown> = {};
    for (const r of data ?? []) {
      const slug = String(r.key).slice("map_point_geometry:".length);
      if (slug) records[slug] = r.value_json;
    }
    return { records };
  });

  fastify.get<{ Params: { slug: string } }>("/api/maps/:slug/point-geometry", async (request) => {
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("platform_settings")
      .select("value_json")
      .eq("key", `map_point_geometry:${request.params.slug}`)
      .maybeSingle();
    return { slug: request.params.slug, record: data?.value_json ?? null };
  });

  fastify.put<{ Params: { slug: string } }>("/api/maps/:slug/point-geometry", async (request, reply) => {
    const user = await resolveUser(request.headers.authorization);
    if (!user?.isPlatformAdmin) return reply.code(403).send({ error: "Platform Admin required" });
    const admin = getAdminSupabaseClient();
    const body = request.body as Record<string, unknown>;
    const record = { ...body, slug: request.params.slug, updatedAt: Date.now() };
    await admin.from("platform_settings").upsert({
      key: `map_point_geometry:${request.params.slug}`,
      value_json: record,
    });
    return { slug: request.params.slug, record };
  });

  fastify.get<{ Params: { mapId: string } }>("/api/maps/:mapId", async (request, reply) => {
    const mapId = request.params.mapId;
    const tacticalMap = getTacticalMapById(mapId) ?? null;
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("global_map_calibrations")
      .select("*")
      .in("map_id", tacticalMap ? [mapId, String(tacticalMap.mapId), tacticalMap.slug] : [mapId])
      .limit(1);
    const cal = data?.[0] ? mapCalibrationRow(data[0]) : null;
    if (!tacticalMap && !cal) return reply.code(404).send({ error: "Map not found" });
    return {
      map: tacticalMap,
      calibration: cal,
      userImageUrl: cal?.imageFilename ?? null,
    };
  });

  fastify.put<{ Params: { mapId: string } }>("/api/maps/:mapId/calibration", async (request, reply) => {
    const user = await resolveUser(request.headers.authorization);
    if (!user?.isPlatformAdmin) return reply.code(403).send({ error: "Platform Admin required" });
    const body = z
      .object({
        mode: z.enum(["svg", "local_image", "blueprint", "tactical", "ingame", "v1", "v2"]),
        worldToPixel: z.array(z.number()).length(6),
        reflectZ: z.boolean().optional().default(true),
        p1: z.any().nullable().optional(),
        p2: z.any().nullable().optional(),
        w1: z.any().nullable().optional(),
        w2: z.any().nullable().optional(),
        notes: z.string().nullable().optional(),
        transform: z.any().nullable().optional(),
      })
      .parse(request.body);
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("global_map_calibrations")
      .upsert({
        map_id: request.params.mapId,
        mode: body.mode,
        world_to_pixel: body.worldToPixel,
        reflect_z: body.reflectZ,
        p1: body.p1 ?? null,
        p2: body.p2 ?? null,
        w1: body.w1 ?? null,
        w2: body.w2 ?? null,
        notes: body.notes ?? null,
        transform: body.transform ?? null,
        updated_by: user.userId,
      })
      .select("*")
      .single();
    if (error) return reply.code(500).send({ error: error.message });
    return { calibration: mapCalibrationRow(data) };
  });

  // --- Team-Scoped Replays / Scrims / Rosters / Players ---
  fastify.get("/api/replays", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("matches")
      .select("id, crep_version, pov_count, summary_json")
      .eq("team_id", ctx.teamId)
      .order("recorded_at", { ascending: false })
      .limit(250);
    if (error) return reply.code(500).send({ error: error.message });
    return {
      replays: (data ?? []).map((r) => ({
        ...(r.summary_json as ReplaySummary),
        id: r.id,
        crepVersion: r.crep_version,
        povCount: r.pov_count,
      })),
    };
  });

  fastify.patch<{ Params: { id: string } }>("/api/replays/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"], ["captain", "coach"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        scrimId: z.string().uuid().nullable().optional(),
        teamTag: z.string().trim().max(80).nullable().optional(),
        mapName: z.string().min(1).max(200).optional(),
        notes: z.string().max(4000).nullable().optional(),
      })
      .parse(request.body ?? {});
    const admin = getAdminSupabaseClient();
    const patch: Record<string, unknown> = {};
    if (body.scrimId !== undefined) patch.scrim_id = body.scrimId;
    if (body.teamTag !== undefined) patch.team_tag = body.teamTag;
    if (body.mapName !== undefined) patch.map_name = body.mapName;
    if (body.notes !== undefined) patch.notes = body.notes;
    const { data, error } = await admin
      .from("matches")
      .update(patch)
      .eq("id", request.params.id)
      .eq("team_id", ctx.teamId)
      .select("summary_json")
      .maybeSingle();
    if (error) return reply.code(500).send({ error: error.message });
    if (!data) return reply.code(404).send({ error: "Replay not found" });
    return { summary: data.summary_json };
  });

  fastify.delete<{ Params: { id: string } }>("/api/replays/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"], ["captain", "coach"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data: match } = await admin
      .from("matches")
      .select("id, crep_storage_path")
      .eq("id", request.params.id)
      .eq("team_id", ctx.teamId)
      .maybeSingle();
    if (!match) return reply.code(404).send({ error: "Replay not found" });
    await admin.from("matches").delete().eq("id", match.id).eq("team_id", ctx.teamId);
    await admin.storage.from("replays-crep").remove([match.crep_storage_path]).catch(() => {});
    return { deleted: true, id: match.id };
  });

  fastify.get("/api/scrims", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("scrims")
      .select("id, name, opponent, team_tag, played_at, notes, created_at")
      .eq("team_id", ctx.teamId)
      .order("played_at", { ascending: false, nullsFirst: false });
    if (error) return reply.code(500).send({ error: error.message });
    return {
      scrims: (data ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        opponent: s.opponent,
        teamTag: s.team_tag,
        playedAt: s.played_at,
        notes: s.notes,
        createdAt: Date.parse(s.created_at) || Date.now(),
      })),
    };
  });

  fastify.post("/api/scrims", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        name: z.string().trim().min(1).max(200),
        opponent: z.string().trim().max(200).nullable().optional(),
        teamTag: z.string().trim().max(80).nullable().optional(),
        playedAt: z.number().int().nullable().optional(),
        notes: z.string().max(4000).nullable().optional(),
      })
      .parse(request.body);
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("scrims")
      .insert({
        team_id: ctx.teamId,
        name: body.name,
        opponent: body.opponent ?? null,
        team_tag: body.teamTag ?? null,
        played_at: body.playedAt ?? Date.now(),
        notes: body.notes ?? null,
        created_by: ctx.user.userId,
      })
      .select("id, name, opponent, team_tag, played_at, notes, created_at")
      .single();
    if (error) return reply.code(500).send({ error: error.message });
    return reply.code(201).send({
      scrim: {
        id: data.id,
        name: data.name,
        opponent: data.opponent,
        teamTag: data.team_tag,
        playedAt: data.played_at,
        notes: data.notes,
        createdAt: Date.parse(data.created_at) || Date.now(),
      },
    });
  });

  fastify.delete<{ Params: { id: string } }>("/api/scrims/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"], ["captain", "coach"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    await admin.from("scrims").delete().eq("id", request.params.id).eq("team_id", ctx.teamId);
    return { deleted: true, id: request.params.id };
  });

  fastify.get("/api/teams", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const [rostersRes, tagRes, teamRes] = await Promise.all([
      admin.from("team_rosters").select("*").eq("team_id", ctx.teamId).order("is_default", { ascending: false }),
      admin.from("matches").select("team_tag").eq("team_id", ctx.teamId).not("team_tag", "is", null),
      admin.from("teams").select("default_roster_id").eq("id", ctx.teamId).maybeSingle(),
    ]);
    const tags = Array.from(
      new Set((tagRes.data ?? []).map((t) => String(t.team_tag ?? "").trim()).filter(Boolean)),
    ).sort();
    return {
      teams: tags,
      rosters: (rostersRes.data ?? []).map((r) => ({
        id: r.id,
        name: r.name,
        anchorPlayerId: r.anchor_player_id ?? null,
        memberIds: r.member_ids ?? [],
        isDefault: Boolean(r.is_default),
        createdAt: Date.parse(r.created_at) || Date.now(),
        updatedAt: Date.parse(r.updated_at) || Date.now(),
      })),
      perspective: {
        playerId: null,
        rosterId: teamRes.data?.default_roster_id ?? null,
      },
    };
  });

  fastify.get("/api/players", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("match_players")
      .select("player_uid, ign")
      .eq("team_id", ctx.teamId)
      .eq("is_bot", false)
      .eq("is_spectator", false);
    const map = new Map<string, { id: string; ign: string; allIgns: Set<string>; matchesCount: number }>();
    for (const r of data ?? []) {
      const uid = String(r.player_uid);
      const clean = String(r.ign || uid).trim();
      const cur = map.get(uid);
      if (!cur) {
        map.set(uid, { id: uid, ign: clean, allIgns: new Set([clean]), matchesCount: 1 });
      } else {
        cur.matchesCount += 1;
        cur.allIgns.add(clean);
      }
    }
    return {
      players: Array.from(map.values())
        .map((p) => ({
          id: p.id,
          ign: p.ign,
          allIgns: Array.from(p.allIgns),
          matchesCount: p.matchesCount,
          customCount: p.matchesCount,
          lastSeenAt: Date.now(),
        }))
        .sort((a, b) => b.matchesCount - a.matchesCount),
    };
  });

  fastify.get("/api/rosters", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data } = await admin.from("team_rosters").select("*").eq("team_id", ctx.teamId);
    return {
      rosters: (data ?? []).map((r) => ({
        id: r.id,
        name: r.name,
        anchorPlayerId: r.anchor_player_id ?? null,
        memberIds: r.member_ids ?? [],
        isDefault: Boolean(r.is_default),
        createdAt: Date.parse(r.created_at) || Date.now(),
        updatedAt: Date.parse(r.updated_at) || Date.now(),
      })),
      perspective: { playerId: null, rosterId: null },
    };
  });

  fastify.put("/api/perspective", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        playerId: z.string().nullable().optional(),
        rosterId: z.string().uuid().nullable().optional(),
      })
      .parse(request.body ?? {});
    if (body.rosterId !== undefined) {
      const admin = getAdminSupabaseClient();
      await admin.from("teams").update({ default_roster_id: body.rosterId }).eq("id", ctx.teamId);
    }
    return { perspective: { playerId: body.playerId ?? null, rosterId: body.rosterId ?? null } };
  });

  // --- Annotations ---
  fastify.get<{ Params: { replayId: string } }>("/api/annotations/:replayId", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("annotations")
      .select("*")
      .eq("team_id", ctx.teamId)
      .eq("match_id", request.params.replayId)
      .order("created_at", { ascending: true });
    return {
      replayId: request.params.replayId,
      annotations: (data ?? []).map((a) => ({
        id: a.id,
        replayId: a.match_id,
        roundLabel: a.round_label,
        tMs: a.t_ms,
        kind: a.kind,
        geometry: a.geometry_json,
        label: a.label,
        color: a.color,
        createdAt: Date.parse(a.created_at) || Date.now(),
      })),
    };
  });

  fastify.post("/api/annotations", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        replayId: z.string().uuid(),
        roundLabel: z.string().nullable().optional(),
        tMs: z.number().nullable().optional(),
        kind: z.string().default("stroke"),
        geometry: z.any(),
        label: z.string().nullable().optional(),
        color: z.string().nullable().optional(),
      })
      .parse(request.body);
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("annotations")
      .insert({
        team_id: ctx.teamId,
        match_id: body.replayId,
        round_label: body.roundLabel ?? null,
        t_ms: body.tMs ?? null,
        kind: body.kind,
        geometry_json: body.geometry,
        label: body.label ?? null,
        color: body.color ?? null,
        created_by: ctx.user.userId,
      })
      .select("*")
      .single();
    if (error) return reply.code(500).send({ error: error.message });
    return reply.code(201).send({
      annotation: {
        id: data.id,
        replayId: data.match_id,
        roundLabel: data.round_label,
        tMs: data.t_ms,
        kind: data.kind,
        geometry: data.geometry_json,
        label: data.label,
        color: data.color,
        createdAt: Date.parse(data.created_at) || Date.now(),
      },
    });
  });

  fastify.delete<{ Params: { id: string } }>("/api/annotations/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    await admin.from("annotations").delete().eq("id", request.params.id).eq("team_id", ctx.teamId);
    return { deleted: true, id: request.params.id };
  });

  // --- Playbook Strats & Callouts ---
  fastify.get("/api/strats", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z.object({ mapId: z.string().optional() }).parse(request.query);
    const admin = getAdminSupabaseClient();
    let query = admin.from("strats").select("*").eq("team_id", ctx.teamId).order("updated_at", { ascending: false });
    if (q.mapId) query = query.eq("map_id", q.mapId);
    const { data } = await query;
    return {
      strats: (data ?? []).map((s) => ({
        id: s.id,
        mapId: s.map_id,
        mode: s.mode,
        title: s.title,
        side: s.side,
        tags: s.tags ?? [],
        strokes: s.strokes_json ?? [],
        notes: s.notes,
        updatedAt: Date.parse(s.updated_at) || Date.now(),
      })),
    };
  });

  fastify.post("/api/strats", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        id: z.string().uuid().optional(),
        mapId: z.string().min(1),
        mode: z.string().default("hardpoint"),
        title: z.string().trim().min(1).max(160),
        side: z.string().nullable().optional(),
        tags: z.array(z.string()).default([]),
        strokes: z.array(z.any()).default([]),
        notes: z.string().nullable().optional(),
      })
      .parse(request.body);
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("strats")
      .upsert({
        id: body.id ?? crypto.randomUUID(),
        team_id: ctx.teamId,
        map_id: body.mapId,
        mode: body.mode,
        title: body.title,
        side: body.side ?? null,
        tags: body.tags,
        strokes_json: body.strokes,
        notes: body.notes ?? null,
        created_by: ctx.user.userId,
      })
      .select("*")
      .single();
    if (error) return reply.code(500).send({ error: error.message });
    return reply.code(201).send({
      strat: {
        id: data.id,
        mapId: data.map_id,
        mode: data.mode,
        title: data.title,
        side: data.side,
        tags: data.tags ?? [],
        strokes: data.strokes_json ?? [],
        notes: data.notes,
        updatedAt: Date.parse(data.updated_at) || Date.now(),
      },
    });
  });

  fastify.delete<{ Params: { id: string } }>("/api/strats/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    await admin.from("strats").delete().eq("id", request.params.id).eq("team_id", ctx.teamId);
    return { deleted: true, id: request.params.id };
  });

  fastify.get("/api/callouts", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z.object({ mapId: z.string().optional() }).parse(request.query);
    const admin = getAdminSupabaseClient();
    let query = admin.from("callouts").select("*").eq("team_id", ctx.teamId).order("created_at", { ascending: true });
    if (q.mapId) query = query.eq("map_id", q.mapId);
    const { data } = await query;
    return {
      callouts: (data ?? []).map((c) => ({
        id: c.id,
        mapId: c.map_id,
        name: c.name,
        x: c.x,
        z: c.z,
        color: c.color,
        createdAt: Date.parse(c.created_at) || Date.now(),
      })),
    };
  });

  fastify.post("/api/callouts", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        mapId: z.string().min(1),
        name: z.string().trim().min(1).max(80),
        x: z.number().finite(),
        z: z.number().finite(),
        color: z.string().nullable().optional(),
      })
      .parse(request.body);
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("callouts")
      .insert({
        team_id: ctx.teamId,
        map_id: body.mapId,
        name: body.name,
        x: body.x,
        z: body.z,
        color: body.color ?? null,
        created_by: ctx.user.userId,
      })
      .select("*")
      .single();
    if (error) return reply.code(500).send({ error: error.message });
    return reply.code(201).send({
      callout: {
        id: data.id,
        mapId: data.map_id,
        name: data.name,
        x: data.x,
        z: data.z,
        color: data.color,
        createdAt: Date.parse(data.created_at) || Date.now(),
      },
    });
  });

  fastify.delete<{ Params: { id: string } }>("/api/callouts/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    await admin.from("callouts").delete().eq("id", request.params.id).eq("team_id", ctx.teamId);
    return { deleted: true, id: request.params.id };
  });

  // --- Objectives, Mental Logs & Reviews ---
  fastify.get("/api/objectives", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("objectives")
      .select("*")
      .eq("team_id", ctx.teamId)
      .eq("user_id", ctx.user.userId)
      .order("created_at", { ascending: false });
    return {
      objectives: (data ?? []).map((o) => ({
        id: o.id,
        title: o.title,
        metricKey: o.metric_key,
        targetValue: o.target_value,
        comparator: o.comparator,
        scopeMode: o.scope_mode,
        notes: o.notes,
        active: Boolean(o.active),
        createdAt: Date.parse(o.created_at) || Date.now(),
        progress: null,
      })),
    };
  });

  fastify.post("/api/objectives", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        title: z.string().trim().min(1).max(160),
        metricKey: z.string().min(1),
        targetValue: z.number().finite(),
        comparator: z.enum(["lte", "gte"]),
        scopeMode: z.enum(["all", "hardpoint", "snd", "control"]).default("all"),
        notes: z.string().max(500).nullable().optional(),
      })
      .parse(request.body);
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("objectives")
      .insert({
        team_id: ctx.teamId,
        user_id: ctx.user.userId,
        title: body.title,
        metric_key: body.metricKey,
        target_value: body.targetValue,
        comparator: body.comparator,
        scope_mode: body.scopeMode,
        notes: body.notes ?? null,
        active: true,
      })
      .select("*")
      .single();
    if (error) return reply.code(500).send({ error: error.message });
    return reply.code(201).send({
      objective: {
        id: data.id,
        title: data.title,
        metricKey: data.metric_key,
        targetValue: data.target_value,
        comparator: data.comparator,
        scopeMode: data.scope_mode,
        notes: data.notes,
        active: Boolean(data.active),
        createdAt: Date.parse(data.created_at) || Date.now(),
      },
    });
  });

  fastify.delete<{ Params: { id: string } }>("/api/objectives/:id", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    await admin
      .from("objectives")
      .delete()
      .eq("id", request.params.id)
      .eq("team_id", ctx.teamId)
      .eq("user_id", ctx.user.userId);
    return { deleted: true, id: request.params.id };
  });

  fastify.get("/api/mental", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("mental_logs")
      .select("*")
      .eq("team_id", ctx.teamId)
      .eq("user_id", ctx.user.userId)
      .order("logged_date", { ascending: false });
    const logs = (data ?? []).map((l) => ({
      id: l.id,
      loggedDate: l.logged_date,
      energy: l.energy,
      sleep: l.sleep,
      stress: l.stress,
      mood: l.mood,
      notes: l.notes,
      createdAt: Date.parse(l.created_at) || Date.now(),
    }));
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
    return { logs, rolling7d, correlationR: null, correlationSeries: [] };
  });

  fastify.post("/api/mental", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const body = z
      .object({
        loggedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        energy: z.number().int().min(1).max(10),
        sleep: z.number().int().min(1).max(10),
        stress: z.number().int().min(1).max(10),
        mood: z.number().int().min(1).max(10),
        notes: z.string().max(500).nullable().optional(),
      })
      .parse(request.body);
    const loggedDate = body.loggedDate ?? new Date().toISOString().slice(0, 10);
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("mental_logs")
      .upsert(
        {
          team_id: ctx.teamId,
          user_id: ctx.user.userId,
          logged_date: loggedDate,
          energy: body.energy,
          sleep: body.sleep,
          stress: body.stress,
          mood: body.mood,
          notes: body.notes ?? null,
        },
        { onConflict: "team_id,user_id,logged_date" },
      )
      .select("*")
      .single();
    if (error) return reply.code(500).send({ error: error.message });
    return reply.code(201).send({
      log: {
        id: data.id,
        loggedDate: data.logged_date,
        energy: data.energy,
        sleep: data.sleep,
        stress: data.stress,
        mood: data.mood,
        notes: data.notes,
        createdAt: Date.parse(data.created_at) || Date.now(),
      },
    });
  });

  fastify.get("/api/reviews", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z.object({ sessionKey: z.string().optional() }).parse(request.query);
    const admin = getAdminSupabaseClient();
    let query = admin.from("session_reviews").select("*").eq("team_id", ctx.teamId);
    if (q.sessionKey) query = query.eq("session_key", q.sessionKey);
    const { data } = await query;
    return {
      reviews: (data ?? []).map((r) => ({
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
      })),
    };
  });

  // --- Cloud Analytics powered by precomputed snapshots + normalized match_players ---
  fastify.get("/api/analytics/overview", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z
      .object({
        mode: z.string().optional(),
        mapId: z.coerce.number().int().optional(),
      })
      .parse(request.query);

    const admin = getAdminSupabaseClient();
    let mQuery = admin
      .from("matches")
      .select("id, map_id, map_name, mode, score_team0, score_team1, focus_team, duration_ms, recorded_at, summary_json")
      .eq("team_id", ctx.teamId)
      .order("recorded_at", { ascending: false });
    if (q.mode) mQuery = mQuery.eq("mode", q.mode);
    if (q.mapId) mQuery = mQuery.eq("map_id", q.mapId);

    const [mRes, pRes] = await Promise.all([
      mQuery,
      admin
        .from("match_players")
        .select(
          "match_id, player_uid, ign, kills, deaths, assists, damage, shots_hit, headshots, objective_ticks, match_rating, trades_made, untraded_deaths, no_gun_deaths",
        )
        .eq("team_id", ctx.teamId)
        .eq("is_bot", false)
        .eq("is_spectator", false),
    ]);

    const matches = mRes.data ?? [];
    const matchIds = new Set(matches.map((m) => m.id));
    let wins = 0;
    let losses = 0;
    let draws = 0;
    const byMode = new Map<string, { mode: GameMode; matches: number; wins: number; winRate: number }>();
    const byMap = new Map<number, { mapId: number; mapName: string; matches: number; wins: number; winRate: number }>();

    for (const m of matches) {
      const ft = m.focus_team === 1 ? 1 : 0;
      const us = ft === 0 ? Number(m.score_team0) : Number(m.score_team1);
      const opp = ft === 0 ? Number(m.score_team1) : Number(m.score_team0);
      const won = us > opp;
      if (won) wins += 1;
      else if (us < opp) losses += 1;
      else draws += 1;

      const md = byMode.get(m.mode) ?? { mode: m.mode as GameMode, matches: 0, wins: 0, winRate: 0 };
      md.matches += 1;
      if (won) md.wins += 1;
      md.winRate = round2((md.wins / md.matches) * 100);
      byMode.set(m.mode, md);

      const mp = byMap.get(m.map_id) ?? {
        mapId: m.map_id,
        mapName: getTacticalMapById(m.map_id)?.displayName ?? m.map_name,
        matches: 0,
        wins: 0,
        winRate: 0,
      };
      mp.matches += 1;
      if (won) mp.wins += 1;
      mp.winRate = round2((mp.wins / mp.matches) * 100);
      byMap.set(m.map_id, mp);
    }

    const pAgg = new Map<
      string,
      {
        playerId: string;
        ign: string;
        matches: number;
        wins: number;
        kills: number;
        deaths: number;
        assists: number;
        damage: number;
        shotsHit: number;
        headshots: number;
        trades: number;
        untradedIsolatedDeaths: number;
        noGunDeaths: number;
        objectiveTicks: number;
        ratingSum: number;
        ratingN: number;
      }
    >();

    for (const r of pRes.data ?? []) {
      if (!matchIds.has(r.match_id)) continue;
      const uid = String(r.player_uid);
      const cur = pAgg.get(uid) ?? {
        playerId: uid,
        ign: String(r.ign),
        matches: 0,
        wins: 0,
        kills: 0,
        deaths: 0,
        assists: 0,
        damage: 0,
        shotsHit: 0,
        headshots: 0,
        trades: 0,
        untradedIsolatedDeaths: 0,
        noGunDeaths: 0,
        objectiveTicks: 0,
        ratingSum: 0,
        ratingN: 0,
      };
      cur.matches += 1;
      cur.kills += Number(r.kills ?? 0);
      cur.deaths += Number(r.deaths ?? 0);
      cur.assists += Number(r.assists ?? 0);
      cur.damage += Number(r.damage ?? 0);
      cur.shotsHit += Number(r.shots_hit ?? 0);
      cur.headshots += Number(r.headshots ?? 0);
      cur.trades += Number(r.trades_made ?? 0);
      cur.untradedIsolatedDeaths += Number(r.untraded_deaths ?? 0);
      cur.noGunDeaths += Number(r.no_gun_deaths ?? 0);
      cur.objectiveTicks += Number(r.objective_ticks ?? 0);
      if (r.match_rating !== null && r.match_rating !== undefined) {
        cur.ratingSum += Number(r.match_rating);
        cur.ratingN += 1;
      }
      pAgg.set(uid, cur);
    }

    return {
      totals: {
        matches: matches.length,
        wins,
        losses,
        draws,
        winRate: matches.length > 0 ? round2((wins / matches.length) * 100) : 0,
      },
      modeBreakdown: Array.from(byMode.values()),
      mapBreakdown: Array.from(byMap.values()),
      zoneBreakdown: [],
      players: Array.from(pAgg.values())
        .map((p) => ({
          playerId: p.playerId,
          ign: p.ign,
          matches: p.matches,
          wins: p.wins,
          kills: p.kills,
          deaths: p.deaths,
          assists: p.assists,
          kd: p.deaths > 0 ? round2(p.kills / p.deaths) : p.kills,
          damage: p.damage,
          weaponDamage: p.damage,
          shotsHit: p.shotsHit,
          headshots: p.headshots,
          headshotPct: p.shotsHit > 0 ? round2((p.headshots / p.shotsHit) * 100) : 0,
          weakEscapes: 0,
          adr: p.matches > 0 ? Math.round(p.damage / p.matches) : 0,
          trades: p.trades,
          tradedDeaths: 0,
          untradedIsolatedDeaths: p.untradedIsolatedDeaths,
          spawnKills: 0,
          noGunDeaths: p.noGunDeaths,
          objectiveTicks: p.objectiveTicks,
          hillTimeMs: p.objectiveTicks * 1000,
          avgRating: p.ratingN > 0 ? round2(p.ratingSum / p.ratingN) : 1.0,
          avgMapControlPct: 0,
        }))
        .sort((a, b) => b.avgRating - a.avgRating),
    };
  });

  fastify.get("/api/analytics/debrief/sessions", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("matches")
      .select("id, scrim_id, room_type, mode, score_team0, score_team1, focus_team, recorded_at, summary_json")
      .eq("team_id", ctx.teamId)
      .order("recorded_at", { ascending: false });

    const groups = new Map<
      string,
      {
        sessionKey: string;
        label: string;
        date: string;
        scrimId: string | null;
        roomType: "custom" | "ranked" | "training";
        opponent: string | null;
        mapCount: number;
        wins: number;
        losses: number;
        draws: number;
        modes: Set<GameMode>;
        replayIds: string[];
        latestAt: number;
      }
    >();

    for (const m of data ?? []) {
      const s = m.summary_json as ReplaySummary;
      const recordedAt = Number(m.recorded_at || s.recordedAt || Date.now());
      const date = new Date(recordedAt).toISOString().slice(0, 10);
      const rt = (m.room_type as "custom" | "ranked" | "training") ?? "custom";
      const sessionKey = m.scrim_id ? `scrim:${m.scrim_id}` : `date:${date}:${rt}`;
      const ft: TeamId = m.focus_team === 1 ? 1 : 0;
      const opp = inferOpponentLabel(s.players ?? [], ft);
      let g = groups.get(sessionKey);
      if (!g) {
        g = {
          sessionKey,
          label: `${date} · Scrim Block`,
          date,
          scrimId: m.scrim_id ?? null,
          roomType: rt,
          opponent: opp,
          mapCount: 0,
          wins: 0,
          losses: 0,
          draws: 0,
          modes: new Set<GameMode>(),
          replayIds: [],
          latestAt: recordedAt,
        };
        groups.set(sessionKey, g);
      }
      g.mapCount += 1;
      g.replayIds.push(m.id);
      g.modes.add(m.mode as GameMode);
      const us = ft === 0 ? Number(m.score_team0) : Number(m.score_team1);
      const op = ft === 0 ? Number(m.score_team1) : Number(m.score_team0);
      if (us > op) g.wins += 1;
      else if (us < op) g.losses += 1;
      else g.draws += 1;
    }

    return {
      sessions: Array.from(groups.values()).map((g) => ({
        ...g,
        modes: Array.from(g.modes),
      })),
    };
  });

  fastify.get("/api/analytics/debrief/session", async (request, reply) => {
    const ctx = await resolveTeamCtx(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });
    const q = z
      .object({
        sessionKey: z.string().optional(),
        focusSide: z.enum(["us", "opponent"]).optional().default("us"),
        focusTeam: z.coerce.number().int().min(0).max(1).optional(),
      })
      .parse(request.query);

    const admin = getAdminSupabaseClient();
    const { data } = await admin
      .from("matches")
      .select("id, scrim_id, room_type, mode, score_team0, score_team1, focus_team, recorded_at, summary_json, analytics_json")
      .eq("team_id", ctx.teamId)
      .order("recorded_at", { ascending: false });

    const allRows = data ?? [];
    const filterDate = q.sessionKey?.startsWith("date:") ? q.sessionKey.split(":")[1] : null;
    const filterScrim = q.sessionKey?.startsWith("scrim:") ? q.sessionKey.slice("scrim:".length) : null;

    const matched = allRows.filter((m) => {
      if (filterScrim) return m.scrim_id === filterScrim;
      if (filterDate) return new Date(Number(m.recorded_at)).toISOString().slice(0, 10) === filterDate;
      return true;
    });

    const chosen = q.sessionKey ? matched : allRows.slice(0, 5);
    const entries: ReplayInputEntry[] = chosen.map((m) => {
      const s = m.summary_json as ReplaySummary;
      const ft: TeamId = m.focus_team === 1 ? 1 : 0;
      return {
        replayId: m.id,
        recordedAt: Number(m.recorded_at),
        opponent: inferOpponentLabel(s.players ?? [], ft),
        roomType: (m.room_type as "custom" | "ranked" | "training") ?? "custom",
        replay: summaryToShellReplay(s, ft),
        precomputed: toPrecomputed(m.analytics_json as CachedReplayAnalyticsV1 | null),
      };
    });

    const debrief = analyzeSessionDebrief(entries, {
      focusSide: q.focusSide,
      focusTeam: q.focusTeam as TeamId | undefined,
    });

    return {
      sessionKey: q.sessionKey ?? null,
      session: chosen.length
        ? {
            sessionKey: q.sessionKey ?? "latest",
            label: filterDate ? `${filterDate} · Scrim Block` : "Latest Scrim Block",
            date: new Date(Number(chosen[0].recorded_at)).toISOString().slice(0, 10),
            scrimId: filterScrim,
            roomType: "custom",
            opponent: entries[0]?.opponent ?? null,
            mapCount: chosen.length,
          }
        : null,
      debrief,
      reviews: [],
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
