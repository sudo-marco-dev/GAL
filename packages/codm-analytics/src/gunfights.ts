import { lookupWeapon, type MatchReplayV1, type TeamId } from "@codm/replay-parser";
import {
  dist2D,
  findEntityNearTime,
  getActivePlayers,
  indexTicks,
  round2,
  shouldIncludeBots,
} from "./utils.js";

export type DistanceBucket = "<10m" | "10-25m" | ">25m";

export interface DistanceBucketCounts {
  "<10m": number;
  "10-25m": number;
  ">25m": number;
}

export interface WhyYouDiedBreakdown {
  alone: number;
  caughtSprinting: number;
  mateNearDidntTrade: number;
  onObjective: number;
  noGun: number;
}

export interface HeadToHeadCell {
  killerId: string;
  victimId: string;
  kills: number;
}

export interface PlayerGunfightMetrics {
  playerId: string;
  ign: string;
  team: TeamId;
  isBot: boolean;
  kills: number;
  deaths: number;
  kd: number;
  assists: number;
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
  whyYouDied: WhyYouDiedBreakdown;
  distanceBuckets: DistanceBucketCounts;
}

export interface TeamGunfightSummary {
  team: TeamId;
  kills: number;
  deaths: number;
  kd: number;
  assists: number;
  damage: number;
  weaponDamage: number;
  shotsHit: number;
  headshots: number;
  headshotPct: number;
  weakEscapes: number;
  trades: number;
  tradedDeaths: number;
  untradedIsolatedDeaths: number;
  spawnKills: number;
  noGunDeaths: number;
  whyYouDied: WhyYouDiedBreakdown;
  distanceBuckets: DistanceBucketCounts;
}

export interface GunfightAnalysis {
  includeBots: boolean;
  players: PlayerGunfightMetrics[];
  teams: [TeamGunfightSummary, TeamGunfightSummary];
  matrix5v5: HeadToHeadCell[];
}

export interface AnalyzeGunfightsOptions {
  includeBots?: boolean;
  tradeWindowMs?: number;
  spawnKillWindowMs?: number;
  isolatedRadiusM?: number;
}

const DEFAULT_TRADE_WINDOW_MS = 3000;
const DEFAULT_SPAWN_KILL_WINDOW_MS = 5000;
const DEFAULT_ISOLATED_RADIUS_M = 12.0;

function emptyWhyDied(): WhyYouDiedBreakdown {
  return { alone: 0, caughtSprinting: 0, mateNearDidntTrade: 0, onObjective: 0, noGun: 0 };
}

function emptyBuckets(): DistanceBucketCounts {
  return { "<10m": 0, "10-25m": 0, ">25m": 0 };
}

function classifyDistance(distM: number): DistanceBucket {
  if (distM < 10) return "<10m";
  if (distM <= 25) return "10-25m";
  return ">25m";
}

function isNonGunWeapon(weaponId: number | undefined): boolean {
  if (weaponId === undefined || weaponId <= 0) return false;
  const cat = lookupWeapon(weaponId).category;
  return (
    cat === "Melee" ||
    cat === "Lethal" ||
    cat === "Smoke" ||
    cat === "Tactical" ||
    cat === "Trophy" ||
    cat === "Operator" ||
    cat === "Scorestreak" ||
    cat === "Lethal/Scorestreak"
  );
}

export function analyzeGunfights(
  replay: MatchReplayV1,
  options?: AnalyzeGunfightsOptions,
): GunfightAnalysis {
  const tradeWindowMs = options?.tradeWindowMs ?? DEFAULT_TRADE_WINDOW_MS;
  const spawnKillWindowMs = options?.spawnKillWindowMs ?? DEFAULT_SPAWN_KILL_WINDOW_MS;
  const isolatedRadiusM = options?.isolatedRadiusM ?? DEFAULT_ISOLATED_RADIUS_M;

  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const activePlayers = getActivePlayers(replay, includeBots);
  const playerById = new Map(activePlayers.map((p) => [p.id, p]));
  const indexed = indexTicks(replay);

  const killEvents = replay.events
    .filter((e) => e.type === "kill")
    .sort((a, b) => a.tMs - b.tMs);
  const damageEvents = replay.events
    .filter((e) => e.type === "damage")
    .sort((a, b) => a.tMs - b.tMs);
  const spawnEvents = replay.events
    .filter((e) => e.type === "spawn")
    .sort((a, b) => a.tMs - b.tMs);

  // Index spawn timestamps per player
  const spawnsByPlayer = new Map<string, number[]>();
  for (const sp of spawnEvents) {
    if (!sp.actorId || !playerById.has(sp.actorId)) continue;
    let list = spawnsByPlayer.get(sp.actorId);
    if (!list) {
      list = [];
      spawnsByPlayer.set(sp.actorId, list);
    }
    list.push(sp.tMs);
  }

  const metricsMap = new Map<string, PlayerGunfightMetrics>();
  for (const p of activePlayers) {
    metricsMap.set(p.id, {
      playerId: p.id,
      ign: p.ign,
      team: p.team,
      isBot: Boolean(p.isBot),
      kills: 0,
      deaths: 0,
      kd: 0,
      assists: p.stats.assists,
      damage: p.stats.damage,
      weaponDamage: 0,
      shotsHit: 0,
      headshots: 0,
      headshotPct: 0,
      weakEscapes: 0,
      adr: 0,
      trades: 0,
      tradedDeaths: 0,
      untradedIsolatedDeaths: 0,
      spawnKills: 0,
      noGunDeaths: 0,
      whyYouDied: emptyWhyDied(),
      distanceBuckets: emptyBuckets(),
    });
  }

  // Decode 0x06 damage / shotsHit / headshots / weak-target escapes (70-99 dmg without kill within 1.5s)
  const burstMap = new Map<string, { lastT: number; dmgSum: number; actorId: string; targetId: string }>();
  const flushBurst = (b: { lastT: number; dmgSum: number; actorId: string; targetId: string }) => {
    if (b.dmgSum >= 70 && b.dmgSum < 100) {
      const diedSoon = killEvents.some(
        (k) => k.targetId === b.targetId && k.tMs >= b.lastT && k.tMs <= b.lastT + 1500,
      );
      if (!diedSoon) {
        const am = metricsMap.get(b.actorId);
        if (am) am.weakEscapes += 1;
      }
    }
  };
  for (const de of damageEvents) {
    if (!de.actorId) continue;
    const am = metricsMap.get(de.actorId);
    if (am) {
      const dmg = typeof de.data?.damage === "number" ? de.data.damage : 0;
      am.shotsHit += 1;
      am.weaponDamage = round2(am.weaponDamage + dmg);
      if (de.data?.headshot === true || de.data?.hitboxZone === 1) {
        am.headshots += 1;
      }
      if (de.targetId) {
        const key = `${de.actorId}|${de.targetId}`;
        const prev = burstMap.get(key);
        if (prev && de.tMs - prev.lastT <= 1500) {
          prev.lastT = de.tMs;
          prev.dmgSum += dmg;
        } else {
          if (prev) flushBurst(prev);
          burstMap.set(key, { lastT: de.tMs, dmgSum: dmg, actorId: de.actorId, targetId: de.targetId });
        }
      }
    }
  }
  for (const b of burstMap.values()) flushBurst(b);
  for (const m of metricsMap.values()) {
    if (m.damage === 0 && m.weaponDamage > 0) m.damage = Math.round(m.weaponDamage);
    m.headshotPct = m.shotsHit > 0 ? round2((m.headshots / m.shotsHit) * 100) : 0;
  }

  const hasKillEvents = killEvents.some(
    (k) => (k.actorId && playerById.has(k.actorId)) || (k.targetId && playerById.has(k.targetId)),
  );

  const tradedKillIndices = new Set<number>();
  const h2hCounts = new Map<string, number>();

  // First pass: counts, distance buckets, trades, spawn kills, no-gun deaths
  for (let i = 0; i < killEvents.length; i++) {
    const k = killEvents[i];
    const killer = k.actorId ? playerById.get(k.actorId) : undefined;
    const victim = k.targetId ? playerById.get(k.targetId) : undefined;

    if (killer) {
      const km = metricsMap.get(killer.id)!;
      km.kills += 1;
      if (victim) {
        const pairKey = `${killer.id}\0${victim.id}`;
        h2hCounts.set(pairKey, (h2hCounts.get(pairKey) ?? 0) + 1);
      }

      // Distance bucket
      let distM: number | undefined;
      if (typeof k.data?.distanceM === "number") {
        distM = k.data.distanceM;
      } else {
        const kEnt = findEntityNearTime(indexed, killer.id, k.tMs);
        const vEnt = victim ? findEntityNearTime(indexed, victim.id, k.tMs) : undefined;
        if (kEnt && k.x !== undefined && k.z !== undefined) {
          const dk = dist2D(kEnt.x, kEnt.z, k.x, k.z);
          if (dk < 0.25 && vEnt) {
            distM = dist2D(k.x, k.z, vEnt.x, vEnt.z);
          } else {
            distM = dk;
          }
        } else if (kEnt && vEnt) {
          distM = dist2D(kEnt.x, kEnt.z, vEnt.x, vEnt.z);
        }
      }
      if (distM !== undefined && Number.isFinite(distM)) {
        km.distanceBuckets[classifyDistance(distM)] += 1;
      }
    }

    if (victim) {
      const vm = metricsMap.get(victim.id)!;
      vm.deaths += 1;

      // Non-gun death: prefer victim's actual held weapon/utility (0x0103/0x0140) when decoded
      const victimHeldId =
        typeof k.data?.victimHeldWeaponId === "number" ? k.data.victimHeldWeaponId : undefined;
      const victimUtilId =
        typeof k.data?.victimActiveUtilityId === "number" ? k.data.victimActiveUtilityId : undefined;
      const heldNonGun =
        victimHeldId !== undefined || victimUtilId !== undefined
          ? isNonGunWeapon(victimHeldId) || isNonGunWeapon(victimUtilId)
          : isNonGunWeapon(k.weaponId);
      if (heldNonGun) {
        vm.noGunDeaths += 1;
        vm.whyYouDied.noGun += 1;
      }

      // Check victim velocity at death (~4.5+ m/s = caught sprinting) & hill proximity
      const vEntAtDeath = findEntityNearTime(indexed, victim.id, Math.max(0, k.tMs - 150), 1000);
      if (vEntAtDeath && Math.hypot(vEntAtDeath.vx ?? 0, vEntAtDeath.vz ?? 0) >= 4.5) {
        vm.whyYouDied.caughtSprinting += 1;
      }
      const activeRound = replay.rounds.find(
        (r) => k.tMs >= r.startMs && k.tMs <= r.endMs && r.hillCentroid,
      );
      if (activeRound?.hillCentroid && k.x !== undefined && k.z !== undefined) {
        if (dist2D(k.x, k.z, activeRound.hillCentroid.x, activeRound.hillCentroid.z) <= 6.5) {
          vm.whyYouDied.onObjective += 1;
        }
      }

      // Spawn kill check (victim died within spawnKillWindowMs of their latest spawn)
      const victimSpawns = spawnsByPlayer.get(victim.id);
      if (victimSpawns && victimSpawns.length > 0) {
        let lastSpawn: number | undefined;
        for (const st of victimSpawns) {
          if (st <= k.tMs) lastSpawn = st;
          else break;
        }
        if (lastSpawn !== undefined && k.tMs - lastSpawn <= spawnKillWindowMs) {
          vm.spawnKills += 1;
        }
      }

      // Trade check: a teammate of victim kills `killer` within `tradeWindowMs`
      let wasTraded = false;
      if (killer) {
        for (let j = i + 1; j < killEvents.length; j++) {
          const tk = killEvents[j];
          if (tk.tMs - k.tMs > tradeWindowMs) break;
          if (tk.targetId !== killer.id) continue;
          const trader = tk.actorId ? playerById.get(tk.actorId) : undefined;
          if (!trader || trader.team !== victim.team || trader.id === victim.id) continue;
          wasTraded = true;
          tradedKillIndices.add(i);
          vm.tradedDeaths += 1;
          metricsMap.get(trader.id)!.trades += 1;
          break;
        }
      }

      // Untraded isolated death: not traded within 3s AND no alive teammate within 12m at death
      if (!wasTraded) {
        const vx = k.x ?? findEntityNearTime(indexed, victim.id, k.tMs)?.x;
        const vz = k.z ?? findEntityNearTime(indexed, victim.id, k.tMs)?.z;
        let hasNearbyTeammate = false;
        if (vx !== undefined && vz !== undefined) {
          for (const teammate of activePlayers) {
            if (teammate.team !== victim.team || teammate.id === victim.id) continue;
            const mateEnt = findEntityNearTime(indexed, teammate.id, k.tMs, 1500);
            if (mateEnt && mateEnt.alive && dist2D(vx, vz, mateEnt.x, mateEnt.z) <= isolatedRadiusM) {
              hasNearbyTeammate = true;
              break;
            }
          }
        }
        if (!hasNearbyTeammate) {
          vm.untradedIsolatedDeaths += 1;
          vm.whyYouDied.alone += 1;
        } else {
          vm.whyYouDied.mateNearDidntTrade += 1;
        }
      }
    }
  }

  // Fallback to player.stats kills/deaths if no kill events exist
  if (!hasKillEvents) {
    for (const p of activePlayers) {
      const m = metricsMap.get(p.id)!;
      m.kills = p.stats.kills;
      m.deaths = p.stats.deaths;
    }
  }

  const adrDenominator =
    (replay.meta.mode === "snd" || replay.meta.mode === "control") && replay.rounds.length > 0
      ? replay.rounds.length
      : Math.max(1, replay.meta.durationMs / 60_000);

  const players: PlayerGunfightMetrics[] = [];
  const teams: [TeamGunfightSummary, TeamGunfightSummary] = [
    {
      team: 0,
      kills: 0,
      deaths: 0,
      kd: 0,
      assists: 0,
      damage: 0,
      weaponDamage: 0,
      shotsHit: 0,
      headshots: 0,
      headshotPct: 0,
      weakEscapes: 0,
      trades: 0,
      tradedDeaths: 0,
      untradedIsolatedDeaths: 0,
      spawnKills: 0,
      noGunDeaths: 0,
      whyYouDied: emptyWhyDied(),
      distanceBuckets: emptyBuckets(),
    },
    {
      team: 1,
      kills: 0,
      deaths: 0,
      kd: 0,
      assists: 0,
      damage: 0,
      weaponDamage: 0,
      shotsHit: 0,
      headshots: 0,
      headshotPct: 0,
      weakEscapes: 0,
      trades: 0,
      tradedDeaths: 0,
      untradedIsolatedDeaths: 0,
      spawnKills: 0,
      noGunDeaths: 0,
      whyYouDied: emptyWhyDied(),
      distanceBuckets: emptyBuckets(),
    },
  ];

  for (const p of activePlayers) {
    const m = metricsMap.get(p.id)!;
    m.kd = m.deaths > 0 ? round2(m.kills / m.deaths) : m.kills;
    m.adr = round2(m.damage / adrDenominator);
    players.push(m);

    const ts = teams[p.team];
    ts.kills += m.kills;
    ts.deaths += m.deaths;
    ts.assists += m.assists;
    ts.damage += m.damage;
    ts.weaponDamage = round2(ts.weaponDamage + m.weaponDamage);
    ts.shotsHit += m.shotsHit;
    ts.headshots += m.headshots;
    ts.weakEscapes += m.weakEscapes;
    ts.trades += m.trades;
    ts.tradedDeaths += m.tradedDeaths;
    ts.untradedIsolatedDeaths += m.untradedIsolatedDeaths;
    ts.spawnKills += m.spawnKills;
    ts.noGunDeaths += m.noGunDeaths;
    ts.whyYouDied.alone += m.whyYouDied.alone;
    ts.whyYouDied.caughtSprinting += m.whyYouDied.caughtSprinting;
    ts.whyYouDied.mateNearDidntTrade += m.whyYouDied.mateNearDidntTrade;
    ts.whyYouDied.onObjective += m.whyYouDied.onObjective;
    ts.whyYouDied.noGun += m.whyYouDied.noGun;
    ts.distanceBuckets["<10m"] += m.distanceBuckets["<10m"];
    ts.distanceBuckets["10-25m"] += m.distanceBuckets["10-25m"];
    ts.distanceBuckets[">25m"] += m.distanceBuckets[">25m"];
  }

  for (const ts of teams) {
    ts.kd = ts.deaths > 0 ? round2(ts.kills / ts.deaths) : ts.kills;
    ts.headshotPct = ts.shotsHit > 0 ? round2((ts.headshots / ts.shotsHit) * 100) : 0;
  }

  const matrix5v5: HeadToHeadCell[] = Array.from(h2hCounts.entries()).map(([pair, kills]) => {
    const [killerId, victimId] = pair.split("\0");
    return { killerId, victimId, kills };
  });

  return { includeBots, players, teams, matrix5v5 };
}
