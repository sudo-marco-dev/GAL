import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  analyzeGunfights,
  analyzeHardpoint,
  analyzeMatchRating,
  analyzeSnD,
  analyzeUtility,
} from "@codm/analytics";
import type { MatchReplayV1, TeamId } from "@codm/replay-parser";
import type { AppDatabase } from "../db.js";
import type { ObjectiveMetricKey, ObjectiveRecord } from "../types.js";

export interface DevelopmentRouteDeps {
  db: AppDatabase;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function getFocusTeam(replay: MatchReplayV1): TeamId {
  for (const id of replay.meta.povPlayerIds) {
    const p = replay.players.find((pl) => pl.id === id);
    if (p && !p.isSpectator) return p.team;
  }
  const pov = replay.players.find((pl) => pl.isPov && !pl.isSpectator);
  return pov?.team ?? 0;
}

function evaluateMetricForReplay(
  replay: MatchReplayV1,
  metricKey: ObjectiveMetricKey,
): number | null {
  const focusTeam = getFocusTeam(replay);

  if (metricKey === "untraded_isolated_pct" || metricKey === "no_gun_deaths" || metricKey === "kd") {
    const gf = analyzeGunfights(replay);
    const ts = gf.teams[focusTeam];
    if (metricKey === "untraded_isolated_pct") {
      return ts.deaths > 0 ? round2((ts.untradedIsolatedDeaths / ts.deaths) * 100) : 0;
    }
    if (metricKey === "no_gun_deaths") {
      return ts.noGunDeaths;
    }
    return ts.kd;
  }

  if (metricKey === "utility_pressure_pct") {
    const ut = analyzeUtility(replay);
    return ut.teams[focusTeam].pressurePct;
  }

  if (metricKey === "hp_3rd_arrival_sec") {
    if (replay.meta.mode !== "hardpoint") return null;
    const hp = analyzeHardpoint(replay);
    const ms = hp.avgThirdArrivalMs[focusTeam];
    return ms !== null ? round2(ms / 1000) : null;
  }

  if (metricKey === "snd_first_blood_win_pct") {
    if (replay.meta.mode !== "snd") return null;
    const snd = analyzeSnD(replay);
    return snd.firstBloodWinRate[focusTeam];
  }

  if (metricKey === "match_rating") {
    const mr = analyzeMatchRating(replay);
    const pov = mr.players.find((p) => replay.meta.povPlayerIds.includes(p.playerId));
    if (pov) return pov.rating;
    const teamPlayers = mr.players.filter((p) => p.team === focusTeam);
    if (teamPlayers.length === 0) return null;
    return round2(teamPlayers.reduce((s, p) => s + p.rating, 0) / teamPlayers.length);
  }

  return null;
}

function evaluateObjectiveHistory(
  obj: ObjectiveRecord,
  allReplays: Array<{ meta: { id: string; mapName: string; mode: string; recordedAt: number }; replay: MatchReplayV1 }>,
) {
  const matching = allReplays
    .filter((r) => {
      if (r.meta.mode === "training") return false;
      if (obj.scopeMode !== "all" && r.meta.mode !== obj.scopeMode) return false;
      return true;
    })
    .slice(0, 5); // DB returns newest first; take last 5 maps

  const points: Array<{
    replayId: string;
    mapName: string;
    mode: string;
    recordedAt: number;
    value: number;
    met: boolean;
  }> = [];

  for (const item of [...matching].reverse()) {
    const val = evaluateMetricForReplay(item.replay, obj.metricKey);
    if (val === null) continue;
    const met = obj.comparator === "lte" ? val <= obj.targetValue : val >= obj.targetValue;
    points.push({
      replayId: item.meta.id,
      mapName: item.meta.mapName,
      mode: item.meta.mode,
      recordedAt: item.meta.recordedAt,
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

  // --- Personal Objectives ---

  fastify.get("/api/objectives", async () => {
    const objs = db.listObjectives();
    const replays = db.listAllReplaysFull();
    return {
      objectives: objs.map((obj) => evaluateObjectiveHistory(obj, replays)),
    };
  });

  fastify.post("/api/objectives", async (request, reply) => {
    const body = z
      .object({
        title: z.string().trim().min(1).max(160),
        metricKey: z.enum([
          "untraded_isolated_pct",
          "utility_pressure_pct",
          "no_gun_deaths",
          "hp_3rd_arrival_sec",
          "snd_first_blood_win_pct",
          "match_rating",
          "kd",
        ]),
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
    const replays = db.listAllReplaysFull();
    return reply.code(201).send({
      objective: evaluateObjectiveHistory(obj, replays),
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
    const replays = db.listAllReplaysFull();
    return { objective: evaluateObjectiveHistory(updated, replays) };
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

    // Pair daily Match Ratings with check-in logs
    const ratingByDate = new Map<string, number[]>();
    for (const r of db.listAllReplaysFull()) {
      if (r.meta.mode === "training") continue;
      const dateStr = new Date(r.meta.recordedAt || r.meta.createdAt).toISOString().slice(0, 10);
      const val = evaluateMetricForReplay(r.replay, "match_rating");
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
};
