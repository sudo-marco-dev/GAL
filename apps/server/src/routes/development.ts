import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { evaluateMetricForPlayerOrTeam, type CachedReplayAnalysis } from "@codm/analytics";
import type { AppDatabase } from "../db.js";
import { queryCachedSnapshots, ServerResponseCache } from "../services/analytics-cache.js";
import type { CachedReplayAnalyticsV1, ObjectiveRecord, ReplaySummary } from "../types.js";

export interface DevelopmentRouteDeps {
  db: AppDatabase;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const ALL_OBJECTIVE_METRICS = [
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

function evaluateObjectiveHistoryFromSnapshots(
  obj: ObjectiveRecord,
  db: AppDatabase,
) {
  const persp = db.getActivePerspective();
  const focusPlayerId = persp.playerId ?? undefined;

  const snapItems = queryCachedSnapshots(db, {
    includeTraining: false,
    focusPlayerId,
    mode: obj.scopeMode !== "all" ? obj.scopeMode : undefined,
    limit: 5,
  });
  const snapById = new Map(snapItems.map((i) => [i.id, i]));
  const fullItems = db.queryReplaysFull({
    includeTraining: false,
    focusPlayerId,
    mode: obj.scopeMode !== "all" ? obj.scopeMode : undefined,
    limit: 5,
  });

  const points: Array<{
    replayId: string;
    mapName: string;
    mode: string;
    recordedAt: number;
    value: number;
    met: boolean;
  }> = [];

  for (const item of [...fullItems].reverse()) {
    const snap = snapById.get(item.meta.id)?.snapshot;
    const precomputed: CachedReplayAnalysis | undefined = snap
      ? {
          gunfights: snap.gunfights,
          rating: snap.rating,
          utility: snap.utility,
          hardpoint: snap.hardpoint ?? null,
          snd: snap.snd ?? null,
          control: snap.control ?? null,
        }
      : undefined;

    const val = evaluateMetricForPlayerOrTeam(
      item.replay,
      obj.metricKey,
      { playerId: focusPlayerId, focusTeam: item.summary.focusTeam },
      precomputed,
    );
    if (val === null) continue;
    const met = obj.comparator === "lte" ? val <= obj.targetValue : val >= obj.targetValue;
    points.push({
      replayId: item.summary.id,
      mapName: item.summary.mapName,
      mode: item.summary.mode,
      recordedAt: item.summary.recordedAt,
      value: val,
      met,
    });
  }

  const metCount = points.filter((p) => p.met).length;
  const currentAvg =
    points.length > 0 ? round2(points.reduce((s, p) => s + p.value, 0) / points.length) : null;

  return {
    ...obj,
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

export const developmentRoutes: FastifyPluginAsync<DevelopmentRouteDeps> = async (
  fastify,
  opts,
) => {
  const { db } = opts;
  const responseCache = new ServerResponseCache(32);

  // --- Personal Objectives ---

  fastify.get("/api/objectives", async () => {
    const cacheKey = `${db.getMutationVersion()}|objectives`;
    return responseCache.getOrCompute(cacheKey, () => {
      const objs = db.listObjectives();
      return {
        objectives: objs.map((obj) => evaluateObjectiveHistoryFromSnapshots(obj, db)),
      };
    });
  });

  fastify.post("/api/objectives", async (request, reply) => {
    const body = z
      .object({
        title: z.string().trim().min(1).max(160),
        metricKey: z.enum(ALL_OBJECTIVE_METRICS),
        targetValue: z.number(),
        comparator: z.enum(["lte", "gte"]),
        scopeMode: z.enum(["all", "hardpoint", "snd", "control"]).optional().default("all"),
        notes: z.string().max(500).nullable().optional(),
      })
      .parse(request.body);

    const obj: ObjectiveRecord = {
      id: randomUUID(),
      title: body.title,
      metricKey: body.metricKey,
      targetValue: body.targetValue,
      comparator: body.comparator,
      scopeMode: body.scopeMode,
      notes: body.notes ?? null,
      active: true,
      createdAt: Date.now(),
    };
    db.insertObjective(obj);
    return reply.code(201).send({
      objective: evaluateObjectiveHistoryFromSnapshots(obj, db),
    });
  });

  fastify.patch<{ Params: { id: string } }>("/api/objectives/:id", async (request, reply) => {
    const body = z
      .object({
        active: z.boolean().optional(),
        targetValue: z.number().optional(),
        title: z.string().trim().min(1).max(160).optional(),
        notes: z.string().max(500).nullable().optional(),
      })
      .parse(request.body);
    const updated = db.updateObjective(request.params.id, body);
    if (!updated) return reply.code(404).send({ error: "Objective not found" });
    return { objective: evaluateObjectiveHistoryFromSnapshots(updated, db) };
  });

  fastify.delete<{ Params: { id: string } }>("/api/objectives/:id", async (request, reply) => {
    const deleted = db.deleteObjective(request.params.id);
    if (!deleted) return reply.code(404).send({ error: "Objective not found" });
    return { deleted: true, id: request.params.id };
  });

  // --- Playbook Strats & Map Callouts ---

  fastify.get("/api/strats", async (request) => {
    const q = z
      .object({
        mapId: z.string().trim().min(1).optional(),
        mode: z.string().trim().min(1).optional(),
      })
      .parse(request.query);
    return { strats: db.listStrats({ mapId: q.mapId, mode: q.mode }) };
  });

  fastify.post("/api/strats", async (request, reply) => {
    const body = z
      .object({
        id: z.string().trim().min(1).optional(),
        mapId: z.string().trim().min(1),
        mode: z.enum(["hardpoint", "snd", "control", "general"]).optional().default("hardpoint"),
        title: z.string().trim().min(1).max(160),
        side: z.string().trim().max(40).nullable().optional(),
        tags: z.array(z.string().trim().min(1).max(40)).optional().default([]),
        strokes: z.array(z.unknown()).optional().default([]),
        notes: z.string().max(2000).nullable().optional(),
      })
      .parse(request.body);

    const saved = db.upsertStrat({
      id: body.id ?? randomUUID(),
      mapId: body.mapId,
      mode: body.mode,
      title: body.title,
      side: body.side ?? null,
      tags: body.tags,
      strokes: body.strokes,
      notes: body.notes ?? null,
      updatedAt: Date.now(),
    });
    return reply.code(body.id ? 200 : 201).send({ strat: saved });
  });

  fastify.delete<{ Params: { id: string } }>("/api/strats/:id", async (request, reply) => {
    const deleted = db.deleteStrat(request.params.id);
    if (!deleted) return reply.code(404).send({ error: "Strat not found" });
    return { deleted: true, id: request.params.id };
  });

  fastify.get("/api/callouts", async (request) => {
    const q = z
      .object({
        mapId: z.string().trim().min(1).optional(),
      })
      .parse(request.query);
    return { callouts: db.listCallouts(q.mapId) };
  });

  fastify.post("/api/callouts", async (request, reply) => {
    const body = z
      .object({
        mapId: z.string().trim().min(1),
        name: z.string().trim().min(1).max(60),
        x: z.number(),
        z: z.number(),
        color: z.string().trim().max(30).nullable().optional(),
      })
      .parse(request.body);

    const created = db.insertCallout({
      id: randomUUID(),
      mapId: body.mapId,
      name: body.name,
      x: body.x,
      z: body.z,
      color: body.color ?? "#38bdf8",
      createdAt: Date.now(),
    });
    return reply.code(201).send({ callout: created });
  });

  fastify.delete<{ Params: { id: string } }>("/api/callouts/:id", async (request, reply) => {
    const deleted = db.deleteCallout(request.params.id);
    if (!deleted) return reply.code(404).send({ error: "Callout not found" });
    return { deleted: true, id: request.params.id };
  });

  // --- Daily Mental Check-in & Mental x Match Rating Correlation ---

  fastify.get("/api/mental", async () => {
    const cacheKey = `${db.getMutationVersion()}|mental`;
    return responseCache.getOrCompute(cacheKey, () => {
      const logs = db.listMentalLogs();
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
                last7.reduce(
                  (s, l) => s + (l.energy + l.sleep + l.mood + (11 - l.stress)) / 4,
                  0,
                ) / last7.length,
              ),
            }
          : null;

      // Pair daily Match Ratings with check-in logs using precomputed snapshots
      const ratingByDate = new Map<string, number[]>();
      const perspPlayerId = db.getActivePerspective().playerId;
      for (const item of queryCachedSnapshots(db, { includeTraining: false, focusPlayerId: perspPlayerId ?? undefined })) {
        const dateStr = new Date(item.summary.recordedAt || item.summary.createdAt)
          .toISOString()
          .slice(0, 10);
        const target =
          (perspPlayerId
            ? item.snapshot.rating.players.find((p) => p.playerId === perspPlayerId)
            : undefined) ??
          item.snapshot.rating.players.find((p) => item.summary.povPlayerIds.includes(p.playerId));
        const val =
          target?.rating ??
          (() => {
            const ft = item.summary.focusTeam ?? item.snapshot.focusTeam;
            const teamPlayers = item.snapshot.rating.players.filter((p) => p.team === ft);
            return teamPlayers.length > 0
              ? round2(teamPlayers.reduce((s, p) => s + p.rating, 0) / teamPlayers.length)
              : null;
          })();
        if (val !== null) {
          const arr = ratingByDate.get(dateStr) ?? [];
          arr.push(val);
          ratingByDate.set(dateStr, arr);
        }
      }

    const correlationSeries = [...logs]
      .reverse()
      .map((l) => {
        const ratings = ratingByDate.get(l.loggedDate) ?? [];
        const avgMatchRating =
          ratings.length > 0
            ? round2(ratings.reduce((s, v) => s + v, 0) / ratings.length)
            : null;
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

      return {
        logs,
        rolling7d,
        correlationR,
        correlationSeries,
      };
    });
  });

  fastify.post("/api/mental", async (request, reply) => {
    const body = z
      .object({
        loggedDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        energy: z.number().int().min(1).max(10),
        sleep: z.number().int().min(1).max(10),
        stress: z.number().int().min(1).max(10),
        mood: z.number().int().min(1).max(10),
        notes: z.string().max(500).nullable().optional(),
      })
      .parse(request.body);

    const loggedDate = body.loggedDate ?? new Date().toISOString().slice(0, 10);
    const saved = db.upsertMentalLog({
      id: randomUUID(),
      loggedDate,
      energy: body.energy,
      sleep: body.sleep,
      stress: body.stress,
      mood: body.mood,
      notes: body.notes ?? null,
      createdAt: Date.now(),
    });
    return reply.code(201).send({ log: saved });
  });

  fastify.delete<{ Params: { id: string } }>("/api/mental/:id", async (request, reply) => {
    const deleted = db.deleteMentalLog(request.params.id);
    if (!deleted) return reply.code(404).send({ error: "Mental log not found" });
    return { deleted: true, id: request.params.id };
  });

  // --- Post-Session Reviews ---

  fastify.get("/api/reviews", async (request) => {
    const q = z
      .object({
        sessionKey: z.string().trim().min(1).optional(),
      })
      .parse(request.query);
    return { reviews: db.listSessionReviews(q.sessionKey) };
  });

  fastify.post("/api/reviews", async (request, reply) => {
    const body = z
      .object({
        id: z.string().trim().min(1).optional(),
        sessionKey: z.string().trim().min(1).max(160),
        scrimId: z.string().trim().min(1).nullable().optional(),
        reviewerName: z.string().trim().min(1).max(80),
        focusPlayerId: z.string().trim().min(1).nullable().optional(),
        stars: z.number().int().min(1).max(5),
        comms: z.number().int().min(1).max(5),
        teamwork: z.number().int().min(1).max(5),
        mental: z.number().int().min(1).max(5),
        aim: z.number().int().min(1).max(5),
        notes: z.string().max(2000).nullable().optional(),
      })
      .parse(request.body);

    const now = Date.now();
    const saved = db.upsertSessionReview({
      id: body.id ?? randomUUID(),
      sessionKey: body.sessionKey,
      scrimId: body.scrimId ?? null,
      reviewerName: body.reviewerName,
      focusPlayerId: body.focusPlayerId ?? null,
      stars: body.stars,
      comms: body.comms,
      teamwork: body.teamwork,
      mental: body.mental,
      aim: body.aim,
      notes: body.notes ?? null,
      createdAt: now,
      updatedAt: now,
    });
    return reply.code(201).send({ review: saved });
  });

  fastify.delete<{ Params: { id: string } }>("/api/reviews/:id", async (request, reply) => {
    const deleted = db.deleteSessionReview(request.params.id);
    if (!deleted) return reply.code(404).send({ error: "Review not found" });
    return { deleted: true, id: request.params.id };
  });
};
