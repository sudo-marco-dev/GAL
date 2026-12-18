import {
  classifyUtilityKind,
  lookupWeapon,
  type GameMode,
  type MatchReplayV1,
  type TeamId,
} from "@codm/replay-parser";
import { analyzeControl } from "./control.js";
import { analyzeGunfights, type DuelRecordByDistance, type GunfightAnalysis, type PlayerGunfightMetrics } from "./gunfights.js";
import { analyzeHardpoint, type HardpointAnalysis } from "./hardpoint.js";
import { analyzeMapControl, type MapControlAnalysis } from "./mapControl.js";
import { analyzeMatchRating, type GsnRatingFactors, type MatchRatingAnalysis } from "./rating.js";
import { analyzeSnD, type SnDAnalysis } from "./snd.js";
import type { SpawnRelayAnalysis } from "./spawns.js";
import { analyzeUtility, type UtilityAnalysis } from "./utility.js";
import { dist2D, findEntityNearTime, indexTicks, round2, shouldIncludeBots } from "./utils.js";

export type ObjectiveMetricKey =
  | "untraded_isolated_pct"
  | "utility_pressure_pct"
  | "no_gun_deaths"
  | "hp_3rd_arrival_sec"
  | "snd_first_blood_win_pct"
  | "match_rating"
  | "kd"
  | "late_rotations_pct"
  | "died_rotating_pct"
  | "caught_sprinting_pct"
  | "nade_void_pct"
  | "trades_per_map"
  | "duel_close_pct"
  | "duel_mid_pct"
  | "skill_wasted";

export interface ObjectiveMetricDefinition {
  key: ObjectiveMetricKey;
  label: string;
  shortLabel: string;
  unit: string;
  comparator: "lte" | "gte";
  defaultTarget: number;
  scopeMode: "all" | "hardpoint" | "snd" | "control";
  help: string;
}

export const OBJECTIVE_METRIC_DEFS: Record<ObjectiveMetricKey, ObjectiveMetricDefinition> = {
  untraded_isolated_pct: {
    key: "untraded_isolated_pct",
    label: "Untraded Isolated Deaths (%)",
    shortLabel: "Died alone",
    unit: "%",
    comparator: "lte",
    defaultTarget: 30,
    scopeMode: "all",
    help: "Share of deaths with no teammate within trade range and not avenged within 3 s.",
  },
  utility_pressure_pct: {
    key: "utility_pressure_pct",
    label: "Utility Direct+Pressure (%)",
    shortLabel: "Utility eff.",
    unit: "%",
    comparator: "gte",
    defaultTarget: 55,
    scopeMode: "all",
    help: "Share of utility throws landing direct hits/stops or pressuring key areas/zones.",
  },
  no_gun_deaths: {
    key: "no_gun_deaths",
    label: "Deaths Without a Gun Ready (/map)",
    shortLabel: "No-gun deaths",
    unit: "/map",
    comparator: "lte",
    defaultTarget: 1,
    scopeMode: "all",
    help: "Eliminated while holding a grenade, tactical, operator skill, streak, or melee.",
  },
  hp_3rd_arrival_sec: {
    key: "hp_3rd_arrival_sec",
    label: "HP 3rd-Player Arrival (sec)",
    shortLabel: "3rd on hill",
    unit: "s",
    comparator: "lte",
    defaultTarget: 3,
    scopeMode: "hardpoint",
    help: "Average seconds after hill unlock when the 3rd team player steps into hill influence.",
  },
  snd_first_blood_win_pct: {
    key: "snd_first_blood_win_pct",
    label: "S&D First-Blood Win (%)",
    shortLabel: "FB conversion",
    unit: "%",
    comparator: "gte",
    defaultTarget: 65,
    scopeMode: "snd",
    help: "S&D round win rate after securing the opening elimination.",
  },
  match_rating: {
    key: "match_rating",
    label: "Match Rating (1.00 = Lobby Avg)",
    shortLabel: "Rating",
    unit: "",
    comparator: "gte",
    defaultTarget: 1.0,
    scopeMode: "all",
    help: "Normalized multi-factor match impact where 1.00 equals the 10-player lobby mean.",
  },
  kd: {
    key: "kd",
    label: "K/D Ratio",
    shortLabel: "K/D",
    unit: "",
    comparator: "gte",
    defaultTarget: 1.05,
    scopeMode: "all",
    help: "Eliminations divided by deaths across the match.",
  },
  late_rotations_pct: {
    key: "late_rotations_pct",
    label: "Late to the New Hill (%)",
    shortLabel: "Late rotations",
    unit: "%",
    comparator: "lte",
    defaultTarget: 25,
    scopeMode: "hardpoint",
    help: "Rotations (P2+) where the player failed to reach hill within 5 s of unlock.",
  },
  died_rotating_pct: {
    key: "died_rotating_pct",
    label: "Died During the Rotation (%)",
    shortLabel: "Died rotating",
    unit: "%",
    comparator: "lte",
    defaultTarget: 20,
    scopeMode: "hardpoint",
    help: "Hardpoint rotations where a death interrupted transit before setup.",
  },
  caught_sprinting_pct: {
    key: "caught_sprinting_pct",
    label: "Caught Sprinting Deaths (%)",
    shortLabel: "Caught sprinting",
    unit: "%",
    comparator: "lte",
    defaultTarget: 25,
    scopeMode: "all",
    help: "Share of deaths occurring at full sprint speed without gun readiness.",
  },
  nade_void_pct: {
    key: "nade_void_pct",
    label: "Grenades in the Void (%)",
    shortLabel: "Nades in void",
    unit: "%",
    comparator: "lte",
    defaultTarget: 30,
    scopeMode: "all",
    help: "Lethals, smokes, and tacticals with zero direct threat or zone/route pressure.",
  },
  trades_per_map: {
    key: "trades_per_map",
    label: "Trade Kills (/map)",
    shortLabel: "Trades",
    unit: "/map",
    comparator: "gte",
    defaultTarget: 6,
    scopeMode: "all",
    help: "Avenging a fallen teammate by eliminating their killer within 3 s.",
  },
  duel_close_pct: {
    key: "duel_close_pct",
    label: "Close Duels Won (<10m %)",
    shortLabel: "Close duels",
    unit: "%",
    comparator: "gte",
    defaultTarget: 55,
    scopeMode: "all",
    help: "Win percentage in engagements under 10 meters.",
  },
  duel_mid_pct: {
    key: "duel_mid_pct",
    label: "Mid-Range Duels Won (10–25m %)",
    shortLabel: "Mid duels",
    unit: "%",
    comparator: "gte",
    defaultTarget: 55,
    scopeMode: "all",
    help: "Win percentage in engagements between 10 and 25 meters.",
  },
  skill_wasted: {
    key: "skill_wasted",
    label: "Operator Skill Wasted (/map)",
    shortLabel: "Skill wasted",
    unit: "/map",
    comparator: "lte",
    defaultTarget: 0,
    scopeMode: "all",
    help: "Operator skill or streak activations that scored neither a kill nor zone pressure.",
  },
};

export interface ReplayInputEntry {
  replayId: string;
  recordedAt: number;
  opponent: string | null;
  roomType?: "custom" | "ranked" | "training";
  replay: MatchReplayV1;
  precomputed?: CachedReplayAnalysis;
}

export interface MentalInputEntry {
  loggedDate: string;
  energy: number;
  sleep: number;
  stress: number;
  mood: number;
}

export interface ObjectiveInputEntry {
  id: string;
  title: string;
  metricKey: ObjectiveMetricKey;
  targetValue: number;
  comparator: "lte" | "gte";
  active: boolean;
  createdAt: number;
}

export interface PlayerOptionSummary {
  playerId: string;
  ign: string;
  matches: number;
  povMatches: number;
  wins: number;
}

export interface LobbyCompareRow {
  key: "close" | "mid" | "long" | "hits" | "hs" | "iso" | "sprint" | "spawn";
  label: string;
  group: "duels" | "aim" | "deaths";
  sub: string;
  unit: "%" | "/map";
  hiBetter: boolean;
  mine: number;
  lobby: number;
  sampleN: number;
  /** Signed raw difference (`mine - lobby`) in `unit` (`%` or `/map`). */
  rawDiff?: number;
  /** Relative favorable gap (> 0 means favorable vs lobby). */
  relativeGap?: number;
  gap: number;
  metricKey?: ObjectiveMetricKey;
}

export interface RankedPeerMetric {
  id: string;
  label: string;
  value: number;
  formatted: string;
  rank: number;
  totalPeers: number;
  teamMean: number;
  teamMeanFormatted: string;
  zScore: number;
  hiBetter: boolean;
}

export interface UtilityItemAggregate {
  itemId: number;
  itemName: string;
  role: "lethal" | "tactical" | "trophy" | "other";
  thrown: number;
  direct: number;
  pressure: number;
  voided: number;
  intercepted: number;
  directPct: number;
  pressurePct: number;
  voidPct: number;
  kills: number;
  stops: number;
}

export interface WeaponBreakdownRow {
  weaponId: number;
  name: string;
  category: string;
  kills: number;
  deathsFromWeapon: number;
  shotsHit: number;
  headshots: number;
  headshotPct: number;
  weaponDamage: number;
}

export interface PlayerSpotEvent {
  x: number;
  z: number;
  otherX?: number;
  otherZ?: number;
  otherIgn: string;
  weaponName: string;
  tMs: number;
}

export interface PlayerProfileAnalysis {
  focusPlayerId: string;
  focusIgn: string;
  availablePlayers: PlayerOptionSummary[];
  totals: {
    maps: number;
    wins: number;
    losses: number;
    draws: number;
    winRatePct: number;
    kills: number;
    deaths: number;
    kd: number;
    assists: number;
    rating: number;
    ratingFactors: GsnRatingFactors;
    killsPerMap: number;
    teamKillSharePct: number;
    trades: number;
    tradesPerMap: number;
    shotsHit: number;
    shotsHitPerMap: number;
    headshots: number;
    headshotPct: number;
    damage: number;
    weaponDamage: number;
    dmgPerMap: number;
    dmgPerHpMap: number | null;
    dmgPerKill: number;
    shareOfTeamDamagePct: number;
    avgAliveSecPerLife: number;
  };
  teamRanks: Record<string, RankedPeerMetric>;
  standouts: {
    ready: boolean;
    minMaps: number;
    strengths: RankedPeerMetric[];
    toWorkOn: RankedPeerMetric[];
    note: string;
  };
  youVsLobbies: {
    mapsCompared: number;
    biggestGap: LobbyCompareRow | null;
    ahead: LobbyCompareRow | null;
    rows: LobbyCompareRow[];
  };
  hardpointFunnel: {
    maps: number;
    hillTimePct: number;
    hillTimeSecPerMap: number;
    teamHillSharePct: number;
    totalRotations: number;
    lateCount: number;
    lateRotationsPct: number;
    diedRotatingPct: number;
    objKillsPerMap: number;
    spawnKilledPerMap: number;
    onPct: number;
    edgePct: number;
    awayPct: number;
    contestedSecPerMap: number;
  } | null;
  roundModesFunnel: {
    sndMaps: number;
    ctrlMaps: number;
    rounds: number;
    firstKills: number;
    firstDeaths: number;
    firstDuelWinPct: number;
    roundsSurvived: number;
    survivalPct: number;
    sndAdr: number | null;
    plants: number;
    defuses: number;
    clutchesWon: number;
    clutchesTotal: number;
    controlZoneCaps: number;
    controlLivesUsedPerMap: number | null;
  } | null;
  mapSeries: Array<{
    replayId: string;
    recordedAt: number;
    dateLabel: string;
    mapId: number;
    mapName: string;
    mode: GameMode;
    opponent: string;
    scoreLabel: string;
    won: boolean;
    kills: number;
    deaths: number;
    kd: number;
    rating: number;
    trades: number;
    hillTimeSec: number;
  }>;
  byMode: Array<{
    mode: GameMode;
    modeLabel: string;
    matches: number;
    wins: number;
    winRatePct: number;
    kills: number;
    deaths: number;
    kd: number;
    killsPerMap: number;
    trades: number;
    firstKills: number;
    firstDeaths: number;
  }>;
  byMap: Array<{
    mapId: number;
    mapName: string;
    mode: GameMode;
    matches: number;
    wins: number;
    winRatePct: number;
    kills: number;
    deaths: number;
    kd: number;
    killsPerMap: number;
    trades: number;
    firstKills: number;
    firstDeaths: number;
  }>;
  weaponsAndEquipment: {
    categoryBars: Array<{ category: string; kills: number; sharePct: number }>;
    perWeaponTable: WeaponBreakdownRow[];
    lethalSummary: {
      throwsPerMap: number;
      directPct: number;
      pressurePct: number;
      voidPct: number;
      kills: number;
    };
    tacticalSummary: {
      throwsPerMap: number;
      directPct: number;
      pressurePct: number;
      voidPct: number;
      stops: number;
    };
    utilityItemTable: UtilityItemAggregate[];
    trophyStopsTotal: number;
  };
  skillsAndStreaks: {
    skillUsesPerMap: number;
    skillActivations: number;
    killsPerSkillUse: number;
    skillKills: number;
    usefulSkillPct: number;
    streaksPerMap: number;
    streakActivations: number;
    streakKills: number;
    noGunDeathPct: number;
    noGunCount: number;
    noGunBreakdown: Array<{ itemName: string; count: number }>;
  };
  fights: {
    shareOfTeamDamagePct: number;
    dmgPerHpMap: number | null;
    dmgPerKill: number;
    caughtSprintingPct: number;
    lobbySprintPct: number | null;
    diedAlonePct: number;
    lobbyIsoPct: number | null;
    duels: DuelRecordByDistance;
  };
  progression: {
    metricKey: ObjectiveMetricKey;
    label: string;
    unit: string;
    comparator: "lte" | "gte";
    kind: "objective" | "half" | "none";
    objectiveTitle: string | null;
    targetValue: number | null;
    beforeAvg: number | null;
    beforeCount: number;
    afterAvg: number | null;
    afterCount: number;
    confidence: "solid" | "to_confirm" | "first_lead";
    points: Array<{
      dateLabel: string;
      replayId: string;
      mapName: string;
      value: number;
      isAfterObjective: boolean;
    }>;
  };
  formOverTime: {
    ready: boolean;
    sessions: Array<{
      date: string;
      dateLabel: string;
      maps: number;
      kd: number;
      latePct: number | null;
      zoneSecPerHpMap: number | null;
      readiness: number | null;
      mood: number | null;
      energy: number | null;
      sleep: number | null;
      stress: number | null;
    }>;
    mentalSplits: Array<{
      label: string;
      goodKd: number;
      badKd: number;
      goodLatePct: number | null;
      badLatePct: number | null;
      goodN: number;
      badN: number;
    }>;
  };
  spotMap: {
    mapId: number;
    mapName: string;
    kills: PlayerSpotEvent[];
    deaths: PlayerSpotEvent[];
  } | null;
  mechanics?: {
    slidesPerMap: number;
    jumpsPerMap: number;
    crouchesPerMap: number;
    pronesPerMap: number;
    mantlesPerMap: number;
    distancePerMapM: number;
    avgBulletsToKill: number | null;
    avgTtkMs: number | null;
  };
}

export interface AnalyzePlayerProfileOptions {
  playerId?: string;
  mapId?: number;
  mode?: GameMode;
  lastN?: number;
  fromMs?: number;
  toMs?: number;
  includeBots?: boolean;
  objectives?: ObjectiveInputEntry[];
  mentalLogs?: MentalInputEntry[];
  progressionMetric?: ObjectiveMetricKey;
}

export interface CachedReplayAnalysis {
  gunfights: GunfightAnalysis;
  rating: MatchRatingAnalysis;
  utility: UtilityAnalysis;
  hardpoint: HardpointAnalysis | null;
  snd: SnDAnalysis | null;
  control: ReturnType<typeof analyzeControl> | null;
  mapControl?: MapControlAnalysis | null;
  spawnRelay?: SpawnRelayAnalysis | null;
}

export function getCachedReplayAnalysis(replay: MatchReplayV1, includeBots?: boolean): CachedReplayAnalysis {
  const bots = shouldIncludeBots(replay, includeBots);
  return {
    gunfights: analyzeGunfights(replay, { includeBots: bots, isolatedRadiusM: 15 }),
    rating: analyzeMatchRating(replay, { includeBots: bots }),
    utility: analyzeUtility(replay, { includeBots: bots }),
    hardpoint: replay.meta.mode === "hardpoint" ? analyzeHardpoint(replay, { includeBots: bots }) : null,
    snd: replay.meta.mode === "snd" ? analyzeSnD(replay, { includeBots: bots }) : null,
    control: replay.meta.mode === "control" ? analyzeControl(replay, { includeBots: bots }) : null,
  };
}

export function formatModeShort(mode: GameMode): string {
  if (mode === "hardpoint") return "Hardpoint";
  if (mode === "snd") return "Search & Destroy";
  if (mode === "control") return "Control";
  if (mode === "training") return "Training";
  return mode.toUpperCase();
}

export function formatShortDate(ms: number): string {
  const d = new Date(ms || Date.now());
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}`;
}

export function evaluateMetricForPlayerOrTeam(
  replay: MatchReplayV1,
  metricKey: ObjectiveMetricKey,
  options?: { playerId?: string; focusTeam?: TeamId; includeBots?: boolean },
  precomputed?: CachedReplayAnalysis,
): number | null {
  const bundle = precomputed ?? getCachedReplayAnalysis(replay, options?.includeBots);
  const targetPlayerId = options?.playerId;
  const rawPlayer = targetPlayerId
    ? replay.players.find((p) => p.id === targetPlayerId && !p.isSpectator)
    : undefined;

  let focusTeam: TeamId = options?.focusTeam ?? rawPlayer?.team ?? 0;
  if (options?.focusTeam === undefined && !rawPlayer) {
    for (const povId of replay.meta.povPlayerIds) {
      const p = replay.players.find((pl) => pl.id === povId && !pl.isSpectator);
      if (p) {
        focusTeam = p.team;
        break;
      }
    }
  }

  const pm: PlayerGunfightMetrics | undefined = targetPlayerId
    ? bundle.gunfights.players.find((p) => p.playerId === targetPlayerId)
    : undefined;
  const teamGf = bundle.gunfights.teams[focusTeam];

  switch (metricKey) {
    case "untraded_isolated_pct": {
      const d = pm ? pm.deaths : teamGf.deaths;
      const iso = pm ? pm.untradedIsolatedDeaths : teamGf.untradedIsolatedDeaths;
      return d > 0 ? round2((iso / d) * 100) : 0;
    }
    case "utility_pressure_pct": {
      const pu = targetPlayerId
        ? bundle.utility.players.find((p) => p.playerId === targetPlayerId)
        : undefined;
      return pu ? pu.pressurePct : bundle.utility.teams[focusTeam].pressurePct;
    }
    case "nade_void_pct": {
      const pu = targetPlayerId
        ? bundle.utility.players.find((p) => p.playerId === targetPlayerId)
        : undefined;
      const throws = pu ? pu.throwsTotal : bundle.utility.teams[focusTeam].throwsTotal;
      const wasted = pu ? pu.wasted : bundle.utility.teams[focusTeam].wasted;
      return throws > 0 ? round2((wasted / throws) * 100) : 0;
    }
    case "no_gun_deaths":
      return pm ? pm.noGunDeaths : teamGf.noGunDeaths;
    case "caught_sprinting_pct": {
      const d = pm ? pm.deaths : teamGf.deaths;
      const spr = pm ? pm.sprintingDeathsCount : teamGf.whyYouDied.caughtSprinting;
      return d > 0 ? round2((spr / d) * 100) : 0;
    }
    case "trades_per_map":
      return pm ? pm.trades : teamGf.trades;
    case "duel_close_pct": {
      const r = pm ? pm.duelRecordByDistance["<10m"] : teamGf.duelRecordByDistance["<10m"];
      const tot = r.wins + r.losses;
      return tot > 0 ? round2((r.wins / tot) * 100) : null;
    }
    case "duel_mid_pct": {
      const r = pm ? pm.duelRecordByDistance["10-25m"] : teamGf.duelRecordByDistance["10-25m"];
      const tot = r.wins + r.losses;
      return tot > 0 ? round2((r.wins / tot) * 100) : null;
    }
    case "hp_3rd_arrival_sec": {
      if (replay.meta.mode !== "hardpoint" || !bundle.hardpoint) return null;
      const ms = bundle.hardpoint.avgThirdArrivalMs[focusTeam];
      return ms !== null ? round2(ms / 1000) : null;
    }
    case "late_rotations_pct": {
      if (replay.meta.mode !== "hardpoint" || !bundle.hardpoint || bundle.hardpoint.rotations.length <= 1) {
        return null;
      }
      const rots = bundle.hardpoint.rotations.slice(1);
      if (targetPlayerId) {
        let late = 0;
        for (const r of rots) {
          if (r.lateRotationReasons[targetPlayerId]) late++;
        }
        return round2((late / rots.length) * 100);
      }
      let totalTeamSlots = 0;
      let lateSlots = 0;
      const teamPlayers = replay.players.filter((p) => !p.isSpectator && !p.isBot && p.team === focusTeam);
      for (const r of rots) {
        totalTeamSlots += Math.max(1, teamPlayers.length);
        lateSlots += r.lateRotations.filter((lr) => lr.team === focusTeam).length;
      }
      return totalTeamSlots > 0 ? round2((lateSlots / totalTeamSlots) * 100) : 0;
    }
    case "died_rotating_pct": {
      if (replay.meta.mode !== "hardpoint" || !bundle.hardpoint || bundle.hardpoint.rotations.length <= 1) {
        return null;
      }
      const rots = bundle.hardpoint.rotations.slice(1);
      if (targetPlayerId) {
        let died = 0;
        for (const r of rots) {
          if (r.lateRotationReasons[targetPlayerId] === "died_on_route") died++;
        }
        return round2((died / rots.length) * 100);
      }
      let totalTeamSlots = 0;
      let diedSlots = 0;
      const teamPlayers = replay.players.filter((p) => !p.isSpectator && !p.isBot && p.team === focusTeam);
      for (const r of rots) {
        totalTeamSlots += Math.max(1, teamPlayers.length);
        diedSlots += r.lateRotations.filter((lr) => lr.team === focusTeam && lr.reason === "died_on_route").length;
      }
      return totalTeamSlots > 0 ? round2((diedSlots / totalTeamSlots) * 100) : 0;
    }
    case "snd_first_blood_win_pct": {
      if (replay.meta.mode !== "snd" || !bundle.snd) return null;
      return bundle.snd.firstBloodWinRate[focusTeam];
    }
    case "match_rating": {
      if (targetPlayerId) {
        const pr = bundle.rating.players.find((p) => p.playerId === targetPlayerId);
        return pr ? pr.rating : null;
      }
      const pov = bundle.rating.players.find((p) => replay.meta.povPlayerIds.includes(p.playerId));
      if (pov) return pov.rating;
      const teamPlayers = bundle.rating.players.filter((p) => p.team === focusTeam);
      if (teamPlayers.length === 0) return null;
      return round2(teamPlayers.reduce((s, p) => s + p.rating, 0) / teamPlayers.length);
    }
    case "kd":
      return pm ? pm.kd : teamGf.kd;
    case "skill_wasted": {
      const evs = bundle.utility.events.filter(
        (ev) =>
          (ev.kind === "operator" || ev.kind === "scorestreak") &&
          (targetPlayerId ? ev.ownerId === targetPlayerId : ev.team === focusTeam),
      );
      return evs.filter((ev) => ev.impact === "Wasted").length;
    }
    default:
      return null;
  }
}

export function analyzePlayerProfile(
  replays: ReplayInputEntry[],
  options?: AnalyzePlayerProfileOptions,
): PlayerProfileAnalysis {
  const playerOptionsMap = new Map<string, PlayerOptionSummary>();
  for (const entry of replays) {
    const r = entry.replay;
    if (r.meta.mode === "training") continue;
    const bots = shouldIncludeBots(r, options?.includeBots);
    for (const p of r.players) {
      if (p.isSpectator || (!bots && p.isBot)) continue;
      const cur = playerOptionsMap.get(p.id) ?? {
        playerId: p.id,
        ign: p.ign,
        matches: 0,
        povMatches: 0,
        wins: 0,
      };
      cur.matches += 1;
      if (r.meta.povPlayerIds.includes(p.id) || p.isPov) cur.povMatches += 1;
      const won = r.meta.finalScore[p.team] > r.meta.finalScore[p.team === 0 ? 1 : 0];
      if (won) cur.wins += 1;
      if (p.ign && (!cur.ign || cur.ign.startsWith("["))) cur.ign = p.ign;
      playerOptionsMap.set(p.id, cur);
    }
  }

  const availablePlayers = Array.from(playerOptionsMap.values()).sort(
    (a, b) => b.povMatches - a.povMatches || b.matches - a.matches || a.ign.localeCompare(b.ign),
  );

  const focusPlayerId =
    options?.playerId && playerOptionsMap.has(options.playerId)
      ? options.playerId
      : availablePlayers[0]?.playerId ?? "";
  const focusIgn = playerOptionsMap.get(focusPlayerId)?.ign ?? (focusPlayerId || "Player");

  // Filter replays for time/map/mode/lastN while sorted chronologically ascending
  let filtered = replays
    .filter((entry) => {
      const r = entry.replay;
      if (r.meta.mode === "training") return false;
      if (options?.mapId !== undefined && r.meta.mapId !== options.mapId) return false;
      if (options?.mode && r.meta.mode !== options.mode) return false;
      if (options?.fromMs !== undefined && entry.recordedAt < options.fromMs) return false;
      if (options?.toMs !== undefined && entry.recordedAt > options.toMs) return false;
      return r.players.some((p) => !p.isSpectator && p.id === focusPlayerId);
    })
    .sort((a, b) => a.recordedAt - b.recordedAt);

  if (options?.lastN && options.lastN > 0) {
    filtered = filtered.slice(-options.lastN);
  }

  const analysisCache = new Map<string, CachedReplayAnalysis>();
  const getBundle = (entry: ReplayInputEntry): CachedReplayAnalysis => {
    if (entry.precomputed) return entry.precomputed;
    let b = analysisCache.get(entry.replayId);
    if (!b) {
      b = getCachedReplayAnalysis(entry.replay, options?.includeBots);
      analysisCache.set(entry.replayId, b);
    }
    return b;
  };

  // Helper to compute core profile slice for ANY player (used for both focus player and peer ranking)
  const computeSliceForPlayer = (pid: string, sourceEntries: ReplayInputEntry[]) => {
    let maps = 0,
      wins = 0,
      losses = 0,
      draws = 0,
      kills = 0,
      deaths = 0,
      assists = 0,
      trades = 0,
      shotsHit = 0,
      headshots = 0,
      damage = 0,
      weaponDamage = 0,
      dmgTeam = 0,
      dmgHp = 0,
      hpMaps = 0,
      teamKillsTotal = 0,
      aliveMsTotal = 0,
      livesTotal = 0,
      hillTimeMs = 0,
      hillLiveMs = 0,
      teamHillTimeMs = 0,
      totalRotations = 0,
      lateCount = 0,
      diedRotatingCount = 0,
      objKills = 0,
      spawnKills = 0,
      onHillMs = 0,
      edgeHillMs = 0,
      awayHillMs = 0,
      contestedMs = 0,
      sndMaps = 0,
      ctrlMaps = 0,
      rounds = 0,
      firstKills = 0,
      firstDeaths = 0,
      roundsSurvived = 0,
      sndDmg = 0,
      sndRounds = 0,
      plants = 0,
      defuses = 0,
      clutchesWon = 0,
      clutchesTotal = 0,
      controlZoneCaps = 0,
      controlLivesSum = 0,
      controlLivesMaps = 0,
      isoKnownDeaths = 0,
      isoCount = 0,
      sprintCount = 0,
      ratingSum = 0,
      ratingN = 0,
      skillActivations = 0,
      skillUseful = 0,
      skillKills = 0,
      streakActivations = 0,
      streakKills = 0,
      noGunCount = 0,
      nadeThrown = 0,
      nadeVoid = 0,
      slides = 0,
      jumps = 0,
      crouches = 0,
      prones = 0,
      mantles = 0,
      distanceM = 0,
      btkSum = 0,
      btkN = 0,
      ttkSum = 0,
      ttkN = 0;
    const duelRec: DuelRecordByDistance = {
      "<10m": { wins: 0, losses: 0 },
      "10-25m": { wins: 0, losses: 0 },
      ">25m": { wins: 0, losses: 0 },
    };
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

    for (const entry of sourceEntries) {
      const r = entry.replay;
      const p = r.players.find((pl) => !pl.isSpectator && pl.id === pid);
      if (!p) continue;
      const bundle = getBundle(entry);
      const pm = bundle.gunfights.players.find((gp) => gp.playerId === pid);
      if (!pm) continue;

      maps += 1;
      const myScore = r.meta.finalScore[p.team];
      const oppScore = r.meta.finalScore[p.team === 0 ? 1 : 0];
      if (myScore > oppScore) wins += 1;
      else if (myScore < oppScore) losses += 1;
      else draws += 1;

      kills += pm.kills;
      deaths += pm.deaths;
      assists += pm.assists;
      trades += pm.trades;
      shotsHit += pm.shotsHit;
      headshots += pm.headshots;
      damage += pm.damage;
      weaponDamage += pm.weaponDamage;
      spawnKills += pm.spawnKills;
      noGunCount += pm.noGunDeaths;
      sprintCount += pm.sprintingDeathsCount;
      isoKnownDeaths += pm.deaths;
      isoCount += pm.untradedIsolatedDeaths;
      aliveMsTotal += pm.aliveMsTotal;
      livesTotal += Math.max(1, pm.deaths + 1);
      slides += pm.slides;
      jumps += pm.jumps;
      crouches += pm.crouches;
      prones += pm.prones;
      mantles += pm.mantles;
      distanceM += pm.distanceM;
      if (pm.avgBulletsToKill !== null) {
        btkSum += pm.avgBulletsToKill;
        btkN += 1;
      }
      if (pm.avgTtkMs !== null) {
        ttkSum += pm.avgTtkMs;
        ttkN += 1;
      }

      const tGf = bundle.gunfights.teams[p.team];
      dmgTeam += tGf.damage;
      teamKillsTotal += tGf.kills;

      for (const b of ["<10m", "10-25m", ">25m"] as const) {
        duelRec[b].wins += pm.duelRecordByDistance[b].wins;
        duelRec[b].losses += pm.duelRecordByDistance[b].losses;
      }

      const pr = bundle.rating.players.find((rp) => rp.playerId === pid);
      if (pr) {
        ratingSum += pr.rating;
        ratingN += 1;
        for (const fk of Object.keys(factorSums) as Array<keyof GsnRatingFactors>) {
          factorSums[fk] += pr.factors[fk];
        }
      }

      const pu = bundle.utility.players.find((up) => up.playerId === pid);
      if (pu) {
        nadeThrown += pu.lethals + pu.smokes + pu.tacticals + pu.trophies;
        const utilEventsForP = bundle.utility.events.filter((e) => e.ownerId === pid);
        for (const ue of utilEventsForP) {
          if (ue.kind === "operator") {
            skillActivations += 1;
            skillKills += ue.killsWithinWindow;
            if (ue.impact !== "Wasted") skillUseful += 1;
          } else if (ue.kind === "scorestreak") {
            streakActivations += 1;
            streakKills += ue.killsWithinWindow;
          } else if (ue.impact === "Wasted") {
            nadeVoid += 1;
          }
        }
      }

      if (r.meta.mode === "hardpoint" && bundle.hardpoint) {
        hpMaps += 1;
        dmgHp += pm.damage;
        objKills += Math.round(p.stats.objectiveTicks);
        const pz = bundle.hardpoint.playerZonePresence?.find((z) => z.playerId === pid);
        if (pz) {
          hillTimeMs += pz.onHillMs;
          onHillMs += pz.onHillMs;
          edgeHillMs += pz.edgeMs;
          awayHillMs += pz.outsideMs;
        }
        for (const tz of bundle.hardpoint.playerZonePresence ?? []) {
          if (tz.team === p.team) teamHillTimeMs += tz.onHillMs;
        }
        contestedMs += bundle.hardpoint.totalContestedMs;
        for (const rot of bundle.hardpoint.rotations) {
          hillLiveMs += Math.max(0, rot.endMs - rot.unlockMs);
        }
        const rotsAfterP1 = bundle.hardpoint.rotations.slice(1);
        totalRotations += rotsAfterP1.length;
        for (const rot of rotsAfterP1) {
          if (rot.lateRotationReasons[pid]) {
            lateCount += 1;
            if (rot.lateRotationReasons[pid] === "died_on_route") {
              diedRotatingCount += 1;
            }
          }
        }
      } else if (r.meta.mode === "snd" && bundle.snd) {
        sndMaps += 1;
        rounds += bundle.snd.rounds.length;
        sndRounds += bundle.snd.rounds.length;
        sndDmg += pm.damage;
        const surv = bundle.snd.playerSurvival.find((s) => s.playerId === pid);
        if (surv) roundsSurvived += surv.roundsSurvived;
        for (const sr of bundle.snd.rounds) {
          if (sr.firstBlood?.killerId === pid) firstKills += 1;
          if (sr.firstBlood?.victimId === pid) firstDeaths += 1;
          if (sr.plantCoords?.actorId === pid) plants += 1;
          if (sr.defuseCoords?.actorId === pid) defuses += 1;
        }
        for (const cl of bundle.snd.clutches) {
          if (cl.playerId === pid) {
            clutchesTotal += 1;
            if (cl.won) clutchesWon += 1;
          }
        }
      } else if (r.meta.mode === "control" && bundle.control) {
        ctrlMaps += 1;
        rounds += bundle.control.rounds.length;
        controlLivesMaps += 1;
        const cSum = bundle.control.playerSummary.find((cs) => cs.playerId === pid);
        if (cSum) controlLivesSum += cSum.deaths;
        for (const ev of r.events) {
          if (ev.type === "zone_capture" && ev.actorId === pid) controlZoneCaps += 1;
        }
      }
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

    const closeTotal = duelRec["<10m"].wins + duelRec["<10m"].losses;
    const midTotal = duelRec["10-25m"].wins + duelRec["10-25m"].losses;
    const longTotal = duelRec[">25m"].wins + duelRec[">25m"].losses;

    return {
      maps,
      wins,
      losses,
      draws,
      winRatePct: maps > 0 ? round2((wins / maps) * 100) : 0,
      kills,
      deaths,
      kd: deaths > 0 ? round2(kills / deaths) : kills,
      assists,
      rating: avgRating,
      ratingFactors: avgFactors,
      killsPerMap: maps > 0 ? round2(kills / maps) : 0,
      teamKillSharePct: teamKillsTotal > 0 ? round2((kills / teamKillsTotal) * 100) : 0,
      trades,
      tradesPerMap: maps > 0 ? round2(trades / maps) : 0,
      shotsHit,
      shotsHitPerMap: maps > 0 ? round2(shotsHit / maps) : 0,
      headshots,
      headshotPct: shotsHit > 0 ? round2((headshots / shotsHit) * 100) : 0,
      damage,
      weaponDamage: round2(weaponDamage),
      dmgPerMap: maps > 0 ? Math.round(damage / maps) : 0,
      dmgPerHpMap: hpMaps > 0 ? Math.round(dmgHp / hpMaps) : null,
      dmgPerKill: kills > 0 ? Math.round(damage / kills) : 0,
      shareOfTeamDamagePct: dmgTeam > 0 ? round2((damage / dmgTeam) * 100) : 0,
      avgAliveSecPerLife: aliveMsTotal > 0 ? Math.round(aliveMsTotal / 1000 / Math.max(1, livesTotal)) : 0,
      hpMaps,
      hillTimePct: hillLiveMs > 0 ? round2((hillTimeMs / hillLiveMs) * 100) : 0,
      hillTimeSecPerMap: hpMaps > 0 ? Math.round(hillTimeMs / 1000 / hpMaps) : 0,
      teamHillSharePct: teamHillTimeMs > 0 ? round2((hillTimeMs / teamHillTimeMs) * 100) : 0,
      totalRotations,
      lateCount,
      lateRotationsPct: totalRotations > 0 ? round2((lateCount / totalRotations) * 100) : 0,
      diedRotatingPct: totalRotations > 0 ? round2((diedRotatingCount / totalRotations) * 100) : 0,
      objKillsPerMap: hpMaps > 0 ? round2(objKills / hpMaps) : 0,
      spawnKilledPerMap: maps > 0 ? round2(spawnKills / maps) : 0,
      onPct:
        onHillMs + edgeHillMs + awayHillMs > 0
          ? round2((onHillMs / (onHillMs + edgeHillMs + awayHillMs)) * 100)
          : 0,
      edgePct:
        onHillMs + edgeHillMs + awayHillMs > 0
          ? round2((edgeHillMs / (onHillMs + edgeHillMs + awayHillMs)) * 100)
          : 0,
      awayPct:
        onHillMs + edgeHillMs + awayHillMs > 0
          ? round2((awayHillMs / (onHillMs + edgeHillMs + awayHillMs)) * 100)
          : 0,
      contestedSecPerMap: hpMaps > 0 ? Math.round(contestedMs / 1000 / hpMaps) : 0,
      sndMaps,
      ctrlMaps,
      rounds,
      firstKills,
      firstDeaths,
      firstDuelWinPct:
        firstKills + firstDeaths > 0 ? round2((firstKills / (firstKills + firstDeaths)) * 100) : 0,
      roundsSurvived,
      survivalPct: rounds > 0 ? round2((roundsSurvived / rounds) * 100) : 0,
      sndAdr: sndRounds > 0 ? Math.round(sndDmg / sndRounds) : null,
      plants,
      defuses,
      clutchesWon,
      clutchesTotal,
      controlZoneCaps,
      controlLivesUsedPerMap: controlLivesMaps > 0 ? round2(controlLivesSum / controlLivesMaps) : null,
      isoPct: isoKnownDeaths > 0 ? round2((isoCount / isoKnownDeaths) * 100) : 0,
      sprintPct: isoKnownDeaths > 0 ? round2((sprintCount / isoKnownDeaths) * 100) : 0,
      duelRec,
      closeWinPct: closeTotal > 0 ? round2((duelRec["<10m"].wins / closeTotal) * 100) : null,
      closeTotal,
      midWinPct: midTotal > 0 ? round2((duelRec["10-25m"].wins / midTotal) * 100) : null,
      midTotal,
      longWinPct: longTotal > 0 ? round2((duelRec[">25m"].wins / longTotal) * 100) : null,
      longTotal,
      skillActivations,
      skillUsesPerMap: maps > 0 ? round2(skillActivations / maps) : 0,
      killsPerSkillUse: skillActivations > 0 ? round2(skillKills / skillActivations) : 0,
      skillKills,
      usefulSkillPct: skillActivations > 0 ? round2((skillUseful / skillActivations) * 100) : 0,
      streakActivations,
      streaksPerMap: maps > 0 ? round2(streakActivations / maps) : 0,
      streakKills,
      noGunCount,
      noGunDeathPct: deaths > 0 ? round2((noGunCount / deaths) * 100) : 0,
      nadeThrown,
      nadeVoidPct: nadeThrown > 0 ? round2((nadeVoid / nadeThrown) * 100) : 0,
      slidesPerMap: maps > 0 ? round2(slides / maps) : 0,
      jumpsPerMap: maps > 0 ? round2(jumps / maps) : 0,
      crouchesPerMap: maps > 0 ? round2(crouches / maps) : 0,
      pronesPerMap: maps > 0 ? round2(prones / maps) : 0,
      mantlesPerMap: maps > 0 ? round2(mantles / maps) : 0,
      distancePerMapM: maps > 0 ? Math.round(distanceM / maps) : 0,
      avgBulletsToKill: btkN > 0 ? round2(btkSum / btkN) : null,
      avgTtkMs: ttkN > 0 ? Math.round(ttkSum / ttkN) : null,
    };
  };

  const focusSlice = computeSliceForPlayer(focusPlayerId, filtered);

  // Team Ranks & Standouts (require >=3 players with >=3 maps in the filtered pool)
  // Scope peers strictly to teammates on focusPlayer's side when present
  const peerIds = Array.from(
    new Set(
      filtered.flatMap((entry) => {
        const focusPl = entry.replay.players.find(
          (pl) => !pl.isSpectator && pl.id === focusPlayerId,
        );
        return entry.replay.players
          .filter((p) => !p.isSpectator && !p.isBot && (!focusPl || p.team === focusPl.team))
          .map((p) => p.id);
      }),
    ),
  );
  const peerSlices = peerIds
    .map((pid) => ({ pid, slice: computeSliceForPlayer(pid, filtered) }))
    .filter((ps) => ps.slice.maps >= 3);

  const teamRanks: Record<string, RankedPeerMetric> = {};
  if (focusSlice.maps >= 3 && peerSlices.length >= 3) {
    const rankConfigs: Array<{
      id: string;
      label: string;
      hiBetter: boolean;
      get: (s: ReturnType<typeof computeSliceForPlayer>) => number | null;
      fmt: (v: number) => string;
      minCount?: (s: ReturnType<typeof computeSliceForPlayer>) => number;
    }> = [
      { id: "kd", label: "K/D", hiBetter: true, get: (s) => s.kd, fmt: (v) => v.toFixed(2) },
      { id: "rating", label: "Rating", hiBetter: true, get: (s) => s.rating, fmt: (v) => v.toFixed(2) },
      { id: "kpm", label: "Kills / map", hiBetter: true, get: (s) => s.killsPerMap, fmt: (v) => v.toFixed(1) },
      { id: "tr", label: "Trades / map", hiBetter: true, get: (s) => s.tradesPerMap, fmt: (v) => v.toFixed(1) },
      { id: "tradesPerMap", label: "Trades / map", hiBetter: true, get: (s) => s.tradesPerMap, fmt: (v) => v.toFixed(1) },
      {
        id: "dmg",
        label: "Share of team damage",
        hiBetter: true,
        get: (s) => (s.shareOfTeamDamagePct > 0 ? s.shareOfTeamDamagePct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        id: "dmgPerMap",
        label: "Dmg / map",
        hiBetter: true,
        get: (s) => (s.dmgPerMap > 0 ? s.dmgPerMap : null),
        fmt: (v) => `${Math.round(v)}`,
      },
      {
        id: "headshotPct",
        label: "Headshot %",
        hiBetter: true,
        get: (s) => (s.shotsHit >= 10 ? s.headshotPct : null),
        fmt: (v) => `${v.toFixed(1)}%`,
      },
      {
        id: "iso",
        label: "Died alone",
        hiBetter: false,
        get: (s) => (s.deaths >= 10 ? s.isoPct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        id: "spr",
        label: "Caught sprinting",
        hiBetter: false,
        get: (s) => (s.deaths >= 10 ? s.sprintPct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        id: "close",
        label: "Close duels won (<10m)",
        hiBetter: true,
        get: (s) => (s.closeTotal >= 8 ? s.closeWinPct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        id: "mid",
        label: "Mid-range duels won (10–25m)",
        hiBetter: true,
        get: (s) => (s.midTotal >= 8 ? s.midWinPct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        id: "hill",
        label: "Time on the hill",
        hiBetter: true,
        get: (s) => (s.hpMaps >= 2 ? s.hillTimePct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        id: "late",
        label: "Late to the new hill",
        hiBetter: false,
        get: (s) => (s.totalRotations >= 6 ? s.lateRotationsPct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        id: "void",
        label: "Grenades in the void",
        hiBetter: false,
        get: (s) => (s.nadeThrown >= 10 ? s.nadeVoidPct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        id: "nogun",
        label: "Deaths without a gun ready",
        hiBetter: false,
        get: (s) => (s.deaths >= 20 ? s.noGunDeathPct : null),
        fmt: (v) => `${Math.round(v)}%`,
      },
    ];

    for (const cfg of rankConfigs) {
      const myVal = cfg.get(focusSlice);
      if (myVal === null || !Number.isFinite(myVal)) continue;
      const vals = peerSlices
        .map((ps) => cfg.get(ps.slice))
        .filter((v): v is number => v !== null && Number.isFinite(v));
      if (vals.length < 3) continue;
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      const std = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
      const betterPeers = vals.filter((v) =>
        cfg.hiBetter ? v > myVal + 1e-6 : v < myVal - 1e-6,
      ).length;
      const z = std > 1e-6 ? ((myVal - mean) / std) * (cfg.hiBetter ? 1 : -1) : 0;
      teamRanks[cfg.id] = {
        id: cfg.id,
        label: cfg.label,
        value: myVal,
        formatted: cfg.fmt(myVal),
        rank: 1 + betterPeers,
        totalPeers: vals.length,
        teamMean: round2(mean),
        teamMeanFormatted: cfg.fmt(mean),
        zScore: round2(z),
        hiBetter: cfg.hiBetter,
      };
    }
  }

  const rankList = Object.values(teamRanks).filter((r) => r.id !== "kpm");
  const strengths = rankList
    .filter((r) => r.zScore >= 0.4 && r.rank <= Math.max(1, Math.ceil(r.totalPeers / 3)))
    .sort((a, b) => b.zScore - a.zScore)
    .slice(0, 3);
  const toWorkOn = rankList
    .filter((r) => r.zScore <= -0.4 && r.rank > r.totalPeers - Math.max(1, Math.ceil(r.totalPeers / 3)))
    .sort((a, b) => a.zScore - b.zScore)
    .slice(0, 3);

  // You vs Lobbies: compare focus player against the OTHER players in those exact same matches
  const lobAcc = {
    maps: 0,
    closeMe: [0, 0],
    closeLob: [0, 0],
    midMe: [0, 0],
    midLob: [0, 0],
    longMe: [0, 0],
    longLob: [0, 0],
    hitsMe: [0, 0],
    hitsLob: [0, 0],
    hsMe: [0, 0],
    hsLob: [0, 0],
    isoMe: [0, 0],
    isoLob: [0, 0],
    sprMe: [0, 0],
    sprLob: [0, 0],
    spawnMe: [0, 0],
    spawnLob: [0, 0],
  };

  for (const entry of filtered) {
    const bundle = getBundle(entry);
    const meGf = bundle.gunfights.players.find((p) => p.playerId === focusPlayerId);
    if (!meGf) continue;
    lobAcc.maps += 1;
    for (const gp of bundle.gunfights.players) {
      const isMe = gp.playerId === focusPlayerId;
      const pushPair = (meArr: number[], lobArr: number[], num: number, den: number) => {
        if (den <= 0) return;
        const t = isMe ? meArr : lobArr;
        t[0] += num;
        t[1] += den;
      };
      pushPair(lobAcc.closeMe, lobAcc.closeLob, gp.duelRecordByDistance["<10m"].wins, gp.duelRecordByDistance["<10m"].wins + gp.duelRecordByDistance["<10m"].losses);
      pushPair(lobAcc.midMe, lobAcc.midLob, gp.duelRecordByDistance["10-25m"].wins, gp.duelRecordByDistance["10-25m"].wins + gp.duelRecordByDistance["10-25m"].losses);
      pushPair(lobAcc.longMe, lobAcc.longLob, gp.duelRecordByDistance[">25m"].wins, gp.duelRecordByDistance[">25m"].wins + gp.duelRecordByDistance[">25m"].losses);
      pushPair(lobAcc.hitsMe, lobAcc.hitsLob, gp.shotsHit, 1);
      pushPair(lobAcc.hsMe, lobAcc.hsLob, gp.headshots, gp.shotsHit);
      pushPair(lobAcc.isoMe, lobAcc.isoLob, gp.untradedIsolatedDeaths, gp.deaths);
      pushPair(lobAcc.sprMe, lobAcc.sprLob, gp.sprintingDeathsCount, gp.deaths);
      pushPair(lobAcc.spawnMe, lobAcc.spawnLob, gp.spawnKills, 1);
    }
  }

  const buildLobbyRow = (
    key: LobbyCompareRow["key"],
    label: string,
    group: LobbyCompareRow["group"],
    sub: string,
    unit: "%" | "/map",
    hiBetter: boolean,
    mePair: number[],
    lobPair: number[],
    metricKey?: ObjectiveMetricKey,
  ): LobbyCompareRow | null => {
    if (mePair[1] <= 0 || lobPair[1] <= 0) return null;
    const mult = unit === "%" ? 100 : 1;
    const mine = round2((mePair[0] / mePair[1]) * mult);
    const lobby = round2((lobPair[0] / lobPair[1]) * mult);
    const rawDiff = round2(mine - lobby);
    const relativeGap = round2((hiBetter ? mine - lobby : lobby - mine) / (Math.abs(lobby) || 1));
    return {
      key,
      label,
      group,
      sub,
      unit,
      hiBetter,
      mine,
      lobby,
      sampleN: Math.round(mePair[1]),
      rawDiff,
      relativeGap,
      gap: relativeGap,
      metricKey,
    };
  };

  const lobbyRows = [
    buildLobbyRow("close", "Close duels (<10m)", "duels", "under 10 m", "%", true, lobAcc.closeMe, lobAcc.closeLob, "duel_close_pct"),
    buildLobbyRow("mid", "Mid-range duels (10–25m)", "duels", "10 to 25 m", "%", true, lobAcc.midMe, lobAcc.midLob, "duel_mid_pct"),
    buildLobbyRow("long", "Long duels (>25m)", "duels", "over 25 m", "%", true, lobAcc.longMe, lobAcc.longLob),
    buildLobbyRow("hits", "Shots hit / map", "aim", "0x06 hits landed", "/map", true, lobAcc.hitsMe, lobAcc.hitsLob),
    buildLobbyRow("hs", "Headshot %", "aim", "0x06 hitbox zone 1", "%", true, lobAcc.hsMe, lobAcc.hsLob),
    buildLobbyRow("iso", "Died alone", "deaths", "no teammate <15 m", "%", false, lobAcc.isoMe, lobAcc.isoLob, "untraded_isolated_pct"),
    buildLobbyRow("sprint", "Caught sprinting", "deaths", "deaths while running", "%", false, lobAcc.sprMe, lobAcc.sprLob, "caught_sprinting_pct"),
    buildLobbyRow("spawn", "Spawn-killed / map", "deaths", "within 5 s of respawn", "/map", false, lobAcc.spawnMe, lobAcc.spawnLob),
  ].filter((x): x is LobbyCompareRow => x !== null);

  const biggestGap =
    [...lobbyRows]
      .filter((r) => r.gap < -0.1 && r.sampleN >= 8)
      .sort((a, b) => a.gap - b.gap)[0] ?? null;
  const ahead =
    [...lobbyRows]
      .filter((r) => r.gap > 0.1 && r.sampleN >= 8)
      .sort((a, b) => b.gap - a.gap)[0] ?? null;

  // Per-map series, By Mode, By Map, Weapon breakdown, Utility breakdown, Spots
  const mapSeries: PlayerProfileAnalysis["mapSeries"] = [];
  const byModeMap = new Map<GameMode, PlayerProfileAnalysis["byMode"][number]>();
  const byMapMap = new Map<number, PlayerProfileAnalysis["byMap"][number]>();
  const weaponMap = new Map<number, WeaponBreakdownRow>();
  const utilItemMap = new Map<number, UtilityItemAggregate>();
  const noGunMap = new Map<string, number>();
  let lethalThrown = 0,
    lethalDirect = 0,
    lethalPressure = 0,
    lethalVoid = 0,
    lethalKills = 0;
  let tactThrown = 0,
    tactDirect = 0,
    tactPressure = 0,
    tactVoid = 0,
    tactStops = 0;
  let trophyStopsTotal = 0;

  const spotKills: PlayerSpotEvent[] = [];
  const spotDeaths: PlayerSpotEvent[] = [];

  for (const entry of filtered) {
    const r = entry.replay;
    const p = r.players.find((pl) => !pl.isSpectator && pl.id === focusPlayerId);
    if (!p) continue;
    const bundle = getBundle(entry);
    const pm = bundle.gunfights.players.find((gp) => gp.playerId === focusPlayerId);
    if (!pm) continue;

    const myScore = r.meta.finalScore[p.team];
    const oppScore = r.meta.finalScore[p.team === 0 ? 1 : 0];
    const won = myScore > oppScore;
    const pr = bundle.rating.players.find((rp) => rp.playerId === focusPlayerId);
    const pz = bundle.hardpoint?.playerZonePresence?.find((z) => z.playerId === focusPlayerId);

    mapSeries.push({
      replayId: entry.replayId,
      recordedAt: entry.recordedAt,
      dateLabel: formatShortDate(entry.recordedAt),
      mapId: r.meta.mapId,
      mapName: r.meta.mapName,
      mode: r.meta.mode,
      opponent: entry.opponent || "Unknown",
      scoreLabel: `${myScore}–${oppScore}`,
      won,
      kills: pm.kills,
      deaths: pm.deaths,
      kd: pm.kd,
      rating: pr?.rating ?? 1.0,
      trades: pm.trades,
      hillTimeSec: pz ? Math.round(pz.onHillMs / 1000) : 0,
    });

    let fkThis = 0,
      fdThis = 0;
    if (r.meta.mode === "snd" && bundle.snd) {
      for (const sr of bundle.snd.rounds) {
        if (sr.firstBlood?.killerId === focusPlayerId) fkThis += 1;
        if (sr.firstBlood?.victimId === focusPlayerId) fdThis += 1;
      }
    }

    const modeEntry = byModeMap.get(r.meta.mode) ?? {
      mode: r.meta.mode,
      modeLabel: formatModeShort(r.meta.mode),
      matches: 0,
      wins: 0,
      winRatePct: 0,
      kills: 0,
      deaths: 0,
      kd: 0,
      killsPerMap: 0,
      trades: 0,
      firstKills: 0,
      firstDeaths: 0,
    };
    modeEntry.matches += 1;
    if (won) modeEntry.wins += 1;
    modeEntry.kills += pm.kills;
    modeEntry.deaths += pm.deaths;
    modeEntry.trades += pm.trades;
    modeEntry.firstKills += fkThis;
    modeEntry.firstDeaths += fdThis;
    byModeMap.set(r.meta.mode, modeEntry);

    const mapEntry = byMapMap.get(r.meta.mapId) ?? {
      mapId: r.meta.mapId,
      mapName: r.meta.mapName,
      mode: r.meta.mode,
      matches: 0,
      wins: 0,
      winRatePct: 0,
      kills: 0,
      deaths: 0,
      kd: 0,
      killsPerMap: 0,
      trades: 0,
      firstKills: 0,
      firstDeaths: 0,
    };
    mapEntry.matches += 1;
    if (won) mapEntry.wins += 1;
    mapEntry.kills += pm.kills;
    mapEntry.deaths += pm.deaths;
    mapEntry.trades += pm.trades;
    mapEntry.firstKills += fkThis;
    mapEntry.firstDeaths += fdThis;
    byMapMap.set(r.meta.mapId, mapEntry);

    for (const pw of pm.perWeaponStats) {
      const wr = weaponMap.get(pw.weaponId) ?? {
        weaponId: pw.weaponId,
        name: pw.name,
        category: pw.category,
        kills: 0,
        deathsFromWeapon: 0,
        shotsHit: 0,
        headshots: 0,
        headshotPct: 0,
        weaponDamage: 0,
      };
      wr.kills += pw.kills;
      wr.deathsFromWeapon += pw.deathsFromWeapon;
      wr.shotsHit += pw.shotsHit;
      wr.headshots += pw.headshots;
      wr.weaponDamage = round2(wr.weaponDamage + pw.weaponDamage);
      weaponMap.set(pw.weaponId, wr);
    }

    const pu = bundle.utility.players.find((u) => u.playerId === focusPlayerId);
    if (pu) trophyStopsTotal += pu.trophyIntercepts;

    for (const ue of bundle.utility.events) {
      if (ue.ownerId !== focusPlayerId) continue;
      if (ue.kind === "lethal" || ue.kind === "smoke" || ue.kind === "tactical" || ue.kind === "trophy") {
        const role: UtilityItemAggregate["role"] =
          ue.kind === "lethal"
            ? "lethal"
            : ue.kind === "trophy"
              ? "trophy"
              : "tactical";
        const it = utilItemMap.get(ue.itemId) ?? {
          itemId: ue.itemId,
          itemName: ue.itemName,
          role,
          thrown: 0,
          direct: 0,
          pressure: 0,
          voided: 0,
          intercepted: 0,
          directPct: 0,
          pressurePct: 0,
          voidPct: 0,
          kills: 0,
          stops: 0,
        };
        it.thrown += 1;
        if (ue.impact === "Direct") it.direct += 1;
        else if (ue.impact === "Pressure") it.pressure += 1;
        else if (ue.impact === "Intercepted") it.intercepted += 1;
        else it.voided += 1;
        it.kills += ue.killsWithinWindow;
        utilItemMap.set(ue.itemId, it);

        if (ue.kind === "lethal") {
          lethalThrown += 1;
          if (ue.impact === "Direct") lethalDirect += 1;
          else if (ue.impact === "Pressure") lethalPressure += 1;
          else if (ue.impact === "Wasted") lethalVoid += 1;
          lethalKills += ue.killsWithinWindow;
        } else {
          tactThrown += 1;
          if (ue.impact === "Direct") tactDirect += 1;
          else if (ue.impact === "Pressure") tactPressure += 1;
          else if (ue.impact === "Wasted") tactVoid += 1;
        }
      } else if (ue.interceptedByIgn === focusIgn) {
        tactStops += 1;
      }
    }

    // Track held items for No-Gun Deaths + collect kill/death spots if single-map filter active
    const singleMapRequested = options?.mapId !== undefined;
    const indexed = singleMapRequested ? indexTicks(r) : null;
    const playerLookup = new Map(r.players.map((pl) => [pl.id, pl]));
    for (const ev of r.events) {
      if (ev.type !== "kill") continue;
      if (ev.targetId === focusPlayerId) {
        const held = typeof ev.data?.victimHeldWeaponId === "number" ? ev.data.victimHeldWeaponId : undefined;
        const util = typeof ev.data?.victimActiveUtilityId === "number" ? ev.data.victimActiveUtilityId : undefined;
        const checkId = util ?? held;
        if (checkId && checkId > 0) {
          const wInfo = lookupWeapon(checkId);
          if (
            wInfo.category === "Melee" ||
            wInfo.category === "Lethal" ||
            wInfo.category === "Tactical" ||
            wInfo.category === "Smoke" ||
            wInfo.category === "Trophy" ||
            wInfo.category === "Operator" ||
            wInfo.category === "Scorestreak"
          ) {
            noGunMap.set(wInfo.name, (noGunMap.get(wInfo.name) ?? 0) + 1);
          }
        }
      }

      if (singleMapRequested && indexed) {
        if (ev.actorId === focusPlayerId && ev.targetId !== focusPlayerId) {
          const kp = findEntityNearTime(indexed, focusPlayerId, ev.tMs);
          const x = kp?.x ?? ev.x;
          const z = kp?.z ?? ev.z;
          if (x !== undefined && z !== undefined) {
            const victim = ev.targetId ? playerLookup.get(ev.targetId) : undefined;
            const vp = ev.targetId ? findEntityNearTime(indexed, ev.targetId, ev.tMs) : undefined;
            spotKills.push({
              x: round2(x),
              z: round2(z),
              otherX: vp ? round2(vp.x) : undefined,
              otherZ: vp ? round2(vp.z) : undefined,
              otherIgn: victim?.ign ?? "Enemy",
              weaponName: ev.weaponId ? lookupWeapon(ev.weaponId).name : "Weapon",
              tMs: ev.tMs,
            });
          }
        } else if (ev.targetId === focusPlayerId) {
          const vp = findEntityNearTime(indexed, focusPlayerId, ev.tMs);
          const x = vp?.x ?? ev.x;
          const z = vp?.z ?? ev.z;
          if (x !== undefined && z !== undefined) {
            const killer = ev.actorId ? playerLookup.get(ev.actorId) : undefined;
            const kp = ev.actorId ? findEntityNearTime(indexed, ev.actorId, ev.tMs) : undefined;
            spotDeaths.push({
              x: round2(x),
              z: round2(z),
              otherX: kp ? round2(kp.x) : undefined,
              otherZ: kp ? round2(kp.z) : undefined,
              otherIgn: killer?.ign ?? "Enemy",
              weaponName: ev.weaponId ? lookupWeapon(ev.weaponId).name : "Weapon",
              tMs: ev.tMs,
            });
          }
        }
      }
    }
  }

  // Attribute Trophy Stops back to player's Trophy row
  if (trophyStopsTotal > 0) {
    tactStops = trophyStopsTotal;
    for (const item of utilItemMap.values()) {
      if (item.role === "trophy") {
        item.stops += trophyStopsTotal;
        break;
      }
    }
  }

  const finalizeRow = <T extends { matches: number; wins: number; kills: number; deaths: number; kd: number; killsPerMap: number; winRatePct: number }>(row: T): T => ({
    ...row,
    kd: row.deaths > 0 ? round2(row.kills / row.deaths) : row.kills,
    killsPerMap: row.matches > 0 ? round2(row.kills / row.matches) : 0,
    winRatePct: row.matches > 0 ? round2((row.wins / row.matches) * 100) : 0,
  });

  const byMode = Array.from(byModeMap.values()).map(finalizeRow);
  const byMap = Array.from(byMapMap.values())
    .map(finalizeRow)
    .sort((a, b) => b.matches - a.matches || a.mapName.localeCompare(b.mapName));

  const perWeaponTable = Array.from(weaponMap.values())
    .map((w) => ({
      ...w,
      headshotPct: w.shotsHit > 0 ? round2((w.headshots / w.shotsHit) * 100) : 0,
    }))
    .filter((w) => w.kills > 0 || w.shotsHit > 0)
    .sort((a, b) => b.kills - a.kills || b.weaponDamage - a.weaponDamage);

  const catTotals = new Map<string, number>();
  for (const w of perWeaponTable) {
    if (["Lethal", "Smoke", "Tactical", "Trophy", "Operator", "Scorestreak"].includes(w.category)) {
      continue;
    }
    if (w.kills > 0) catTotals.set(w.category, (catTotals.get(w.category) ?? 0) + w.kills);
  }
  const totalWeaponKills = Array.from(catTotals.values()).reduce((s, v) => s + v, 0);
  const categoryBars = Array.from(catTotals.entries())
    .map(([category, k]) => ({
      category,
      kills: k,
      sharePct: totalWeaponKills > 0 ? round2((k / totalWeaponKills) * 100) : 0,
    }))
    .sort((a, b) => b.kills - a.kills);

  const utilityItemTable = Array.from(utilItemMap.values())
    .map((it) => ({
      ...it,
      directPct: it.thrown > 0 ? Math.round((it.direct / it.thrown) * 100) : 0,
      pressurePct: it.thrown > 0 ? Math.round((it.pressure / it.thrown) * 100) : 0,
      voidPct: it.thrown > 0 ? Math.round((it.voided / it.thrown) * 100) : 0,
    }))
    .sort((a, b) => b.thrown - a.thrown);

  // Progression on One Stat (15 metrics + objective target line + before/after comparison)
  const chosenProgMetric: ObjectiveMetricKey = options?.progressionMetric ?? "kd";
  const progDef = OBJECTIVE_METRIC_DEFS[chosenProgMetric] ?? OBJECTIVE_METRIC_DEFS.kd;
  const activeMatchingObj = (options?.objectives ?? [])
    .filter((o) => o.metricKey === chosenProgMetric)
    .sort((a, b) => Number(b.active) - Number(a.active) || b.createdAt - a.createdAt)[0] ?? null;

  const progPointsRaw: Array<{
    recordedAt: number;
    dateLabel: string;
    replayId: string;
    mapName: string;
    value: number;
  }> = [];
  for (const entry of filtered) {
    const val = evaluateMetricForPlayerOrTeam(
      entry.replay,
      chosenProgMetric,
      { playerId: focusPlayerId, includeBots: options?.includeBots },
      getBundle(entry),
    );
    if (val !== null && Number.isFinite(val)) {
      progPointsRaw.push({
        recordedAt: entry.recordedAt,
        dateLabel: formatShortDate(entry.recordedAt),
        replayId: entry.replayId,
        mapName: entry.replay.meta.mapName,
        value: val,
      });
    }
  }

  let progKind: "objective" | "half" | "none" = "none";
  let beforeAvg: number | null = null;
  let beforeCount = 0;
  let afterAvg: number | null = null;
  let afterCount = 0;
  const objStartMs = activeMatchingObj?.createdAt ?? null;
  const progPoints = progPointsRaw.map((p) => ({
    dateLabel: p.dateLabel,
    replayId: p.replayId,
    mapName: p.mapName,
    value: p.value,
    isAfterObjective: objStartMs !== null ? p.recordedAt >= objStartMs : false,
  }));

  if (activeMatchingObj && progPoints.length >= 2) {
    const beforePts = progPointsRaw.filter((p) => p.recordedAt < activeMatchingObj.createdAt);
    const afterPts = progPointsRaw.filter((p) => p.recordedAt >= activeMatchingObj.createdAt);
    if (beforePts.length >= 1 && afterPts.length >= 1) {
      progKind = "objective";
      beforeCount = beforePts.length;
      afterCount = afterPts.length;
      beforeAvg = round2(beforePts.reduce((s, x) => s + x.value, 0) / beforeCount);
      afterAvg = round2(afterPts.reduce((s, x) => s + x.value, 0) / afterCount);
    }
  }
  if (progKind === "none" && progPoints.length >= 6) {
    progKind = "half";
    const half = Math.floor(progPointsRaw.length / 2);
    const beforePts = progPointsRaw.slice(0, half);
    const afterPts = progPointsRaw.slice(-half);
    beforeCount = beforePts.length;
    afterCount = afterPts.length;
    beforeAvg = round2(beforePts.reduce((s, x) => s + x.value, 0) / beforeCount);
    afterAvg = round2(afterPts.reduce((s, x) => s + x.value, 0) / afterCount);
  }
  const minHalf = Math.min(beforeCount, afterCount);
  const confidence: "solid" | "to_confirm" | "first_lead" =
    minHalf >= 8 ? "solid" : minHalf >= 4 ? "to_confirm" : "first_lead";

  // Form over time (Performance by date + Mental Check-in pairing)
  const mentalByDate = new Map((options?.mentalLogs ?? []).map((m) => [m.loggedDate, m]));
  const sessionByDate = new Map<
    string,
    { kills: number; deaths: number; maps: number; rot: number; late: number; zoneSecSum: number; zoneN: number }
  >();
  for (const entry of filtered) {
    const r = entry.replay;
    const p = r.players.find((pl) => !pl.isSpectator && pl.id === focusPlayerId);
    if (!p) continue;
    const bundle = getBundle(entry);
    const pm = bundle.gunfights.players.find((gp) => gp.playerId === focusPlayerId);
    if (!pm) continue;
    const d = new Date(entry.recordedAt || Date.now());
    const isoDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const day = sessionByDate.get(isoDate) ?? {
      kills: 0,
      deaths: 0,
      maps: 0,
      rot: 0,
      late: 0,
      zoneSecSum: 0,
      zoneN: 0,
    };
    day.kills += pm.kills;
    day.deaths += pm.deaths;
    day.maps += 1;
    if (r.meta.mode === "hardpoint" && bundle.hardpoint) {
      const pz = bundle.hardpoint.playerZonePresence?.find((z) => z.playerId === focusPlayerId);
      if (pz) {
        day.zoneSecSum += Math.round(pz.onHillMs / 1000);
        day.zoneN += 1;
      }
      const rots = bundle.hardpoint.rotations.slice(1);
      day.rot += rots.length;
      for (const rot of rots) {
        if (rot.lateRotationReasons[focusPlayerId]) day.late += 1;
      }
    }
    sessionByDate.set(isoDate, day);
  }

  const formSessions = Array.from(sessionByDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, d]) => {
      const prevDate = new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
      const mLog = mentalByDate.get(date) ?? mentalByDate.get(prevDate) ?? null;
      const readiness = mLog
        ? round2((mLog.energy + mLog.sleep + mLog.mood + (11 - mLog.stress)) / 4)
        : null;
      return {
        date,
        dateLabel: `${date.slice(8, 10)}/${date.slice(5, 7)}`,
        maps: d.maps,
        kd: d.deaths > 0 ? round2(d.kills / d.deaths) : d.kills,
        latePct: d.rot > 0 ? Math.round((d.late / d.rot) * 100) : null,
        zoneSecPerHpMap: d.zoneN > 0 ? Math.round(d.zoneSecSum / d.zoneN) : null,
        readiness,
        mood: mLog?.mood ?? null,
        energy: mLog?.energy ?? null,
        sleep: mLog?.sleep ?? null,
        stress: mLog?.stress ?? null,
        _kills: d.kills,
        _deaths: d.deaths,
        _rot: d.rot,
        _late: d.late,
      };
    });

  const buildSplit = (
    label: string,
    goodPred: (s: (typeof formSessions)[number]) => boolean,
    badPred: (s: (typeof formSessions)[number]) => boolean,
  ) => {
    const withMental = formSessions.filter((s) => s.readiness !== null);
    const g = withMental.filter(goodPred);
    const b = withMental.filter(badPred);
    if (g.length < 2 || b.length < 2) return null;
    const calcKd = (arr: typeof g) => {
      const tk = arr.reduce((s, x) => s + x._kills, 0);
      const td = arr.reduce((s, x) => s + x._deaths, 0);
      return td > 0 ? round2(tk / td) : tk;
    };
    const calcLate = (arr: typeof g) => {
      const tr = arr.reduce((s, x) => s + x._rot, 0);
      const tl = arr.reduce((s, x) => s + x._late, 0);
      return tr > 0 ? Math.round((tl / tr) * 100) : null;
    };
    return {
      label,
      goodKd: calcKd(g),
      badKd: calcKd(b),
      goodLatePct: calcLate(g),
      badLatePct: calcLate(b),
      goodN: g.length,
      badN: b.length,
    };
  };

  const mentalSplits = [
    buildSplit("Sleep >=7 vs <=5", (s) => (s.sleep ?? 0) >= 7, (s) => (s.sleep ?? 99) <= 5),
    buildSplit("Low stress (<=4) vs high (>=7)", (s) => (s.stress ?? 99) <= 4, (s) => (s.stress ?? 0) >= 7),
    buildSplit("Good mood (>=7) vs low (<=5)", (s) => (s.mood ?? 0) >= 7, (s) => (s.mood ?? 99) <= 5),
    buildSplit("High energy (>=7) vs low (<=5)", (s) => (s.energy ?? 0) >= 7, (s) => (s.energy ?? 99) <= 5),
  ].filter((x): x is NonNullable<typeof x> => x !== null);

  const singleMapId = options?.mapId;
  const firstMatchForMap = singleMapId
    ? filtered.find((f) => f.replay.meta.mapId === singleMapId)
    : undefined;

  return {
    focusPlayerId,
    focusIgn,
    availablePlayers,
    totals: {
      maps: focusSlice.maps,
      wins: focusSlice.wins,
      losses: focusSlice.losses,
      draws: focusSlice.draws,
      winRatePct: focusSlice.winRatePct,
      kills: focusSlice.kills,
      deaths: focusSlice.deaths,
      kd: focusSlice.kd,
      assists: focusSlice.assists,
      rating: focusSlice.rating,
      ratingFactors: focusSlice.ratingFactors,
      killsPerMap: focusSlice.killsPerMap,
      teamKillSharePct: focusSlice.teamKillSharePct,
      trades: focusSlice.trades,
      tradesPerMap: focusSlice.tradesPerMap,
      shotsHit: focusSlice.shotsHit,
      shotsHitPerMap: focusSlice.shotsHitPerMap,
      headshots: focusSlice.headshots,
      headshotPct: focusSlice.headshotPct,
      damage: focusSlice.damage,
      weaponDamage: focusSlice.weaponDamage,
      dmgPerMap: focusSlice.dmgPerMap,
      dmgPerHpMap: focusSlice.dmgPerHpMap,
      dmgPerKill: focusSlice.dmgPerKill,
      shareOfTeamDamagePct: focusSlice.shareOfTeamDamagePct,
      avgAliveSecPerLife: focusSlice.avgAliveSecPerLife,
    },
    teamRanks,
    standouts: {
      ready: focusSlice.maps >= 3 && peerSlices.length >= 3,
      minMaps: 3,
      strengths,
      toWorkOn,
      note:
        focusSlice.maps < 3
          ? "Strengths and points to work on appear after 3 maps."
          : peerSlices.length < 3
            ? "Appear once at least 3 players in your pool have >=3 matching maps."
            : "Compared against teammates/peers with >=3 matching maps.",
    },
    youVsLobbies: {
      mapsCompared: lobAcc.maps,
      biggestGap,
      ahead,
      rows: lobbyRows,
    },
    hardpointFunnel:
      focusSlice.hpMaps > 0
        ? {
            maps: focusSlice.hpMaps,
            hillTimePct: focusSlice.hillTimePct,
            hillTimeSecPerMap: focusSlice.hillTimeSecPerMap,
            teamHillSharePct: focusSlice.teamHillSharePct,
            totalRotations: focusSlice.totalRotations,
            lateCount: focusSlice.lateCount,
            lateRotationsPct: focusSlice.lateRotationsPct,
            diedRotatingPct: focusSlice.diedRotatingPct,
            objKillsPerMap: focusSlice.objKillsPerMap,
            spawnKilledPerMap: focusSlice.spawnKilledPerMap,
            onPct: focusSlice.onPct,
            edgePct: focusSlice.edgePct,
            awayPct: focusSlice.awayPct,
            contestedSecPerMap: focusSlice.contestedSecPerMap,
          }
        : null,
    roundModesFunnel:
      focusSlice.rounds > 0
        ? {
            sndMaps: focusSlice.sndMaps,
            ctrlMaps: focusSlice.ctrlMaps,
            rounds: focusSlice.rounds,
            firstKills: focusSlice.firstKills,
            firstDeaths: focusSlice.firstDeaths,
            firstDuelWinPct: focusSlice.firstDuelWinPct,
            roundsSurvived: focusSlice.roundsSurvived,
            survivalPct: focusSlice.survivalPct,
            sndAdr: focusSlice.sndAdr,
            plants: focusSlice.plants,
            defuses: focusSlice.defuses,
            clutchesWon: focusSlice.clutchesWon,
            clutchesTotal: focusSlice.clutchesTotal,
            controlZoneCaps: focusSlice.controlZoneCaps,
            controlLivesUsedPerMap: focusSlice.controlLivesUsedPerMap,
          }
        : null,
    mapSeries,
    byMode,
    byMap,
    weaponsAndEquipment: {
      categoryBars,
      perWeaponTable,
      lethalSummary: {
        throwsPerMap: focusSlice.maps > 0 ? round2(lethalThrown / focusSlice.maps) : 0,
        directPct: lethalThrown > 0 ? Math.round((lethalDirect / lethalThrown) * 100) : 0,
        pressurePct: lethalThrown > 0 ? Math.round((lethalPressure / lethalThrown) * 100) : 0,
        voidPct: lethalThrown > 0 ? Math.round((lethalVoid / lethalThrown) * 100) : 0,
        kills: lethalKills,
      },
      tacticalSummary: {
        throwsPerMap: focusSlice.maps > 0 ? round2(tactThrown / focusSlice.maps) : 0,
        directPct: tactThrown > 0 ? Math.round((tactDirect / tactThrown) * 100) : 0,
        pressurePct: tactThrown > 0 ? Math.round((tactPressure / tactThrown) * 100) : 0,
        voidPct: tactThrown > 0 ? Math.round((tactVoid / tactThrown) * 100) : 0,
        stops: tactStops,
      },
      utilityItemTable,
      trophyStopsTotal,
    },
    skillsAndStreaks: {
      skillUsesPerMap: focusSlice.skillUsesPerMap,
      skillActivations: focusSlice.skillActivations,
      killsPerSkillUse: focusSlice.killsPerSkillUse,
      skillKills: focusSlice.skillKills,
      usefulSkillPct: focusSlice.usefulSkillPct,
      streaksPerMap: focusSlice.streaksPerMap,
      streakActivations: focusSlice.streakActivations,
      streakKills: focusSlice.streakKills,
      noGunDeathPct: focusSlice.noGunDeathPct,
      noGunCount: focusSlice.noGunCount,
      noGunBreakdown: Array.from(noGunMap.entries())
        .map(([itemName, count]) => ({ itemName, count }))
        .sort((a, b) => b.count - a.count),
    },
    fights: {
      shareOfTeamDamagePct: focusSlice.shareOfTeamDamagePct,
      dmgPerHpMap: focusSlice.dmgPerHpMap,
      dmgPerKill: focusSlice.dmgPerKill,
      caughtSprintingPct: focusSlice.sprintPct,
      lobbySprintPct:
        lobAcc.sprLob[1] > 0 ? Math.round((lobAcc.sprLob[0] / lobAcc.sprLob[1]) * 100) : null,
      diedAlonePct: focusSlice.isoPct,
      lobbyIsoPct:
        lobAcc.isoLob[1] > 0 ? Math.round((lobAcc.isoLob[0] / lobAcc.isoLob[1]) * 100) : null,
      duels: focusSlice.duelRec,
    },
    progression: {
      metricKey: chosenProgMetric,
      label: progDef.label,
      unit: progDef.unit,
      comparator: progDef.comparator,
      kind: progKind,
      objectiveTitle: activeMatchingObj?.title ?? null,
      targetValue: activeMatchingObj?.targetValue ?? null,
      beforeAvg,
      beforeCount,
      afterAvg,
      afterCount,
      confidence,
      points: progPoints,
    },
    formOverTime: {
      ready: formSessions.length >= 2,
      sessions: formSessions.map(({ _kills, _deaths, _rot, _late, ...rest }) => rest),
      mentalSplits,
    },
    spotMap:
      singleMapId !== undefined && firstMatchForMap
        ? {
            mapId: singleMapId,
            mapName: firstMatchForMap.replay.meta.mapName,
            kills: spotKills,
            deaths: spotDeaths,
          }
        : null,
    mechanics: {
      slidesPerMap: focusSlice.slidesPerMap,
      jumpsPerMap: focusSlice.jumpsPerMap,
      crouchesPerMap: focusSlice.crouchesPerMap,
      pronesPerMap: focusSlice.pronesPerMap,
      mantlesPerMap: focusSlice.mantlesPerMap,
      distancePerMapM: focusSlice.distancePerMapM,
      avgBulletsToKill: focusSlice.avgBulletsToKill,
      avgTtkMs: focusSlice.avgTtkMs,
    },
  };
}
