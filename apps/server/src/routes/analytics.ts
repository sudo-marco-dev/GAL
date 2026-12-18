import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  aggregateUtilityMeta,
  analyzeCoaching,
  analyzeControl,
  analyzeGunfights,
  analyzeHardpoint,
  analyzeHardpointSpawns,
  analyzeMapControl,
  analyzeMatchDebrief,
  analyzeMatchRating,
  analyzePlayerProfile,
  analyzeScouting,
  analyzeSessionDebrief,
  analyzeSnD,
  analyzeSpawnRelay,
  analyzeUtility,
  buildHeatmap,
  formatDebriefMarkdown,
  resolveFocusTeamForReplay,
  type CachedReplayAnalysis,
  type LoadoutMetaEntry,
  type MultiMatchUtilitySummary,
  type ObjectiveMetricKey,
  type ReplayInputEntry,
  type UtilityAnalysis,
  type UtilityLoadoutMeta,
} from "@codm/analytics";
import { getTacticalMapById } from "@codm/maps";
import type { GameMode, MatchReplayV1, TeamId } from "@codm/replay-parser";
import type { AppDatabase } from "../db.js";
import type { CachedReplayAnalyticsV1, ReplaySummary } from "../types.js";
import {
  getOrComputeReplaySnapshot,
  queryCachedSnapshots,
  ServerResponseCache,
} from "../services/analytics-cache.js";
import {
  renderDebriefPngChunks,
  renderDebriefReportBuffer,
  type PdfReportInput,
} from "../services/pdf-report.js";

function toPrecomputedAnalysis(
  snapshot: CachedReplayAnalyticsV1 | null | undefined,
): CachedReplayAnalysis | undefined {
  if (!snapshot) return undefined;
  return {
    gunfights: snapshot.gunfights,
    rating: snapshot.rating,
    utility: snapshot.utility,
    hardpoint: snapshot.hardpoint ?? null,
    snd: snapshot.snd ?? null,
    control: snapshot.control ?? null,
    mapControl: snapshot.mapControl ?? null,
    spawnRelay: snapshot.spawnRelay ?? null,
  };
}

function resolveActiveFocusContext(
  db: AppDatabase,
  opts?: { teamTag?: string; rosterId?: string; focusPlayerId?: string },
): {
  focusPlayerIds: string[];
  focusClanTag?: string;
  focusRosterName?: string;
} {
  const persp = db.getActivePerspective();
  const explicitRoster = opts?.rosterId ? db.getRosterById(opts.rosterId) : null;
  const tagRoster =
    opts?.teamTag?.startsWith("roster:") ? db.getRosterById(opts.teamTag.slice("roster:".length)) : null;
  const activeRoster =
    explicitRoster ??
    tagRoster ??
    (persp.rosterId ? db.getRosterById(persp.rosterId) : null) ??
    db.listRosters().find((r) => r.isDefault) ??
    null;

  const focusPlayerIds = Array.from(
    new Set(
      [
        ...(activeRoster?.anchorPlayerId ? [activeRoster.anchorPlayerId] : []),
        ...(activeRoster?.memberIds ?? []),
        ...(opts?.focusPlayerId ? [opts.focusPlayerId] : []),
        ...(persp.playerId ? [persp.playerId] : []),
      ].filter(Boolean),
    ),
  );

  const focusClanTag =
    opts?.teamTag && !opts.teamTag.startsWith("roster:") ? opts.teamTag : undefined;

  return {
    focusPlayerIds,
    focusClanTag,
    focusRosterName: activeRoster?.name ?? focusClanTag,
  };
}

export interface AnalyticsRouteDeps {
  db: AppDatabase;
}

const overviewQuerySchema = z.object({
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

function mergeLoadoutMetaFromUtilities(
  analyses: Array<{ utility: UtilityAnalysis }>,
): UtilityLoadoutMeta {
  const mergeEntries = (
    pickList: (u: UtilityAnalysis) => LoadoutMetaEntry[],
  ): LoadoutMetaEntry[] => {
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
    presets.push(...item.utility.loadoutMeta.playerPresets);
  }

  return {
    primaryWeapons: mergeEntries((u) => u.loadoutMeta.primaryWeapons),
    lethals: mergeEntries((u) => u.loadoutMeta.lethals),
    tacticals: mergeEntries((u) => u.loadoutMeta.tacticals),
    perks: mergeEntries((u) => u.loadoutMeta.perks),
    playerPresets: presets,
  };
}

function aggregateCachedUtilityMeta(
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
    pressurePct:
      totalProjectiles > 0 ? round2(((directTotal + pressureTotal) / totalProjectiles) * 100) : 0,
    directTotal,
    pressureTotal,
    interceptedTotal,
    wastedTotal,
    trophyInterceptsTotal,
    topThrowers,
    loadoutMeta: mergeLoadoutMetaFromUtilities(source),
  };
}

function inferOpponentLabelFromPlayers(
  players: Array<{ ign: string; team: TeamId; isBot?: boolean; isSpectator?: boolean }>,
  focusTeam: TeamId,
): string | null {
  const oppTeam: TeamId = focusTeam === 0 ? 1 : 0;
  const oppHumans = players.filter((p) => !p.isSpectator && !p.isBot && p.team === oppTeam);
  if (oppHumans.length === 0) return null;
  const tagCounts = new Map<string, number>();
  for (const p of oppHumans) {
    const clean = p.ign.trim();
    const m = clean.match(/^([A-Za-z0-9_.]{2,6})[\s._-]/);
    const token = m ? m[1] : clean.split(/\s+/)[0] ?? "";
    if (token.length >= 2) {
      tagCounts.set(token, (tagCounts.get(token) ?? 0) + 1);
    }
  }
  const topTag = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1])[0];
  if (topTag && topTag[1] >= 2) return topTag[0];
  return oppHumans[0]?.ign ?? null;
}

function inferOpponentLabel(replay: MatchReplayV1, focusTeam: TeamId): string | null {
  return inferOpponentLabelFromPlayers(replay.players, focusTeam);
}

function toUtcDateKey(ms: number): string {
  const ts = ms > 0 ? ms : Date.now();
  return new Date(ts).toISOString().slice(0, 10);
}

interface ResolvedSessionSummaryGroup {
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
  }>;
}

function buildDebriefSessionSummaryGroups(
  db: AppDatabase,
  opts: {
    roomType?: "custom" | "ranked" | "training" | "all";
    teamTag?: string;
    rosterId?: string;
    focusPlayerId?: string;
    includeTraining?: boolean;
  },
): ResolvedSessionSummaryGroup[] {
  const scrimMap = new Map(db.listScrims().map((s) => [s.id, s]));
  const summaries = db.listReplaySummaries({
    roomType: opts.roomType,
    teamTag: opts.teamTag,
    rosterId: opts.rosterId,
    focusPlayerId: opts.focusPlayerId,
    includeTraining: opts.includeTraining ?? false,
    requireHuman: true,
  });

  const groups = new Map<string, ResolvedSessionSummaryGroup>();
  for (const s of summaries) {
    if (!s.players.some((p) => !p.isSpectator && !p.isBot)) continue;
    const rt = s.roomType ?? (s.mode === "training" ? "training" : "custom");
    const recordedAt = s.recordedAt > 0 ? s.recordedAt : s.createdAt;
    const date = toUtcDateKey(recordedAt);
    const scrim = s.scrimId ? scrimMap.get(s.scrimId) : undefined;
    const focusTeam: TeamId = s.focusTeam ?? 0;
    const inferredOpp = scrim?.opponent ?? inferOpponentLabelFromPlayers(s.players, focusTeam);

    const sessionKey = scrim ? `scrim:${scrim.id}` : `date:${date}:${rt}`;
    const label = scrim
      ? scrim.opponent
        ? `${scrim.name} vs ${scrim.opponent}`
        : scrim.name
      : `${date} · ${rt === "ranked" ? "Ranked Matches" : rt === "training" ? "Training" : "Scrim Block"}`;

    let group = groups.get(sessionKey);
    if (!group) {
      group = {
        sessionKey,
        label,
        date,
        scrimId: scrim?.id ?? null,
        roomType: rt,
        opponent: inferredOpp,
        latestAt: recordedAt,
        items: [],
      };
      groups.set(sessionKey, group);
    } else {
      if (recordedAt > group.latestAt) group.latestAt = recordedAt;
      if (!group.opponent && inferredOpp) group.opponent = inferredOpp;
    }

    group.items.push({
      replayId: s.id,
      recordedAt,
      opponent: inferredOpp,
      roomType: rt,
      focusTeam,
      finalScore: s.finalScore,
      mode: s.mode,
    });
  }

  return Array.from(groups.values()).sort((a, b) => b.latestAt - a.latestAt);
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

export const analyticsRoutes: FastifyPluginAsync<AnalyticsRouteDeps> = async (fastify, opts) => {
  const { db } = opts;
  const responseCache = new ServerResponseCache(128);

  fastify.get("/api/analytics/overview", async (request) => {
    const q = overviewQuerySchema.parse(request.query);
    const includeTraining = q.includeTraining || q.mode === "training";
    const includeBots = q.includeBots ?? includeTraining;
    const fromMs = parseTimestampFilter(q.from);
    const toMs = parseTimestampFilter(q.to);

    const cacheKey = `${db.getMutationVersion()}|overview|${JSON.stringify({
      ...q,
      includeTraining,
      includeBots,
      fromMs,
      toMs,
    })}`;

    return responseCache.getOrCompute(cacheKey, () => {
      const roomCounts = db.getRoomCounts();
      const sqlFilter = {
        mapId: q.mapId,
        mode: q.mode,
        roomType: q.roomType,
        scrimId: q.scrimId,
        teamTag: q.teamTag,
        opponent: q.opponent,
        fromMs,
        toMs,
        includeTraining,
        requireHuman: !includeBots,
      };

      const entries = !includeBots
        ? queryCachedSnapshots(db, sqlFilter).map((item) => {
            const povTeam: TeamId = item.summary.focusTeam ?? item.snapshot.focusTeam ?? 0;
            const rawObjectiveTicksByPlayer = new Map<string, number>();
            if (item.snapshot.objectiveTicksByPlayer) {
              for (const [pid, ticks] of Object.entries(item.snapshot.objectiveTicksByPlayer)) {
                rawObjectiveTicksByPlayer.set(pid, ticks);
              }
            } else {
              for (const sp of item.summary.players) {
                if (sp.objectiveTicks !== undefined) {
                  rawObjectiveTicksByPlayer.set(sp.id, sp.objectiveTicks);
                }
              }
            }
            return {
              meta: {
                id: item.summary.id,
                mode: item.summary.mode,
                mapId: item.summary.mapId,
                mapName: item.summary.mapName,
                finalScore: item.summary.finalScore,
                players: item.summary.players,
              },
              povTeam,
              gunfights: item.snapshot.gunfights,
              ratingRes: item.snapshot.rating,
              mcRes: item.snapshot.mapControl,
              hpRes: item.snapshot.hardpoint ?? null,
              ctrlRes: item.snapshot.control ?? null,
              rawObjectiveTicksByPlayer,
            };
          })
        : db
            .queryReplaysFull(sqlFilter)
            .filter(({ replay }) => {
              if (!includeBots) {
                return replay.players.some((p) => !p.isSpectator && !p.isBot);
              }
              return true;
            })
            .map(({ meta, summary, replay }) => {
              const povTeam: TeamId = summary.focusTeam ?? 0;
              return {
                meta: {
                  id: meta.id,
                  mode: meta.mode,
                  mapId: meta.mapId,
                  mapName: meta.mapName,
                  finalScore: replay.meta.finalScore,
                  players: replay.players.map((p) => ({
                    id: p.id,
                    objectiveTicks: p.stats.objectiveTicks,
                  })),
                },
                povTeam,
                gunfights: analyzeGunfights(replay, { includeBots }),
                ratingRes: analyzeMatchRating(replay, { includeBots }),
                mcRes: analyzeMapControl(replay, { focusTeam: povTeam, includeBots }),
                hpRes: meta.mode === "hardpoint" ? analyzeHardpoint(replay, { includeBots }) : null,
                ctrlRes: meta.mode === "control" ? analyzeControl(replay, { includeBots }) : null,
                rawObjectiveTicksByPlayer: new Map(
                  replay.players.map((p) => [p.id, p.stats.objectiveTicks]),
                ),
              };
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
        PlayerAggregateStats & {
          adrSum: number;
          ratingSum: number;
          ratingN: number;
          mcSum: number;
          mcN: number;
        }
      >();
      const zoneMap = new Map<string, ZoneWinBreakdownEntry>();

      for (const entry of entries) {
        const { meta, povTeam, gunfights, ratingRes, mcRes, hpRes, ctrlRes } = entry;
        const oppTeam: TeamId = povTeam === 0 ? 1 : 0;
        const won = meta.finalScore[povTeam] > meta.finalScore[oppTeam];
        const lost = meta.finalScore[povTeam] < meta.finalScore[oppTeam];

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

        const canonicalTac = getTacticalMapById(meta.mapId);
        const canonicalMapId = canonicalTac?.mapId ?? meta.mapId;
        const canonicalMapName = canonicalTac?.displayName ?? meta.mapName;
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

        const hpZonePresenceByPlayer = new Map(
          (hpRes?.playerZonePresence ?? []).map((pz) => [pz.playerId, pz.onHillMs]),
        );
        const ratingByPlayer = new Map(ratingRes.players.map((rp) => [rp.playerId, rp.rating]));

        if (hpRes) {
          for (const rot of hpRes.rotations) {
            const zKey = `${canonicalMapId}|hardpoint|${rot.label}`;
            const ze = zoneMap.get(zKey) ?? {
              mapId: canonicalMapId,
              mapName: canonicalMapName,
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
              const zKey = `${canonicalMapId}|control|Zone ${z.zone}`;
              const ze = zoneMap.get(zKey) ?? {
                mapId: canonicalMapId,
                mapName: canonicalMapName,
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

        for (const pm of gunfights.players) {
          if (!includeBots && pm.isBot) continue;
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
          const pWon =
            meta.finalScore[pm.team] > meta.finalScore[pm.team === 0 ? 1 : 0];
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
          existing.objectiveTicks += entry.rawObjectiveTicksByPlayer.get(pm.playerId) ?? 0;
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

      const matchCount = entries.length;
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
        .sort(
          (a, b) => a.mapName.localeCompare(b.mapName) || a.zoneLabel.localeCompare(b.zoneLabel),
        );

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
  });

  fastify.get<{ Params: { id: string } }>(
    "/api/analytics/replay/:id",
    async (request, reply) => {
      const q = replayAnalyticsQuerySchema.parse(request.query);
      const id = request.params.id;
      const cacheKey = `${db.getMutationVersion()}|replay-analytics|${id}|${q.includeBots ?? "auto"}`;

      const result = responseCache.getOrCompute(cacheKey, () => {
        const summaryRec = db.getReplaySummaryById(id);
        const snapshot = getOrComputeReplaySnapshot(db, id);
        if (
          summaryRec &&
          snapshot &&
          (q.includeBots === undefined || q.includeBots === Boolean(snapshot.includeBots))
        ) {
          const desiredFocusTeam = summaryRec.summary.focusTeam ?? snapshot.focusTeam;
          let mapControl = snapshot.mapControl;
          if (desiredFocusTeam !== snapshot.focusTeam) {
            const full = db.getReplayFullById(id);
            if (full) {
              mapControl = analyzeMapControl(full.replay, {
                focusTeam: desiredFocusTeam,
                includeBots: snapshot.includeBots,
              });
            }
          }

          const modeAnalytics =
            summaryRec.summary.mode === "hardpoint"
              ? snapshot.hardpoint ?? null
              : summaryRec.summary.mode === "snd"
                ? snapshot.snd ?? null
                : summaryRec.summary.mode === "control"
                  ? snapshot.control ?? null
                  : null;

          return {
            id: summaryRec.meta.id,
            mode: summaryRec.summary.mode,
            roomType: summaryRec.summary.roomType ?? "custom",
            gunfights: snapshot.gunfights,
            ...(snapshot.coaching ? { coaching: snapshot.coaching } : {}),
            mapControl,
            ...(snapshot.spawnRelay ? { spawnRelay: snapshot.spawnRelay } : {}),
            rating: snapshot.rating,
            utility: snapshot.utility,
            modeAnalytics,
            ...(snapshot.hardpoint ? { hardpoint: snapshot.hardpoint } : {}),
            ...(snapshot.snd ? { snd: snapshot.snd } : {}),
            ...(snapshot.control ? { control: snapshot.control } : {}),
          };
        }

        const record = db.getReplayFullById(id);
        if (!record) return null;

        const replay = record.replay;
        const focusTeam = record.summary.focusTeam ?? 0;
        const gunfights = analyzeGunfights(replay, { includeBots: q.includeBots });
        const coaching = analyzeCoaching(replay, { includeBots: q.includeBots });
        const mapControl = analyzeMapControl(replay, { focusTeam, includeBots: q.includeBots });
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
          coaching,
          mapControl,
          ...(spawnRelay ? { spawnRelay } : {}),
          rating,
          utility,
          modeAnalytics,
          ...(hardpoint ? { hardpoint } : {}),
          ...(snd ? { snd } : {}),
          ...(control ? { control } : {}),
        };
      });

      if (!result) {
        return reply.code(404).send({ error: "Replay not found" });
      }
      return result;
    },
  );

  fastify.post("/api/analytics/heatmap", async (request) => {
    const body = heatmapBodySchema.parse(request.body);
    const cacheKey = `${db.getMutationVersion()}|heatmap|${JSON.stringify(body)}`;
    return responseCache.getOrCompute(cacheKey, () => {
      let replays: MatchReplayV1[];

      if (body.replayIds && body.replayIds.length > 0) {
        replays = body.replayIds
          .map((id) => db.getReplayFullById(id)?.replay)
          .filter((r): r is MatchReplayV1 => r !== undefined);
      } else {
        replays = db
          .queryReplaysFull({ includeTraining: body.excludeTraining === false })
          .map((r) => r.replay);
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
  });

  fastify.get<{ Params: { id: string } }>(
    "/api/analytics/debrief/:id",
    async (request, reply) => {
      const q = z
        .object({
          focusTeam: z.coerce.number().int().min(0).max(1).optional(),
          focusSide: z.enum(["us", "opponent"]).optional(),
          teamTag: z.string().trim().min(1).optional(),
          rosterId: z.string().trim().min(1).optional(),
          includeBots: z
            .enum(["true", "false", "1", "0"])
            .optional()
            .transform((v) => (v === undefined ? undefined : v === "true" || v === "1")),
          format: z.enum(["json", "markdown"]).optional().default("json"),
        })
        .parse(request.query);

      const id = request.params.id;
      const cacheKey = `${db.getMutationVersion()}|debrief|${id}|${q.focusTeam ?? "auto"}|${q.focusSide ?? "us"}|${q.rosterId ?? "auto"}|${q.teamTag ?? "auto"}|${q.includeBots ?? "auto"}`;

      const data = responseCache.getOrCompute(cacheKey, () => {
        const summaryRec = db.getReplaySummaryById(id);
        const snapshot = getOrComputeReplaySnapshot(db, id);
        const focusCtx = resolveActiveFocusContext(db, {
          teamTag: q.teamTag ?? summaryRec?.meta.teamTag ?? undefined,
          rosterId: q.rosterId,
        });

        let effectiveFocus: TeamId | undefined = q.focusTeam as TeamId | undefined;
        if (effectiveFocus === undefined && summaryRec) {
          const fakeReplayPlayers = summaryRec.summary.players;
          const idSet = new Set(focusCtx.focusPlayerIds);
          let t0 = 0;
          let t1 = 0;
          for (const pl of fakeReplayPlayers) {
            if (!pl.isSpectator && idSet.has(pl.id)) {
              if (pl.team === 0) t0 += 1;
              else t1 += 1;
            }
          }
          const baseT: TeamId =
            t0 !== t1 ? (t0 > t1 ? 0 : 1) : (summaryRec.summary.focusTeam ?? snapshot?.focusTeam ?? 0);
          effectiveFocus = q.focusSide === "opponent" ? (baseT === 0 ? 1 : 0) : baseT;
        }

        if (
          summaryRec &&
          snapshot &&
          !q.focusSide &&
          q.focusTeam === undefined &&
          !focusCtx.focusRosterName &&
          (q.includeBots === undefined || q.includeBots === Boolean(snapshot.includeBots)) &&
          (effectiveFocus === undefined || effectiveFocus === snapshot.focusTeam)
        ) {
          return {
            id: summaryRec.meta.id,
            mapId: summaryRec.meta.mapId,
            mode: summaryRec.meta.mode,
            debrief: snapshot.debrief,
          };
        }

        const record = db.getReplayFullById(id);
        if (!record) return null;

        const resolvedFocus = resolveFocusTeamForReplay(record.replay, {
          focusTeam: q.focusTeam as TeamId | undefined,
          focusSide: q.focusSide,
          focusPlayerIds: focusCtx.focusPlayerIds,
          focusClanTag: focusCtx.focusClanTag,
        });

        const debrief = analyzeMatchDebrief(record.replay, {
          replayId: id,
          focusTeam: resolvedFocus,
          focusSide: q.focusSide,
          focusPlayerIds: focusCtx.focusPlayerIds,
          focusClanTag: focusCtx.focusClanTag,
          focusRosterName: focusCtx.focusRosterName,
          includeBots: q.includeBots,
        });
        return {
          id: record.meta.id,
          mapId: record.meta.mapId,
          mode: record.meta.mode,
          debrief,
        };
      });

      if (!data) {
        return reply.code(404).send({ error: "Replay not found" });
      }

      if (q.format === "markdown") {
        return reply
          .header("Content-Type", "text/markdown; charset=utf-8")
          .header(
            "Content-Disposition",
            `attachment; filename="debrief-${data.mapId}-${data.mode}.md"`,
          )
          .send(formatDebriefMarkdown(data.debrief));
      }

      return { id: data.id, debrief: data.debrief };
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/analytics/utility/:id",
    async (request, reply) => {
      const q = replayAnalyticsQuerySchema.parse(request.query);
      const id = request.params.id;
      const cacheKey = `${db.getMutationVersion()}|utility-one|${id}|${q.includeBots ?? "auto"}`;
      const result = responseCache.getOrCompute(cacheKey, () => {
        const snapshot = getOrComputeReplaySnapshot(db, id);
        if (
          snapshot &&
          (q.includeBots === undefined || q.includeBots === Boolean(snapshot.includeBots))
        ) {
          return { id, utility: snapshot.utility };
        }
        const record = db.getReplayFullById(id);
        if (!record) return null;
        return {
          id: record.meta.id,
          utility: analyzeUtility(record.replay, { includeBots: q.includeBots }),
        };
      });
      if (!result) {
        return reply.code(404).send({ error: "Replay not found" });
      }
      return result;
    },
  );

  fastify.get("/api/analytics/utility", async (request) => {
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

    const fromMs = parseTimestampFilter(q.from);
    const toMs = parseTimestampFilter(q.to);
    const cacheKey = `${db.getMutationVersion()}|utility-meta|${JSON.stringify({ ...q, fromMs, toMs })}`;
    return responseCache.getOrCompute(cacheKey, () => {
      const sqlFilter = {
        mapId: q.mapId,
        mode: q.mode,
        roomType: q.roomType,
        scrimId: q.scrimId,
        teamTag: q.teamTag,
        opponent: q.opponent,
        fromMs,
        toMs,
      };

      if (!q.includeBots) {
        const items = queryCachedSnapshots(db, sqlFilter).map((item) => ({
          mode: item.summary.mode,
          utility: item.snapshot.utility,
        }));
        return aggregateCachedUtilityMeta(items);
      }

      const replays = db.queryReplaysFull(sqlFilter).map((r) => r.replay);
      return aggregateUtilityMeta(replays, { includeBots: q.includeBots });
    });
  });

  fastify.post("/api/analytics/spawns", async (request) => {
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

    const fromMs = parseTimestampFilter(body.from);
    const toMs = parseTimestampFilter(body.to);
    const cacheKey = `${db.getMutationVersion()}|spawns|${JSON.stringify({ ...body, fromMs, toMs })}`;
    return responseCache.getOrCompute(cacheKey, () => {
      const replays =
        body.replayIds && body.replayIds.length > 0
          ? body.replayIds
              .map((id) => db.getReplayFullById(id)?.replay)
              .filter((r): r is MatchReplayV1 => r !== undefined)
          : db
              .queryReplaysFull({
                mode: "hardpoint",
                mapId: body.mapId,
                teamTag: body.teamTag,
                opponent: body.opponent,
                scrimId: body.scrimId,
                fromMs,
                toMs,
                roomType: body.roomType,
              })
              .map((r) => r.replay);

      return analyzeHardpointSpawns(replays, {
        mapId: body.mapId,
        hillIndex: body.hillIndex,
        timing: body.timing,
        team: body.team,
        includeBots: body.includeBots,
      });
    });
  });

  fastify.get("/api/analytics/scouting", async (request) => {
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

    const fromMs = parseTimestampFilter(q.from);
    const toMs = parseTimestampFilter(q.to);
    const cacheKey = `${db.getMutationVersion()}|scouting|${JSON.stringify({ ...q, fromMs, toMs })}`;
    return responseCache.getOrCompute(cacheKey, () => {
      const persp = db.getActivePerspective();
      const activeRoster =
        (q.teamTag?.startsWith("roster:")
          ? db.getRosterById(q.teamTag.slice("roster:".length))
          : null) ??
        (persp.rosterId ? db.getRosterById(persp.rosterId) : null) ??
        db.listRosters().find((r) => r.isDefault) ??
        null;
      const focusPlayerIds = Array.from(
        new Set(
          [
            ...(activeRoster?.anchorPlayerId ? [activeRoster.anchorPlayerId] : []),
            ...(activeRoster?.memberIds ?? []),
            ...(persp.playerId ? [persp.playerId] : []),
          ].filter(Boolean),
        ),
      );

      const replays = db
        .queryReplaysFull({
          includeTraining: false,
          mapId: q.mapId,
          mode: q.mode,
          scrimId: q.scrimId,
          opponent: q.opponent,
          fromMs,
          toMs,
          teamTag: q.teamTag,
          roomType: q.roomType,
        })
        .map((r) => r.replay);

      return analyzeScouting(replays, {
        opponentKey: q.opponentKey,
        mapId: q.mapId,
        focusTeam: q.focusTeam as 0 | 1 | undefined,
        focusPlayerIds: focusPlayerIds.length > 0 ? focusPlayerIds : undefined,
        focusClanTag: q.focusClanTag,
        includeBots: q.includeBots,
      });
    });
  });

  fastify.get("/api/analytics/debrief/sessions", async (request) => {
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

    const cacheKey = `${db.getMutationVersion()}|debrief-sessions|${JSON.stringify(q)}`;
    return responseCache.getOrCompute(cacheKey, () => {
      const groups = buildDebriefSessionSummaryGroups(db, {
        roomType: q.roomType,
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: q.focusPlayerId,
        includeTraining: q.includeTraining,
      });

      const sessions = groups.map((g) => {
        let wins = 0;
        let losses = 0;
        let draws = 0;
        const modesSet = new Set<GameMode>();
        const replayIds: string[] = [];
        for (const item of g.items) {
          replayIds.push(item.replayId);
          modesSet.add(item.mode);
          const oppTeam: TeamId = item.focusTeam === 0 ? 1 : 0;
          if (item.finalScore[item.focusTeam] > item.finalScore[oppTeam]) wins++;
          else if (item.finalScore[item.focusTeam] < item.finalScore[oppTeam]) losses++;
          else draws++;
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
          modes: Array.from(modesSet),
          replayIds,
          latestAt: g.latestAt,
        };
      });

      return { sessions };
    });
  });

  fastify.get("/api/analytics/debrief/session", async (request) => {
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

    const cacheKey = `${db.getMutationVersion()}|debrief-session|${JSON.stringify(q)}`;
    return responseCache.getOrCompute(cacheKey, () => {
      const focusCtx = resolveActiveFocusContext(db, {
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: q.focusPlayerId,
      });

      const groups = buildDebriefSessionSummaryGroups(db, {
        roomType: q.roomType,
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: q.focusPlayerId,
        includeTraining: false,
      });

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
        return {
          sessionKey: q.sessionKey ?? null,
          session: null,
          debrief: emptyDebrief,
          reviews: [],
        };
      }

      const sessionEntries: ReplayInputEntry[] = [];
      for (const item of targetGroup.items) {
        const full = db.getReplayFullById(item.replayId);
        if (!full) continue;
        sessionEntries.push({
          replayId: item.replayId,
          recordedAt: item.recordedAt,
          opponent: item.opponent,
          roomType: item.roomType,
          replay: full.replay,
          precomputed: !q.includeBots
            ? toPrecomputedAnalysis(getOrComputeReplaySnapshot(db, item.replayId))
            : undefined,
        });
      }

      const minSessionTs =
        sessionEntries.length > 0
          ? Math.min(...sessionEntries.map((e) => e.recordedAt))
          : Number.POSITIVE_INFINITY;

      const baselineCandidates: Array<ResolvedSessionSummaryGroup["items"][number]> = [];
      for (const g of groups) {
        if (g.sessionKey === targetGroup.sessionKey) continue;
        for (const item of g.items) {
          if (item.recordedAt <= minSessionTs) {
            baselineCandidates.push(item);
          }
        }
      }
      baselineCandidates.sort((a, b) => b.recordedAt - a.recordedAt);

      const baselineEntries: ReplayInputEntry[] = [];
      for (const item of baselineCandidates.slice(0, 15)) {
        const full = db.getReplayFullById(item.replayId);
        if (!full) continue;
        baselineEntries.push({
          replayId: item.replayId,
          recordedAt: item.recordedAt,
          opponent: item.opponent,
          roomType: item.roomType,
          replay: full.replay,
          precomputed: !q.includeBots
            ? toPrecomputedAnalysis(getOrComputeReplaySnapshot(db, item.replayId))
            : undefined,
        });
      }

      const debrief = analyzeSessionDebrief(sessionEntries, {
        focusPlayerId: q.focusPlayerId,
        focusTeam: q.focusTeam as TeamId | undefined,
        focusSide: q.focusSide,
        focusPlayerIds: focusCtx.focusPlayerIds,
        focusClanTag: focusCtx.focusClanTag,
        focusRosterName: focusCtx.focusRosterName,
        baselineEntries,
        includeBots: q.includeBots,
      });

      const reviews = db.listSessionReviews(targetGroup.sessionKey);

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
  });

  const handleDebriefExport = async (
    request: { body?: unknown },
    reply: {
      code: (n: number) => { send: (v: unknown) => unknown };
      header: (k: string, v: string) => typeof reply;
      send: (v: unknown) => unknown;
    },
    defaultFormat: "pdf" | "png",
  ) => {
    const body = z
      .object({
        kind: z.enum(["session", "match"]),
        preset: z.enum(["one_page", "full"]).default("one_page"),
        format: z.enum(["pdf", "png"]).optional(),
        replayId: z.string().trim().min(1).optional(),
        sessionKey: z.string().trim().min(1).optional(),
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional().default("custom"),
        teamTag: z.string().trim().min(1).optional(),
        rosterId: z.string().trim().min(1).optional(),
        focusPlayerId: z.string().trim().min(1).optional(),
        focusTeam: z.coerce.number().int().min(0).max(1).optional(),
        focusSide: z.enum(["us", "opponent"]).optional().default("us"),
        includeBots: z.boolean().optional(),
      })
      .parse(request.body ?? {});

    const format = body.format ?? defaultFormat;
    let pdfInput: PdfReportInput;

    if (body.kind === "match") {
      if (!body.replayId) {
        return reply.code(400).send({ error: "replayId is required when kind=match" });
      }
      const qp = new URLSearchParams();
      if (body.focusTeam !== undefined) qp.set("focusTeam", String(body.focusTeam));
      if (body.focusSide) qp.set("focusSide", body.focusSide);
      if (body.teamTag) qp.set("teamTag", body.teamTag);
      if (body.rosterId) qp.set("rosterId", body.rosterId);
      if (body.includeBots !== undefined) qp.set("includeBots", String(body.includeBots));
      const qs = qp.toString();

      const [debriefRes, analyticsRes] = await Promise.all([
        fastify.inject({
          method: "GET",
          url: `/api/analytics/debrief/${encodeURIComponent(body.replayId)}${qs ? `?${qs}` : ""}`,
        }),
        fastify.inject({
          method: "GET",
          url: `/api/analytics/replay/${encodeURIComponent(body.replayId)}${
            body.includeBots !== undefined ? `?includeBots=${String(body.includeBots)}` : ""
          }`,
        }),
      ]);

      if (debriefRes.statusCode === 404) {
        return reply.code(404).send({ error: "Replay not found" });
      }
      if (debriefRes.statusCode >= 400) {
        return reply.code(debriefRes.statusCode).send(debriefRes.json());
      }
      const debriefPayload = debriefRes.json() as { debrief?: PdfReportInput["matchDebrief"] };
      const analyticsPayload =
        analyticsRes.statusCode < 400
          ? (analyticsRes.json() as { utility?: PdfReportInput["utilityAnalysis"] })
          : null;

      pdfInput = {
        preset: body.preset,
        kind: "match",
        matchDebrief: debriefPayload.debrief ?? null,
        utilityAnalysis: analyticsPayload?.utility ?? null,
      };
    } else {
      const qp = new URLSearchParams();
      if (body.sessionKey) qp.set("sessionKey", body.sessionKey);
      if (body.roomType) qp.set("roomType", body.roomType);
      if (body.teamTag) qp.set("teamTag", body.teamTag);
      if (body.rosterId) qp.set("rosterId", body.rosterId);
      if (body.focusPlayerId) qp.set("focusPlayerId", body.focusPlayerId);
      if (body.focusTeam !== undefined) qp.set("focusTeam", String(body.focusTeam));
      if (body.focusSide) qp.set("focusSide", body.focusSide);
      if (body.includeBots !== undefined) qp.set("includeBots", String(body.includeBots));

      const sessionRes = await fastify.inject({
        method: "GET",
        url: `/api/analytics/debrief/session?${qp.toString()}`,
      });
      if (sessionRes.statusCode >= 400) {
        return reply.code(sessionRes.statusCode).send(sessionRes.json());
      }
      const payload = sessionRes.json() as {
        session?: PdfReportInput["sessionMeta"];
        debrief?: PdfReportInput["sessionDebrief"];
        reviews?: PdfReportInput["reviews"];
      };
      pdfInput = {
        preset: body.preset,
        kind: "session",
        sessionDebrief: payload.debrief ?? null,
        sessionMeta: payload.session ?? null,
        reviews: payload.reviews ?? [],
      };
    }

    try {
      const { buffer, filename, contentType } = await renderDebriefReportBuffer(pdfInput, format);
      return reply
        .header("Content-Type", contentType)
        .header("Content-Disposition", `attachment; filename="${filename}"`)
        .header("Cache-Control", "no-store")
        .send(buffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "PDF_BROWSER_NOT_FOUND") {
        return reply.code(501).send({
          error: `Headless Chromium/Edge binary not found for dark ${format.toUpperCase()} rendering`,
          code: "PDF_BROWSER_NOT_FOUND",
        });
      }
      throw err;
    }
  };

  fastify.post("/api/analytics/debrief/pdf", (request, reply) =>
    handleDebriefExport(request, reply, "pdf"),
  );
  fastify.post("/api/analytics/debrief/png", (request, reply) =>
    handleDebriefExport(request, reply, "png"),
  );

  fastify.post("/api/analytics/debrief/png-chunks", async (request, reply) => {
    const body = z
      .object({
        kind: z.enum(["session", "match"]),
        preset: z.enum(["one_page", "full"]).default("full"),
        replayId: z.string().trim().min(1).optional(),
        sessionKey: z.string().trim().min(1).optional(),
        roomType: z.enum(["custom", "ranked", "training", "all"]).optional().default("custom"),
        teamTag: z.string().trim().min(1).optional(),
        rosterId: z.string().trim().min(1).optional(),
        focusPlayerId: z.string().trim().min(1).optional(),
        focusTeam: z.coerce.number().int().min(0).max(1).optional(),
        focusSide: z.enum(["us", "opponent"]).optional().default("us"),
        includeBots: z.boolean().optional(),
      })
      .parse(request.body ?? {});

    let pdfInput: PdfReportInput;
    if (body.kind === "match") {
      if (!body.replayId) {
        return reply.code(400).send({ error: "replayId is required when kind=match" });
      }
      const qp = new URLSearchParams();
      if (body.focusTeam !== undefined) qp.set("focusTeam", String(body.focusTeam));
      if (body.focusSide) qp.set("focusSide", body.focusSide);
      if (body.teamTag) qp.set("teamTag", body.teamTag);
      if (body.rosterId) qp.set("rosterId", body.rosterId);
      if (body.includeBots !== undefined) qp.set("includeBots", String(body.includeBots));
      const qs = qp.toString();

      const [debriefRes, analyticsRes] = await Promise.all([
        fastify.inject({
          method: "GET",
          url: `/api/analytics/debrief/${encodeURIComponent(body.replayId)}${qs ? `?${qs}` : ""}`,
        }),
        fastify.inject({
          method: "GET",
          url: `/api/analytics/replay/${encodeURIComponent(body.replayId)}${
            body.includeBots !== undefined ? `?includeBots=${String(body.includeBots)}` : ""
          }`,
        }),
      ]);
      if (debriefRes.statusCode === 404) return reply.code(404).send({ error: "Replay not found" });
      if (debriefRes.statusCode >= 400) return reply.code(debriefRes.statusCode).send(debriefRes.json());
      const debriefPayload = debriefRes.json() as { debrief?: PdfReportInput["matchDebrief"] };
      const analyticsPayload =
        analyticsRes.statusCode < 400
          ? (analyticsRes.json() as { utility?: PdfReportInput["utilityAnalysis"] })
          : null;
      pdfInput = {
        preset: body.preset,
        kind: "match",
        matchDebrief: debriefPayload.debrief ?? null,
        utilityAnalysis: analyticsPayload?.utility ?? null,
      };
    } else {
      const qp = new URLSearchParams();
      if (body.sessionKey) qp.set("sessionKey", body.sessionKey);
      if (body.roomType) qp.set("roomType", body.roomType);
      if (body.teamTag) qp.set("teamTag", body.teamTag);
      if (body.rosterId) qp.set("rosterId", body.rosterId);
      if (body.focusPlayerId) qp.set("focusPlayerId", body.focusPlayerId);
      if (body.focusTeam !== undefined) qp.set("focusTeam", String(body.focusTeam));
      if (body.focusSide) qp.set("focusSide", body.focusSide);
      if (body.includeBots !== undefined) qp.set("includeBots", String(body.includeBots));
      const sessionRes = await fastify.inject({
        method: "GET",
        url: `/api/analytics/debrief/session?${qp.toString()}`,
      });
      if (sessionRes.statusCode >= 400) return reply.code(sessionRes.statusCode).send(sessionRes.json());
      const payload = sessionRes.json() as {
        session?: PdfReportInput["sessionMeta"];
        debrief?: PdfReportInput["sessionDebrief"];
        reviews?: PdfReportInput["reviews"];
      };
      pdfInput = {
        preset: body.preset,
        kind: "session",
        sessionDebrief: payload.debrief ?? null,
        sessionMeta: payload.session ?? null,
        reviews: payload.reviews ?? [],
      };
    }

    try {
      const chunks = await renderDebriefPngChunks(pdfInput);
      return { total: chunks.length, chunks };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "PDF_BROWSER_NOT_FOUND") {
        return reply.code(501).send({
          error: "Headless Chromium/Edge binary not found for dark PNG chunk rendering",
          code: "PDF_BROWSER_NOT_FOUND",
        });
      }
      throw err;
    }
  });

  fastify.get("/api/analytics/my-stats", async (request) => {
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

    const persp = db.getActivePerspective();
    const resolvedPlayerId = q.playerId ?? persp.playerId ?? undefined;
    const fromMs = parseTimestampFilter(q.from);
    const toMs = parseTimestampFilter(q.to);

    const cacheKey = `${db.getMutationVersion()}|my-stats|${JSON.stringify({
      ...q,
      resolvedPlayerId,
      fromMs,
      toMs,
    })}`;

    return responseCache.getOrCompute(cacheKey, () => {
      const scrimMap = new Map(db.listScrims().map((s) => [s.id, s]));
      const rows = db.queryReplaysFull({
        roomType: q.roomType,
        teamTag: q.teamTag,
        rosterId: q.rosterId,
        focusPlayerId: resolvedPlayerId,
        includeTraining: false,
        requireHuman: true,
      });

      const entries: ReplayInputEntry[] = rows.map((row) => {
        const scrim = row.meta.scrimId ? scrimMap.get(row.meta.scrimId) : undefined;
        const focusTeam: TeamId = row.summary.focusTeam ?? 0;
        return {
          replayId: row.meta.id,
          recordedAt: row.meta.recordedAt > 0 ? row.meta.recordedAt : row.meta.createdAt,
          opponent: scrim?.opponent ?? inferOpponentLabel(row.replay, focusTeam),
          roomType: row.meta.roomType ?? "custom",
          replay: row.replay,
          precomputed: !q.includeBots
            ? toPrecomputedAnalysis(getOrComputeReplaySnapshot(db, row.meta.id))
            : undefined,
        };
      });

      const mentalLogs = db.listMentalLogs().map((l) => ({
        loggedDate: l.loggedDate,
        energy: l.energy,
        sleep: l.sleep,
        stress: l.stress,
        mood: l.mood,
      }));
      const objectives = db.listObjectives().map((o) => ({
        id: o.id,
        title: o.title,
        metricKey: o.metricKey as ObjectiveMetricKey,
        targetValue: o.targetValue,
        comparator: o.comparator,
        active: o.active,
        createdAt: o.createdAt,
      }));

      const profile = analyzePlayerProfile(entries, {
        playerId: resolvedPlayerId,
        mapId: q.mapId,
        mode: q.mode,
        lastN: q.lastN,
        fromMs,
        toMs,
        includeBots: q.includeBots,
        objectives,
        mentalLogs,
        progressionMetric: q.progressionMetric,
      });

      return {
        roomType: q.roomType,
        profile,
      };
    });
  });
};
