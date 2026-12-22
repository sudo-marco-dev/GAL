import {
  lookupWeapon,
  type MatchReplayV1,
  type PlayerInfo,
  type ReplayEvent,
  type TeamId,
} from "@codm/replay-parser";
import { analyzeGunfights, type PlayerGunfightMetrics } from "./gunfights.js";
import {
  dist2D,
  findEntityNearTime,
  getActivePlayers,
  indexTicks,
  round2,
  shouldIncludeBots,
} from "./utils.js";

export type CoachingArchetype =
  | "Entry / Aggressor"
  | "Flex / Trader"
  | "Anchor / AR"
  | "Sniper / Pick"
  | "Isolated Roamer";

export type CoachingLeakCategory =
  | "pre_aim"
  | "aim_accuracy"
  | "movement_readiness"
  | "range_close"
  | "range_long"
  | "trading_spacing"
  | "network";

export type CoachingSeverity = "critical" | "high" | "moderate";

export interface CoachingLeak {
  id: string;
  category: CoachingLeakCategory;
  severity: CoachingSeverity;
  title: string;
  metricLabel: string;
  targetBenchmark: string;
  detail: string;
  clipTimesMs: number[];
}

export interface TrainingDrill {
  id: string;
  title: string;
  focusArea: string;
  prescription: string;
  reason: string;
}

export interface PlayerCoachingProfile {
  playerId: string;
  ign: string;
  team: TeamId;
  isBot: boolean;
  isPov: boolean;
  primaryWeaponName: string;
  primaryCategory: string;
  archetype: CoachingArchetype;

  // 1. Corner Pre-Aim & Blind-Side Deaths
  avgDeathPreAimErrorDeg: number | null;
  avgKillPreAimErrorDeg: number | null;
  blindSideDeaths: number; // >90 deg away from killer
  offAngleCornerDeaths: number; // 45-90 deg away (missed corner clear)
  preAimCleanKills: number; // <15 deg correction before first hit
  preAimCleanKillPct: number | null;

  // 2. First-Shot Advantage & Real Shot Accuracy
  bulletsFired: number | null;
  shotsHit: number;
  accuracyPct: number | null;
  bulletsPerKill: number | null;
  firstShotWins: number;
  firstShotLosses: number;
  shotSecondLosses: number;
  firstShotWinPct: number | null;
  whiffBursts: number; // shotSeq discontinuities / empty bursts

  // 3. Movement & Gun Readiness
  slides: number;
  slidesPerKill: number;
  slideDeaths: number;
  overSlideDeaths: number; // died mid/post slide without hitting enemy first
  lowMagDeaths: number; // died with <= 3 bullets in mag
  unreadyDeaths: number; // noGun + caughtSprinting + overSlide + lowMag (deduped per death)
  unreadyDeathsPct: number;

  // 4. Engagement Range & Role Alignment
  closeDuelWinPct: number | null; // <10m
  midDuelWinPct: number | null; // 10-25m
  longDuelWinPct: number | null; // >25m
  closeDuelsTotal: number;
  midDuelsTotal: number;
  longDuelsTotal: number;
  roleRangeMismatchCount: number;
  roleRangeMismatchPct: number;

  // 5. Teammate Spacing & Trade Accountability
  trades: number;
  tradedDeaths: number;
  untradedIsolatedDeaths: number;
  missedTrades: number; // alive <=15m from dying teammate and failed to refrag in 3s
  missedTradesFacingAway: number;
  avgCombatSpacingM: number | null;

  // 6. Live Ping Attribution (0xf3)
  medianPingMs: number | null;
  maxPingMs: number | null;
  pingSpikeDeaths: number;

  // 7. Ranked Leaks & Training Plan
  leaks: CoachingLeak[];
  drills: TrainingDrill[];
}

export interface TeamCoachingSummary {
  team: TeamId;
  avgDeathPreAimErrorDeg: number | null;
  avgKillPreAimErrorDeg: number | null;
  blindSideDeaths: number;
  offAngleCornerDeaths: number;
  overSlideDeaths: number;
  unreadyDeathsPct: number;
  missedTrades: number;
  avgCombatSpacingM: number | null;
  topTeamLeaks: CoachingLeak[];
}

export interface CoachingAnalysis {
  includeBots: boolean;
  players: PlayerCoachingProfile[];
  teams: [TeamCoachingSummary, TeamCoachingSummary];
}

export interface AnalyzeCoachingOptions {
  includeBots?: boolean;
  tradeWindowMs?: number;
  tradeAssistRadiusM?: number;
}

const DEFAULT_TRADE_WINDOW_MS = 3000;
const DEFAULT_TRADE_ASSIST_RADIUS_M = 15.0;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function bearingDeg(fromX: number, fromZ: number, toX: number, toZ: number): number {
  return ((Math.atan2(toX - fromX, toZ - fromZ) * 180) / Math.PI + 360) % 360;
}

function smallestAngleDeg(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

/**
 * Binary-search the closest yaw sample in [targetMs - maxLookbackMs, targetMs]
 * from high-rate `viewTracks` first, falling back to `ticks`.
 */
function lookupYawBefore(
  viewTrack: Array<[number, number]> | undefined,
  indexedTicks: ReturnType<typeof indexTicks>,
  playerId: string,
  targetMs: number,
  maxLookbackMs = 700,
): number | null {
  if (viewTrack && viewTrack.length > 0) {
    let lo = 0;
    let hi = viewTrack.length - 1;
    let bestIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (viewTrack[mid][0] <= targetMs) {
        bestIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (bestIdx >= 0 && targetMs - viewTrack[bestIdx][0] <= maxLookbackMs) {
      return viewTrack[bestIdx][1];
    }
  }
  const ent = findEntityNearTime(indexedTicks, playerId, targetMs, maxLookbackMs);
  return ent ? ent.yawDeg : null;
}

function lookupPingNear(
  pingTrack: Array<[number, number]> | undefined,
  targetMs: number,
  maxWindowMs = 2500,
): number | null {
  if (!pingTrack || pingTrack.length === 0) return null;
  let bestDist = Infinity;
  let bestPing: number | null = null;
  let lo = 0;
  let hi = pingTrack.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = pingTrack[mid][0];
    const d = Math.abs(t - targetMs);
    if (d < bestDist) {
      bestDist = d;
      bestPing = pingTrack[mid][1];
    }
    if (t < targetMs) lo = mid + 1;
    else hi = mid - 1;
  }
  return bestDist <= maxWindowMs ? bestPing : null;
}

function duelWinPct(wins: number, losses: number): number | null {
  const total = wins + losses;
  return total > 0 ? round2((wins / total) * 100) : null;
}

function classifyArchetype(
  gf: PlayerGunfightMetrics,
  primaryCat: string,
  avgSpacingM: number | null,
  missedTrades: number,
): CoachingArchetype {
  if (primaryCat === "SR" || primaryCat === "Marksman") return "Sniper / Pick";
  const deaths = Math.max(1, gf.deaths);
  const isolatedRate = gf.untradedIsolatedDeaths / deaths;
  if (avgSpacingM !== null && avgSpacingM > 18 && isolatedRate > 0.35 && gf.trades <= 2) {
    return "Isolated Roamer";
  }
  if (primaryCat === "SMG" || primaryCat === "SG") {
    return gf.trades >= 4 && missedTrades <= gf.trades ? "Flex / Trader" : "Entry / Aggressor";
  }
  if (gf.trades >= 4 || gf.tradedDeaths >= 4) return "Flex / Trader";
  return "Anchor / AR";
}

function resolvePrimaryWeapon(
  player: PlayerInfo,
  replay: MatchReplayV1,
  gf: PlayerGunfightMetrics,
): { name: string; category: string } {
  if (gf.perWeaponStats.length > 0) {
    return { name: gf.perWeaponStats[0].name, category: gf.perWeaponStats[0].category };
  }
  const preset = replay.loadoutPresets?.find((lp) => lp.playerId === player.id && lp.primaryId);
  if (preset?.primaryId) {
    const w = lookupWeapon(preset.primaryId);
    return { name: w.name, category: w.category };
  }
  for (const wid of player.weaponLoadouts) {
    if (wid >= 10_000_000 && wid < 20_000_000) {
      const w = lookupWeapon(wid);
      return { name: w.name, category: w.category };
    }
  }
  return { name: "Unknown", category: "Unknown" };
}

function buildLeaksAndDrills(
  p: Omit<PlayerCoachingProfile, "leaks" | "drills">,
  gf: PlayerGunfightMetrics,
): { leaks: CoachingLeak[]; drills: TrainingDrill[] } {
  const leaks: CoachingLeak[] = [];
  const drills: TrainingDrill[] = [];
  const seenDrills = new Set<string>();
  const addDrill = (d: TrainingDrill): void => {
    if (seenDrills.has(d.id)) return;
    seenDrills.add(d.id);
    drills.push(d);
  };

  const deaths = Math.max(1, gf.deaths);
  const cornerBadCount = p.blindSideDeaths + p.offAngleCornerDeaths;
  const cornerBadPct = round2((cornerBadCount / deaths) * 100);

  // 1. Pre-aim / corner clearing leak
  if (gf.deaths >= 3 && (cornerBadPct >= 35 || (p.avgDeathPreAimErrorDeg ?? 0) >= 45)) {
    leaks.push({
      id: "pre_aim_corner",
      category: "pre_aim",
      severity: cornerBadPct >= 50 ? "critical" : "high",
      title: "Not Pre-Aiming Corners / Looking Away on Contact",
      metricLabel: `${cornerBadCount}/${gf.deaths} deaths (${cornerBadPct}%) facing >45° off enemy${
        p.avgDeathPreAimErrorDeg !== null ? ` · avg ${p.avgDeathPreAimErrorDeg}° off` : ""
      }`,
      targetBenchmark: "< 25% off-angle deaths · < 25° avg pre-aim error",
      detail: `${p.offAngleCornerDeaths} deaths were 45°–90° off-angle (uncleared corner) and ${p.blindSideDeaths} were >90° blind-sided.`,
      clipTimesMs: gf.deathClips.slice(0, 5).map((c) => c.tMs),
    });
    addDrill({
      id: "corner-preaim",
      title: "Corner-Clearing & Crosshair Placement Drill",
      focusArea: "Pre-Aiming",
      prescription: "10–15 min custom bot/range run: slice every corner at head height before peeking; never sprint around blind angles.",
      reason: `${cornerBadPct}% of your deaths occurred while facing >45° away from the attacker's angle.`,
    });
  }

  // 2. Close-range gunfight weakness
  if (p.closeDuelsTotal >= 3 && p.closeDuelWinPct !== null && p.closeDuelWinPct < 45) {
    leaks.push({
      id: "close_duels",
      category: "range_close",
      severity: p.closeDuelWinPct < 35 ? "critical" : "high",
      title: "Losing Close-Range Gunfights (<10m)",
      metricLabel: `${p.closeDuelWinPct}% win rate (<10m, ${p.closeDuelsTotal} duels)`,
      targetBenchmark: ">= 55% close-range duel win rate",
      detail: `Failed to convert close-quarters fights under 10 meters (${p.closeDuelWinPct}% won).`,
      clipTimesMs: [],
    });
    addDrill({
      id: "close-tracking",
      title: "Close-Range Tracking & Hip-to-ADS Drill",
      focusArea: "Close-Range Gunfights",
      prescription: "Practice fast strafing targets within 5–10m in Training Range; tighten crosshair centering before ADS.",
      reason: `Close-range win rate is ${p.closeDuelWinPct}% across ${p.closeDuelsTotal} duels (<10m).`,
    });
  }

  // 3. Long-range gunfight weakness
  if (p.longDuelsTotal >= 3 && p.longDuelWinPct !== null && p.longDuelWinPct < 45) {
    leaks.push({
      id: "long_duels",
      category: "range_long",
      severity: p.longDuelWinPct < 35 ? "high" : "moderate",
      title: "Losing Long-Range Gunfights (>25m)",
      metricLabel: `${p.longDuelWinPct}% win rate (>25m, ${p.longDuelsTotal} duels)`,
      targetBenchmark: ">= 50% long-range win rate (or avoid >25m ego-challs with SMG)",
      detail:
        p.primaryCategory === "SMG"
          ? `Taking ${p.longDuelsTotal} long-range fights (>25m) with an SMG (${p.primaryWeaponName}) and losing ${round2(100 - p.longDuelWinPct)}%.`
          : `Struggling to win >25m lanes (${p.longDuelWinPct}% won).`,
      clipTimesMs: [],
    });
    addDrill({
      id: "long-recoil",
      title: "Long-Range Recoil & Head-Glitch Discipline",
      focusArea: "Long-Range Gunfights",
      prescription:
        p.primaryCategory === "SMG"
          ? "Stop challenging >25m head-glitches with an SMG; smoke/route closer or let your AR hold long lanes."
          : "Drill 25–40m recoil control bursts on moving targets and play cover-to-cover head-glitches.",
      reason: `Long-range (>25m) win rate is ${p.longDuelWinPct}% across ${p.longDuelsTotal} duels.`,
    });
  }

  // 4. Aim accuracy / First-shot loss / Whiff bursts
  const lostFirstShot =
    p.firstShotWinPct !== null && p.firstShotWins + p.firstShotLosses >= 3 && p.firstShotWinPct < 55;
  const lowAcc = p.accuracyPct !== null && p.accuracyPct < 24 && (p.bulletsFired ?? 0) >= 30;
  if (lostFirstShot || lowAcc || p.whiffBursts >= 5) {
    leaks.push({
      id: "aim_miss_shots",
      category: "aim_accuracy",
      severity: lowAcc || (p.firstShotWinPct !== null && p.firstShotWinPct < 45) ? "critical" : "high",
      title: "Missed Shots & Losing First-Shot Duels",
      metricLabel: [
        p.accuracyPct !== null ? `${p.accuracyPct}% hit acc` : null,
        p.firstShotWinPct !== null ? `${p.firstShotWinPct}% first-shot win` : null,
        p.whiffBursts > 0 ? `${p.whiffBursts} burst whiffs` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      targetBenchmark: ">= 26% accuracy · >= 65% first-shot duel win rate",
      detail:
        lostFirstShot
          ? `Landed first bullet in ${p.firstShotWins + p.firstShotLosses} duels but lost ${p.firstShotLosses} of them — tracking/recoil failed after initial contact.`
          : `Frequent missed shots mid-spray (${p.whiffBursts} whiffed bursts${p.bulletsPerKill ? `, ${p.bulletsPerKill} bullets/kill` : ""}).`,
      clipTimesMs: [],
    });
    addDrill({
      id: "aim-train",
      title: "Aim Training: Micro-Adjustment & Spray Tracking",
      focusArea: "Aim & Tracking",
      prescription: "15 min daily target switching + strafe tracking drill; focus on staying on target after the first 2 shots.",
      reason: lostFirstShot
        ? `Lost ${p.firstShotLosses} gunfights even after hitting the enemy first.`
        : `High shot miss rate (${p.accuracyPct !== null && p.accuracyPct !== undefined ? `${p.accuracyPct}% accuracy, ` : ""}${p.whiffBursts} whiffed bursts).`,
    });
  }

  // 5. Over-sliding & Unready gunfights (sprinting, noGun, lowMag, over-slide)
  if (
    gf.deaths >= 3 &&
    (p.unreadyDeathsPct >= 30 || p.overSlideDeaths >= 2 || gf.noGunDeaths >= 2 || p.slidesPerKill >= 10)
  ) {
    leaks.push({
      id: "unready_overslide",
      category: "movement_readiness",
      severity: p.unreadyDeathsPct >= 45 || p.overSlideDeaths >= 3 ? "critical" : "high",
      title: "Over-Sliding & Caught Unready in Gunfights",
      metricLabel: `${p.unreadyDeaths}/${gf.deaths} unready deaths (${p.unreadyDeathsPct}%) · ${p.overSlideDeaths} over-slides · ${gf.noGunDeaths} no-gun`,
      targetBenchmark: "< 20% unready deaths · <= 1 over-slide death/map",
      detail: `Performed ${p.slides} slides (${p.slidesPerKill} per kill); ${p.overSlideDeaths} deaths happened mid/post-slide without firing first, ${gf.sprintingDeathsCount} caught sprinting, ${gf.noGunDeaths} without a gun out.`,
      clipTimesMs: gf.deathClips
        .filter((c) => c.reason === "noGun" || c.reason === "caughtSprinting")
        .slice(0, 5)
        .map((c) => c.tMs),
    });
    addDrill({
      id: "slide-discipline",
      title: "Gun-Ready Peek & Slide Discipline",
      focusArea: "Movement Discipline",
      prescription: "Stop blind-sliding corners; pre-ADS or jiggle-peek angles first and keep primary weapon out during rotations.",
      reason: `${p.unreadyDeathsPct}% of deaths occurred while sprinting, sliding blindly, reloading, or holding utility/melee.`,
    });
  }

  // 6. Teammate spacing & missed trades
  const isolatedPct = round2((p.untradedIsolatedDeaths / deaths) * 100);
  if (gf.deaths >= 3 && (isolatedPct >= 35 || p.missedTrades >= 3)) {
    leaks.push({
      id: "trade_spacing",
      category: "trading_spacing",
      severity: isolatedPct >= 50 || p.missedTrades >= 5 ? "critical" : "high",
      title: "Solo Over-Extension & Missed Teammate Trades",
      metricLabel: `${p.untradedIsolatedDeaths} alone deaths (${isolatedPct}%) · ${p.missedTrades} missed trades (${p.missedTradesFacingAway} facing away)`,
      targetBenchmark: "< 25% isolated deaths · <= 2 missed trades/map · 8–14m combat bubble",
      detail: `${p.avgCombatSpacingM !== null ? `Avg combat spacing to nearest teammate: ${p.avgCombatSpacingM}m. ` : ""}Failed to refrag ${p.missedTrades} nearby teammate deaths within 3s.`,
      clipTimesMs: gf.deathClips
        .filter((c) => c.reason === "alone" || c.reason === "mateNearDidntTrade")
        .slice(0, 5)
        .map((c) => c.tMs),
    });
    addDrill({
      id: "trade-spacing",
      title: "2-Man Trade Bubble & Refrag Timing",
      focusArea: "Teamplay & Trading",
      prescription: "Stay within 8–14m of an entry/duo partner on pushes; swing immediately within 1.5s when your teammate takes contact.",
      reason: `${isolatedPct}% of deaths were completely isolated (>12m) and ${p.missedTrades} nearby teammate deaths went untraded.`,
    });
  }

  // 7. Ping spike attribution (informational / tactical filter)
  if (p.pingSpikeDeaths >= 2) {
    leaks.push({
      id: "ping_spikes",
      category: "network",
      severity: "moderate",
      title: "Deaths During Live Ping Spikes",
      metricLabel: `${p.pingSpikeDeaths} deaths during >40ms ping spikes (median ${p.medianPingMs ?? "?"}ms, max ${p.maxPingMs ?? "?"}ms)`,
      targetBenchmark: "Stable <60ms ping without >40ms jitter spikes",
      detail: `${p.pingSpikeDeaths} gunfight losses occurred during live 0xf3 ping spikes — separate network losses from mechanical aim errors.`,
      clipTimesMs: [],
    });
  }

  const sevRank: Record<CoachingSeverity, number> = { critical: 3, high: 2, moderate: 1 };
  leaks.sort((a, b) => sevRank[b.severity] - sevRank[a.severity]);

  return { leaks, drills };
}

export function analyzeCoaching(
  replay: MatchReplayV1,
  options?: AnalyzeCoachingOptions,
): CoachingAnalysis {
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const tradeWindowMs = options?.tradeWindowMs ?? DEFAULT_TRADE_WINDOW_MS;
  const tradeAssistRadiusM = options?.tradeAssistRadiusM ?? DEFAULT_TRADE_ASSIST_RADIUS_M;

  const gunfights = analyzeGunfights(replay, { includeBots, tradeWindowMs });
  const gfByPlayerId = new Map<string, PlayerGunfightMetrics>(
    gunfights.players.map((m) => [m.playerId, m]),
  );

  const activePlayers = getActivePlayers(replay, includeBots);
  const playerById = new Map<string, PlayerInfo>(activePlayers.map((p) => [p.id, p]));
  const indexedTicks = indexTicks(replay);

  const kills: ReplayEvent[] = [];
  const hitsByPair = new Map<string, ReplayEvent[]>();
  const hitsByAttacker = new Map<string, ReplayEvent[]>();

  for (const ev of replay.events) {
    if (ev.type === "kill") {
      kills.push(ev);
    } else if (ev.type === "damage" && ev.actorId && ev.targetId) {
      const k = `${ev.actorId}\0${ev.targetId}`;
      let list = hitsByPair.get(k);
      if (!list) {
        list = [];
        hitsByPair.set(k, list);
      }
      list.push(ev);
      let aList = hitsByAttacker.get(ev.actorId);
      if (!aList) {
        aList = [];
        hitsByAttacker.set(ev.actorId, aList);
      }
      aList.push(ev);
    }
  }

  // Per-player accumulators
  interface Accum {
    deathPreAimErrors: number[];
    killPreAimErrors: number[];
    blindSideDeaths: number;
    offAngleCornerDeaths: number;
    preAimCleanKills: number;
    firstShotWins: number;
    firstShotLosses: number;
    shotSecondLosses: number;
    whiffBursts: number;
    slideDeaths: number;
    overSlideDeaths: number;
    lowMagDeaths: number;
    unreadyDeaths: number;
    missedTrades: number;
    missedTradesFacingAway: number;
    combatSpacingsM: number[];
    pingSpikeDeaths: number;
  }

  const accMap = new Map<string, Accum>();
  for (const p of activePlayers) {
    accMap.set(p.id, {
      deathPreAimErrors: [],
      killPreAimErrors: [],
      blindSideDeaths: 0,
      offAngleCornerDeaths: 0,
      preAimCleanKills: 0,
      firstShotWins: 0,
      firstShotLosses: 0,
      shotSecondLosses: 0,
      whiffBursts: 0,
      slideDeaths: 0,
      overSlideDeaths: 0,
      lowMagDeaths: 0,
      unreadyDeaths: 0,
      missedTrades: 0,
      missedTradesFacingAway: 0,
      combatSpacingsM: [],
      pingSpikeDeaths: 0,
    });
  }

  // Compute median ping per player from live 0xf3 tracks
  const medianPingByPlayer = new Map<string, number>();
  const maxPingByPlayer = new Map<string, number>();
  for (const p of activePlayers) {
    const track = replay.pingTracks?.[p.id];
    if (track && track.length > 0) {
      const vals = track.map((x) => x[1]);
      const med = median(vals);
      if (med !== null) medianPingByPlayer.set(p.id, Math.round(med));
      maxPingByPlayer.set(p.id, Math.max(...vals));
    } else if (p.profile?.minPingMs !== undefined) {
      medianPingByPlayer.set(p.id, p.profile.minPingMs);
    }
  }

  // Precompute shotSeq discontinuities ("whiff bursts") per attacker from 0x06
  for (const p of activePlayers) {
    const acc = accMap.get(p.id)!;
    const aHits = hitsByAttacker.get(p.id) ?? [];
    for (let i = 1; i < aHits.length; i++) {
      const prev = aHits[i - 1];
      const cur = aHits[i];
      if (cur.tMs - prev.tMs > 1200) continue;
      const prevSeq = typeof prev.data?.shotSeq === "number" ? prev.data.shotSeq : null;
      const curSeq = typeof cur.data?.shotSeq === "number" ? cur.data.shotSeq : null;
      if (prevSeq !== null && curSeq !== null && curSeq - prevSeq > 2) {
        acc.whiffBursts += 1;
      }
    }
  }

  // Evaluate each kill event for pre-aim angles, first-shot duels, slide readiness, missed trades, spacing & ping
  for (let ki = 0; ki < kills.length; ki++) {
    const k = kills[ki];
    const killer = k.actorId ? playerById.get(k.actorId) : undefined;
    const victim = k.targetId ? playerById.get(k.targetId) : undefined;

    // 1. Pre-aim angle & first-shot analysis on 1v1 duel
    if (killer && victim) {
      const kAcc = accMap.get(killer.id)!;
      const vAcc = accMap.get(victim.id)!;

      const kHits = (hitsByPair.get(`${killer.id}\0${victim.id}`) ?? []).filter(
        (h) => h.tMs >= k.tMs - 2500 && h.tMs <= k.tMs + 100,
      );
      const vHits = (hitsByPair.get(`${victim.id}\0${killer.id}`) ?? []).filter(
        (h) => h.tMs >= k.tMs - 2500 && h.tMs <= k.tMs + 100,
      );

      const firstKHit = kHits[0];
      const firstVHit = vHits[0];

      if (firstKHit && (!firstVHit || firstKHit.tMs <= firstVHit.tMs)) {
        kAcc.firstShotWins += 1;
        vAcc.shotSecondLosses += 1;
      } else if (firstVHit && (!firstKHit || firstVHit.tMs < firstKHit.tMs)) {
        vAcc.firstShotLosses += 1;
      }

      // Coordinates for bearing calculation
      const firstHitRef = firstKHit;
      const hitContactMs = firstHitRef?.tMs ?? k.tMs;
      const attackerPos = (
        firstHitRef?.data as { attackerPos?: { x?: number; z?: number } } | undefined
      )?.attackerPos;
      const kx =
        (typeof attackerPos?.x === "number" ? attackerPos.x : undefined) ??
        (typeof firstHitRef?.data?.ax === "number" ? firstHitRef.data.ax : undefined) ??
        findEntityNearTime(indexedTicks, killer.id, hitContactMs)?.x ??
        k.x;
      const kz =
        (typeof attackerPos?.z === "number" ? attackerPos.z : undefined) ??
        (typeof firstHitRef?.data?.az === "number" ? firstHitRef.data.az : undefined) ??
        findEntityNearTime(indexedTicks, killer.id, hitContactMs)?.z ??
        k.z;
      const vx =
        (typeof firstHitRef?.x === "number" ? firstHitRef.x : undefined) ??
        (typeof firstHitRef?.data?.tx === "number" ? firstHitRef.data.tx : undefined) ??
        findEntityNearTime(indexedTicks, victim.id, hitContactMs)?.x ??
        k.x;
      const vz =
        (typeof firstHitRef?.z === "number" ? firstHitRef.z : undefined) ??
        (typeof firstHitRef?.data?.tz === "number" ? firstHitRef.data.tz : undefined) ??
        findEntityNearTime(indexedTicks, victim.id, hitContactMs)?.z ??
        k.z;

      if (kx !== undefined && kz !== undefined && vx !== undefined && vz !== undefined && dist2D(kx, kz, vx, vz) >= 0.8) {
        const contactMs = firstHitRef ? firstHitRef.tMs : k.tMs;
        // Victim pre-aim angle before taking first damage
        const vYaw = lookupYawBefore(replay.viewTracks?.[victim.id], indexedTicks, victim.id, contactMs - 150, 700);
        if (vYaw !== null) {
          const bearingToKiller = bearingDeg(vx, vz, kx, kz);
          const vErr = round2(smallestAngleDeg(vYaw, bearingToKiller));
          vAcc.deathPreAimErrors.push(vErr);
          if (vErr > 90) vAcc.blindSideDeaths += 1;
          else if (vErr > 45) vAcc.offAngleCornerDeaths += 1;
        }

        // Killer pre-aim angle before landing first shot
        const kYaw = lookupYawBefore(replay.viewTracks?.[killer.id], indexedTicks, killer.id, contactMs - 150, 700);
        if (kYaw !== null) {
          const bearingToVictim = bearingDeg(kx, kz, vx, vz);
          const kErr = round2(smallestAngleDeg(kYaw, bearingToVictim));
          kAcc.killPreAimErrors.push(kErr);
          if (kErr <= 15) kAcc.preAimCleanKills += 1;
        }
      }

      // Victim movement & readiness at death (slide, lowMag, unready union)
      const vEntPre = findEntityNearTime(indexedTicks, victim.id, k.tMs - 150, 600);
      const vEntAt = findEntityNearTime(indexedTicks, victim.id, k.tMs, 500);
      const isSlideDeath = vEntAt?.stance === "slide" || vEntPre?.stance === "slide";
      if (isSlideDeath) {
        vAcc.slideDeaths += 1;
        if (!firstVHit || firstVHit.tMs > (firstKHit?.tMs ?? k.tMs)) {
          vAcc.overSlideDeaths += 1;
        }
      }
      const mag = vEntPre?.ammoInMag ?? vEntAt?.ammoInMag;
      const isLowMag = mag !== undefined && mag <= 3;
      if (isLowMag) vAcc.lowMagDeaths += 1;

      const vGf = gfByPlayerId.get(victim.id);
      const wasNoGunOrSprint = vGf?.deathClips.some(
        (c) => Math.abs(c.tMs - k.tMs) <= 50 && (c.reason === "noGun" || c.reason === "caughtSprinting"),
      );
      if (wasNoGunOrSprint || isLowMag || (isSlideDeath && (!firstVHit || firstVHit.tMs > (firstKHit?.tMs ?? k.tMs)))) {
        vAcc.unreadyDeaths += 1;
      }

      // Ping spike check on victim death
      const medPing = medianPingByPlayer.get(victim.id);
      const livePing = lookupPingNear(replay.pingTracks?.[victim.id], k.tMs, 2500);
      if (medPing !== undefined && livePing !== null && (livePing - medPing >= 40 || livePing >= 130)) {
        vAcc.pingSpikeDeaths += 1;
      }
    }

    // 2. Combat spacing & Missed-trade accountability for surviving teammates of victim
    if (victim) {
      const vx = k.x ?? findEntityNearTime(indexedTicks, victim.id, k.tMs)?.x;
      const vz = k.z ?? findEntityNearTime(indexedTicks, victim.id, k.tMs)?.z;
      let nearestMateDist: number | null = null;
      let nearestTradeMate: { player: PlayerInfo; dist: number; yaw: number | null } | null = null;

      if (vx !== undefined && vz !== undefined) {
        for (const mate of activePlayers) {
          if (mate.team !== victim.team || mate.id === victim.id) continue;
          const mEnt = findEntityNearTime(indexedTicks, mate.id, k.tMs, 1500);
          if (!mEnt || !mEnt.alive) continue;
          const d = dist2D(vx, vz, mEnt.x, mEnt.z);
          if (nearestMateDist === null || d < nearestMateDist) {
            nearestMateDist = d;
          }
          if (d <= tradeAssistRadiusM && (!nearestTradeMate || d < nearestTradeMate.dist)) {
            nearestTradeMate = { player: mate, dist: d, yaw: mEnt.yawDeg };
          }
        }
        if (nearestMateDist !== null) {
          accMap.get(victim.id)!.combatSpacingsM.push(nearestMateDist);
        }
      }

      // Check if victim's death was traded within tradeWindowMs
      if (killer) {
        let wasTraded = false;
        for (let tj = ki + 1; tj < kills.length; tj++) {
          const tk = kills[tj];
          if (tk.tMs - k.tMs > tradeWindowMs) break;
          if (tk.targetId === killer.id) {
            const trader = tk.actorId ? playerById.get(tk.actorId) : undefined;
            if (trader && trader.team === victim.team) {
              wasTraded = true;
              break;
            }
          }
        }

        if (!wasTraded && nearestTradeMate) {
          const mAcc = accMap.get(nearestTradeMate.player.id)!;
          mAcc.missedTrades += 1;
          const kx = k.x ?? findEntityNearTime(indexedTicks, killer.id, k.tMs)?.x;
          const kz = k.z ?? findEntityNearTime(indexedTicks, killer.id, k.tMs)?.z;
          const mEnt = findEntityNearTime(indexedTicks, nearestTradeMate.player.id, k.tMs, 1500);
          if (mEnt && kx !== undefined && kz !== undefined && dist2D(mEnt.x, mEnt.z, kx, kz) >= 0.8) {
            const b = bearingDeg(mEnt.x, mEnt.z, kx, kz);
            if (smallestAngleDeg(mEnt.yawDeg, b) > 75) {
              mAcc.missedTradesFacingAway += 1;
            }
          }
        }
      }
    }
  }

  // Assemble player coaching profiles
  const players: PlayerCoachingProfile[] = [];
  for (const p of activePlayers) {
    const gf = gfByPlayerId.get(p.id);
    const acc = accMap.get(p.id);
    if (!gf || !acc) continue;

    const { name: primaryWeaponName, category: primaryCategory } = resolvePrimaryWeapon(p, replay, gf);
    const bulletsFiredRaw = replay.ammoShotsFired?.[p.id] ?? null;
    const bulletsFired =
      bulletsFiredRaw !== null && bulletsFiredRaw >= gf.shotsHit ? bulletsFiredRaw : null;
    const accuracyPct =
      bulletsFired !== null && bulletsFired > 0
        ? round2(Math.min(100, (gf.shotsHit / bulletsFired) * 100))
        : null;
    const bulletsPerKill =
      bulletsFired !== null && gf.kills > 0 ? round2(bulletsFired / gf.kills) : null;

    const closeW = gf.duelRecordByDistance["<10m"].wins;
    const closeL = gf.duelRecordByDistance["<10m"].losses;
    const midW = gf.duelRecordByDistance["10-25m"].wins;
    const midL = gf.duelRecordByDistance["10-25m"].losses;
    const longW = gf.duelRecordByDistance[">25m"].wins;
    const longL = gf.duelRecordByDistance[">25m"].losses;
    const closeTotal = closeW + closeL;
    const midTotal = midW + midL;
    const longTotal = longW + longL;
    const totalDuels = closeTotal + midTotal + longTotal;

    let mismatch = 0;
    if (primaryCategory === "SMG" || primaryCategory === "SG") {
      mismatch = longTotal;
    } else if (primaryCategory === "SR" || primaryCategory === "Marksman") {
      mismatch = closeTotal;
    }

    const avgDeathErr = median(acc.deathPreAimErrors);
    const avgKillErr = median(acc.killPreAimErrors);
    const avgSpacing = median(acc.combatSpacingsM);
    const preAimCleanKillPct =
      acc.killPreAimErrors.length > 0
        ? round2((acc.preAimCleanKills / acc.killPreAimErrors.length) * 100)
        : null;
    const fsTotal = acc.firstShotWins + acc.firstShotLosses;
    const firstShotWinPct = fsTotal > 0 ? round2((acc.firstShotWins / fsTotal) * 100) : null;

    const baseProfile: Omit<PlayerCoachingProfile, "leaks" | "drills"> = {
      playerId: p.id,
      ign: p.ign,
      team: p.team,
      isBot: Boolean(p.isBot),
      isPov: Boolean(p.isPov),
      primaryWeaponName,
      primaryCategory,
      archetype: classifyArchetype(
        gf,
        primaryCategory,
        avgSpacing !== null ? round2(avgSpacing) : null,
        acc.missedTrades,
      ),
      avgDeathPreAimErrorDeg: avgDeathErr !== null ? round2(avgDeathErr) : null,
      avgKillPreAimErrorDeg: avgKillErr !== null ? round2(avgKillErr) : null,
      blindSideDeaths: acc.blindSideDeaths,
      offAngleCornerDeaths: acc.offAngleCornerDeaths,
      preAimCleanKills: acc.preAimCleanKills,
      preAimCleanKillPct,
      bulletsFired,
      shotsHit: gf.shotsHit,
      accuracyPct,
      bulletsPerKill,
      firstShotWins: acc.firstShotWins,
      firstShotLosses: acc.firstShotLosses,
      shotSecondLosses: acc.shotSecondLosses,
      firstShotWinPct,
      whiffBursts: acc.whiffBursts,
      slides: gf.slides,
      slidesPerKill: round2(gf.slides / Math.max(1, gf.kills)),
      slideDeaths: acc.slideDeaths,
      overSlideDeaths: acc.overSlideDeaths,
      lowMagDeaths: acc.lowMagDeaths,
      unreadyDeaths: acc.unreadyDeaths,
      unreadyDeathsPct: gf.deaths > 0 ? round2((acc.unreadyDeaths / gf.deaths) * 100) : 0,
      closeDuelWinPct: duelWinPct(closeW, closeL),
      midDuelWinPct: duelWinPct(midW, midL),
      longDuelWinPct: duelWinPct(longW, longL),
      closeDuelsTotal: closeTotal,
      midDuelsTotal: midTotal,
      longDuelsTotal: longTotal,
      roleRangeMismatchCount: mismatch,
      roleRangeMismatchPct: totalDuels > 0 ? round2((mismatch / totalDuels) * 100) : 0,
      trades: gf.trades,
      tradedDeaths: gf.tradedDeaths,
      untradedIsolatedDeaths: gf.untradedIsolatedDeaths,
      missedTrades: acc.missedTrades,
      missedTradesFacingAway: acc.missedTradesFacingAway,
      avgCombatSpacingM: avgSpacing !== null ? round2(avgSpacing) : null,
      medianPingMs: medianPingByPlayer.get(p.id) ?? null,
      maxPingMs: maxPingByPlayer.get(p.id) ?? null,
      pingSpikeDeaths: acc.pingSpikeDeaths,
    };

    const { leaks, drills } = buildLeaksAndDrills(baseProfile, gf);
    players.push({ ...baseProfile, leaks, drills });
  }

  // Team summaries
  const makeTeamSummary = (teamId: TeamId): TeamCoachingSummary => {
    const teamPlayers = players.filter((pl) => pl.team === teamId);
    const dErrs = teamPlayers.map((x) => x.avgDeathPreAimErrorDeg).filter((v): v is number => v !== null);
    const kErrs = teamPlayers.map((x) => x.avgKillPreAimErrorDeg).filter((v): v is number => v !== null);
    const spacings = teamPlayers.map((x) => x.avgCombatSpacingM).filter((v): v is number => v !== null);
    const totalDeaths = teamPlayers.reduce((s, x) => s + (gfByPlayerId.get(x.playerId)?.deaths ?? 0), 0);
    const totalUnready = teamPlayers.reduce((s, x) => s + x.unreadyDeaths, 0);

    const leakPool: CoachingLeak[] = [];
    for (const pl of teamPlayers) {
      for (const lk of pl.leaks) {
        leakPool.push({
          ...lk,
          id: `${pl.playerId}_${lk.id}`,
          title: `${pl.ign}: ${lk.title}`,
        });
      }
    }
    const sevRank: Record<CoachingSeverity, number> = { critical: 3, high: 2, moderate: 1 };
    leakPool.sort((a, b) => sevRank[b.severity] - sevRank[a.severity]);

    return {
      team: teamId,
      avgDeathPreAimErrorDeg: dErrs.length > 0 ? round2(dErrs.reduce((a, b) => a + b, 0) / dErrs.length) : null,
      avgKillPreAimErrorDeg: kErrs.length > 0 ? round2(kErrs.reduce((a, b) => a + b, 0) / kErrs.length) : null,
      blindSideDeaths: teamPlayers.reduce((s, x) => s + x.blindSideDeaths, 0),
      offAngleCornerDeaths: teamPlayers.reduce((s, x) => s + x.offAngleCornerDeaths, 0),
      overSlideDeaths: teamPlayers.reduce((s, x) => s + x.overSlideDeaths, 0),
      unreadyDeathsPct: totalDeaths > 0 ? round2((totalUnready / totalDeaths) * 100) : 0,
      missedTrades: teamPlayers.reduce((s, x) => s + x.missedTrades, 0),
      avgCombatSpacingM:
        spacings.length > 0 ? round2(spacings.reduce((a, b) => a + b, 0) / spacings.length) : null,
      topTeamLeaks: leakPool.slice(0, 5),
    };
  };

  return {
    includeBots,
    players,
    teams: [makeTeamSummary(0), makeTeamSummary(1)],
  };
}
