import type { GameMode, MatchReplayV1, TeamId } from "@codm/replay-parser";
import { analyzeControl } from "./control.js";
import { analyzeGunfights } from "./gunfights.js";
import { analyzeHardpoint } from "./hardpoint.js";
import { analyzeSnD } from "./snd.js";
import { analyzeUtility } from "./utility.js";
import { getActivePlayers, round2, shouldIncludeBots } from "./utils.js";

export interface RatingWeights {
  gunfight: number;
  survival: number;
  trades: number;
  objective: number;
  utility: number;
}

export const RATING_WEIGHTS: Record<GameMode, RatingWeights> = {
  // Exact GSN-aligned 1.00 normalized team/role weights
  hardpoint: { gunfight: 0.3, survival: 0.2, trades: 0.15, objective: 0.25, utility: 0.1 },
  snd: { gunfight: 0.35, survival: 0.15, trades: 0.15, objective: 0.2, utility: 0.15 },
  control: { gunfight: 0.35, survival: 0.2, trades: 0.2, objective: 0.1, utility: 0.15 },
  training: { gunfight: 0.55, survival: 0.2, trades: 0.1, objective: 0.05, utility: 0.1 },
  unknown: { gunfight: 0.4, survival: 0.2, trades: 0.15, objective: 0.15, utility: 0.1 },
};

export interface RatingComponentBreakdown {
  gunfight: number;
  survival: number;
  trades: number;
  objective: number;
  utility: number;
}

export interface GsnRatingFactors {
  kills: number;
  dmg: number;
  surv: number;
  assists: number;
  trades: number;
  obj: number;
  open: number;
  util: number;
  rot: number;
}

export interface PlayerMatchRating {
  rank: number;
  playerId: string;
  ign: string;
  team: TeamId;
  isBot: boolean;
  rating: number;
  rawImpact: number;
  effectiveKills: number;
  spawnKillsExcluded: number;
  deaths: number;
  adjustedKd: number;
  components: RatingComponentBreakdown;
  factors: GsnRatingFactors;
}

export interface MatchRatingAnalysis {
  mode: GameMode;
  includeBots: boolean;
  lobbyMeanRating: number;
  weights: RatingWeights;
  formulaDescription: string;
  players: PlayerMatchRating[];
}

export interface AnalyzeMatchRatingOptions {
  includeBots?: boolean;
}

export function analyzeMatchRating(
  replay: MatchReplayV1,
  options?: AnalyzeMatchRatingOptions,
): MatchRatingAnalysis {
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const activePlayers = getActivePlayers(replay, includeBots);
  const mode = replay.meta.mode;
  const weights = RATING_WEIGHTS[mode] ?? RATING_WEIGHTS.unknown;

  const gunfights = analyzeGunfights(replay, { includeBots });
  const utility = analyzeUtility(replay, { includeBots });

  const gfByPlayer = new Map(gunfights.players.map((p) => [p.playerId, p]));
  const utilByPlayer = new Map(utility.players.map((p) => [p.playerId, p]));

  const sndSurvivalByPlayer = new Map<string, number>();
  const sndClutchesByPlayer = new Map<string, number>();
  const sndFirstBloodsByPlayer = new Map<string, number>();
  const sndFirstDeathsByPlayer = new Map<string, number>();
  if (mode === "snd") {
    const snd = analyzeSnD(replay, { includeBots });
    for (const s of snd.playerSurvival) sndSurvivalByPlayer.set(s.playerId, s.survivalRate);
    for (const c of snd.clutches) {
      sndClutchesByPlayer.set(c.playerId, (sndClutchesByPlayer.get(c.playerId) ?? 0) + (c.won ? 1.5 : 0.4));
    }
    for (const r of snd.rounds) {
      if (r.firstBlood?.killerId) {
        sndFirstBloodsByPlayer.set(
          r.firstBlood.killerId,
          (sndFirstBloodsByPlayer.get(r.firstBlood.killerId) ?? 0) + 1,
        );
      }
      if (r.firstBlood?.victimId) {
        sndFirstDeathsByPlayer.set(
          r.firstBlood.victimId,
          (sndFirstDeathsByPlayer.get(r.firstBlood.victimId) ?? 0) + 1,
        );
      }
    }
  }

  const controlLifePctByPlayer = new Map<string, number>();
  if (mode === "control") {
    const ctrl = analyzeControl(replay, { includeBots });
    for (const ps of ctrl.playerSummary) {
      controlLifePctByPlayer.set(ps.playerId, ps.shareOfTeamDeathsPct);
    }
  }

  const hpDurationMin = Math.max(1, replay.meta.durationMs / 60_000);
  const hpObjByPlayer = new Map<string, number>();
  const rotCutsByPlayer = new Map<string, number>();
  if (mode === "hardpoint") {
    const hp = analyzeHardpoint(replay, { includeBots });
    for (const pz of hp.playerZonePresence ?? []) {
      hpObjByPlayer.set(pz.playerId, pz.onHillMs / 1000);
    }
    const rotWindows = hp.rotations.slice(1).map((r) => ({ startMs: r.startMs, endMs: r.unlockMs + 2500 }));
    for (const ev of replay.events) {
      if (ev.type === "kill" && ev.actorId && rotWindows.some((w) => ev.tMs >= w.startMs && ev.tMs <= w.endMs)) {
        rotCutsByPlayer.set(ev.actorId, (rotCutsByPlayer.get(ev.actorId) ?? 0) + 1);
      }
    }
  }
  const hpObjDurationMin = hpDurationMin;

  const roundCount = Math.max(1, replay.rounds.length || 1);
  const bombActionCount = new Map<string, number>();
  for (const ev of replay.events) {
    if ((ev.type === "bomb_plant" || ev.type === "bomb_defuse" || ev.type === "zone_capture") && ev.actorId) {
      bombActionCount.set(ev.actorId, (bombActionCount.get(ev.actorId) ?? 0) + 1);
    }
  }

  // Raw component values per player prior to lobby normalization
  const rawRows = activePlayers.map((p) => {
    const gf = gfByPlayer.get(p.id);
    const ut = utilByPlayer.get(p.id);
    const spawnDeathsExcluded = gf?.spawnDeaths ?? gf?.spawnKills ?? 0;
    const spawnKillsCommitted = gf?.spawnKillsCommitted ?? 0;
    const rawKills = gf?.kills ?? p.stats.kills;
    const effectiveKills = Math.max(0, rawKills - spawnKillsCommitted);
    const deaths = gf?.deaths ?? p.stats.deaths;
    const assists = gf?.assists ?? p.stats.assists;
    const adjustedKd = deaths > 0 ? round2(effectiveKills / deaths) : effectiveKills;

    // 1. Gunfight component
    const denom = mode === "snd" || mode === "control" ? roundCount : hpObjDurationMin;
    const kpr = effectiveKills / denom;
    const apr = assists / denom;
    const gunfightRaw = Math.max(0.05, 0.35 + kpr * 0.72 + apr * 0.2 + (gf ? (gf.adr / 250) * 0.25 : 0));

    // 2. Survival component (excluding spawn-kill deaths from penalty)
    let survivalRaw = 0.5;
    if (mode === "snd" && sndSurvivalByPlayer.has(p.id)) {
      survivalRaw = 0.25 + (sndSurvivalByPlayer.get(p.id)! / 100) * 1.1;
    } else {
      const adjDeaths = Math.max(1, deaths - spawnDeathsExcluded);
      const dpr = adjDeaths / denom;
      survivalRaw = Math.max(0.15, 1.35 - dpr * 0.42);
    }

    // 3. Trade discipline component
    const trades = gf?.trades ?? 0;
    const tradedDeaths = gf?.tradedDeaths ?? 0;
    const untradedIsolated = gf?.untradedIsolatedDeaths ?? 0;
    const tradesRaw = Math.max(
      0.1,
      0.85 + (trades * 0.45 + tradedDeaths * 0.25 - untradedIsolated * 0.35) / Math.max(3, deaths),
    );

    // 4. Objective component
    let objectiveRaw = 0.7;
    if (mode === "hardpoint") {
      const scorePerMin = p.stats.score / hpObjDurationMin;
      const objRate = p.stats.objectiveTicks / hpObjDurationMin;
      objectiveRaw = Math.max(0.2, 0.35 + scorePerMin / 450 + objRate * 0.08);
    } else if (mode === "snd") {
      const fb = sndFirstBloodsByPlayer.get(p.id) ?? 0;
      const cl = sndClutchesByPlayer.get(p.id) ?? 0;
      const plants = bombActionCount.get(p.id) ?? 0;
      objectiveRaw = Math.max(0.2, 0.5 + (fb * 0.35 + cl * 0.55 + plants * 0.45) / Math.max(1, roundCount * 0.35));
    } else if (mode === "control") {
      const caps = bombActionCount.get(p.id) ?? 0;
      const deathShare = controlLifePctByPlayer.get(p.id) ?? 20;
      objectiveRaw = Math.max(0.2, 0.75 + caps * 0.35 + (25 - deathShare) * 0.02);
    } else {
      objectiveRaw = Math.max(0.2, 0.5 + p.stats.score / Math.max(200, hpObjDurationMin * 500));
    }

    // 5. Utility component
    const utDirect = ut?.direct ?? 0;
    const utPressure = ut?.pressure ?? 0;
    const utTrophy = ut?.trophyIntercepts ?? 0;
    const utWasted = ut?.wasted ?? 0;
    const utilityRaw = Math.max(
      0.2,
      0.7 + (utDirect * 0.35 + utPressure * 0.14 + utTrophy * 0.28 - utWasted * 0.04) / Math.max(1, denom * 0.35),
    );

    const rawImpact =
      gunfightRaw * weights.gunfight +
      survivalRaw * weights.survival +
      tradesRaw * weights.trades +
      objectiveRaw * weights.objective +
      utilityRaw * weights.utility;

    const rawObjMetric =
      mode === "hardpoint"
        ? hpObjByPlayer.get(p.id) ?? p.stats.objectiveTicks
        : (bombActionCount.get(p.id) ?? 0) + (p.stats.objectiveTicks > 0 ? p.stats.objectiveTicks * 0.1 : 0);
    const openRatio =
      mode === "snd" || mode === "control"
        ? ((sndFirstBloodsByPlayer.get(p.id) ?? 0) + 1) / ((sndFirstDeathsByPlayer.get(p.id) ?? 0) + 1)
        : 1;
    const utilScore = utDirect + utPressure * 0.5 + utTrophy;
    const adjDeathsVal = Math.max(1, deaths - spawnDeathsExcluded);

    return {
      playerId: p.id,
      ign: p.ign,
      team: p.team,
      isBot: Boolean(p.isBot),
      effectiveKills,
      spawnKillsExcluded: spawnKillsCommitted,
      deaths,
      adjustedKd,
      rawImpact,
      rawFactors: {
        kills: rawKills,
        dmg: gf?.damage ?? p.stats.damage ?? 0,
        adjDeaths: adjDeathsVal,
        assists,
        trades,
        obj: rawObjMetric,
        open: openRatio,
        util: utilScore,
        rot: rotCutsByPlayer.get(p.id) ?? 0,
      },
      components: {
        gunfight: round2(gunfightRaw),
        survival: round2(survivalRaw),
        trades: round2(tradesRaw),
        objective: round2(objectiveRaw),
        utility: round2(utilityRaw),
      },
    };
  });

  const nRows = Math.max(1, rawRows.length);
  const avgF = (fn: (r: (typeof rawRows)[number]) => number) =>
    rawRows.reduce((s, r) => s + fn(r), 0) / nRows;
  const lobbyMeans = {
    kills: avgF((r) => r.rawFactors.kills),
    dmg: avgF((r) => r.rawFactors.dmg),
    adjDeaths: avgF((r) => r.rawFactors.adjDeaths),
    assists: avgF((r) => r.rawFactors.assists),
    trades: avgF((r) => r.rawFactors.trades),
    obj: avgF((r) => r.rawFactors.obj),
    open: avgF((r) => r.rawFactors.open),
    util: avgF((r) => r.rawFactors.util),
    rot: avgF((r) => r.rawFactors.rot),
  };
  const ratioCap = (v: number, mean: number) =>
    mean > 0 ? round2(Math.min(3, v / mean)) : 1;

  const meanRaw =
    rawRows.length > 0 ? rawRows.reduce((s, r) => s + r.rawImpact, 0) / rawRows.length : 1;
  const normDivisor = meanRaw > 0 ? meanRaw : 1;

  const players: PlayerMatchRating[] = rawRows
    .map((r) => ({
      rank: 0,
      playerId: r.playerId,
      ign: r.ign,
      team: r.team,
      isBot: r.isBot,
      rating: round2(r.rawImpact / normDivisor),
      rawImpact: round2(r.rawImpact),
      effectiveKills: r.effectiveKills,
      spawnKillsExcluded: r.spawnKillsExcluded,
      deaths: r.deaths,
      adjustedKd: r.adjustedKd,
      components: r.components,
      factors: {
        kills: ratioCap(r.rawFactors.kills, lobbyMeans.kills),
        dmg: ratioCap(r.rawFactors.dmg, lobbyMeans.dmg),
        surv: r.rawFactors.adjDeaths > 0 ? round2(Math.min(3, lobbyMeans.adjDeaths / r.rawFactors.adjDeaths)) : 1,
        assists: ratioCap(r.rawFactors.assists, lobbyMeans.assists),
        trades: ratioCap(r.rawFactors.trades, lobbyMeans.trades),
        obj: ratioCap(r.rawFactors.obj, lobbyMeans.obj),
        open: mode === "snd" || mode === "control" ? ratioCap(r.rawFactors.open, lobbyMeans.open) : 1,
        util: ratioCap(r.rawFactors.util, lobbyMeans.util),
        rot: mode === "hardpoint" ? ratioCap(r.rawFactors.rot, lobbyMeans.rot) : 1,
      },
    }))
    .sort((a, b) => b.rating - a.rating || b.adjustedKd - a.adjustedKd || b.effectiveKills - a.effectiveKills);

  players.forEach((p, idx) => {
    p.rank = idx + 1;
  });

  return {
    mode,
    includeBots,
    lobbyMeanRating: players.length > 0 ? 1.0 : 0,
    weights,
    formulaDescription: `Open formula (${mode}): ${Math.round(weights.gunfight * 100)}% Gunfight + ${Math.round(weights.survival * 100)}% Survival + ${Math.round(weights.trades * 100)}% Trades + ${Math.round(weights.objective * 100)}% Objective + ${Math.round(weights.utility * 100)}% Utility, normalized so lobby average = 1.00 (spawn kills excluded).`,
    players,
  };
}
