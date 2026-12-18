import type { GameMode, MatchReplayV1, TeamId } from "@codm/replay-parser";
import { analyzeControl } from "./control.js";
import { analyzeGunfights } from "./gunfights.js";
import { analyzeHardpoint } from "./hardpoint.js";
import { analyzeMapControl, type MapControlAnalysis } from "./mapControl.js";
import {
  analyzeMatchRating,
  type GsnRatingFactors,
  type MatchRatingAnalysis,
  type PlayerMatchRating,
} from "./rating.js";
import { analyzeSnD } from "./snd.js";
import { analyzeSpawnRelay, type SpawnRelayAnalysis } from "./spawns.js";
import { analyzeUtility } from "./utility.js";
import {
  getCachedReplayAnalysis,
  type CachedReplayAnalysis,
  type ObjectiveMetricKey,
  type ReplayInputEntry,
} from "./playerStats.js";
import { round2, shouldIncludeBots } from "./utils.js";

export interface DebriefInsight {
  title: string;
  detail: string;
  metric?: string;
  tMs?: number;
}

export interface DebriefMoment {
  tMs: number;
  timeLabel: string;
  kind: "swing" | "clutch" | "first_blood" | "multikill" | "utility" | "rotation";
  team?: TeamId;
  title: string;
  detail: string;
}

export interface SessionDebriefClip {
  replayId: string;
  mapName: string;
  tMs: number;
  timeLabel: string;
}

export interface DebriefFeedbackItem {
  title: string;
  detail: string;
  metric?: string;
  clip?: SessionDebriefClip;
}

export interface DebriefStandoutCallout {
  playerId: string;
  ign: string;
  roleTag: string;
  headline: string;
  detail: string;
  rating: number;
  metric: string;
}

export interface DebriefTeamBrief {
  focusTeam: TeamId;
  focusTeamLabel: string;
  opponentTeamLabel: string;
  verdictTitle: string;
  verdictDetail: string;
  teamKd: number;
  oppKd: number;
  teamAdr: number;
  oppAdr: number;
  teamTrades: number;
  deathsTradedPct: number;
  untradedIsolatedPct: number;
  noGunDeaths: number;
  caughtSprintingPct: number;
  hasHardpoint: boolean;
  rotTotal: number;
  rotFasterPct: number | null;
  rotLatePct: number | null;
  rotDiedPct: number | null;
  teamAvg1stArrivalSec: number | null;
  oppAvg1stArrivalSec: number | null;
  teamAvg3rdArrivalSec: number | null;
  oppAvg3rdArrivalSec: number | null;
  rotationVerdict: string | null;
  utilityThrowsPerMap: number;
  oppUtilityThrowsPerMap: number;
  utilityPressurePct: number;
  utilityVoidPct: number;
  oppUtilityVoidPct: number;
  trophyIntercepts: number;
  interceptedByEnemyTrophy: number;
  operatorUses: number;
  operatorKills: number;
  operatorWasted: number;
  utilityVerdict: string | null;
  mapControlPct: number | null;
  oppMapControlPct: number | null;
  spawnFavorPct: number | null;
  firstBloodWinPct: number | null;
  firstBloodSharePct: number | null;
  firstBloodsFor: number;
  firstBloodsAgainst: number;
  livesUsedFor: number | null;
  livesUsedAgainst: number | null;
  standoutPlayer: DebriefStandoutCallout | null;
  needsImprovementPlayer: DebriefStandoutCallout | null;
  teamStrengths: DebriefFeedbackItem[];
  teamLeaks: DebriefFeedbackItem[];
}

export interface RosterPlayerDebriefCard {
  playerId: string;
  ign: string;
  team: TeamId;
  maps: number;
  roleTag: string;
  isStandout: boolean;
  needsFocus: boolean;
  rating: number;
  kills: number;
  deaths: number;
  assists: number;
  kd: number;
  adr: number;
  dmgPerMap: number;
  hillTimeSec: number;
  mapControlPct: number | null;
  trades: number;
  deathsTradedPct: number | null;
  untradedIsolatedPct: number;
  firstBloods: number;
  firstDeaths: number;
  rotTotal: number;
  rotLatePct: number | null;
  rotDiedPct: number | null;
  avgRotArrivalSec: number | null;
  utilityThrows: number;
  utilityPressurePct: number | null;
  utilityVoidPct: number | null;
  trophyStops: number;
  operatorKills: number;
  operatorWasted: number;
  noGunDeaths: number;
  caughtSprintingPct: number;
  slides: number;
  jumps: number;
  avgTtkMs: number | null;
  topWeapon: string | null;
  duels: {
    closePct: number | null;
    midPct: number | null;
    longPct: number | null;
  };
  pros: DebriefFeedbackItem[];
  cons: DebriefFeedbackItem[];
  whatWorked: DebriefFeedbackItem[];
  focusNext: DebriefFeedbackItem[];
  goodNotes: string[];
  fixNotes: string[];
}

export interface MatchDebrief {
  replayHash: string;
  mapId: number;
  mapName: string;
  mode: GameMode;
  durationMs: number;
  focusTeam: TeamId;
  focusTeamLabel: string;
  opponentTeamLabel: string;
  focusScore: number;
  opponentScore: number;
  teamWon: boolean | null;
  headline: string;
  whatWorked: DebriefInsight[];
  toFix: DebriefInsight[];
  nextSessionGoal: string;
  biggestSwing: DebriefMoment | null;
  keyMoments: DebriefMoment[];
  topRatedPlayer: PlayerMatchRating | null;
  ratingSummary: MatchRatingAnalysis;
  quickFacts: Record<string, string | number>;
  teamBrief: DebriefTeamBrief;
  playerCards: RosterPlayerDebriefCard[];
}

export interface AnalyzeDebriefOptions {
  replayId?: string;
  focusTeam?: TeamId;
  focusSide?: "us" | "opponent";
  focusPlayerIds?: string[];
  focusClanTag?: string;
  focusRosterName?: string;
  includeBots?: boolean;
}

export interface SessionDebriefObjectiveSuggestion {
  metricKey: ObjectiveMetricKey;
  targetValue: number;
  comparator: "lte" | "gte";
  scopeMode: "all" | "hardpoint" | "snd" | "control";
  title: string;
}

export interface SessionDebriefActionItem {
  title: string;
  tip: string;
  metricText?: string;
  suggestObjective?: SessionDebriefObjectiveSuggestion;
  clips: SessionDebriefClip[];
}

export interface SessionRotationCell {
  label: string;
  cycle: number;
  status: "ok" | "late" | "died" | "deep" | "na";
  arrivalSec: number | null;
}

export interface SessionDebriefMapRow {
  replayId: string;
  recordedAt: number;
  mapId: number;
  mapName: string;
  mode: GameMode;
  opponent: string;
  scoreLabel: string;
  outcome: "W" | "L" | "D";
  rating: number;
  kills: number;
  deaths: number;
  damage: number;
  hillTimeSec: number | null;
  sndAdr: number | null;
  lateCount: number;
  totalRotations: number;
  noGunDeaths: number;
  strongestFactor: string | null;
  weakestFactor: string | null;
  rotationGrid: SessionRotationCell[];
}

export interface SessionDebriefResult {
  mapsCount: number;
  wins: number;
  losses: number;
  draws: number;
  focusTeam: TeamId;
  focusTeamLabel: string;
  opponentTeamLabel: string;
  focusPlayerId: string | null;
  focusIgn: string;
  availablePlayers: Array<{ playerId: string; ign: string; maps: number; isPov: boolean }>;
  kpis: {
    rating: number;
    ratingDelta: number | null;
    ratingFactors: GsnRatingFactors;
    kills: number;
    deaths: number;
    kd: number;
    kdDelta: number | null;
    dmgPerMap: number | null;
    sndAdr: number | null;
    hillTimeSecPerMap: number | null;
    hillTimeDeltaSec: number | null;
    deathsTradedPct: number | null;
    avgAliveSecPerLife: number | null;
    hasHp: boolean;
    hasSnd: boolean;
  };
  verdict: {
    summaryLine: string;
    bestFactor: { key: string; label: string; value: number } | null;
    weakestFactor: { key: string; label: string; value: number } | null;
    comparedMaps: number;
  };
  teamBrief: DebriefTeamBrief;
  whatWorked: Array<{ title: string; detail: string; metric?: string }>;
  focusNext: SessionDebriefActionItem[];
  whyYouDied: {
    totalDeaths: number;
    rows: Array<{
      key: "alone" | "caughtSprinting" | "mateNearDidntTrade" | "onObjective" | "noGun" | "spawn";
      label: string;
      count: number;
      pct: number;
      lobbyPct: number | null;
      tone: "bad" | "ok" | "dim";
    }>;
    tradedPct: number;
    killedMostlyBy: Array<{ category: string; count: number }>;
  };
  yourFights: {
    duels: Array<{
      bucket: "<10m" | "10-25m" | ">25m";
      label: string;
      wins: number;
      losses: number;
      winPct: number;
    }>;
    killCategories: Array<{ category: string; sharePct: number }>;
    topWeapon: { name: string; kills: number } | null;
  };
  hillPositioning: {
    onPct: number;
    edge8mPct: number;
    awayPct: number;
    contestedSecPerMap: number;
  } | null;
  mapByMap: SessionDebriefMapRow[];
  mechanics?: {
    slidesPerMap: number;
    jumpsPerMap: number;
    pronesPerMap: number;
    crouchesPerMap: number;
    mantlesPerMap: number;
    distancePerMapM: number;
    avgBulletsToKill: number | null;
    avgTtkMs: number | null;
  };
  playerCards: RosterPlayerDebriefCard[];
}

const FACTOR_LABELS: Record<keyof GsnRatingFactors, string> = {
  kills: "Kills",
  dmg: "Damage",
  surv: "Survival",
  assists: "Assists",
  trades: "Trades",
  obj: "Objective",
  open: "Opening duels",
  util: "Utility",
  rot: "Rotation cuts",
};

export function formatClockMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function resolveFocusTeamForReplay(
  replay: MatchReplayV1,
  options?: {
    focusTeam?: TeamId;
    focusSide?: "us" | "opponent";
    focusPlayerIds?: string[];
    focusClanTag?: string;
  },
): TeamId {
  if (options?.focusTeam !== undefined) {
    return options.focusTeam;
  }

  let baseTeam: TeamId | null = null;
  const active = replay.players.filter((p) => !p.isSpectator);

  if (options?.focusPlayerIds && options.focusPlayerIds.length > 0) {
    const idSet = new Set(options.focusPlayerIds);
    let t0 = 0;
    let t1 = 0;
    for (const p of active) {
      if (idSet.has(p.id)) {
        if (p.team === 0) t0 += 1;
        else t1 += 1;
      }
    }
    if (t0 !== t1) {
      baseTeam = t0 > t1 ? 0 : 1;
    }
  }

  if (baseTeam === null && options?.focusClanTag) {
    const normTag = options.focusClanTag.trim().toLowerCase();
    if (normTag.length > 0) {
      let t0 = 0;
      let t1 = 0;
      for (const p of active) {
        const clan = p.profile?.clan?.trim().toLowerCase() ?? "";
        const ign = p.ign.trim().toLowerCase();
        const hit = clan === normTag || ign.startsWith(`${normTag} `) || ign.startsWith(`${normTag}.`) || ign === normTag;
        if (hit) {
          if (p.team === 0) t0 += 1;
          else t1 += 1;
        }
      }
      if (t0 !== t1) {
        baseTeam = t0 > t1 ? 0 : 1;
      }
    }
  }

  if (baseTeam === null) {
    for (const povId of replay.meta.povPlayerIds) {
      const p = active.find((pl) => pl.id === povId);
      if (p) {
        baseTeam = p.team;
        break;
      }
    }
  }

  if (baseTeam === null) {
    const pov = active.find((pl) => pl.isPov);
    baseTeam = pov?.team ?? 0;
  }

  return options?.focusSide === "opponent" ? (baseTeam === 0 ? 1 : 0) : baseTeam;
}

export function inferTeamLabelFromPlayers(
  players: ReadonlyArray<{
    ign: string;
    team: TeamId;
    isBot?: boolean;
    isSpectator?: boolean;
    profile?: { clan?: string };
  }>,
  team: TeamId,
  fallbackLabel?: string,
): string {
  const members = players.filter((p) => !p.isSpectator && !p.isBot && p.team === team);
  if (members.length === 0) return fallbackLabel ?? `Team ${team + 1}`;

  const clanCounts = new Map<string, number>();
  for (const p of members) {
    const clan = p.profile?.clan?.trim();
    if (clan && clan.length >= 2) {
      clanCounts.set(clan, (clanCounts.get(clan) ?? 0) + 1);
    }
  }
  const topClan = Array.from(clanCounts.entries()).sort((a, b) => b[1] - a[1])[0];
  if (topClan && topClan[1] >= 2) return topClan[0];

  const tagCounts = new Map<string, number>();
  for (const p of members) {
    const clean = p.ign.trim();
    const m = clean.match(/^([A-Za-z0-9_.]{2,6})[\s._-]/);
    const token = m ? m[1] : clean.split(/\s+/)[0] ?? "";
    if (token.length >= 2) {
      tagCounts.set(token, (tagCounts.get(token) ?? 0) + 1);
    }
  }
  const topTag = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1])[0];
  if (topTag && topTag[1] >= 2) return topTag[0];

  return fallbackLabel ?? `Team ${team + 1}`;
}

interface AggregateEvaluation {
  wins: number;
  losses: number;
  draws: number;
  kills: number;
  deaths: number;
  assists: number;
  kd: number;
  oppKd: number;
  adr: number;
  oppAdr: number;
  avgRating: number;
  avgFactors: GsnRatingFactors;
  hpMaps: number;
  sndMaps: number;
  ctrlMaps: number;
  totalDamage: number;
  dmgPerMap: number | null;
  sndAdr: number | null;
  hillTimeSecPerMap: number | null;
  deathsTradedPct: number | null;
  avgAliveSecPerLife: number | null;
  trades: number;
  whyCounts: {
    spawn: number;
    noGun: number;
    caughtSprinting: number;
    alone: number;
    onObjective: number;
    mateNearDidntTrade: number;
  };
  lobWhyTotals: { alone: number; caughtSprinting: number; deaths: number };
  killedByCat: Map<string, number>;
  killCat: Map<string, number>;
  weaponKillsMap: Map<string, { name: string; kills: number }>;
  duelRec: {
    "<10m": { wins: number; losses: number };
    "10-25m": { wins: number; losses: number };
    ">25m": { wins: number; losses: number };
  };
  onMs: number;
  edgeMs: number;
  awayMs: number;
  contestedSecPerMap: number;
  rotTotal: number;
  rotLate: number;
  rotDied: number;
  rotFasterCount: number;
  rotComparedCount: number;
  rot1stSumMs: number;
  rot1stN: number;
  rot3rdSumMs: number;
  rot3rdN: number;
  oppRot1stSumMs: number;
  oppRot1stN: number;
  oppRot3rdSumMs: number;
  oppRot3rdN: number;
  playerRotArrSumMs: number;
  playerRotArrN: number;
  noGunDeaths: number;
  skillUses: number;
  skillKills: number;
  skillWasted: number;
  nadeThrown: number;
  nadePressureOrDirect: number;
  nadeVoid: number;
  nadeIntercepted: number;
  trophyStops: number;
  clutchesWon: number;
  firstBloods: number;
  firstDeaths: number;
  oppFirstBloods: number;
  livesUsedFor: number | null;
  livesUsedAgainst: number | null;
  oppKills: number;
  oppDeaths: number;
  oppDamage: number;
  oppNadeThrown: number;
  oppNadeVoid: number;
  oppMapsDenom: number;
  mapControlSumPct: number;
  oppMapControlSumPct: number;
  mapControlN: number;
  spawnFavorSumPct: number;
  spawnFavorN: number;
  slides: number;
  jumps: number;
  prones: number;
  crouches: number;
  mantles: number;
  distanceM: number;
  avgBulletsToKill: number | null;
  avgTtkMs: number | null;
  rotDeathClips: SessionDebriefClip[];
  sprintClips: SessionDebriefClip[];
  isolatedClips: SessionDebriefClip[];
  noGunClips: SessionDebriefClip[];
  mapRows: SessionDebriefMapRow[];
  teamPlayerSlots: number;
}

function getBundleWithSpatial(
  replay: MatchReplayV1,
  focusTeam: TeamId,
  includeBots: boolean | undefined,
  precomputed?: CachedReplayAnalysis,
): {
  bundle: CachedReplayAnalysis;
  mapControl: MapControlAnalysis;
  spawnRelay: SpawnRelayAnalysis | null;
} {
  const bots = shouldIncludeBots(replay, includeBots);
  const bundle = precomputed ?? getCachedReplayAnalysis(replay, bots);
  const mapControl =
    bundle.mapControl ?? analyzeMapControl(replay, { focusTeam, includeBots: bots });
  const spawnRelay =
    replay.meta.mode === "hardpoint"
      ? bundle.spawnRelay ?? analyzeSpawnRelay(replay, { includeBots: bots })
      : null;
  return { bundle, mapControl, spawnRelay };
}

function evaluateAggregateScope(
  targetEntries: ReplayInputEntry[],
  playerFilterId: string | null,
  opts: {
    focusTeam?: TeamId;
    focusSide?: "us" | "opponent";
    focusPlayerIds?: string[];
    focusClanTag?: string;
    includeBots?: boolean;
  },
): AggregateEvaluation {
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let kills = 0;
  let deaths = 0;
  let assists = 0;
  let tradedDeaths = 0;
  let trades = 0;
  let hpMaps = 0;
  let sndMaps = 0;
  let ctrlMaps = 0;
  let hpPlayerSlots = 0;
  let teamPlayerSlots = 0;
  let totalDamage = 0;
  let dmgHpSum = 0;
  let sndDmgSum = 0;
  let sndPlayerRounds = 0;
  let hillTimeMs = 0;
  let onMs = 0;
  let edgeMs = 0;
  let awayMs = 0;
  let contestedMs = 0;
  let aliveMs = 0;
  let livesTotal = 0;
  let ratingSum = 0;
  let ratingN = 0;
  let rotTotal = 0;
  let rotLate = 0;
  let rotDied = 0;
  let rotFasterCount = 0;
  let rotComparedCount = 0;
  let rot1stSumMs = 0;
  let rot1stN = 0;
  let rot3rdSumMs = 0;
  let rot3rdN = 0;
  let oppRot1stSumMs = 0;
  let oppRot1stN = 0;
  let oppRot3rdSumMs = 0;
  let oppRot3rdN = 0;
  let playerRotArrSumMs = 0;
  let playerRotArrN = 0;
  let noGunDeaths = 0;
  let skillUses = 0;
  let skillKills = 0;
  let skillWasted = 0;
  let nadeThrown = 0;
  let nadePressureOrDirect = 0;
  let nadeVoid = 0;
  let nadeIntercepted = 0;
  let trophyStops = 0;
  let clutchesWon = 0;
  let firstBloods = 0;
  let firstDeaths = 0;
  let oppFirstBloods = 0;
  let livesUsedForSum = 0;
  let livesUsedAgainstSum = 0;
  let hasLivesData = false;
  let oppKills = 0;
  let oppDeaths = 0;
  let oppDamage = 0;
  let oppNadeThrown = 0;
  let oppNadeVoid = 0;
  let oppMapsDenom = 0;
  let mapControlSumPct = 0;
  let oppMapControlSumPct = 0;
  let mapControlN = 0;
  let spawnFavorSumPct = 0;
  let spawnFavorN = 0;
  let slides = 0;
  let jumps = 0;
  let prones = 0;
  let crouches = 0;
  let mantles = 0;
  let distanceM = 0;
  let btkSum = 0;
  let btkN = 0;
  let ttkSum = 0;
  let ttkN = 0;

  const factorSums: GsnRatingFactors = {
    kills: 0,
    dmg: 0,
    surv: 0,
    assists: 0,
    trades: 0,
    obj: 0,
    open: 0,
    util: 0,
    rot: 0,
  };
  const whyCounts = {
    spawn: 0,
    noGun: 0,
    caughtSprinting: 0,
    alone: 0,
    onObjective: 0,
    mateNearDidntTrade: 0,
  };
  const lobWhyTotals = { alone: 0, caughtSprinting: 0, deaths: 0 };
  const killedByCat = new Map<string, number>();
  const killCat = new Map<string, number>();
  const weaponKillsMap = new Map<string, { name: string; kills: number }>();
  const duelRec = {
    "<10m": { wins: 0, losses: 0 },
    "10-25m": { wins: 0, losses: 0 },
    ">25m": { wins: 0, losses: 0 },
  };
  const rotDeathClips: SessionDebriefClip[] = [];
  const sprintClips: SessionDebriefClip[] = [];
  const isolatedClips: SessionDebriefClip[] = [];
  const noGunClips: SessionDebriefClip[] = [];
  const mapRows: SessionDebriefMapRow[] = [];

  for (const entry of targetEntries) {
    const r = entry.replay;
    const focusP = playerFilterId
      ? r.players.find((pl) => !pl.isSpectator && pl.id === playerFilterId)
      : undefined;
    if (playerFilterId && !focusP) continue;

    const fTeam: TeamId = focusP
      ? focusP.team
      : resolveFocusTeamForReplay(r, {
          focusTeam: opts.focusTeam,
          focusSide: opts.focusSide,
          focusPlayerIds: opts.focusPlayerIds,
          focusClanTag: opts.focusClanTag,
        });
    const oTeam: TeamId = fTeam === 0 ? 1 : 0;

    const { bundle, mapControl, spawnRelay } = getBundleWithSpatial(
      r,
      fTeam,
      opts.includeBots,
      entry.precomputed,
    );

    const myScore = r.meta.finalScore[fTeam];
    const oppScore = r.meta.finalScore[oTeam];
    const outcome: "W" | "L" | "D" = myScore > oppScore ? "W" : myScore < oppScore ? "L" : "D";
    if (outcome === "W") wins += 1;
    else if (outcome === "L") losses += 1;
    else draws += 1;

    const targetPlayers = playerFilterId
      ? bundle.gunfights.players.filter((gp) => gp.playerId === playerFilterId)
      : bundle.gunfights.players.filter((gp) => gp.team === fTeam && !gp.isBot);
    const oppPlayers = bundle.gunfights.players.filter((gp) => gp.team === oTeam && !gp.isBot);
    const slotCount = Math.max(1, targetPlayers.length);
    teamPlayerSlots += slotCount;
    oppMapsDenom += 1;

    const targetIdSet = new Set(targetPlayers.map((tp) => tp.playerId));
    for (const gp of bundle.gunfights.players) {
      if (!targetIdSet.has(gp.playerId)) {
        lobWhyTotals.deaths += gp.deaths;
        lobWhyTotals.alone += gp.whyYouDiedExclusive.alone;
        lobWhyTotals.caughtSprinting += gp.whyYouDiedExclusive.caughtSprinting;
      }
    }
    for (const op of oppPlayers) {
      oppKills += op.kills;
      oppDeaths += op.deaths;
      oppDamage += op.damage;
    }

    mapControlSumPct += mapControl.teamSharePct[fTeam] ?? 50;
    oppMapControlSumPct += mapControl.teamSharePct[oTeam] ?? 50;
    mapControlN += 1;
    if (spawnRelay && spawnRelay.hasSplit) {
      spawnFavorSumPct += spawnRelay.spawnsFavorPct[fTeam] ?? 50;
      spawnFavorN += 1;
    }

    let mapKills = 0;
    let mapDeaths = 0;
    let mapDmg = 0;
    let mapNoGun = 0;
    for (const gp of targetPlayers) {
      mapKills += gp.kills;
      mapDeaths += gp.deaths;
      mapDmg += gp.damage;
      mapNoGun += gp.noGunDeaths;
      totalDamage += gp.damage;
      kills += gp.kills;
      deaths += gp.deaths;
      assists += gp.assists;
      tradedDeaths += gp.tradedDeaths;
      trades += gp.trades;
      noGunDeaths += gp.noGunDeaths;
      aliveMs += gp.aliveMsTotal;
      slides += gp.slides;
      jumps += gp.jumps;
      prones += gp.prones;
      crouches += gp.crouches;
      mantles += gp.mantles;
      distanceM += gp.distanceM;
      if (gp.avgBulletsToKill !== null) {
        btkSum += gp.avgBulletsToKill;
        btkN += 1;
      }
      if (gp.avgTtkMs !== null) {
        ttkSum += gp.avgTtkMs;
        ttkN += 1;
      }
      livesTotal += Math.max(1, gp.deaths + 1);
      whyCounts.spawn += gp.whyYouDiedExclusive.spawn;
      whyCounts.noGun += gp.whyYouDiedExclusive.noGun;
      whyCounts.caughtSprinting += gp.whyYouDiedExclusive.caughtSprinting;
      whyCounts.alone += gp.whyYouDiedExclusive.alone;
      whyCounts.onObjective += gp.whyYouDiedExclusive.onObjective;
      whyCounts.mateNearDidntTrade += gp.whyYouDiedExclusive.mateNearDidntTrade;

      for (const db of ["<10m", "10-25m", ">25m"] as const) {
        duelRec[db].wins += gp.duelRecordByDistance[db].wins;
        duelRec[db].losses += gp.duelRecordByDistance[db].losses;
      }
      for (const [cat, cnt] of Object.entries(gp.killedByCategories)) {
        killedByCat.set(cat, (killedByCat.get(cat) ?? 0) + cnt);
      }
      for (const pw of gp.perWeaponStats) {
        if (pw.kills > 0) {
          killCat.set(pw.category, (killCat.get(pw.category) ?? 0) + pw.kills);
          if (!["Lethal", "Smoke", "Tactical", "Trophy", "Operator", "Scorestreak"].includes(pw.category)) {
            const wk = weaponKillsMap.get(pw.name) ?? { name: pw.name, kills: 0 };
            wk.kills += pw.kills;
            weaponKillsMap.set(pw.name, wk);
          }
        }
      }
      for (const dc of gp.deathClips) {
        const seekMs = Math.max(0, dc.tMs - 6000);
        const clip: SessionDebriefClip = {
          replayId: entry.replayId,
          mapName: r.meta.mapName,
          tMs: seekMs,
          timeLabel: formatClockMs(Math.max(0, seekMs - (r.meta.liveStartMs ?? 0))),
        };
        if (dc.reason === "caughtSprinting" && sprintClips.length < 4) sprintClips.push(clip);
        if (dc.reason === "alone" && isolatedClips.length < 4) isolatedClips.push(clip);
        if (dc.reason === "noGun" && noGunClips.length < 4) noGunClips.push(clip);
      }
    }

    const rPlayers = playerFilterId
      ? bundle.rating.players.filter((rp) => rp.playerId === playerFilterId)
      : bundle.rating.players.filter((rp) => rp.team === fTeam && !rp.isBot);
    const mapRating =
      rPlayers.length > 0 ? round2(rPlayers.reduce((s, rp) => s + rp.rating, 0) / rPlayers.length) : 1.0;
    ratingSum += mapRating;
    ratingN += 1;
    const mapFactors: GsnRatingFactors = {
      kills: 0,
      dmg: 0,
      surv: 0,
      assists: 0,
      trades: 0,
      obj: 0,
      open: 0,
      util: 0,
      rot: 0,
    };
    if (rPlayers.length > 0) {
      for (const fk of Object.keys(factorSums) as Array<keyof GsnRatingFactors>) {
        const mv = rPlayers.reduce((s, rp) => s + rp.factors[fk], 0) / rPlayers.length;
        mapFactors[fk] = round2(mv);
        factorSums[fk] += mv;
      }
    }

    const targetIgnSet = new Set(targetPlayers.map((tp) => tp.ign));
    for (const ue of bundle.utility.events) {
      const isUtilityProj =
        ue.kind === "lethal" || ue.kind === "smoke" || ue.kind === "tactical" || ue.kind === "trophy";
      if (ue.team === oTeam && isUtilityProj) {
        oppNadeThrown += 1;
        if (ue.impact === "Wasted") oppNadeVoid += 1;
      }
      if (
        ue.impact === "Intercepted" &&
        (playerFilterId
          ? Boolean(ue.interceptedByIgn && targetIgnSet.has(ue.interceptedByIgn))
          : ue.team === oTeam)
      ) {
        trophyStops += 1;
      }
      const matchOwner = playerFilterId ? ue.ownerId === playerFilterId : ue.team === fTeam;
      if (!matchOwner) continue;
      if (ue.kind === "operator") {
        skillUses += 1;
        if (ue.impact === "Wasted") skillWasted += 1;
      } else if (isUtilityProj) {
        nadeThrown += 1;
        if (ue.impact === "Direct" || ue.impact === "Pressure") nadePressureOrDirect += 1;
        if (ue.impact === "Wasted") nadeVoid += 1;
        if (ue.impact === "Intercepted") nadeIntercepted += 1;
      }
    }
    if (playerFilterId) {
      const pu = bundle.utility.players.find((up) => up.playerId === playerFilterId);
      if (pu) skillKills += pu.operatorKills;
    } else {
      skillKills += bundle.utility.teams[fTeam]?.operatorKills ?? 0;
    }

    let mapHillSec: number | null = null;
    let mapSndAdr: number | null = null;
    let mapLate = 0;
    let mapRots = 0;
    const rotationGrid: SessionRotationCell[] = [];

    if (r.meta.mode === "hardpoint" && bundle.hardpoint) {
      hpMaps += 1;
      hpPlayerSlots += slotCount;
      dmgHpSum += mapDmg;
      contestedMs += bundle.hardpoint.totalContestedMs;
      const presList = (bundle.hardpoint.playerZonePresence ?? []).filter((pz) =>
        playerFilterId ? pz.playerId === playerFilterId : pz.team === fTeam,
      );
      const hMs = presList.reduce((s, z) => s + z.onHillMs, 0);
      const eMs = presList.reduce((s, z) => s + z.edgeMs, 0);
      const aMs = presList.reduce((s, z) => s + z.outsideMs, 0);
      hillTimeMs += hMs;
      onMs += hMs;
      edgeMs += eMs;
      awayMs += aMs;
      mapHillSec = Math.round((presList.length > 0 ? hMs / presList.length : 0) / 1000);

      const rots = bundle.hardpoint.rotations;
      for (let ri = 0; ri < rots.length; ri++) {
        const rot = rots[ri];
        if (ri === 0) {
          rotationGrid.push({ label: rot.label, cycle: rot.cycle, status: "ok", arrivalSec: 0 });
          continue;
        }
        mapRots += 1;
        rotTotal += 1;

        const teamArr = rot.arrivals[fTeam];
        const oppArr = rot.arrivals[oTeam];
        if (teamArr.firstPlayerOffsetMs !== null) {
          rot1stSumMs += teamArr.firstPlayerOffsetMs;
          rot1stN += 1;
        }
        if (teamArr.thirdPlayerOffsetMs !== null) {
          rot3rdSumMs += teamArr.thirdPlayerOffsetMs;
          rot3rdN += 1;
        }
        if (oppArr.firstPlayerOffsetMs !== null) {
          oppRot1stSumMs += oppArr.firstPlayerOffsetMs;
          oppRot1stN += 1;
        }
        if (oppArr.thirdPlayerOffsetMs !== null) {
          oppRot3rdSumMs += oppArr.thirdPlayerOffsetMs;
          oppRot3rdN += 1;
        }
        if (teamArr.firstPlayerOffsetMs !== null || oppArr.firstPlayerOffsetMs !== null) {
          rotComparedCount += 1;
          const ourOff = teamArr.firstPlayerOffsetMs ?? 30_000;
          const theirOff = oppArr.firstPlayerOffsetMs ?? 30_000;
          if (ourOff < theirOff) {
            rotFasterCount += 1;
          }
        }

        if (playerFilterId) {
          const reason = rot.lateRotationReasons[playerFilterId];
          const died = reason === "died_on_route";
          const late = Boolean(reason);
          if (late) {
            rotLate += 1;
            mapLate += 1;
          }
          if (died) {
            rotDied += 1;
            if (rotDeathClips.length < 4) {
              const seekMs = Math.max(0, rot.startMs);
              rotDeathClips.push({
                replayId: entry.replayId,
                mapName: r.meta.mapName,
                tMs: seekMs,
                timeLabel: formatClockMs(Math.max(0, seekMs - (r.meta.liveStartMs ?? 0))),
              });
            }
          }
          const lr = rot.lateRotations.find((l) => l.playerId === playerFilterId);
          let pOffsetMs: number | null = lr?.arrivalOffsetMs ?? null;
          if (pOffsetMs === null) {
            if (teamArr.firstPlayerId === playerFilterId) pOffsetMs = teamArr.firstPlayerOffsetMs;
            else if (teamArr.thirdPlayerId === playerFilterId) pOffsetMs = teamArr.thirdPlayerOffsetMs;
            else if (teamArr.arrivedPlayerIds.includes(playerFilterId)) pOffsetMs = teamArr.firstPlayerOffsetMs;
          }
          if (pOffsetMs !== null) {
            playerRotArrSumMs += pOffsetMs;
            playerRotArrN += 1;
          }
          const status: SessionRotationCell["status"] = died ? "died" : late ? "late" : "ok";
          rotationGrid.push({
            label: rot.label,
            cycle: rot.cycle,
            status,
            arrivalSec: pOffsetMs !== null ? round2(pOffsetMs / 1000) : null,
          });
        } else {
          const teamLate = rot.lateRotations.filter((l) => l.team === fTeam);
          const lateHere = teamLate.length > 1;
          const diedHere = teamLate.some((l) => l.reason === "died_on_route");
          if (lateHere) {
            rotLate += 1;
            mapLate += 1;
          }
          if (diedHere) rotDied += 1;
          rotationGrid.push({
            label: rot.label,
            cycle: rot.cycle,
            status: diedHere ? "died" : lateHere ? "late" : "ok",
            arrivalSec:
              teamArr.thirdPlayerOffsetMs !== null ? round2(teamArr.thirdPlayerOffsetMs / 1000) : null,
          });
        }
      }
    } else if (r.meta.mode === "snd" && bundle.snd) {
      sndMaps += 1;
      sndDmgSum += mapDmg;
      const rLen = Math.max(1, bundle.snd.rounds.length);
      sndPlayerRounds += rLen * slotCount;
      mapSndAdr = Math.round(mapDmg / slotCount / rLen);
      for (const rd of bundle.snd.rounds) {
        if (rd.firstBlood) {
          if (playerFilterId) {
            if (rd.firstBlood.killerId === playerFilterId) firstBloods += 1;
            if (rd.firstBlood.victimId === playerFilterId) firstDeaths += 1;
          } else {
            if (rd.firstBlood.killerTeam === fTeam) firstBloods += 1;
            else if (rd.firstBlood.killerTeam === oTeam) oppFirstBloods += 1;
            if (rd.firstBlood.victimTeam === fTeam) firstDeaths += 1;
          }
        }
      }
      for (const cl of bundle.snd.clutches) {
        if (cl.won && (playerFilterId ? cl.playerId === playerFilterId : cl.team === fTeam)) {
          clutchesWon += 1;
        }
      }
    } else if (r.meta.mode === "control" && bundle.control) {
      ctrlMaps += 1;
      hasLivesData = true;
      livesUsedForSum += bundle.control.totalLivesUsed[fTeam] ?? 0;
      livesUsedAgainstSum += bundle.control.totalLivesUsed[oTeam] ?? 0;
    }

    const relevantFactorKeys: Array<keyof GsnRatingFactors> =
      r.meta.mode === "hardpoint"
        ? ["kills", "dmg", "surv", "assists", "trades", "obj", "util", "rot"]
        : ["kills", "dmg", "surv", "assists", "trades", "open", "obj", "util"];
    const fSorted = relevantFactorKeys
      .map((k) => ({ key: k, label: FACTOR_LABELS[k], value: mapFactors[k] }))
      .sort((a, b) => b.value - a.value);
    const strongest = fSorted[0] && fSorted[0].value >= 1.1 ? `+ ${fSorted[0].label}` : null;
    const weakest =
      fSorted[fSorted.length - 1] && fSorted[fSorted.length - 1].value < 0.9
        ? `− ${fSorted[fSorted.length - 1].label}`
        : null;

    mapRows.push({
      replayId: entry.replayId,
      recordedAt: entry.recordedAt,
      mapId: r.meta.mapId,
      mapName: r.meta.mapName,
      mode: r.meta.mode,
      opponent: entry.opponent || inferTeamLabelFromPlayers(r.players, oTeam),
      scoreLabel: `${myScore}–${oppScore}`,
      outcome,
      rating: mapRating,
      kills: mapKills,
      deaths: mapDeaths,
      damage: mapDmg,
      hillTimeSec: mapHillSec,
      sndAdr: mapSndAdr,
      lateCount: mapLate,
      totalRotations: mapRots,
      noGunDeaths: mapNoGun,
      strongestFactor: strongest,
      weakestFactor: weakest,
      rotationGrid,
    });
  }

  const avgRating = ratingN > 0 ? round2(ratingSum / ratingN) : 1.0;
  const avgFactors: GsnRatingFactors = {
    kills: ratingN > 0 ? round2(factorSums.kills / ratingN) : 1,
    dmg: ratingN > 0 ? round2(factorSums.dmg / ratingN) : 1,
    surv: ratingN > 0 ? round2(factorSums.surv / ratingN) : 1,
    assists: ratingN > 0 ? round2(factorSums.assists / ratingN) : 1,
    trades: ratingN > 0 ? round2(factorSums.trades / ratingN) : 1,
    obj: ratingN > 0 ? round2(factorSums.obj / ratingN) : 1,
    open: ratingN > 0 ? round2(factorSums.open / ratingN) : 1,
    util: ratingN > 0 ? round2(factorSums.util / ratingN) : 1,
    rot: ratingN > 0 ? round2(factorSums.rot / ratingN) : 1,
  };
  const kd = deaths > 0 ? round2(kills / deaths) : kills;
  const oppKd = oppDeaths > 0 ? round2(oppKills / oppDeaths) : oppKills;
  const adr = teamPlayerSlots > 0 ? round2(totalDamage / teamPlayerSlots) : 0;
  const oppAdr = oppMapsDenom > 0 ? round2(oppDamage / (oppMapsDenom * Math.max(1, teamPlayerSlots / Math.max(1, mapRows.length)))) : 0;

  const hillTimeSecPerMap =
    hpPlayerSlots > 0 ? Math.round(hillTimeMs / 1000 / hpPlayerSlots) : null;
  const dmgPerMap =
    teamPlayerSlots > 0 ? Math.round(totalDamage / teamPlayerSlots) : null;
  const sndAdr = sndPlayerRounds > 0 ? Math.round(sndDmgSum / sndPlayerRounds) : null;

  return {
    wins,
    losses,
    draws,
    kills,
    deaths,
    assists,
    kd,
    oppKd,
    adr,
    oppAdr,
    avgRating,
    avgFactors,
    hpMaps,
    sndMaps,
    ctrlMaps,
    totalDamage,
    dmgPerMap,
    sndAdr,
    hillTimeSecPerMap,
    deathsTradedPct: deaths >= 4 ? Math.round((tradedDeaths / deaths) * 100) : null,
    avgAliveSecPerLife: livesTotal >= 3 && aliveMs > 0 ? Math.round(aliveMs / 1000 / livesTotal) : null,
    trades,
    whyCounts,
    lobWhyTotals,
    killedByCat,
    killCat,
    weaponKillsMap,
    duelRec,
    onMs,
    edgeMs,
    awayMs,
    contestedSecPerMap: hpMaps > 0 ? Math.round(contestedMs / 1000 / hpMaps) : 0,
    rotTotal,
    rotLate,
    rotDied,
    rotFasterCount,
    rotComparedCount,
    rot1stSumMs,
    rot1stN,
    rot3rdSumMs,
    rot3rdN,
    oppRot1stSumMs,
    oppRot1stN,
    oppRot3rdSumMs,
    oppRot3rdN,
    playerRotArrSumMs,
    playerRotArrN,
    noGunDeaths,
    skillUses,
    skillKills,
    skillWasted,
    nadeThrown,
    nadePressureOrDirect,
    nadeVoid,
    nadeIntercepted,
    trophyStops,
    clutchesWon,
    firstBloods,
    firstDeaths,
    oppFirstBloods,
    livesUsedFor: hasLivesData ? livesUsedForSum : null,
    livesUsedAgainst: hasLivesData ? livesUsedAgainstSum : null,
    oppKills,
    oppDeaths,
    oppDamage,
    oppNadeThrown,
    oppNadeVoid,
    oppMapsDenom,
    mapControlSumPct,
    oppMapControlSumPct,
    mapControlN,
    spawnFavorSumPct,
    spawnFavorN,
    slides,
    jumps,
    prones,
    crouches,
    mantles,
    distanceM,
    avgBulletsToKill: btkN > 0 ? round2(btkSum / btkN) : null,
    avgTtkMs: ttkN > 0 ? Math.round(ttkSum / ttkN) : null,
    rotDeathClips,
    sprintClips,
    isolatedClips,
    noGunClips,
    mapRows,
    teamPlayerSlots,
  };
}

function buildPlayerCardFromSub(
  player: { playerId: string; ign: string; team: TeamId; maps: number },
  sub: AggregateEvaluation,
): {
  card: RosterPlayerDebriefCard;
  strengthScore: number;
  leakScore: number;
} {
  const maps = Math.max(1, sub.mapRows.length);
  const topWeapon =
    Array.from(sub.weaponKillsMap.values()).sort((a, b) => b.kills - a.kills)[0]?.name ?? null;
  const isoPct = sub.deaths > 0 ? Math.round((sub.whyCounts.alone / sub.deaths) * 100) : 0;
  const sprintPct = sub.deaths > 0 ? Math.round((sub.whyCounts.caughtSprinting / sub.deaths) * 100) : 0;
  const hillSecPerMap = sub.hillTimeSecPerMap ?? 0;
  const dmgPerMap = Math.round(sub.totalDamage / maps);
  const adr = round2(sub.totalDamage / maps);
  const mapControlPct =
    sub.mapControlN > 0 ? round2(sub.mapControlSumPct / sub.mapControlN) : null;
  const rotLatePct =
    sub.rotTotal > 0 ? Math.round((sub.rotLate / sub.rotTotal) * 100) : null;
  const rotDiedPct =
    sub.rotTotal > 0 ? Math.round((sub.rotDied / sub.rotTotal) * 100) : null;
  const avgRotArrivalSec =
    sub.playerRotArrN > 0 ? round2(sub.playerRotArrSumMs / 1000 / sub.playerRotArrN) : null;
  const utilityPressurePct =
    sub.nadeThrown > 0 ? Math.round((sub.nadePressureOrDirect / sub.nadeThrown) * 100) : null;
  const utilityVoidPct =
    sub.nadeThrown > 0 ? Math.round((sub.nadeVoid / sub.nadeThrown) * 100) : null;

  const pctFor = (b: "<10m" | "10-25m" | ">25m") => {
    const w = sub.duelRec[b].wins;
    const l = sub.duelRec[b].losses;
    return w + l > 0 ? Math.round((w / (w + l)) * 100) : null;
  };
  const closePct = pctFor("<10m");
  const midPct = pctFor("10-25m");
  const longPct = pctFor(">25m");

  let roleTag = "Flex";
  if (sub.hpMaps > 0 && (hillSecPerMap >= 60 || sub.avgFactors.obj >= 1.25)) {
    roleTag = "Hill Anchor";
  } else if (sub.firstBloods >= 2 || (sub.sndMaps > 0 && sub.avgFactors.open >= 1.25)) {
    roleTag = "Entry / Opening";
  } else if (sub.trophyStops >= 2 || (sub.nadeThrown >= maps * 4 && (utilityPressurePct ?? 0) >= 50)) {
    roleTag = "Support / Utility";
  } else if (sub.avgRating >= 1.12 || sub.kd >= 1.18) {
    roleTag = "Slayer";
  }

  const pros: DebriefFeedbackItem[] = [];
  const cons: DebriefFeedbackItem[] = [];
  const whatWorked: DebriefFeedbackItem[] = [];
  const focusNext: DebriefFeedbackItem[] = [];

  if (sub.avgRating >= 1.12) {
    pros.push({
      title: `High overall impact (${sub.avgRating.toFixed(2)} Rating)`,
      detail: `Generated ${sub.kd.toFixed(2)} K/D (${sub.kills}K/${sub.deaths}D) and ${Math.round(adr)} DMG/map across ${maps} map(s).`,
      metric: `${sub.avgRating.toFixed(2)} MR`,
    });
  } else if (sub.kd >= 1.15) {
    pros.push({
      title: `Positive gunfight differential (${sub.kd.toFixed(2)} K/D)`,
      detail: `Won ${sub.kills} eliminations while limiting deaths to ${sub.deaths} (${Math.round(adr)} DMG/map).`,
      metric: `${sub.kd.toFixed(2)} K/D`,
    });
  }

  if ((sub.deathsTradedPct ?? 0) >= 42) {
    pros.push({
      title: "Strong buddy spacing & tradeable deaths",
      detail: `${sub.deathsTradedPct}% of deaths were immediately traded within 3s, plus ${sub.trades} trades secured.`,
      metric: `${sub.deathsTradedPct}% traded`,
    });
  } else if (sub.trades >= maps * 4) {
    pros.push({
      title: "Active refragger for teammates",
      detail: `Converted ${sub.trades} trade kills (${round2(sub.trades / maps)}/map) off teammate contact.`,
      metric: `${sub.trades} trades`,
    });
  }

  if (sub.hpMaps > 0 && hillSecPerMap >= 55) {
    pros.push({
      title: "Anchored active Hardpoint hills",
      detail: `Logged ${formatClockMs(hillSecPerMap * 1000)}/map on hill to stabilize team point generation.`,
      metric: `${formatClockMs(hillSecPerMap * 1000)}/map`,
    });
  }

  if (sub.rotTotal >= 2 && (rotLatePct ?? 100) <= 20) {
    pros.push({
      title: "Disciplined early hill rotations",
      detail: `Arrived late on only ${sub.rotLate}/${sub.rotTotal} transitions (${rotLatePct}% late).`,
      metric: `${100 - (rotLatePct ?? 0)}% on time`,
    });
  }

  if (sub.firstBloods > sub.firstDeaths && sub.firstBloods >= 1) {
    pros.push({
      title: "Won S&D opening picks",
      detail: `Secured ${sub.firstBloods} First Blood${sub.firstBloods > 1 ? "s" : ""} vs ${sub.firstDeaths} opening death(s).`,
      metric: `${sub.firstBloods} FB`,
    });
  }

  if (sub.nadeThrown >= 3 && (utilityPressurePct ?? 0) >= 52) {
    pros.push({
      title: "High-value utility pressure",
      detail: `${utilityPressurePct}% of ${sub.nadeThrown} throws hit opponents or contested active objectives.`,
      metric: `${utilityPressurePct}% eff`,
    });
  }

  if (sub.trophyStops >= 2 || sub.skillKills >= 2) {
    const parts: string[] = [];
    if (sub.trophyStops >= 2) parts.push(`${sub.trophyStops} Trophy intercepts`);
    if (sub.skillKills >= 2) parts.push(`${sub.skillKills} Operator kills`);
    pros.push({
      title: "Strong equipment & Operator value",
      detail: `Delivered ${parts.join(" and ")} in live engagements.`,
      metric: parts[0],
    });
  }

  const bestDuel = (
    [
      { label: "Close (<10m)", wins: sub.duelRec["<10m"].wins, losses: sub.duelRec["<10m"].losses, pct: closePct },
      { label: "Mid (10–25m)", wins: sub.duelRec["10-25m"].wins, losses: sub.duelRec["10-25m"].losses, pct: midPct },
      { label: "Long (>25m)", wins: sub.duelRec[">25m"].wins, losses: sub.duelRec[">25m"].losses, pct: longPct },
    ]
  )
    .filter((d) => d.wins + d.losses >= 3 && (d.pct ?? 0) >= 58)
    .sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))[0];
  if (bestDuel) {
    pros.push({
      title: `Dominant ${bestDuel.label} gunfights`,
      detail: `Won ${bestDuel.wins}–${bestDuel.losses} (${bestDuel.pct}%) at ${bestDuel.label.toLowerCase()}.`,
      metric: `${bestDuel.pct}%`,
    });
  }

  if (pros.length === 0) {
    const sortedFac = (Object.keys(sub.avgFactors) as Array<keyof GsnRatingFactors>)
      .map((k) => ({ key: k, label: FACTOR_LABELS[k], val: sub.avgFactors[k] }))
      .sort((a, b) => b.val - a.val);
    const topF = sortedFac[0];
    pros.push({
      title: `Top factor: ${topF?.label ?? "Rating"} (${(topF?.val ?? 1).toFixed(2)}×)`,
      detail: `Posted ${sub.kills}K/${sub.deaths}D (${sub.kd.toFixed(2)} K/D)${topWeapon ? ` primarily on ${topWeapon}` : ""}.`,
      metric: `${(topF?.val ?? 1).toFixed(2)}×`,
    });
  }

  for (const p of pros.slice(0, 3)) {
    whatWorked.push(p);
  }

  // Cons & Focus Next
  if (sub.deaths >= 4 && isoPct >= 45) {
    cons.push({
      title: `High isolated untraded deaths (${isoPct}%)`,
      detail: `${sub.whyCounts.alone} of ${sub.deaths} deaths occurred >15m from a teammate with no refrag within 3s.`,
      metric: `${isoPct}% alone`,
      clip: sub.isolatedClips[0],
    });
    focusNext.push({
      title: "Tighten bait-and-switch pairing (target <= 35% alone)",
      detail: "Move within 12–15m of your entry/trade partner before challing power positions.",
      metric: `${isoPct}% -> <=35%`,
      clip: sub.isolatedClips[0],
    });
  }

  if (sub.deaths >= 4 && sprintPct >= 28) {
    cons.push({
      title: `Caught sprinting without ADS (${sprintPct}%)`,
      detail: `Eliminated ${sub.whyCounts.caughtSprinting} times mid-sprint before bringing primary weapon up.`,
      metric: `${sprintPct}% sprint`,
      clip: sub.sprintClips[0],
    });
    focusNext.push({
      title: "Break sprint earlier around chokes",
      detail: "Pre-aim common headglitches and drop sprint 1–2s before peeking contested corners.",
      metric: `${sprintPct}% -> <=20%`,
      clip: sub.sprintClips[0],
    });
  }

  if (sub.noGunDeaths >= 2) {
    cons.push({
      title: `Caught holding utility/melee (${sub.noGunDeaths} deaths)`,
      detail: `Died ${sub.noGunDeaths} times holding grenade, tactical, Trophy, or melee instead of primary gun.`,
      metric: `${sub.noGunDeaths} no-gun`,
      clip: sub.noGunClips[0],
    });
    focusNext.push({
      title: "Clear lanes before throwing utility",
      detail: "Step behind hard cover or get a teammate watch before equipping nades or Trophy.",
      metric: `0–1/map target`,
      clip: sub.noGunClips[0],
    });
  }

  if ((rotDiedPct ?? 0) >= 25 || (rotLatePct ?? 0) >= 35) {
    cons.push({
      title: `Hardpoint rotation leakage (${rotLatePct ?? 0}% late · ${rotDiedPct ?? 0}% died)`,
      detail: `Late on ${sub.rotLate}/${sub.rotTotal} post-P1 transitions and picked ${sub.rotDied} times in transit.`,
      metric: `${rotLatePct ?? 0}% late`,
      clip: sub.rotDeathClips[0],
    });
    focusNext.push({
      title: "Detach 12–15s early to next hill",
      detail: "Give up scrap time sooner and take safe parallel lanes rather than crossing open mid.",
      metric: `<= 25% late`,
      clip: sub.rotDeathClips[0],
    });
  }

  if (sub.nadeThrown >= 3 && (utilityVoidPct ?? 0) >= 42) {
    cons.push({
      title: `Utility landing in voids (${utilityVoidPct}% wasted)`,
      detail: `${sub.nadeVoid} of ${sub.nadeThrown} throws hit neither enemies nor contested zones.`,
      metric: `${utilityVoidPct}% void`,
    });
    focusNext.push({
      title: "Sync utility with live hill hits",
      detail: "Hold lethals/smokes until your stack starts the break or crosses a defensive choke.",
      metric: `<= 30% void`,
    });
  } else if (sub.nadeThrown < maps * 2) {
    cons.push({
      title: `Under-using tactical & lethal utility (${round2(sub.nadeThrown / maps)}/map)`,
      detail: `Only ${sub.nadeThrown} utility throws logged across ${maps} map(s), leaving map pressure on the table.`,
      metric: `${round2(sub.nadeThrown / maps)}/map`,
    });
    focusNext.push({
      title: "Use utility on every hill break / retake",
      detail: "Pre-nade power spots and Trophy key anchors consistently every life.",
      metric: `>= 3/map target`,
    });
  }

  if (sub.skillWasted >= 1) {
    cons.push({
      title: `Wasted Operator skill (${sub.skillWasted}x zero value)`,
      detail: `Popped Operator ${sub.skillUses} time(s) with ${sub.skillWasted} activation yielding zero kills/value.`,
      metric: `${sub.skillWasted} wasted`,
    });
  }

  if (sub.firstDeaths >= 2 && sub.firstDeaths > sub.firstBloods) {
    cons.push({
      title: `Negative S&D opening duels (${sub.firstBloods} FB / ${sub.firstDeaths} FD)`,
      detail: `Dropped first death ${sub.firstDeaths} times, forcing teammates into 4v5 retakes.`,
      metric: `${sub.firstBloods}-${sub.firstDeaths} OP`,
    });
  }

  const weakDuel = (
    [
      { label: "Close (<10m)", wins: sub.duelRec["<10m"].wins, losses: sub.duelRec["<10m"].losses, pct: closePct },
      { label: "Mid (10–25m)", wins: sub.duelRec["10-25m"].wins, losses: sub.duelRec["10-25m"].losses, pct: midPct },
      { label: "Long (>25m)", wins: sub.duelRec[">25m"].wins, losses: sub.duelRec[">25m"].losses, pct: longPct },
    ]
  )
    .filter((d) => d.wins + d.losses >= 3 && (d.pct ?? 100) <= 40)
    .sort((a, b) => (a.pct ?? 100) - (b.pct ?? 100))[0];
  if (weakDuel) {
    cons.push({
      title: `Struggling in ${weakDuel.label} duels (${weakDuel.pct}%)`,
      detail: `Went ${weakDuel.wins}–${weakDuel.losses} at ${weakDuel.label.toLowerCase()}.`,
      metric: `${weakDuel.pct}%`,
    });
  }

  if (cons.length === 0 && (sub.kd < 0.92 || sub.avgRating < 0.92)) {
    const lowFac = (Object.keys(sub.avgFactors) as Array<keyof GsnRatingFactors>)
      .map((k) => ({ label: FACTOR_LABELS[k], val: sub.avgFactors[k] }))
      .sort((a, b) => a.val - b.val)[0];
    cons.push({
      title: `Below lobby pace (${sub.avgRating.toFixed(2)} Rating · ${sub.kd.toFixed(2)} K/D)`,
      detail: `Lowest rating factor was ${lowFac?.label ?? "Rating"} at ${(lowFac?.val ?? 1).toFixed(2)}×.`,
      metric: `${sub.avgRating.toFixed(2)} MR`,
    });
  }

  if (cons.length === 0) {
    const lowFac = (Object.keys(sub.avgFactors) as Array<keyof GsnRatingFactors>)
      .map((k) => ({ label: FACTOR_LABELS[k], val: sub.avgFactors[k] }))
      .sort((a, b) => a.val - b.val)[0];
    cons.push({
      title: `Watch ${lowFac?.label ?? "Consistency"} (${(lowFac?.val ?? 1).toFixed(2)}×)`,
      detail: `Clean discipline overall — pushing ${lowFac?.label ?? "weakest factor"} lifts ceiling further.`,
      metric: `${(lowFac?.val ?? 1).toFixed(2)}×`,
    });
  }

  if (focusNext.length === 0) {
    focusNext.push({
      title: cons[0].title,
      detail: cons[0].detail,
      metric: cons[0].metric,
      clip: cons[0].clip,
    });
  }

  const strengthScore =
    sub.avgRating * 100 +
    (sub.kd - 1) * 18 +
    (hillSecPerMap >= 60 ? 8 : 0) +
    (sub.firstBloods > sub.firstDeaths ? 6 : 0);

  const leakScore =
    (1.05 - Math.min(1.4, sub.avgRating)) * 60 +
    Math.max(0, isoPct - 35) * 0.7 +
    Math.max(0, sprintPct - 25) * 0.7 +
    Math.max(0, (rotLatePct ?? 0) - 25) * 0.6 +
    sub.noGunDeaths * 5 +
    sub.skillWasted * 6 +
    Math.max(0, (utilityVoidPct ?? 0) - 35) * 0.4;

  const card: RosterPlayerDebriefCard = {
    playerId: player.playerId,
    ign: player.ign,
    team: player.team,
    maps: player.maps,
    roleTag,
    isStandout: false,
    needsFocus: false,
    rating: sub.avgRating,
    kills: sub.kills,
    deaths: sub.deaths,
    assists: sub.assists,
    kd: sub.kd,
    adr,
    dmgPerMap,
    hillTimeSec: hillSecPerMap,
    mapControlPct,
    trades: sub.trades,
    deathsTradedPct: sub.deathsTradedPct,
    untradedIsolatedPct: isoPct,
    firstBloods: sub.firstBloods,
    firstDeaths: sub.firstDeaths,
    rotTotal: sub.rotTotal,
    rotLatePct,
    rotDiedPct,
    avgRotArrivalSec,
    utilityThrows: sub.nadeThrown,
    utilityPressurePct,
    utilityVoidPct,
    trophyStops: sub.trophyStops,
    operatorKills: sub.skillKills,
    operatorWasted: sub.skillWasted,
    noGunDeaths: sub.noGunDeaths,
    caughtSprintingPct: sprintPct,
    slides: sub.slides,
    jumps: sub.jumps,
    avgTtkMs: sub.avgTtkMs,
    topWeapon,
    duels: { closePct, midPct, longPct },
    pros: pros.slice(0, 4),
    cons: cons.slice(0, 4),
    whatWorked: whatWorked.slice(0, 4),
    focusNext: focusNext.slice(0, 4),
    goodNotes: pros.slice(0, 3).map((p) => p.title),
    fixNotes: cons.slice(0, 3).map((c) => c.title),
  };

  return { card, strengthScore, leakScore };
}

function buildTeamBrief(
  cur: AggregateEvaluation,
  focusTeam: TeamId,
  focusTeamLabel: string,
  opponentTeamLabel: string,
  rosterEvaluations: Array<{ card: RosterPlayerDebriefCard; strengthScore: number; leakScore: number }>,
): DebriefTeamBrief {
  const mapsDenom = Math.max(1, cur.mapRows.length);
  const isolatedPct = cur.deaths > 0 ? Math.round((cur.whyCounts.alone / cur.deaths) * 100) : 0;
  const sprintPct = cur.deaths > 0 ? Math.round((cur.whyCounts.caughtSprinting / cur.deaths) * 100) : 0;
  const deathsTradedPct = cur.deathsTradedPct ?? 0;

  const rotFasterPct =
    cur.rotComparedCount > 0 ? Math.round((cur.rotFasterCount / cur.rotComparedCount) * 100) : null;
  const rotLatePct = cur.rotTotal > 0 ? Math.round((cur.rotLate / cur.rotTotal) * 100) : null;
  const rotDiedPct = cur.rotTotal > 0 ? Math.round((cur.rotDied / cur.rotTotal) * 100) : null;
  const teamAvg1stArrivalSec = cur.rot1stN > 0 ? round2(cur.rot1stSumMs / 1000 / cur.rot1stN) : null;
  const oppAvg1stArrivalSec = cur.oppRot1stN > 0 ? round2(cur.oppRot1stSumMs / 1000 / cur.oppRot1stN) : null;
  const teamAvg3rdArrivalSec = cur.rot3rdN > 0 ? round2(cur.rot3rdSumMs / 1000 / cur.rot3rdN) : null;
  const oppAvg3rdArrivalSec = cur.oppRot3rdN > 0 ? round2(cur.oppRot3rdSumMs / 1000 / cur.oppRot3rdN) : null;

  let rotationVerdict: string | null = null;
  if (cur.hpMaps > 0 && cur.rotTotal > 0) {
    const arr3Str =
      teamAvg3rdArrivalSec !== null && oppAvg3rdArrivalSec !== null
        ? ` · 3rd arrival ${teamAvg3rdArrivalSec >= 0 ? "+" : ""}${teamAvg3rdArrivalSec.toFixed(1)}s vs opp ${oppAvg3rdArrivalSec >= 0 ? "+" : ""}${oppAvg3rdArrivalSec.toFixed(1)}s`
        : "";
    if ((rotFasterPct ?? 0) >= 55 && (rotLatePct ?? 100) <= 28) {
      rotationVerdict = `Rotated faster than ${opponentTeamLabel} on ${rotFasterPct}% of hills${arr3Str}.`;
    } else if ((rotLatePct ?? 0) >= 30 || (rotFasterPct ?? 100) <= 45) {
      rotationVerdict = `Late to ${rotLatePct ?? 0}% of rotations (beat ${opponentTeamLabel} on only ${rotFasterPct ?? 0}%)${arr3Str}.`;
    } else {
      rotationVerdict = `Even rotation pace (${rotFasterPct ?? 50}% first to hill · ${rotLatePct ?? 0}% late)${arr3Str}.`;
    }
  }

  const utilityThrowsPerMap = round2(cur.nadeThrown / mapsDenom);
  const oppUtilityThrowsPerMap = cur.oppMapsDenom > 0 ? round2(cur.oppNadeThrown / cur.oppMapsDenom) : 0;
  const utilityPressurePct =
    cur.nadeThrown > 0 ? Math.round((cur.nadePressureOrDirect / cur.nadeThrown) * 100) : 0;
  const utilityVoidPct = cur.nadeThrown > 0 ? Math.round((cur.nadeVoid / cur.nadeThrown) * 100) : 0;
  const oppUtilityVoidPct =
    cur.oppNadeThrown > 0 ? Math.round((cur.oppNadeVoid / cur.oppNadeThrown) * 100) : 0;

  let utilityVerdict: string | null = null;
  if (utilityThrowsPerMap < oppUtilityThrowsPerMap * 0.78 || utilityThrowsPerMap < 8) {
    utilityVerdict = `${focusTeamLabel} threw ${utilityThrowsPerMap}/map vs ${opponentTeamLabel}'s ${oppUtilityThrowsPerMap}/map — use more nades/smokes on breaks.`;
  } else if (utilityVoidPct >= 42) {
    utilityVerdict = `${utilityVoidPct}% of utility (${cur.nadeVoid}/${cur.nadeThrown}) missed in empty voids vs ${oppUtilityVoidPct}% for opponent.`;
  } else {
    utilityVerdict = `Purposeful utility (${utilityThrowsPerMap}/map · ${utilityPressurePct}% pressure/hit · ${cur.trophyStops} Trophy denials).`;
  }

  const mapControlPct = cur.mapControlN > 0 ? round2(cur.mapControlSumPct / cur.mapControlN) : null;
  const oppMapControlPct =
    cur.mapControlN > 0 ? round2(cur.oppMapControlSumPct / cur.mapControlN) : null;
  const spawnFavorPct = cur.spawnFavorN > 0 ? round2(cur.spawnFavorSumPct / cur.spawnFavorN) : null;
  const fbTotal = cur.firstBloods + cur.oppFirstBloods;
  const firstBloodSharePct = fbTotal > 0 ? Math.round((cur.firstBloods / fbTotal) * 100) : null;
  const firstBloodWinPct =
    cur.sndMaps > 0
      ? firstBloodSharePct
      : null;

  // Standout & Improvement Watchlist
  let standoutPlayer: DebriefStandoutCallout | null = null;
  let needsImprovementPlayer: DebriefStandoutCallout | null = null;
  if (rosterEvaluations.length > 0) {
    const byStrength = [...rosterEvaluations].sort(
      (a, b) => b.strengthScore - a.strengthScore || b.card.rating - a.card.rating,
    );
    const best = byStrength[0];
    if (best) {
      best.card.isStandout = true;
      standoutPlayer = {
        playerId: best.card.playerId,
        ign: best.card.ign,
        roleTag: best.card.roleTag,
        headline: `${best.card.ign} led ${focusTeamLabel} (${best.card.rating.toFixed(2)} Rating)`,
        detail: best.card.pros[0]?.detail ?? `${best.card.kd.toFixed(2)} K/D across ${best.card.maps} map(s).`,
        rating: best.card.rating,
        metric: `${best.card.rating.toFixed(2)} MR · ${best.card.kd.toFixed(2)} K/D`,
      };
    }

    const candidates = rosterEvaluations.filter((e) => e.card.playerId !== best?.card.playerId);
    const byLeak = (candidates.length > 0 ? candidates : rosterEvaluations).sort(
      (a, b) => b.leakScore - a.leakScore || a.card.rating - b.card.rating,
    );
    const watch = byLeak[0];
    if (watch && (watch.leakScore > 5 || watch.card.rating < 1.0)) {
      watch.card.needsFocus = true;
      const topLeak = watch.card.cons[0] ?? watch.card.focusNext[0];
      needsImprovementPlayer = {
        playerId: watch.card.playerId,
        ign: watch.card.ign,
        roleTag: watch.card.roleTag,
        headline: `${watch.card.ign}: ${topLeak?.title ?? "Needs cleaner spacing"}`,
        detail: topLeak?.detail ?? `${watch.card.rating.toFixed(2)} Rating · ${watch.card.kd.toFixed(2)} K/D.`,
        rating: watch.card.rating,
        metric: topLeak?.metric ?? `${watch.card.rating.toFixed(2)} MR`,
      };
    }
  }

  const teamStrengths: DebriefFeedbackItem[] = [];
  const teamLeaks: DebriefFeedbackItem[] = [];

  if (rotFasterPct !== null && rotFasterPct >= 55) {
    teamStrengths.push({
      title: `Faster hill rotations (${rotFasterPct}% win on 1st arrival)`,
      detail: `Beat ${opponentTeamLabel} on ${cur.rotFasterCount}/${cur.rotComparedCount} Hardpoint transitions.`,
      metric: `${rotFasterPct}%`,
    });
  } else if (rotLatePct !== null && rotLatePct >= 30) {
    teamLeaks.push({
      title: `Slow Hardpoint rotations (${rotLatePct}% late)`,
      detail: `${cur.rotLate}/${cur.rotTotal} transitions arrived late; beat opponent on only ${rotFasterPct ?? 0}% of hills.`,
      metric: `${rotLatePct}% late`,
    });
  }

  if (utilityThrowsPerMap < oppUtilityThrowsPerMap * 0.78 || utilityThrowsPerMap < 8) {
    teamLeaks.push({
      title: `Low team utility output (${utilityThrowsPerMap}/map vs opp ${oppUtilityThrowsPerMap}/map)`,
      detail: `Opponents threw significantly more lethals/tacticals to control lanes and breaks.`,
      metric: `${utilityThrowsPerMap}/map`,
    });
  } else if (utilityVoidPct >= 42) {
    teamLeaks.push({
      title: `High utility void rate (${utilityVoidPct}% wasted)`,
      detail: `${cur.nadeVoid} of ${cur.nadeThrown} throws landed with no enemy pressure or hill impact.`,
      metric: `${utilityVoidPct}% void`,
    });
  } else if (utilityPressurePct >= 52 || cur.trophyStops >= 2) {
    teamStrengths.push({
      title: `Strong utility & Trophy impact (${utilityPressurePct}% pressure)`,
      detail: `${cur.trophyStops} enemy throws denied by Trophies and ${cur.nadePressureOrDirect}/${cur.nadeThrown} throws applied direct pressure.`,
      metric: `${utilityPressurePct}% eff`,
    });
  }

  if (deathsTradedPct >= 38) {
    teamStrengths.push({
      title: `Cohesive team refragging (${deathsTradedPct}% deaths traded)`,
      detail: `Posted ${cur.trades} total trade kills with tight buddy pairing.`,
      metric: `${deathsTradedPct}% traded`,
    });
  }
  if (isolatedPct >= 42 && cur.deaths >= 8) {
    teamLeaks.push({
      title: `Isolated solo deaths (${isolatedPct}% untraded alone)`,
      detail: `${cur.whyCounts.alone} deaths occurred >15m from teammates with zero trade within 3s.`,
      metric: `${isolatedPct}% alone`,
    });
  }
  if (mapControlPct !== null && mapControlPct >= 52) {
    teamStrengths.push({
      title: `Controlled map lanes (${mapControlPct}% vs ${oppMapControlPct}%)`,
      detail: `${focusTeamLabel} held the majority map footprint${spawnFavorPct !== null ? ` and ${spawnFavorPct}% favorable spawns` : ""}.`,
      metric: `${mapControlPct}% ctrl`,
    });
  } else if (mapControlPct !== null && mapControlPct < 47) {
    teamLeaks.push({
      title: `Conceding map control (${mapControlPct}% vs ${oppMapControlPct}%)`,
      detail: `${opponentTeamLabel} dictated mid/anchor lanes${spawnFavorPct !== null ? ` (spawns ${spawnFavorPct}%)` : ""}.`,
      metric: `${mapControlPct}% ctrl`,
    });
  }

  const verdictTitle =
    cur.wins > cur.losses
      ? `${focusTeamLabel} ${cur.wins}–${cur.losses}${cur.draws ? `–${cur.draws}` : ""} over ${opponentTeamLabel} (${cur.kd.toFixed(2)} Team K/D)`
      : cur.losses > cur.wins
        ? `${focusTeamLabel} trailed ${cur.wins}–${cur.losses}${cur.draws ? `–${cur.draws}` : ""} vs ${opponentTeamLabel} (${cur.kd.toFixed(2)} Team K/D)`
        : `${focusTeamLabel} tied ${cur.wins}–${cur.losses}–${cur.draws} vs ${opponentTeamLabel} (${cur.kd.toFixed(2)} Team K/D)`;

  const detailBits: string[] = [];
  if (rotationVerdict) detailBits.push(rotationVerdict);
  if (utilityVerdict) detailBits.push(utilityVerdict);
  if (standoutPlayer) detailBits.push(`Standout: ${standoutPlayer.ign} (${standoutPlayer.metric}).`);

  return {
    focusTeam,
    focusTeamLabel,
    opponentTeamLabel,
    verdictTitle,
    verdictDetail: detailBits.join(" "),
    teamKd: cur.kd,
    oppKd: cur.oppKd,
    teamAdr: cur.adr,
    oppAdr: cur.oppAdr,
    teamTrades: cur.trades,
    deathsTradedPct,
    untradedIsolatedPct: isolatedPct,
    noGunDeaths: cur.noGunDeaths,
    caughtSprintingPct: sprintPct,
    hasHardpoint: cur.hpMaps > 0,
    rotTotal: cur.rotTotal,
    rotFasterPct,
    rotLatePct,
    rotDiedPct,
    teamAvg1stArrivalSec,
    oppAvg1stArrivalSec,
    teamAvg3rdArrivalSec,
    oppAvg3rdArrivalSec,
    rotationVerdict,
    utilityThrowsPerMap,
    oppUtilityThrowsPerMap,
    utilityPressurePct,
    utilityVoidPct,
    oppUtilityVoidPct,
    trophyIntercepts: cur.trophyStops,
    interceptedByEnemyTrophy: cur.nadeIntercepted,
    operatorUses: cur.skillUses,
    operatorKills: cur.skillKills,
    operatorWasted: cur.skillWasted,
    utilityVerdict,
    mapControlPct,
    oppMapControlPct,
    spawnFavorPct,
    firstBloodWinPct,
    firstBloodSharePct,
    firstBloodsFor: cur.firstBloods,
    firstBloodsAgainst: cur.oppFirstBloods,
    livesUsedFor: cur.livesUsedFor,
    livesUsedAgainst: cur.livesUsedAgainst,
    standoutPlayer,
    needsImprovementPlayer,
    teamStrengths: teamStrengths.slice(0, 4),
    teamLeaks: teamLeaks.slice(0, 4),
  };
}

export function analyzeMatchDebrief(
  replay: MatchReplayV1,
  options?: AnalyzeDebriefOptions,
): MatchDebrief {
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const focusTeam = resolveFocusTeamForReplay(replay, options);
  const oppTeam: TeamId = focusTeam === 0 ? 1 : 0;

  const focusScore = replay.meta.finalScore[focusTeam] ?? 0;
  const opponentScore = replay.meta.finalScore[oppTeam] ?? 0;
  const teamWon = focusScore === opponentScore ? null : focusScore > opponentScore;
  const modeLabel =
    replay.meta.mode === "snd"
      ? "Search & Destroy"
      : replay.meta.mode === "hardpoint"
        ? "Hardpoint"
        : replay.meta.mode === "control"
          ? "Control"
          : replay.meta.mode.toUpperCase();
  const verdict = teamWon === null ? "Draw" : teamWon ? "Win" : "Loss";
  const hasModeSuffix = replay.meta.mapName.toLowerCase().includes(modeLabel.toLowerCase());
  const headline = hasModeSuffix
    ? `${verdict} ${focusScore}-${opponentScore} on ${replay.meta.mapName}`
    : `${verdict} ${focusScore}-${opponentScore} on ${replay.meta.mapName} (${modeLabel})`;

  const focusTeamLabel =
    options?.focusRosterName && (!options.focusSide || options.focusSide === "us")
      ? options.focusRosterName
      : inferTeamLabelFromPlayers(replay.players, focusTeam);
  const opponentTeamLabel = inferTeamLabelFromPlayers(replay.players, oppTeam);

  const gunfights = analyzeGunfights(replay, { includeBots });
  const utility = analyzeUtility(replay, { includeBots });
  const ratingSummary = analyzeMatchRating(replay, { includeBots });
  const mapControl = analyzeMapControl(replay, { focusTeam, includeBots });
  const spawnRelay = replay.meta.mode === "hardpoint" ? analyzeSpawnRelay(replay, { includeBots }) : null;

  const focusGf = gunfights.teams[focusTeam];
  const oppGf = gunfights.teams[oppTeam];
  const focusUt = utility.teams[focusTeam];
  const oppUt = utility.teams[oppTeam];

  const whatWorked: DebriefInsight[] = [];
  const toFix: DebriefInsight[] = [];
  const keyMoments: DebriefMoment[] = [];
  const quickFacts: Record<string, string | number> = {
    focusKd: focusGf.kd,
    opponentKd: oppGf.kd,
    focusTrades: focusGf.trades,
    focusUntradedIsolated: focusGf.untradedIsolatedDeaths,
    focusNoGunDeaths: focusGf.noGunDeaths,
    focusCaughtSprintingDeaths: focusGf.whyYouDied.caughtSprinting,
    focusShotsHit: focusGf.shotsHit,
    focusHeadshotPct: focusGf.headshotPct,
    focusWeaponDamage: focusGf.weaponDamage,
    focusWeakEscapes: focusGf.weakEscapes,
    focusMapControlPct: mapControl.teamSharePct[focusTeam],
    ...(spawnRelay ? { focusSpawnFavorPct: spawnRelay.spawnsFavorPct[focusTeam] } : {}),
    focusUtilityPressurePct: focusUt.pressurePct,
    focusTrophyIntercepts: focusUt.trophyIntercepts,
  };

  let biggestSwing: DebriefMoment | null = null;
  let nextSessionGoal =
    "Maintain >55% utility pressure and cut untraded isolated deaths below 25% of team deaths.";

  let hardpointPrecomputed = null;
  let sndPrecomputed = null;
  let controlPrecomputed = null;

  if (replay.meta.mode === "hardpoint") {
    const hp = analyzeHardpoint(replay, { includeBots });
    hardpointPrecomputed = hp;
    const firstArr = hp.avgFirstArrivalMs[focusTeam];
    const thirdArr = hp.avgThirdArrivalMs[focusTeam];
    quickFacts.hillTimeSec = Math.round(hp.totalHillTimeMs[focusTeam] / 1000);
    quickFacts.oppHillTimeSec = Math.round(hp.totalHillTimeMs[oppTeam] / 1000);
    quickFacts.contestedSec = Math.round(hp.totalContestedMs / 1000);
    if (thirdArr !== null) quickFacts.avg3rdArrivalSec = round2(thirdArr / 1000);

    const sortedByDiff = [...hp.rotations].sort(
      (a, b) =>
        b.pointsScored[focusTeam] -
        b.pointsScored[oppTeam] -
        (a.pointsScored[focusTeam] - a.pointsScored[oppTeam]),
    );
    const bestRot = sortedByDiff[0];
    const worstRot = sortedByDiff[sortedByDiff.length - 1];

    if (bestRot) {
      const diff = bestRot.pointsScored[focusTeam] - bestRot.pointsScored[oppTeam];
      if (diff >= 10) {
        whatWorked.push({
          title: `Strong ${bestRot.label} hill control`,
          detail: `Outscored opponent ${bestRot.pointsScored[focusTeam]}-${bestRot.pointsScored[oppTeam]} (+${diff}) with ${Math.round(bestRot.hillTimeMs[focusTeam] / 1000)}s hill time.`,
          metric: `+${diff} pts`,
          tMs: bestRot.unlockMs,
        });
      }
      keyMoments.push({
        tMs: bestRot.unlockMs,
        timeLabel: formatClockMs(bestRot.unlockMs),
        kind: "rotation",
        team: focusTeam,
        title: `Best Rotation: ${bestRot.label}`,
        detail: `${focusTeamLabel} scored +${bestRot.pointsScored[focusTeam]} vs ${bestRot.pointsScored[oppTeam]}.`,
      });
    }

    if (worstRot) {
      const wDiff = worstRot.pointsScored[focusTeam] - worstRot.pointsScored[oppTeam];
      const arrival3 = worstRot.arrivals[focusTeam].thirdPlayerOffsetMs;
      if (wDiff <= -10) {
        toFix.push({
          title: `Bleed on ${worstRot.label}`,
          detail: `Lost ${worstRot.label} ${worstRot.pointsScored[focusTeam]}-${worstRot.pointsScored[oppTeam]} (${wDiff})${arrival3 !== null ? `; 3rd player arrived at ${arrival3 >= 0 ? "+" : ""}${round2(arrival3 / 1000)}s` : ""}.`,
          metric: `${wDiff} pts`,
          tMs: worstRot.startMs,
        });
      }
      if (!biggestSwing || Math.abs(wDiff) >= 15) {
        const swingRot =
          bestRot && Math.abs(bestRot.pointsScored[focusTeam] - bestRot.pointsScored[oppTeam]) > Math.abs(wDiff)
            ? bestRot
            : worstRot;
        const sDiff = swingRot.pointsScored[focusTeam] - swingRot.pointsScored[oppTeam];
        biggestSwing = {
          tMs: swingRot.unlockMs,
          timeLabel: formatClockMs(swingRot.unlockMs),
          kind: "swing",
          team: sDiff >= 0 ? focusTeam : oppTeam,
          title: `Biggest Hill Swing: ${swingRot.label} (${sDiff >= 0 ? "+" : ""}${sDiff} pts)`,
          detail: `Score swung ${swingRot.pointsScored[focusTeam]}-${swingRot.pointsScored[oppTeam]} across ${Math.round((swingRot.endMs - swingRot.startMs) / 1000)}s.`,
        };
      }
    }

    if (firstArr !== null && firstArr <= 2000) {
      whatWorked.push({
        title: "Decisive early anchor rotations",
        detail: `First player reached upcoming hills at ${firstArr >= 0 ? "+" : ""}${round2(firstArr / 1000)}s on average.`,
        metric: `${round2(firstArr / 1000)}s avg`,
      });
    } else if (thirdArr !== null && thirdArr > 4000) {
      toFix.push({
        title: "Slow 3-man hill collapses",
        detail: `Average 3rd-player arrival was +${round2(thirdArr / 1000)}s after hill unlock, conceding setup.`,
        metric: `+${round2(thirdArr / 1000)}s`,
      });
      nextSessionGoal = `Rotate earlier so the 3rd player reaches hill <= +2.0s after unlock (down from +${round2(thirdArr / 1000)}s).`;
    }
  } else if (replay.meta.mode === "snd") {
    const snd = analyzeSnD(replay, { includeBots });
    sndPrecomputed = snd;
    const fbWins = snd.firstBloodWinRate[focusTeam];
    const fbCount = snd.firstBloodByTeam[focusTeam];
    const oppFbCount = snd.firstBloodByTeam[oppTeam];
    quickFacts.firstBloods = fbCount;
    quickFacts.firstBloodWinPct = fbWins;
    quickFacts.clutchesWon = snd.clutches.filter((c) => c.team === focusTeam && c.won).length;

    if (fbWins >= 65 && fbCount > 0) {
      whatWorked.push({
        title: "High First-Blood conversion",
        detail: `Converted ${fbWins}% of rounds when securing opening pick (${fbCount} opening kills).`,
        metric: `${fbWins}%`,
      });
    } else if (oppFbCount > fbCount) {
      toFix.push({
        title: "Conceding opening duels",
        detail: `Opponent took ${oppFbCount} of ${fbCount + oppFbCount} First Bloods, forcing man-down retakes.`,
        metric: `${fbCount}-${oppFbCount} FB`,
      });
      nextSessionGoal =
        "Win >= 50% of opening picks on S&D by double-peeking defaults rather than solo-challenging.";
    }

    for (const c of snd.clutches) {
      if (c.won) {
        keyMoments.push({
          tMs: c.tMs,
          timeLabel: formatClockMs(c.tMs),
          kind: "clutch",
          team: c.team,
          title: `${c.ign} won ${c.label} clutch (${c.roundLabel})`,
          detail: `Stabilized a ${c.label} situation to close ${c.roundLabel}.`,
        });
      }
    }
    const clutchSwing = snd.clutches.find((c) => c.won);
    if (clutchSwing) {
      biggestSwing = {
        tMs: clutchSwing.tMs,
        timeLabel: formatClockMs(clutchSwing.tMs),
        kind: "clutch",
        team: clutchSwing.team,
        title: `${clutchSwing.roundLabel}: ${clutchSwing.ign} ${clutchSwing.label} Clutch`,
        detail: `Clutch win shifted round momentum in ${replay.meta.mapName}.`,
      };
    } else if (snd.rounds.length > 0 && snd.rounds[0].firstBlood) {
      const fb = snd.rounds[0].firstBlood;
      biggestSwing = {
        tMs: fb.tMs,
        timeLabel: formatClockMs(fb.tMs),
        kind: "first_blood",
        team: fb.killerTeam,
        title: `Opening Pick: ${fb.killerIgn ?? "Player"} -> ${fb.victimIgn ?? "Target"}`,
        detail: `First Blood in ${snd.rounds[0].label}.`,
      };
    }
  } else if (replay.meta.mode === "control") {
    const ctrl = analyzeControl(replay, { includeBots });
    controlPrecomputed = ctrl;
    quickFacts.livesUsed = ctrl.totalLivesUsed[focusTeam];
    quickFacts.oppLivesUsed = ctrl.totalLivesUsed[oppTeam];
    if (ctrl.totalLivesUsed[focusTeam] < ctrl.totalLivesUsed[oppTeam]) {
      whatWorked.push({
        title: "Disciplined life trading",
        detail: `Used ${ctrl.totalLivesUsed[focusTeam]} lives vs opponent's ${ctrl.totalLivesUsed[oppTeam]}.`,
        metric: `-${ctrl.totalLivesUsed[oppTeam] - ctrl.totalLivesUsed[focusTeam]} lives`,
      });
    } else {
      toFix.push({
        title: "High life burn rate",
        detail: `Burned ${ctrl.totalLivesUsed[focusTeam]} team lives vs opponent's ${ctrl.totalLivesUsed[oppTeam]}.`,
        metric: `${ctrl.totalLivesUsed[focusTeam]} lives`,
      });
    }
  }

  const isolatedPct =
    focusGf.deaths > 0 ? round2((focusGf.untradedIsolatedDeaths / focusGf.deaths) * 100) : 0;
  const tradePct = focusGf.deaths > 0 ? round2((focusGf.tradedDeaths / focusGf.deaths) * 100) : 0;
  if (tradePct >= 30 || focusGf.trades >= 12) {
    whatWorked.push({
      title: "Strong buddy spacing & refrags",
      detail: `Secured ${focusGf.trades} trade kills (${tradePct}% of team deaths immediately refragged).`,
      metric: `${focusGf.trades} trades`,
    });
  }
  if (isolatedPct >= 38 && focusGf.untradedIsolatedDeaths >= 8) {
    toFix.push({
      title: "Untraded isolated deaths",
      detail: `${focusGf.untradedIsolatedDeaths} deaths (${isolatedPct}%) happened >12m from any teammate without a trade within 3s.`,
      metric: `${isolatedPct}%`,
    });
    nextSessionGoal = `Cut untraded isolated deaths from ${focusGf.untradedIsolatedDeaths} (${isolatedPct}%) to <= ${Math.max(4, Math.round(focusGf.untradedIsolatedDeaths * 0.7))}.`;
  }
  if (focusGf.noGunDeaths >= 4) {
    toFix.push({
      title: "Caught holding utility/melee (No-Gun Deaths)",
      detail: `Died ${focusGf.noGunDeaths} times while holding a tactical, lethal, or melee instead of primary weapon.`,
      metric: `${focusGf.noGunDeaths} deaths`,
    });
  }

  if (focusUt.throwsTotal > 0) {
    if (focusUt.trophyIntercepts >= 3) {
      whatWorked.push({
        title: "Active Trophy System denials",
        detail: `Trophy Systems intercepted ${focusUt.trophyIntercepts} incoming enemy projectiles on objective setups.`,
        metric: `${focusUt.trophyIntercepts} denied`,
      });
    }
    if (focusUt.pressurePct >= 55) {
      whatWorked.push({
        title: "Purposeful utility usage",
        detail: `${focusUt.pressurePct}% of ${focusUt.throwsTotal} utility throws landed Direct hits or Pressure on active zones.`,
        metric: `${focusUt.pressurePct}%`,
      });
    } else if (focusUt.wasted >= 8 && focusUt.pressurePct < 45) {
      toFix.push({
        title: "Low utility conversion",
        detail: `${focusUt.wasted} of ${focusUt.throwsTotal} throws (${round2((focusUt.wasted / focusUt.throwsTotal) * 100)}%) missed enemies or active zones.`,
        metric: `${focusUt.pressurePct}% eff`,
      });
    }
    if (oppUt.trophyIntercepts >= 3 && focusUt.intercepted >= 3) {
      toFix.push({
        title: "Throwing into active Trophy Systems",
        detail: `${focusUt.intercepted} focus-team throws were eaten by opposing Trophies without EMP/baiting first.`,
        metric: `${focusUt.intercepted} eaten`,
      });
    }
  }

  if (whatWorked.length === 0) {
    const top = ratingSummary.players.find((p) => p.team === focusTeam) ?? ratingSummary.players[0];
    if (top) {
      whatWorked.push({
        title: `Standout impact from ${top.ign}`,
        detail: `Posted ${top.rating.toFixed(2)} Match Rating (${top.effectiveKills} eff kills / ${top.deaths} deaths).`,
        metric: `${top.rating.toFixed(2)} MR`,
      });
    }
  }
  if (toFix.length === 0) {
    toFix.push({
      title: "Tighten post-plant / post-break spacing",
      detail: `${focusTeamLabel} recorded ${focusGf.kd.toFixed(2)} K/D with ${focusGf.untradedIsolatedDeaths} untraded isolated deaths.`,
      metric: `${focusGf.kd.toFixed(2)} K/D`,
    });
  }

  const kills = replay.events.filter((e) => e.type === "kill").sort((a, b) => a.tMs - b.tMs);
  let bestSwingDiff = 0;
  let bestSwingStart = 0;
  let bestSwingKillsFocus = 0;
  let bestSwingKillsOpp = 0;

  for (let i = 0; i < kills.length; i++) {
    const startMs = kills[i].tMs;
    const endMs = startMs + 20_000;
    let kf = 0;
    let ko = 0;
    for (let j = i; j < kills.length && kills[j].tMs <= endMs; j++) {
      if (kills[j].team === focusTeam) kf += 1;
      else if (kills[j].team === oppTeam) ko += 1;
    }
    const net = kf - ko;
    if (Math.abs(net) > Math.abs(bestSwingDiff)) {
      bestSwingDiff = net;
      bestSwingStart = startMs;
      bestSwingKillsFocus = kf;
      bestSwingKillsOpp = ko;
    }
  }

  if (!biggestSwing && bestSwingDiff !== 0) {
    biggestSwing = {
      tMs: bestSwingStart,
      timeLabel: formatClockMs(bestSwingStart),
      kind: "swing",
      team: bestSwingDiff > 0 ? focusTeam : oppTeam,
      title: `Biggest Fight Swing (${bestSwingDiff > 0 ? "+" : ""}${bestSwingDiff} kills in 20s)`,
      detail: `${focusTeamLabel} traded ${bestSwingKillsFocus} for ${bestSwingKillsOpp} starting at ${formatClockMs(bestSwingStart)}.`,
    };
  }

  const killsByPlayer = new Map<string, typeof kills>();
  for (const k of kills) {
    if (!k.actorId) continue;
    const list = killsByPlayer.get(k.actorId) ?? [];
    list.push(k);
    killsByPlayer.set(k.actorId, list);
  }
  const candidateMoments: DebriefMoment[] = [];
  for (const [playerId, list] of killsByPlayer.entries()) {
    const p = replay.players.find((pl) => pl.id === playerId);
    for (let i = 0; i < list.length; i++) {
      let endIdx = i;
      while (endIdx + 1 < list.length && list[endIdx + 1].tMs - list[i].tMs <= 12_000) {
        endIdx += 1;
      }
      const streak = endIdx - i + 1;
      if (streak >= 3) {
        candidateMoments.push({
          tMs: list[i].tMs,
          timeLabel: formatClockMs(list[i].tMs),
          kind: "multikill",
          team: p?.team,
          title: `${p?.ign ?? playerId} ${streak}x Kill Spree`,
          detail: `${streak} eliminations within ${round2((list[endIdx].tMs - list[i].tMs) / 1000)}s.`,
        });
        i = endIdx;
      }
    }
  }

  for (const ue of utility.events) {
    if (ue.impact === "Direct" && ue.killsWithinWindow >= 1) {
      candidateMoments.push({
        tMs: ue.spawnMs,
        timeLabel: formatClockMs(ue.spawnMs),
        kind: "utility",
        team: ue.team,
        title: `${ue.ownerIgn ?? "Player"} ${ue.itemName} (${ue.killsWithinWindow} kill${ue.killsWithinWindow > 1 ? "s" : ""})`,
        detail: ue.impactReason,
      });
    }
  }

  const merged = [...keyMoments, ...candidateMoments].sort((a, b) => a.tMs - b.tMs);
  const dedupedMoments: DebriefMoment[] = [];
  for (const m of merged) {
    if (dedupedMoments.some((prev) => Math.abs(prev.tMs - m.tMs) < 10_000 && prev.kind === m.kind)) {
      continue;
    }
    dedupedMoments.push(m);
    if (dedupedMoments.length >= 7) break;
  }

  const topRatedPlayer = ratingSummary.players[0] ?? null;

  // Build Team Brief & Full Roster Player Cards (every teammate on focusTeam)
  const singleEntry: ReplayInputEntry = {
    replayId: options?.replayId ?? replay.meta.replayHash,
    recordedAt: replay.meta.recordedAt,
    opponent: opponentTeamLabel,
    roomType: replay.meta.roomType ?? "custom",
    replay,
    precomputed: {
      gunfights,
      rating: ratingSummary,
      utility,
      hardpoint: hardpointPrecomputed,
      snd: sndPrecomputed,
      control: controlPrecomputed,
      mapControl,
      spawnRelay,
    },
  };
  const teamScope = evaluateAggregateScope([singleEntry], null, {
    focusTeam,
    includeBots,
  });
  const focusPlayers = replay.players
    .filter((p) => !p.isSpectator && (includeBots || !p.isBot) && p.team === focusTeam)
    .map((p) => ({ playerId: p.id, ign: p.ign, team: p.team, maps: 1 }));
  const rosterEvals = focusPlayers.map((fp) => {
    const sub = evaluateAggregateScope([singleEntry], fp.playerId, { focusTeam, includeBots });
    return buildPlayerCardFromSub(fp, sub);
  });
  rosterEvals.sort((a, b) => b.card.rating - a.card.rating || b.card.kd - a.card.kd);
  const teamBrief = buildTeamBrief(teamScope, focusTeam, focusTeamLabel, opponentTeamLabel, rosterEvals);
  const playerCards = rosterEvals.map((e) => e.card);

  return {
    replayHash: replay.meta.replayHash,
    mapId: replay.meta.mapId,
    mapName: replay.meta.mapName,
    mode: replay.meta.mode,
    durationMs: replay.meta.durationMs,
    focusTeam,
    focusTeamLabel,
    opponentTeamLabel,
    focusScore,
    opponentScore,
    teamWon,
    headline,
    whatWorked: whatWorked.slice(0, 3),
    toFix: toFix.slice(0, 3),
    nextSessionGoal,
    biggestSwing,
    keyMoments: dedupedMoments,
    topRatedPlayer,
    ratingSummary,
    quickFacts,
    teamBrief,
    playerCards,
  };
}

export function formatDebriefMarkdown(debrief: MatchDebrief): string {
  const lines: string[] = [
    `# ${debrief.headline}`,
    "",
    `- **Replay Hash**: \`${debrief.replayHash}\``,
    `- **Duration**: ${formatClockMs(debrief.durationMs)}`,
    `- **Focus Team**: ${debrief.focusTeamLabel} vs ${debrief.opponentTeamLabel}`,
  ];
  if (debrief.teamBrief.standoutPlayer) {
    lines.push(
      `- **Standout**: ${debrief.teamBrief.standoutPlayer.ign} (${debrief.teamBrief.standoutPlayer.metric}) — ${debrief.teamBrief.standoutPlayer.detail}`,
    );
  }
  if (debrief.teamBrief.needsImprovementPlayer) {
    lines.push(
      `- **Watchlist**: ${debrief.teamBrief.needsImprovementPlayer.headline} — ${debrief.teamBrief.needsImprovementPlayer.detail}`,
    );
  }
  if (debrief.teamBrief.rotationVerdict) {
    lines.push(`- **Rotations**: ${debrief.teamBrief.rotationVerdict}`);
  }
  if (debrief.teamBrief.utilityVerdict) {
    lines.push(`- **Utility**: ${debrief.teamBrief.utilityVerdict}`);
  }
  lines.push("", "## What Worked");
  for (const item of debrief.whatWorked) {
    lines.push(`- **${item.title}**${item.metric ? ` (${item.metric})` : ""}: ${item.detail}`);
  }
  lines.push("", "## To Fix");
  for (const item of debrief.toFix) {
    lines.push(`- **${item.title}**${item.metric ? ` (${item.metric})` : ""}: ${item.detail}`);
  }
  lines.push("", "## Next Session Goal", `> ${debrief.nextSessionGoal}`, "");

  if (debrief.playerCards.length > 0) {
    lines.push("## Roster Individual Debriefs", "");
    for (const pc of debrief.playerCards) {
      lines.push(
        `### ${pc.ign} (${pc.roleTag} · ${pc.rating.toFixed(2)} MR · ${pc.kills}/${pc.deaths} [${pc.kd.toFixed(2)} K/D])`,
      );
      if (pc.pros.length > 0) {
        lines.push("**Pros:** " + pc.pros.map((p) => `${p.title} (${p.detail})`).join(" | "));
      }
      if (pc.cons.length > 0) {
        lines.push("**Cons / Focus:** " + pc.cons.map((c) => `${c.title} (${c.detail})`).join(" | "));
      }
      lines.push("");
    }
  }

  if (debrief.biggestSwing) {
    lines.push(
      "## Biggest Swing",
      `- **[${debrief.biggestSwing.timeLabel}] ${debrief.biggestSwing.title}**: ${debrief.biggestSwing.detail}`,
      "",
    );
  }
  if (debrief.keyMoments.length > 0) {
    lines.push("## Key Moments");
    for (const m of debrief.keyMoments) {
      lines.push(`- **[${m.timeLabel}] ${m.title}**: ${m.detail}`);
    }
    lines.push("");
  }
  lines.push(
    "## Match Rating Leaderboard (1.00 = Lobby Avg)",
    "",
    "| Rank | Player | Team | Rating | Eff K / D | Adj K/D |",
  );
  lines.push("|---:|---|---|---:|---:|---:|");
  for (const p of debrief.ratingSummary.players) {
    lines.push(
      `| ${p.rank} | ${p.ign} | T${p.team + 1} | ${p.rating.toFixed(2)} | ${p.effectiveKills}/${p.deaths} | ${p.adjustedKd.toFixed(2)} |`,
    );
  }
  lines.push("", `_${debrief.ratingSummary.formulaDescription}_`, "");
  return lines.join("\n");
}

export function analyzeSessionDebrief(
  entries: ReplayInputEntry[],
  options?: {
    focusPlayerId?: string;
    focusTeam?: TeamId;
    focusSide?: "us" | "opponent";
    focusPlayerIds?: string[];
    focusClanTag?: string;
    focusRosterName?: string;
    baselineEntries?: ReplayInputEntry[];
    includeBots?: boolean;
  },
): SessionDebriefResult {
  const ordered = [...entries].sort((a, b) => a.recordedAt - b.recordedAt);
  const availMap = new Map<
    string,
    { playerId: string; ign: string; team: TeamId; maps: number; isPov: boolean }
  >();

  let resolvedPrimaryTeam: TeamId = 0;
  let focusTeamLabel = options?.focusRosterName && options?.focusSide !== "opponent" ? options.focusRosterName : "";
  let oppTeamLabel = "";

  for (const entry of ordered) {
    const r = entry.replay;
    const fTeam = resolveFocusTeamForReplay(r, {
      focusTeam: options?.focusTeam,
      focusSide: options?.focusSide,
      focusPlayerIds: options?.focusPlayerIds,
      focusClanTag: options?.focusClanTag,
    });
    const oTeam: TeamId = fTeam === 0 ? 1 : 0;
    if (!focusTeamLabel) focusTeamLabel = inferTeamLabelFromPlayers(r.players, fTeam);
    if (!oppTeamLabel) oppTeamLabel = entry.opponent || inferTeamLabelFromPlayers(r.players, oTeam);
    resolvedPrimaryTeam = fTeam;

    for (const p of r.players) {
      if (p.isSpectator || (!options?.includeBots && p.isBot) || p.team !== fTeam) continue;
      const prev = availMap.get(p.id) ?? { playerId: p.id, ign: p.ign, team: fTeam, maps: 0, isPov: false };
      prev.maps += 1;
      prev.team = fTeam;
      if (r.meta.povPlayerIds.includes(p.id) || p.isPov) prev.isPov = true;
      if (p.ign && !prev.ign.startsWith("[")) prev.ign = p.ign;
      availMap.set(p.id, prev);
    }
  }

  if (!focusTeamLabel) focusTeamLabel = `Team ${resolvedPrimaryTeam + 1}`;
  if (!oppTeamLabel) oppTeamLabel = "Opponent";

  const availablePlayers = Array.from(availMap.values()).sort(
    (a, b) => Number(b.isPov) - Number(a.isPov) || b.maps - a.maps || a.ign.localeCompare(b.ign),
  );

  const focusPlayerId =
    options?.focusPlayerId && availMap.has(options.focusPlayerId) ? options.focusPlayerId : null;
  const focusIgn = focusPlayerId
    ? availMap.get(focusPlayerId)?.ign ?? focusPlayerId
    : focusTeamLabel;

  const evalOpts = {
    focusTeam: options?.focusTeam,
    focusSide: options?.focusSide,
    focusPlayerIds: options?.focusPlayerIds,
    focusClanTag: options?.focusClanTag,
    includeBots: options?.includeBots,
  };

  const cur = evaluateAggregateScope(ordered, focusPlayerId, evalOpts);
  const teamWholeScope = focusPlayerId ? evaluateAggregateScope(ordered, null, evalOpts) : cur;
  const baseEntries = (options?.baselineEntries ?? []).slice(-15);
  const base =
    baseEntries.length >= 3 ? evaluateAggregateScope(baseEntries, focusPlayerId, evalOpts) : null;

  const factorCandidates: Array<{ key: keyof GsnRatingFactors; label: string; value: number }> = (
    [
      "kills",
      "dmg",
      "surv",
      "assists",
      "trades",
      ...(cur.hpMaps > 0 ? ["obj", "rot"] : ["open"]),
      "util",
    ] as Array<keyof GsnRatingFactors>
  ).map((k) => ({ key: k, label: FACTOR_LABELS[k], value: cur.avgFactors[k] }));
  const sortedFactors = [...factorCandidates].sort((a, b) => b.value - a.value);
  const bestFactor = sortedFactors[0] ?? null;
  const weakestFactor = sortedFactors[sortedFactors.length - 1] ?? null;

  const verdictIntro =
    cur.avgRating >= 1.15
      ? "A strong session: carried well above lobby share."
      : cur.avgRating >= 0.95
        ? "A solid session, at lobby pace or above."
        : cur.avgRating >= 0.8
          ? "A session slightly below peak standard."
          : "A tough session with clear structural leaks.";
  const summaryLine = `${verdictIntro}${bestFactor ? ` Best: ${bestFactor.label} (${bestFactor.value.toFixed(2)}×).` : ""}${weakestFactor ? ` Weakest: ${weakestFactor.label} (${weakestFactor.value.toFixed(2)}×).` : ""}`;

  // Per-player rich cards (always computed across ALL players on the resolved focus team)
  const rosterEvals = availablePlayers.map((ap) => {
    const sub = evaluateAggregateScope(ordered, ap.playerId, evalOpts);
    return buildPlayerCardFromSub(ap, sub);
  });
  rosterEvals.sort((a, b) => b.card.rating - a.card.rating || b.card.kd - a.card.kd);

  const teamBrief = buildTeamBrief(
    teamWholeScope,
    resolvedPrimaryTeam,
    focusTeamLabel,
    oppTeamLabel,
    rosterEvals,
  );
  const playerCards = rosterEvals.map((e) => e.card);

  // What Worked (session/perspective)
  const whatWorked: Array<{ title: string; detail: string; metric?: string }> = [];
  for (const f of sortedFactors.slice(0, 2)) {
    if (f.value >= 1.12) {
      whatWorked.push({
        title: `Standout ${f.label}`,
        detail: `${f.label} outperformed the lobby baseline (${f.value.toFixed(2)}× lobby avg).`,
        metric: `${f.value.toFixed(2)}×`,
      });
    }
  }
  const duelRows = (
    [
      { bucket: "<10m" as const, label: "Close (< 10 m)" },
      { bucket: "10-25m" as const, label: "Mid (10–25 m)" },
      { bucket: ">25m" as const, label: "Long (> 25 m)" },
    ]
  ).map((d) => {
    const w = cur.duelRec[d.bucket].wins;
    const l = cur.duelRec[d.bucket].losses;
    const tot = w + l;
    return {
      bucket: d.bucket,
      label: d.label,
      wins: w,
      losses: l,
      winPct: tot > 0 ? Math.round((w / tot) * 100) : 0,
    };
  });
  const bestDuel = [...duelRows]
    .filter((d) => d.wins + d.losses >= 6 && d.winPct >= 58)
    .sort((a, b) => b.winPct - a.winPct)[0];
  if (bestDuel) {
    whatWorked.push({
      title: `Winning ${bestDuel.label.toLowerCase()} duels`,
      detail: `${bestDuel.wins} won vs ${bestDuel.losses} lost (${bestDuel.winPct}% win rate).`,
      metric: `${bestDuel.winPct}%`,
    });
  }
  if (!focusPlayerId && teamBrief.rotFasterPct !== null && teamBrief.rotFasterPct >= 55) {
    whatWorked.push({
      title: `Rotating faster to Hardpoints (${teamBrief.rotFasterPct}% faster)`,
      detail: teamBrief.rotationVerdict ?? "Consistent early hill presence.",
      metric: `${teamBrief.rotFasterPct}% faster`,
    });
  }
  if ((cur.deathsTradedPct ?? 0) >= 40) {
    whatWorked.push({
      title: "Tight teammate trading",
      detail: `${cur.deathsTradedPct}% of deaths were avenged within 3 s.`,
      metric: `${cur.deathsTradedPct}%`,
    });
  }
  if (cur.trophyStops >= 2) {
    whatWorked.push({
      title: "Active Trophy protection",
      detail: `Trophy systems denied ${cur.trophyStops} enemy projectiles.`,
      metric: `${cur.trophyStops} stops`,
    });
  }
  if (cur.clutchesWon > 0) {
    whatWorked.push({
      title: "Clutch poise in S&D",
      detail: `Converted ${cur.clutchesWon} 1vX clutch scenario${cur.clutchesWon > 1 ? "s" : ""}.`,
      metric: `${cur.clutchesWon} won`,
    });
  }
  if (cur.rotTotal >= 3 && Math.round((cur.rotLate / cur.rotTotal) * 100) <= 15) {
    whatWorked.push({
      title: "Crisp Hardpoint rotations",
      detail: `Late on only ${cur.rotLate}/${cur.rotTotal} transitions after P1.`,
      metric: `${Math.round((cur.rotLate / cur.rotTotal) * 100)}% late`,
    });
  }
  if (whatWorked.length === 0) {
    whatWorked.push({
      title: "Steady team output",
      detail: `Posted ${cur.kd.toFixed(2)} K/D across ${cur.mapRows.length} map(s) with ${cur.trades} trade kills.`,
      metric: `${cur.kd.toFixed(2)} K/D`,
    });
  }

  // Focus Next actions
  const focusNext: SessionDebriefActionItem[] = [];
  const rotDiedPct = cur.rotTotal > 0 ? Math.round((cur.rotDied / cur.rotTotal) * 100) : 0;
  const rotLatePct = cur.rotTotal > 0 ? Math.round((cur.rotLate / cur.rotTotal) * 100) : 0;
  const mapsDenom = Math.max(1, cur.mapRows.length);
  const noGunPerMap = round2(cur.noGunDeaths / mapsDenom);
  const sprPct = cur.deaths > 0 ? Math.round((cur.whyCounts.caughtSprinting / cur.deaths) * 100) : 0;
  const lobSprPct =
    cur.lobWhyTotals.deaths > 0 ? Math.round((cur.lobWhyTotals.caughtSprinting / cur.lobWhyTotals.deaths) * 100) : null;
  const isoPct = cur.deaths > 0 ? Math.round((cur.whyCounts.alone / cur.deaths) * 100) : 0;
  const lobIsoPct =
    cur.lobWhyTotals.deaths > 0 ? Math.round((cur.lobWhyTotals.alone / cur.lobWhyTotals.deaths) * 100) : null;
  const nadeVoidPct = cur.nadeThrown > 0 ? Math.round((cur.nadeVoid / cur.nadeThrown) * 100) : 0;
  const skillWastedPerMap = round2(cur.skillWasted / mapsDenom);

  if (rotDiedPct >= 30 && cur.rotTotal >= 3) {
    focusNext.push({
      title: `Died during the rotation: ${rotDiedPct}% (aim for <= 20%)`,
      tip: "Rotate in pairs and stay off long main lanes during the -10s transit window.",
      metricText: `${rotDiedPct}%`,
      suggestObjective: {
        metricKey: "died_rotating_pct",
        targetValue: 20,
        comparator: "lte",
        scopeMode: "hardpoint",
        title: "Cut rotation deaths to <= 20%",
      },
      clips: cur.rotDeathClips,
    });
  } else if (rotLatePct >= 30 && cur.rotTotal >= 3) {
    focusNext.push({
      title: `Late to new hills: ${rotLatePct}% (aim for <= 25%)`,
      tip: "Detach earlier from draining hills (15 s left) when your team already holds spawn side.",
      metricText: `${rotLatePct}%`,
      suggestObjective: {
        metricKey: "late_rotations_pct",
        targetValue: 25,
        comparator: "lte",
        scopeMode: "hardpoint",
        title: "Reach hills on time (<= 25% late)",
      },
      clips: cur.rotDeathClips,
    });
  }
  if (noGunPerMap >= 1.5) {
    const tgt = Math.max(0, Math.floor(noGunPerMap) - 1);
    focusNext.push({
      title: `Deaths without a gun ready: ${noGunPerMap.toFixed(1)}/map (aim for <= ${tgt})`,
      tip: "Clear the lane or step behind cover before pulling Trophy, Tactical, or Lethals.",
      metricText: `${noGunPerMap.toFixed(1)}/map`,
      suggestObjective: {
        metricKey: "no_gun_deaths",
        targetValue: tgt,
        comparator: "lte",
        scopeMode: "all",
        title: `Keep no-gun deaths <= ${tgt}/map`,
      },
      clips: cur.noGunClips,
    });
  }
  if (cur.deaths >= 6 && (sprPct >= 35 || (lobSprPct !== null && sprPct >= lobSprPct + 12))) {
    focusNext.push({
      title: `Caught sprinting: ${sprPct}% of deaths${lobSprPct !== null ? ` (lobby ${lobSprPct}%)` : ""}`,
      tip: "Pre-aim common headglitches and break sprint earlier before crossing choke points.",
      metricText: `${sprPct}%`,
      suggestObjective: {
        metricKey: "caught_sprinting_pct",
        targetValue: 25,
        comparator: "lte",
        scopeMode: "all",
        title: "Reduce caught-sprinting deaths <= 25%",
      },
      clips: cur.sprintClips,
    });
  }
  if (cur.deaths >= 8 && (isoPct >= 60 || (lobIsoPct !== null && isoPct >= lobIsoPct + 12))) {
    focusNext.push({
      title: `Died alone, nobody to trade: ${isoPct}% (aim for <= 45%)`,
      tip: "Anchor within 15 m of a bait-and-switch partner so lost duels are immediately traded.",
      metricText: `${isoPct}%`,
      suggestObjective: {
        metricKey: "untraded_isolated_pct",
        targetValue: 45,
        comparator: "lte",
        scopeMode: "all",
        title: "Keep isolated untraded deaths <= 45%",
      },
      clips: cur.isolatedClips,
    });
  }
  if (nadeVoidPct >= 40 && cur.nadeThrown >= 6) {
    focusNext.push({
      title: `Utility in the void: ${nadeVoidPct}% (aim for <= 30%)`,
      tip: "Save lethals/smokes for live hill breaks, pinch routes, or post-plant lineups.",
      metricText: `${nadeVoidPct}%`,
      suggestObjective: {
        metricKey: "nade_void_pct",
        targetValue: 30,
        comparator: "lte",
        scopeMode: "all",
        title: "Cut wasted utility below 30%",
      },
      clips: [],
    });
  } else if (!focusPlayerId && cur.nadeThrown / mapsDenom < 8 && cur.mapRows.length > 0) {
    focusNext.push({
      title: `Low team utility output (${round2(cur.nadeThrown / mapsDenom)}/map vs opp ${teamBrief.oppUtilityThrowsPerMap}/map)`,
      tip: "Commit lethals, smokes, and Trophy systems on every initial break and hill retake.",
      metricText: `${round2(cur.nadeThrown / mapsDenom)}/map`,
      clips: [],
    });
  }
  if (skillWastedPerMap >= 1) {
    focusNext.push({
      title: `Operator skill wasted: ${skillWastedPerMap.toFixed(1)}/map`,
      tip: "Trigger Operator skills when team pressure aligns on an active hill or bomb site.",
      metricText: `${skillWastedPerMap.toFixed(1)}/map`,
      suggestObjective: {
        metricKey: "skill_wasted",
        targetValue: 0,
        comparator: "lte",
        scopeMode: "all",
        title: "Zero wasted Operator skills",
      },
      clips: [],
    });
  }
  const worstDuel = [...duelRows]
    .filter((d) => d.wins + d.losses >= 6 && d.winPct <= 38)
    .sort((a, b) => a.winPct - b.winPct)[0];
  if (worstDuel && focusNext.length < 4) {
    focusNext.push({
      title: `${worstDuel.label} duels struggling (${worstDuel.wins}–${worstDuel.losses}, ${worstDuel.winPct}%)`,
      tip:
        worstDuel.bucket === "<10m"
          ? "Tighten crosshair placement & slide-peek angles on tight hill breaks."
          : "Re-scope longer angles or trade off a teammate before wide-swinging.",
      metricText: `${worstDuel.winPct}%`,
      suggestObjective:
        worstDuel.bucket === "<10m" || worstDuel.bucket === "10-25m"
          ? {
              metricKey: worstDuel.bucket === "<10m" ? "duel_close_pct" : "duel_mid_pct",
              targetValue: 50,
              comparator: "gte",
              scopeMode: "all",
              title: `Win >= 50% of ${worstDuel.label} duels`,
            }
          : undefined,
      clips: [],
    });
  }
  if (focusNext.length === 0) {
    focusNext.push({
      title: "Keep pushing overall rating above 1.05",
      tip: `Strengthen your weakest factor (${weakestFactor?.label ?? "Rating"} at ${(weakestFactor?.value ?? 1).toFixed(2)}×) on the next scrim block.`,
      metricText: `${cur.avgRating.toFixed(2)} MR`,
      suggestObjective: {
        metricKey: "match_rating",
        targetValue: 1.05,
        comparator: "gte",
        scopeMode: "all",
        title: "Hold Match Rating >= 1.05",
      },
      clips: [],
    });
  }

  const whyRows: SessionDebriefResult["whyYouDied"]["rows"] = (
    [
      { key: "alone" as const, label: "Alone, nobody to trade", count: cur.whyCounts.alone },
      { key: "caughtSprinting" as const, label: "Caught sprinting", count: cur.whyCounts.caughtSprinting },
      { key: "mateNearDidntTrade" as const, label: "Mate nearby, didn't trade", count: cur.whyCounts.mateNearDidntTrade },
      { key: "onObjective" as const, label: "Died on objective", count: cur.whyCounts.onObjective },
      { key: "noGun" as const, label: "No gun out (utility/melee)", count: cur.whyCounts.noGun },
      { key: "spawn" as const, label: "Spawn trapped", count: cur.whyCounts.spawn },
    ]
  ).map((row) => {
    const pct = cur.deaths > 0 ? Math.round((row.count / cur.deaths) * 100) : 0;
    const lobPct =
      row.key === "alone"
        ? lobIsoPct
        : row.key === "caughtSprinting"
          ? lobSprPct
          : null;
    const tone: "bad" | "ok" | "dim" =
      (row.key === "alone" && pct >= 55) ||
      (row.key === "caughtSprinting" && pct >= 35) ||
      (row.key === "noGun" && pct >= 12)
        ? "bad"
        : row.key === "onObjective" || row.key === "spawn"
          ? "dim"
          : "ok";
    return {
      key: row.key,
      label: row.label,
      count: row.count,
      pct,
      lobbyPct: lobPct,
      tone,
    };
  });

  const totalKillCat = Array.from(cur.killCat.values()).reduce((s, v) => s + v, 0);
  const killCategories = Array.from(cur.killCat.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([category, count]) => ({
      category,
      sharePct: totalKillCat > 0 ? Math.round((count / totalKillCat) * 100) : 0,
    }));
  const topWeapon =
    Array.from(cur.weaponKillsMap.values()).sort((a, b) => b.kills - a.kills)[0] ?? null;

  const hillTotalMs = cur.onMs + cur.edgeMs + cur.awayMs;
  const hillPositioning =
    cur.hpMaps > 0 && hillTotalMs > 0
      ? {
          onPct: Math.round((cur.onMs / hillTotalMs) * 100),
          edge8mPct: Math.round((cur.edgeMs / hillTotalMs) * 100),
          awayPct: Math.round((cur.awayMs / hillTotalMs) * 100),
          contestedSecPerMap: cur.contestedSecPerMap,
        }
      : null;

  const mechDenom = Math.max(1, cur.teamPlayerSlots);
  const mechanics = {
    slidesPerMap: round2(cur.slides / mechDenom),
    jumpsPerMap: round2(cur.jumps / mechDenom),
    pronesPerMap: round2(cur.prones / mechDenom),
    crouchesPerMap: round2(cur.crouches / mechDenom),
    mantlesPerMap: round2(cur.mantles / mechDenom),
    distancePerMapM: Math.round(cur.distanceM / mechDenom),
    avgBulletsToKill: cur.avgBulletsToKill,
    avgTtkMs: cur.avgTtkMs,
  };

  return {
    mapsCount: cur.mapRows.length,
    wins: cur.wins,
    losses: cur.losses,
    draws: cur.draws,
    focusTeam: resolvedPrimaryTeam,
    focusTeamLabel,
    opponentTeamLabel: oppTeamLabel,
    focusPlayerId,
    focusIgn,
    availablePlayers: availablePlayers.map(({ playerId, ign, maps, isPov }) => ({
      playerId,
      ign,
      maps,
      isPov,
    })),
    kpis: {
      rating: cur.avgRating,
      ratingDelta: base ? round2(cur.avgRating - base.avgRating) : null,
      ratingFactors: cur.avgFactors,
      kills: cur.kills,
      deaths: cur.deaths,
      kd: cur.kd,
      kdDelta: base ? round2(cur.kd - base.kd) : null,
      dmgPerMap: cur.dmgPerMap,
      sndAdr: cur.sndAdr,
      hillTimeSecPerMap: cur.hillTimeSecPerMap,
      hillTimeDeltaSec:
        base && cur.hillTimeSecPerMap !== null && base.hillTimeSecPerMap !== null
          ? cur.hillTimeSecPerMap - base.hillTimeSecPerMap
          : null,
      deathsTradedPct: cur.deathsTradedPct,
      avgAliveSecPerLife: cur.avgAliveSecPerLife,
      hasHp: cur.hpMaps > 0,
      hasSnd: cur.sndMaps > 0,
    },
    verdict: {
      summaryLine,
      bestFactor,
      weakestFactor,
      comparedMaps: base ? base.mapRows.length : 0,
    },
    teamBrief,
    whatWorked: whatWorked.slice(0, 4),
    focusNext: focusNext.slice(0, 4),
    whyYouDied: {
      totalDeaths: cur.deaths,
      rows: whyRows,
      tradedPct: cur.deathsTradedPct ?? 0,
      killedMostlyBy: Array.from(cur.killedByCat.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([category, count]) => ({ category, count })),
    },
    yourFights: {
      duels: duelRows,
      killCategories,
      topWeapon,
    },
    hillPositioning,
    mapByMap: cur.mapRows,
    mechanics,
    playerCards,
  };
}
