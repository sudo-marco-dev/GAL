import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  classifyReplayQuality,
  type ReplayRegion,
} from "@codm/replay-parser";
import { recordTeamAuditLog, resolveProfileNameMap } from "../services/audit-log.js";
import {
  ingestRawBufferToTeam,
  RAW_UPLOADS_BUCKET,
  REPLAYS_CREP_BUCKET,
} from "../services/cloud-ingest.js";
import { sanitizeFilename } from "../services/replay-ingest.js";
import {
  getAdminSupabaseClient,
  isCloudSupabaseEnabled,
  verifySupabaseRequestUser,
  type AuthenticatedUser,
} from "../services/supabase.js";

const uuidSchema = z.string().uuid();

const uploadUrlsSchema = z.object({
  batchId: z.string().uuid().optional(),
  files: z
    .array(
      z.object({
        filename: z.string().min(1).max(255),
        sha256: z.string().regex(/^[0-9a-f]{64}$/i),
        sizeBytes: z.number().int().positive().max(26_214_400),
      }),
    )
    .min(1)
    .max(50),
});

const ingestUploadedSchema = z.object({
  storagePath: z.string().min(1).max(512),
  filename: z.string().min(1).max(255),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  batchId: z.string().uuid().optional(),
  scrimId: z.string().uuid().nullable().optional(),
  teamTag: z.string().trim().max(80).nullable().optional(),
  region: z.enum(["garena", "global"]).optional(),
  packageName: z.string().max(120).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
});

const eventsQuerySchema = z.object({
  matchId: z.string().uuid().optional(),
  eventType: z.string().trim().min(1).max(40).optional(),
  actorUid: z.string().trim().min(1).max(64).optional(),
  targetUid: z.string().trim().min(1).max(64).optional(),
  deathReason: z.string().trim().min(1).max(40).optional(),
  headshotOnly: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === "true" || v === "1"),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

async function requireCloudTeamContext(
  authorizationHeader: unknown,
  teamIdHeader: unknown,
  allowedRoles?: Array<"captain" | "coach" | "player">,
): Promise<{ user: AuthenticatedUser; teamId: string; role: "captain" | "coach" | "player" | "admin" } | { status: number; error: string }> {
  if (!isCloudSupabaseEnabled()) {
    return { status: 503, error: "Supabase cloud backend is not configured" };
  }
  const user = await verifySupabaseRequestUser(authorizationHeader);
  if (!user) {
    return { status: 401, error: "Authentication required" };
  }
  const parsedTeamId = uuidSchema.safeParse(teamIdHeader);
  if (!parsedTeamId.success) {
    return { status: 400, error: "Missing or invalid X-Team-Id header" };
  }
  const teamId = parsedTeamId.data;
  const admin = getAdminSupabaseClient();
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

export const cloudReplaysRoutes: FastifyPluginAsync = async (fastify) => {
  // 1. Pre-check SHA-256 duplicates & issue direct-to-Storage signed upload URLs (bypasses Vercel 4.5 MB limit)
  fastify.post("/api/cloud/replays/upload-urls", async (request, reply) => {
    const ctx = await requireCloudTeamContext(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });

    const body = uploadUrlsSchema.parse(request.body);
    const batchId = body.batchId ?? crypto.randomUUID();
    const hashes = body.files.map((f) => f.sha256.toLowerCase());
    const admin = getAdminSupabaseClient();

    const { data: existingPovs } = await admin
      .from("match_povs")
      .select("sha256, match_id")
      .eq("team_id", ctx.teamId)
      .in("sha256", hashes);

    const dupMap = new Map<string, string>();
    for (const row of existingPovs ?? []) {
      dupMap.set(String(row.sha256).toLowerCase(), String(row.match_id));
    }

    const uploads = await Promise.all(
      body.files.map(async (f) => {
        const lowerHash = f.sha256.toLowerCase();
        const safeName = sanitizeFilename(f.filename, "replay.bin");
        const existingMatchId = dupMap.get(lowerHash);
        if (existingMatchId) {
          await recordTeamAuditLog(admin, {
            teamId: ctx.teamId,
            user: ctx.user,
            actorRole: ctx.role,
            action: "replay.duplicate",
            entityType: "replay",
            entityId: existingMatchId,
            summary: `Skipped duplicate ${safeName} (already imported)`,
            metadata: {
              batchId,
              filename: safeName,
              sha256: lowerHash,
              existingMatchId,
              stage: "precheck",
            },
          });
          return {
            filename: f.filename,
            sha256: lowerHash,
            duplicate: true,
            matchId: existingMatchId,
          };
        }
        const jobId = crypto.randomUUID();
        const storagePath = `${ctx.teamId}/${jobId}_${safeName}`;
        const { data, error } = await admin.storage
          .from(RAW_UPLOADS_BUCKET)
          .createSignedUploadUrl(storagePath);
        if (error || !data) {
          throw new Error(`Failed to create signed upload URL for ${safeName}: ${error?.message ?? "unknown"}`);
        }
        return {
          filename: f.filename,
          sha256: lowerHash,
          duplicate: false,
          storagePath,
          signedUrl: data.signedUrl,
          token: data.token,
        };
      }),
    );

    return { batchId, uploads };
  });

  // 2. Download raw .bin from Storage -> decode ONCE -> lock merge -> write .crep + normalized SQL -> delete raw .bin
  fastify.post("/api/cloud/replays/ingest-uploaded", async (request, reply) => {
    const ctx = await requireCloudTeamContext(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });

    const body = ingestUploadedSchema.parse(request.body);
    if (!body.storagePath.startsWith(`${ctx.teamId}/`)) {
      return reply.code(403).send({ error: "Forbidden: upload path does not belong to active team" });
    }

    const admin = getAdminSupabaseClient();
    const { data: blob, error: dlErr } = await admin.storage
      .from(RAW_UPLOADS_BUCKET)
      .download(body.storagePath);
    if (dlErr || !blob) {
      return reply.code(404).send({ error: `Uploaded file not found: ${dlErr?.message ?? "missing"}` });
    }

    const buffer = new Uint8Array(await blob.arrayBuffer());
    const result = await ingestRawBufferToTeam({
      teamId: ctx.teamId,
      buffer,
      filename: body.filename,
      scrimId: body.scrimId ?? null,
      teamTag: body.teamTag ?? null,
      region: body.region as ReplayRegion | undefined,
      packageName: body.packageName ?? null,
      notes: body.notes ?? null,
      uploadedBy: ctx.user.userId,
      batchId: body.batchId ?? null,
      rawUploadPath: body.storagePath,
    });

    return reply.code(result.duplicate ? 200 : 201).send(result);
  });

  // 2b. Platform Admin recompute utility for quality_flags after rule or map catalog updates
  fastify.post("/api/cloud/replays/recompute-flags", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) {
      return reply.code(503).send({ error: "Supabase cloud backend is not configured" });
    }
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    if (!user.isPlatformAdmin) {
      return reply.code(403).send({ error: "Platform Admin permission required" });
    }
    const body = z.object({ teamId: z.string().uuid().optional() }).parse(request.body ?? {});
    const admin = getAdminSupabaseClient();

    let query = admin
      .from("matches")
      .select("id, map_id, mode, room_type, duration_ms, live_start_ms, score_team0, score_team1, quality_flags, summary_json");
    if (body.teamId) query = query.eq("team_id", body.teamId);

    const { data, error } = await query;
    if (error) return reply.code(500).send({ error: error.message });

    let updated = 0;
    for (const row of data ?? []) {
      const s = (row.summary_json ?? {}) as {
        scoreLimit?: number;
        timeLimitSec?: number;
        players?: Array<{ team: 0 | 1; isBot?: boolean; isSpectator?: boolean }>;
      };
      const quality = classifyReplayQuality({
        mapId: Number(row.map_id),
        mode: row.mode,
        roomType: row.room_type,
        durationMs: Number(row.duration_ms ?? 0),
        liveStartMs: Number(row.live_start_ms ?? 0),
        finalScore: [Number(row.score_team0 ?? 0), Number(row.score_team1 ?? 0)],
        scoreLimit: s.scoreLimit,
        timeLimitSec: s.timeLimitSec,
        players: s.players ?? [],
      });
      const prev = Array.isArray(row.quality_flags) ? row.quality_flags : [];
      const next = quality.qualityFlags;
      if (prev.length !== next.length || prev.some((f, idx) => f !== next[idx])) {
        await admin
          .from("matches")
          .update({
            quality_flags: next,
            summary_json: { ...s, qualityFlags: next },
          })
          .eq("id", row.id);
        updated += 1;
      }
    }
    return { ok: true, scanned: (data ?? []).length, updated };
  });

  // 3. Team-scoped lightweight match list
  fastify.get("/api/cloud/replays", async (request, reply) => {
    const ctx = await requireCloudTeamContext(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });

    const q = z
      .object({
        includeFlagged: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => v === "true" || v === "1"),
        onlyFlagged: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => v === "true" || v === "1"),
      })
      .parse(request.query ?? {});

    const admin = getAdminSupabaseClient();
    let query = admin
      .from("matches")
      .select(
        "id, scrim_id, match_session_id, primary_sha256, filename, crep_version, pov_count, pov_player_uids, recorded_at, map_id, map_name, mode, room_type, duration_ms, score_team0, score_team1, focus_team, team_tag, quality_flags, flag_override, is_flagged_effective, uploaded_by, summary_json",
      )
      .eq("team_id", ctx.teamId)
      .order("recorded_at", { ascending: false })
      .limit(250);

    if (q.onlyFlagged) query = query.eq("is_flagged_effective", true);
    else if (!q.includeFlagged) query = query.eq("is_flagged_effective", false);

    const [{ data, error }, { count: flaggedCount }] = await Promise.all([
      query,
      admin
        .from("matches")
        .select("id", { count: "exact", head: true })
        .eq("team_id", ctx.teamId)
        .eq("is_flagged_effective", true),
    ]);

    if (error) return reply.code(500).send({ error: error.message });

    const nameMap = await resolveProfileNameMap(
      admin,
      (data ?? []).map((row) => row.uploaded_by as string | null),
    );

    return {
      flaggedCount: flaggedCount ?? 0,
      replays: (data ?? []).map((row) => ({
        ...row.summary_json,
        id: row.id,
        crepVersion: row.crep_version,
        povCount: row.pov_count,
        qualityFlags: row.quality_flags ?? [],
        flagOverride: row.flag_override ?? null,
        isFlagged: Boolean(row.is_flagged_effective),
        uploadedByUserId: row.uploaded_by ?? null,
        uploadedByName: row.uploaded_by ? nameMap.get(String(row.uploaded_by)) ?? null : null,
      })),
    };
  });

  // 4. Instant replay detail: returns metadata + short-lived signed .crep URL (ZERO raw tick JSON!)
  fastify.get<{ Params: { id: string } }>("/api/cloud/replays/:id", async (request, reply) => {
    const ctx = await requireCloudTeamContext(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });

    const matchId = uuidSchema.safeParse(request.params.id);
    if (!matchId.success) return reply.code(400).send({ error: "Invalid replay ID" });

    const admin = getAdminSupabaseClient();
    const { data: match, error } = await admin
      .from("matches")
      .select(
        "id, team_id, scrim_id, match_session_id, primary_sha256, filename, crep_storage_path, crep_version, pov_count, pov_player_uids, region, package_name, recorded_at, map_id, map_name, mode, room_type, duration_ms, score_team0, score_team1, focus_team, team_tag, notes, quality_flags, flag_override, is_flagged_effective, uploaded_by, forensics_json, summary_json, analytics_json, created_at",
      )
      .eq("id", matchId.data)
      .eq("team_id", ctx.teamId)
      .maybeSingle();

    if (error) return reply.code(500).send({ error: error.message });
    if (!match) return reply.code(404).send({ error: "Replay not found" });

    const [povRes, signedRes] = await Promise.all([
      admin
        .from("match_povs")
        .select("id, match_id, sha256, filename, pov_player_uid, uploaded_by, created_at")
        .eq("match_id", match.id)
        .eq("team_id", ctx.teamId)
        .order("created_at", { ascending: true }),
      admin.storage.from(REPLAYS_CREP_BUCKET).createSignedUrl(match.crep_storage_path, 3600),
    ]);

    if (signedRes.error || !signedRes.data?.signedUrl) {
      return reply.code(500).send({ error: "Failed to sign replay stream URL" });
    }

    const nameMap = await resolveProfileNameMap(admin, [
      match.uploaded_by as string | null,
      ...(povRes.data ?? []).map((p) => p.uploaded_by as string | null),
    ]);

    const summary = {
      ...(match.summary_json ?? {}),
      qualityFlags: match.quality_flags ?? [],
      flagOverride: match.flag_override ?? null,
      isFlagged: Boolean(match.is_flagged_effective),
      uploadedByUserId: match.uploaded_by ?? null,
      uploadedByName: match.uploaded_by ? nameMap.get(String(match.uploaded_by)) ?? null : null,
    };

    return {
      matchId: match.id,
      teamId: match.team_id,
      crepVersion: match.crep_version,
      povCount: match.pov_count,
      crepSignedUrl: signedRes.data.signedUrl,
      summary,
      analytics: match.analytics_json,
      forensics: ctx.user.isPlatformAdmin ? match.forensics_json : undefined,
      povs: (povRes.data ?? []).map((p) => ({
        ...p,
        uploadedByUserId: p.uploaded_by ?? null,
        uploadedByName: p.uploaded_by ? nameMap.get(String(p.uploaded_by)) ?? null : null,
      })),
    };
  });

  // 5. Role-locked delete (Captain, Coach, or Platform Admin only)
  fastify.delete<{ Params: { id: string } }>("/api/cloud/replays/:id", async (request, reply) => {
    const ctx = await requireCloudTeamContext(
      request.headers.authorization,
      request.headers["x-team-id"],
      ["captain", "coach"],
    );
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });

    const matchId = uuidSchema.safeParse(request.params.id);
    if (!matchId.success) return reply.code(400).send({ error: "Invalid replay ID" });

    const admin = getAdminSupabaseClient();
    const { data: match } = await admin
      .from("matches")
      .select("id, crep_storage_path, map_name, mode, filename")
      .eq("id", matchId.data)
      .eq("team_id", ctx.teamId)
      .maybeSingle();

    if (!match) return reply.code(404).send({ error: "Replay not found" });

    const { data: povs } = await admin
      .from("match_povs")
      .select("raw_storage_path")
      .eq("match_id", match.id);

    const { error } = await admin.from("matches").delete().eq("id", match.id).eq("team_id", ctx.teamId);
    if (error) return reply.code(500).send({ error: error.message });

    await admin.storage.from(REPLAYS_CREP_BUCKET).remove([match.crep_storage_path]).catch(() => {});
    const rawPaths = (povs ?? []).map((p) => p.raw_storage_path).filter((p): p is string => Boolean(p));
    if (rawPaths.length > 0) {
      await admin.storage.from("replays-raw").remove(rawPaths).catch(() => {});
    }

    await recordTeamAuditLog(admin, {
      teamId: ctx.teamId,
      user: ctx.user,
      actorRole: ctx.role,
      action: "replay.delete",
      entityType: "replay",
      entityId: match.id,
      summary: `Deleted replay ${match.map_name ?? match.filename ?? match.id} (${String(match.mode ?? "").toUpperCase()})`,
      metadata: { filename: match.filename, mapName: match.map_name, mode: match.mode },
    });

    return { ok: true, id: match.id };
  });

  // 6. Fast indexed SQL player stats leaderboard (headshots, K/D, ADR, rating, movement, ping)
  fastify.get("/api/cloud/stats/players", async (request, reply) => {
    const ctx = await requireCloudTeamContext(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });

    const admin = getAdminSupabaseClient();
    const { data: flaggedRows } = await admin
      .from("matches")
      .select("id")
      .eq("team_id", ctx.teamId)
      .eq("is_flagged_effective", true);
    const flaggedIds = new Set((flaggedRows ?? []).map((r) => String(r.id)));

    const { data, error } = await admin
      .from("match_players")
      .select(
        "match_id, player_uid, ign, kills, deaths, assists, damage, shots_hit, headshots, headshot_pct, match_rating, trades_made, untraded_deaths, no_gun_deaths, slides, jumps, distance_m, avg_ping_ms, isp_carrier, device_model",
      )
      .eq("team_id", ctx.teamId)
      .eq("is_bot", false)
      .eq("is_spectator", false);

    if (error) return reply.code(500).send({ error: error.message });

    const byUid = new Map<
      string,
      {
        playerUid: string;
        ign: string;
        matches: number;
        kills: number;
        deaths: number;
        assists: number;
        damage: number;
        shotsHit: number;
        headshots: number;
        ratingSum: number;
        ratingCount: number;
        tradesMade: number;
        untradedDeaths: number;
        noGunDeaths: number;
        slides: number;
        jumps: number;
        pingSum: number;
        pingCount: number;
        ispCarrier: string | null;
        deviceModel: string | null;
      }
    >();

    for (const r of data ?? []) {
      if (flaggedIds.has(String(r.match_id))) continue;
      const uid = String(r.player_uid);
      let cur = byUid.get(uid);
      if (!cur) {
        cur = {
          playerUid: uid,
          ign: String(r.ign),
          matches: 0,
          kills: 0,
          deaths: 0,
          assists: 0,
          damage: 0,
          shotsHit: 0,
          headshots: 0,
          ratingSum: 0,
          ratingCount: 0,
          tradesMade: 0,
          untradedDeaths: 0,
          noGunDeaths: 0,
          slides: 0,
          jumps: 0,
          pingSum: 0,
          pingCount: 0,
          ispCarrier: r.isp_carrier ?? null,
          deviceModel: r.device_model ?? null,
        };
        byUid.set(uid, cur);
      }
      cur.matches += 1;
      cur.kills += Number(r.kills ?? 0);
      cur.deaths += Number(r.deaths ?? 0);
      cur.assists += Number(r.assists ?? 0);
      cur.damage += Number(r.damage ?? 0);
      cur.shotsHit += Number(r.shots_hit ?? 0);
      cur.headshots += Number(r.headshots ?? 0);
      if (r.match_rating !== null && r.match_rating !== undefined) {
        cur.ratingSum += Number(r.match_rating);
        cur.ratingCount += 1;
      }
      cur.tradesMade += Number(r.trades_made ?? 0);
      cur.untradedDeaths += Number(r.untraded_deaths ?? 0);
      cur.noGunDeaths += Number(r.no_gun_deaths ?? 0);
      cur.slides += Number(r.slides ?? 0);
      cur.jumps += Number(r.jumps ?? 0);
      if (r.avg_ping_ms !== null && r.avg_ping_ms !== undefined) {
        cur.pingSum += Number(r.avg_ping_ms);
        cur.pingCount += 1;
      }
      if (!cur.ispCarrier && r.isp_carrier) cur.ispCarrier = r.isp_carrier;
      if (!cur.deviceModel && r.device_model) cur.deviceModel = r.device_model;
    }

    const players = Array.from(byUid.values())
      .map((p) => ({
        playerUid: p.playerUid,
        ign: p.ign,
        matches: p.matches,
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        kd: p.deaths > 0 ? Math.round((p.kills / p.deaths) * 100) / 100 : p.kills,
        adr: p.matches > 0 ? Math.round(p.damage / p.matches) : 0,
        shotsHit: p.shotsHit,
        headshots: p.headshots,
        headshotPct: p.shotsHit > 0 ? Math.round((p.headshots / p.shotsHit) * 10000) / 100 : 0,
        avgRating: p.ratingCount > 0 ? Math.round((p.ratingSum / p.ratingCount) * 100) / 100 : null,
        tradesMade: p.tradesMade,
        untradedDeaths: p.untradedDeaths,
        noGunDeaths: p.noGunDeaths,
        slidesPerMatch: p.matches > 0 ? Math.round((p.slides / p.matches) * 10) / 10 : 0,
        jumpsPerMatch: p.matches > 0 ? Math.round((p.jumps / p.matches) * 10) / 10 : 0,
        avgPingMs: p.pingCount > 0 ? Math.round(p.pingSum / p.pingCount) : null,
        ispCarrier: p.ispCarrier,
        deviceModel: p.deviceModel,
      }))
      .sort((a, b) => (b.avgRating ?? 0) - (a.avgRating ?? 0));

    return { players };
  });

  // 7. Fast indexed SQL event & action-sequence lookup
  fastify.get("/api/cloud/stats/events", async (request, reply) => {
    const ctx = await requireCloudTeamContext(request.headers.authorization, request.headers["x-team-id"]);
    if ("status" in ctx) return reply.code(ctx.status).send({ error: ctx.error });

    const q = eventsQuerySchema.parse(request.query);
    const admin = getAdminSupabaseClient();
    let query = admin
      .from("match_events")
      .select("id, match_id, t_ms, round_index, event_type, actor_uid, target_uid, weapon_id, is_headshot, damage_amount, distance_m, death_reason, x, y, z")
      .eq("team_id", ctx.teamId)
      .order("t_ms", { ascending: true })
      .limit(q.limit);

    if (q.matchId) query = query.eq("match_id", q.matchId);
    if (q.eventType) query = query.eq("event_type", q.eventType);
    if (q.actorUid) query = query.eq("actor_uid", q.actorUid);
    if (q.targetUid) query = query.eq("target_uid", q.targetUid);
    if (q.deathReason) query = query.eq("death_reason", q.deathReason);
    if (q.headshotOnly) query = query.eq("is_headshot", true);

    const { data, error } = await query;
    if (error) return reply.code(500).send({ error: error.message });
    return { events: data ?? [] };
  });
};
