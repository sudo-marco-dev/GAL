import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  aggregateUtilityMeta,
  analyzeControl,
  analyzeGunfights,
  analyzeHardpoint,
  analyzeHardpointSpawns,
  analyzeMapControl,
  analyzeMatchDebrief,
  analyzeMatchRating,
  analyzeScouting,
  analyzeSnD,
  analyzeSpawnRelay,
  analyzeUtility,
  buildHeatmap,
  formatDebriefMarkdown,
} from "@codm/analytics";
import type { GameMode, MatchReplayV1 } from "@codm/replay-parser";
import type { AppDatabase } from "../db.js";

export interface AnalyticsRouteDeps {
  db: AppDatabase;
}

const overviewQuerySchema = z.object({
  mapId: z.coerce.number().int().optional(),
  mode: z.enum(["hardpoint", "snd", "control", "training", "unknown"]).optional(),
  roomType: z.enum(["custom", "ranked", "training", "all"]).optional(),
  opponent: z.string().trim().min(1).optional(),
  scrimId: z.string().trim().min(1).optional(),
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
});

const replayAnalyticsQuerySchema = z.object({
  includeBots: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
});

const heatmapBodySchema = z.object({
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
});

function parseTimestampFilter(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const asNum = Number(raw);
  if (Number.isFinite(asNum)) return asNum;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface PlayerAggregateStats {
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
  trades: number;
  tradedDeaths: number;
  untradedIsolatedDeaths: number;
  spawnKills: number;
  noGunDeaths: number;
  objectiveTicks: number;
  hillTimeMs: number;
  avgRating: number;
  avgMapControlPct: number;
}

export interface ZoneWinBreakdownEntry {
  mapId: number;
  mapName: string;
  mode: GameMode;
  zoneLabel: string;
  played: number;
  wins: number;
  losses: number;
  winRate: number;
}

export const analyticsRoutes: FastifyPluginAsync<AnalyticsRouteDeps> = async (fastify, opts) => {
  const { db } = opts;

  fastify.get("/api/analytics/overview", async (request) => {
    const q = overviewQuerySchema.parse(request.query);
    const includeTraining = q.includeTraining || q.mode === "training";
    const includeBots = q.includeBots ?? includeTraining;
    const fromMs = parseTimestampFilter(q.from);
    const toMs = parseTimestampFilter(q.to);

    const scrimMap = new Map(db.listScrims().map((s) => [s.id, s]));
    const allReplays = db.listAllReplaysFull();
    const roomCounts = {
      custom: allReplays.filter((r) => r.meta.mode !== "training" && (r.meta.roomType ?? "custom") === "custom").length,
      ranked: allReplays.filter((r) => r.meta.mode !== "training" && r.meta.roomType === "ranked").length,
      training: allReplays.filter((r) => r.meta.mode === "training" || r.meta.roomType === "training").length,
    };

    const filtered = allReplays.filter(({ meta, replay }) => {
      if (!includeTraining && meta.mode === "training") return false;
      if (q.mode && meta.mode !== q.mode) return false;
      if (q.roomType && q.roomType !== "all" && (meta.roomType ?? "custom") !== q.roomType) return false;
      if (q.mapId !== undefined && meta.mapId !== q.mapId) return false;
      if (q.scrimId && meta.scrimId !== q.scrimId) return false;
      if (fromMs !== undefined && meta.recordedAt < fromMs) return false;
      if (toMs !== undefined && meta.recordedAt > toMs) return false;
      if (q.opponent) {
        const scrim = meta.scrimId ? scrimMap.get(meta.scrimId) : undefined;
        const oppHaystack = `${scrim?.opponent ?? ""} ${scrim?.name ?? ""}`.toLowerCase();
        if (!oppHaystack.includes(q.opponent.toLowerCase())) return false;
      }
      // If replay has no human players and bots are excluded, skip unless includeBots is true
      if (!includeBots) {
        const hasHuman = replay.players.some((p) => !p.isSpectator && !p.isBot);
        if (!hasHuman) return false;
      }
      return true;
    });

    let wins = 0;
    let losses = 0;
    let draws = 0;

    const modeMap = new Map<
      GameMode,
      { mode: GameMode; matches: number; wins: number; winRate: number }
    >();
    const mapMap = new Map<
      number,
      { mapId: number; mapName: string; matches: number; wins: number; winRate: number }
    >();

    const playerAgg = new Map<
      string,
      PlayerAggregateStats & { adrSum: number; ratingSum: number; ratingN: number; mcSum: number; mcN: number }
    >();
    const zoneMap = new Map<string, ZoneWinBreakdownEntry>();

    for (const { meta, replay } of filtered) {
      const povId = replay.meta.povPlayerIds[0];
      const povPlayer = povId ? replay.players.find((p) => p.id === povId) : undefined;
      const povTeam = povPlayer?.team ?? 0;
      const oppTeam = povTeam === 0 ? 1 : 0;
      const won = replay.meta.finalScore[povTeam] > replay.meta.finalScore[oppTeam];
      const lost = replay.meta.finalScore[povTeam] < replay.meta.finalScore[oppTeam];

      if (won) wins++;
      else if (lost) losses++;
      else draws++;

      const modeEntry = modeMap.get(meta.mode) ?? {
        mode: meta.mode,
        matches: 0,
        wins: 0,
        winRate: 0,
      };
      modeEntry.matches += 1;
      if (won) modeEntry.wins += 1;
      modeMap.set(meta.mode, modeEntry);

      const mapEntry = mapMap.get(meta.mapId) ?? {
        mapId: meta.mapId,
        mapName: meta.mapName,
        matches: 0,
        wins: 0,
        winRate: 0,
      };
      mapEntry.matches += 1;
      if (won) mapEntry.wins += 1;
      mapMap.set(meta.mapId, mapEntry);

      const gunfights = analyzeGunfights(replay, { includeBots });
      const ratingRes = analyzeMatchRating(replay, { includeBots });
      const mcRes = analyzeMapControl(replay, { focusTeam: povTeam, includeBots });
      const hpRes = meta.mode === "hardpoint" ? analyzeHardpoint(replay, { includeBots }) : null;
      const ctrlRes = meta.mode === "control" ? analyzeControl(replay, { includeBots }) : null;
      const hpZonePresenceByPlayer = new Map(
        (hpRes?.playerZonePresence ?? []).map((pz) => [pz.playerId, pz.onHillMs]),
      );
      const ratingByPlayer = new Map(ratingRes.players.map((rp) => [rp.playerId, rp.rating]));

      if (hpRes) {
        for (const rot of hpRes.rotations) {
          const zKey = `${meta.mapId}|hardpoint|${rot.label}`;
          const ze = zoneMap.get(zKey) ?? {
            mapId: meta.mapId,
            mapName: meta.mapName,
            mode: "hardpoint",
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
      } else if (ctrlRes) {
        for (const cr of ctrlRes.rounds) {
          for (const z of [cr.zoneA, cr.zoneB]) {
            const zKey = `${meta.mapId}|control|Zone ${z.zone}`;
            const ze = zoneMap.get(zKey) ?? {
              mapId: meta.mapId,
              mapName: meta.mapName,
              mode: "control",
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

      const rawPlayerById = new Map(replay.players.map((p) => [p.id, p]));

      for (const pm of gunfights.players) {
        if (!includeBots && pm.isBot) continue;
        const rawP = rawPlayerById.get(pm.playerId);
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
        const pWon = replay.meta.finalScore[pm.team] > replay.meta.finalScore[pm.team === 0 ? 1 : 0];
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
        existing.objectiveTicks += rawP?.stats.objectiveTicks ?? 0;
        existing.hillTimeMs += hpZonePresenceByPlayer.get(pm.playerId) ?? 0;
        const rVal = ratingByPlayer.get(pm.playerId);
        if (rVal !== undefined) {
          existing.ratingSum += rVal;
          existing.ratingN += 1;
        }
        if (mcRes.hasAxis) {
          existing.mcSum += mcRes.teamSharePct[pm.team];
          existing.mcN += 1;
        }
        playerAgg.set(pm.playerId, existing);
      }
    }

    const matchCount = filtered.length;
    const winRate = matchCount > 0 ? round2((wins / matchCount) * 100) : 0;

    const modeBreakdown = Array.from(modeMap.values()).map((m) => ({
      ...m,
      winRate: m.matches > 0 ? round2((m.wins / m.matches) * 100) : 0,
    }));

    const mapBreakdown = Array.from(mapMap.values()).map((m) => ({
      ...m,
      winRate: m.matches > 0 ? round2((m.wins / m.matches) * 100) : 0,
    }));

    const zoneBreakdown = Array.from(zoneMap.values())
      .map((z) => ({
        ...z,
        winRate: z.played > 0 ? round2((z.wins / z.played) * 100) : 0,
      }))
      .sort((a, b) => a.mapName.localeCompare(b.mapName) || a.zoneLabel.localeCompare(b.zoneLabel));

    const players: PlayerAggregateStats[] = Array.from(playerAgg.values())
      .map(({ adrSum, ratingSum, ratingN, mcSum, mcN, ...rest }) => ({
        ...rest,
        kd: rest.deaths > 0 ? round2(rest.kills / rest.deaths) : rest.kills,
        headshotPct: rest.shotsHit > 0 ? round2((rest.headshots / rest.shotsHit) * 100) : 0,
        adr: rest.matches > 0 ? round2(adrSum / rest.matches) : 0,
        avgRating: ratingN > 0 ? round2(ratingSum / ratingN) : 0,
        avgMapControlPct: mcN > 0 ? round2(mcSum / mcN) : 0,
      }))
      .sort((a, b) => b.kills - a.kills || b.kd - a.kd);

    return {
      matchCount,
      wins,
      losses,
      draws,
      winRate,
      includeTraining,
      includeBots,
      roomType: q.roomType ?? "all",
      roomCounts,
      modeBreakdown,
      mapBreakdown,
      zoneBreakdown,
      players,
    };
  });

  fastify.get<{ Params: { id: string } }>(
    "/api/analytics/replay/:id",
    async (request, reply) => {
      const q = replayAnalyticsQuerySchema.parse(request.query);
      const record = db.getReplayFullById(request.params.id);
      if (!record) {
        return reply.code(404).send({ error: "Replay not found" });
      }

      const replay = record.replay;
      const gunfights = analyzeGunfights(replay, { includeBots: q.includeBots });
      const mapControl = analyzeMapControl(replay, { includeBots: q.includeBots });
      const spawnRelay =
        replay.meta.mode === "hardpoint"
          ? analyzeSpawnRelay(replay, { includeBots: q.includeBots })
          : undefined;
      const rating = analyzeMatchRating(replay, { includeBots: q.includeBots });
      const utility = analyzeUtility(replay, { includeBots: q.includeBots });

      let modeAnalytics: unknown = null;
      let hardpoint = undefined;
      let snd = undefined;
      let control = undefined;

      if (replay.meta.mode === "hardpoint") {
        hardpoint = analyzeHardpoint(replay, { includeBots: q.includeBots });
        modeAnalytics = hardpoint;
      } else if (replay.meta.mode === "snd") {
        snd = analyzeSnD(replay, { includeBots: q.includeBots });
        modeAnalytics = snd;
      } else if (replay.meta.mode === "control") {
        control = analyzeControl(replay, { includeBots: q.includeBots });
        modeAnalytics = control;
      }

      return {
        id: record.meta.id,
        mode: replay.meta.mode,
        roomType: replay.meta.roomType ?? "custom",
        gunfights,
        mapControl,
        ...(spawnRelay ? { spawnRelay } : {}),
        rating,
        utility,
        modeAnalytics,
        ...(hardpoint ? { hardpoint } : {}),
        ...(snd ? { snd } : {}),
        ...(control ? { control } : {}),
      };
    },
  );

  fastify.post("/api/analytics/heatmap", async (request) => {
    const body = heatmapBodySchema.parse(request.body);
    let replays: MatchReplayV1[];

    if (body.replayIds && body.replayIds.length > 0) {
      replays = body.replayIds
        .map((id) => db.getReplayFullById(id)?.replay)
        .filter((r): r is MatchReplayV1 => r !== undefined);
    } else {
      replays = db.listAllReplaysFull().map((r) => r.replay);
    }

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

  fastify.get<{ Params: { id: string } }>(
    "/api/analytics/debrief/:id",
    async (request, reply) => {
      const q = z
        .object({
          focusTeam: z.coerce.number().int().min(0).max(1).optional(),
          includeBots: z
            .enum(["true", "false", "1", "0"])
            .optional()
            .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
          format: z.enum(["json", "markdown"]).optional().default("json"),
        })
        .parse(request.query);

      const record = db.getReplayFullById(request.params.id);
      if (!record) {
        return reply.code(404).send({ error: "Replay not found" });
      }

      const debrief = analyzeMatchDebrief(record.replay, {
        focusTeam: q.focusTeam as 0 | 1 | undefined,
        includeBots: q.includeBots,
      });

      if (q.format === "markdown") {
        return reply
          .header("Content-Type", "text/markdown; charset=utf-8")
          .header(
            "Content-Disposition",
            `attachment; filename="debrief-${record.meta.mapId}-${record.meta.mode}.md"`,
          )
          .send(formatDebriefMarkdown(debrief));
      }

      return { id: record.meta.id, debrief };
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/analytics/utility/:id",
    async (request, reply) => {
      const q = replayAnalyticsQuerySchema.parse(request.query);
      const record = db.getReplayFullById(request.params.id);
      if (!record) {
        return reply.code(404).send({ error: "Replay not found" });
      }
      return {
        id: record.meta.id,
        utility: analyzeUtility(record.replay, { includeBots: q.includeBots }),
      };
    },
  );

  fastify.get("/api/analytics/utility", async (request) => {
    const q = z
      .object({
        mapId: z.coerce.number().int().optional(),
        mode: z.enum(["hardpoint", "snd", "control", "training", "unknown"]).optional(),
        scrimId: z.string().trim().min(1).optional(),
        includeBots: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
      })
      .parse(request.query);

    const replays = db
      .listAllReplaysFull()
      .filter((r) => {
        if (q.mapId !== undefined && r.meta.mapId !== q.mapId) return false;
        if (q.mode !== undefined && r.meta.mode !== q.mode) return false;
        if (q.scrimId !== undefined && r.meta.scrimId !== q.scrimId) return false;
        return true;
      })
      .map((r) => r.replay);

    return aggregateUtilityMeta(replays, { includeBots: q.includeBots });
  });

  fastify.post("/api/analytics/spawns", async (request) => {
    const body = z
      .object({
        replayIds: z.array(z.string().min(1)).optional(),
        mapId: z.coerce.number().int().optional(),
        hillIndex: z.coerce.number().int().min(1).max(6).optional(),
        timing: z.enum(["all", "first_15s", "mid", "last_15s"]).optional().default("all"),
        team: z.union([z.literal(0), z.literal(1), z.literal("all")]).optional().default("all"),
        includeBots: z.boolean().optional(),
      })
      .parse(request.body ?? {});

    const replays =
      body.replayIds && body.replayIds.length > 0
        ? body.replayIds
            .map((id) => db.getReplayFullById(id)?.replay)
            .filter((r): r is MatchReplayV1 => r !== undefined)
        : db.listAllReplaysFull().map((r) => r.replay);

    return analyzeHardpointSpawns(replays, {
      mapId: body.mapId,
      hillIndex: body.hillIndex,
      timing: body.timing,
      team: body.team,
      includeBots: body.includeBots,
    });
  });

  fastify.get("/api/analytics/scouting", async (request) => {
    const q = z
      .object({
        opponentKey: z.string().trim().min(1).optional(),
        mapId: z.coerce.number().int().optional(),
        focusTeam: z.coerce.number().int().min(0).max(1).optional(),
        focusClanTag: z.string().trim().min(1).optional(),
        includeBots: z
          .enum(["true", "false", "1", "0"])
          .optional()
          .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
      })
      .parse(request.query);

    const replays = db.listAllReplaysFull().map((r) => r.replay);
    return analyzeScouting(replays, {
      opponentKey: q.opponentKey,
      mapId: q.mapId,
      focusTeam: q.focusTeam as 0 | 1 | undefined,
      focusClanTag: q.focusClanTag,
      includeBots: q.includeBots,
    });
  });
};
