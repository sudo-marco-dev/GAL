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

export interface WhyYouDiedExclusive {
  spawn: number;
  noGun: number;
  caughtSprinting: number;
  alone: number;
  onObjective: number;
  mateNearDidntTrade: number;
}

export type DuelRecordByDistance = Record<DistanceBucket, { wins: number; losses: number }>;

export interface WeaponStatRow {
  weaponId: number;
  name: string;
  category: string;
  kills: number;
  deathsFromWeapon: number;
  shotsHit: number;
  headshots: number;
  weaponDamage: number;
}

export interface HeadToHeadCell {
  killerId: string;
  victimId: string;
  kills: number;
}

export interface GunfightLogEntry {
  tMs: number;
  killerId: string;
  killerIgn: string;
  victimId: string;
  victimIgn: string;
  weaponId?: number;
  weaponName: string;
  distanceM: number | null;
  bulletsHit: number;
  headshots: number;
  totalDamage: number;
  ttkMs: number | null;
  killerStance?: string;
  victimStance?: string;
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
  headshotKillPct: number;
  avgBulletsToKill: number | null;
  avgTtkMs: number | null;
  slides: number;
  jumps: number;
  prones: number;
  crouches: number;
  mantles: number;
  distanceM: number;
  weakEscapes: number;
  adr: number;
  trades: number;
  tradedDeaths: number;
  untradedIsolatedDeaths: number;
  /** Victim spawn-deaths (died <= spawnKillWindowMs after spawning). Preserved for backwards compatibility. */
  spawnKills: number;
  /** Explicit count of times this player died <= spawnKillWindowMs after spawning. */
  spawnDeaths: number;
  /** Count of kills this player scored against victims within spawnKillWindowMs of their spawn. */
  spawnKillsCommitted: number;
  noGunDeaths: number;
  whyYouDied: WhyYouDiedBreakdown;
  whyYouDiedExclusive: WhyYouDiedExclusive;
  distanceBuckets: DistanceBucketCounts;
  duelRecordByDistance: DuelRecordByDistance;
  perWeaponStats: WeaponStatRow[];
  killedByCategories: Record<string, number>;
  avgAliveMsPerLife: number;
  aliveMsTotal: number;
  sprintingDeathsCount: number;
  deathClips: Array<{ tMs: number; reason: keyof WhyYouDiedExclusive | "other" }>;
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
  spawnDeaths: number;
  spawnKillsCommitted: number;
  noGunDeaths: number;
  whyYouDied: WhyYouDiedBreakdown;
  whyYouDiedExclusive: WhyYouDiedExclusive;
  distanceBuckets: DistanceBucketCounts;
  duelRecordByDistance: DuelRecordByDistance;
  killedByCategories: Record<string, number>;
  avgAliveMsPerLife: number;
}

export interface GunfightAnalysis {
  includeBots: boolean;
  players: PlayerGunfightMetrics[];
  teams: [TeamGunfightSummary, TeamGunfightSummary];
  matrix5v5: HeadToHeadCell[];
  gunfightLogs: GunfightLogEntry[];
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

function emptyWhyDiedExclusive(): WhyYouDiedExclusive {
  return {
    spawn: 0,
    noGun: 0,
    caughtSprinting: 0,
    alone: 0,
    onObjective: 0,
    mateNearDidntTrade: 0,
  };
}

function emptyBuckets(): DistanceBucketCounts {
  return { "<10m": 0, "10-25m": 0, ">25m": 0 };
}

function emptyDuelRecord(): DuelRecordByDistance {
  return {
    "<10m": { wins: 0, losses: 0 },
    "10-25m": { wins: 0, losses: 0 },
    ">25m": { wins: 0, losses: 0 },
  };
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
  const weaponAggByPlayer = new Map<string, Map<number, WeaponStatRow>>();
  const ttkStatsByPlayer = new Map<string, { btkSum: number; btkN: number; ttkSum: number; ttkN: number; hsKills: number }>();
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
      headshotKillPct: 0,
      avgBulletsToKill: null,
      avgTtkMs: null,
      slides: p.movement?.slides ?? 0,
      jumps: p.movement?.jumps ?? 0,
      prones: p.movement?.prones ?? 0,
      crouches: p.movement?.crouches ?? 0,
      mantles: p.movement?.mantles ?? 0,
      distanceM: p.movement?.distanceM ?? 0,
      weakEscapes: 0,
      adr: 0,
      trades: 0,
      tradedDeaths: 0,
      untradedIsolatedDeaths: 0,
      spawnKills: 0,
      spawnDeaths: 0,
      spawnKillsCommitted: 0,
      noGunDeaths: 0,
      whyYouDied: emptyWhyDied(),
      whyYouDiedExclusive: emptyWhyDiedExclusive(),
      distanceBuckets: emptyBuckets(),
      duelRecordByDistance: emptyDuelRecord(),
      perWeaponStats: [],
      killedByCategories: {},
      avgAliveMsPerLife: 0,
      aliveMsTotal: 0,
      sprintingDeathsCount: 0,
      deathClips: [],
    });
    weaponAggByPlayer.set(p.id, new Map());
    ttkStatsByPlayer.set(p.id, { btkSum: 0, btkN: 0, ttkSum: 0, ttkN: 0, hsKills: 0 });
  }

  const getWeaponRow = (playerId: string, weaponId: number): WeaponStatRow => {
    let map = weaponAggByPlayer.get(playerId);
    if (!map) {
      map = new Map();
      weaponAggByPlayer.set(playerId, map);
    }
    let row = map.get(weaponId);
    if (!row) {
      const info = lookupWeapon(weaponId);
      row = {
        weaponId,
        name: info.name,
        category: info.category,
        kills: 0,
        deathsFromWeapon: 0,
        shotsHit: 0,
        headshots: 0,
        weaponDamage: 0,
      };
      map.set(weaponId, row);
    }
    return row;
  };

  // Accumulate exact alive duration per player from ticks (ignoring gaps before liveStartMs)
  const liveStartMs = replay.meta.liveStartMs ?? 0;
  for (let ti = 0; ti < indexed.ticks.length; ti++) {
    const tick = indexed.ticks[ti];
    if (tick.tMs < liveStartMs) continue;
    const nextMs =
      ti + 1 < indexed.ticks.length
        ? Math.min(tick.tMs + 1000, indexed.ticks[ti + 1].tMs)
        : tick.tMs + 100;
    const dt = Math.max(0, nextMs - tick.tMs);
    for (const ent of tick.entities) {
      if (ent.alive === false) continue;
      const pm = metricsMap.get(ent.playerId);
      if (pm) pm.aliveMsTotal += dt;
    }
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
      if (typeof de.weaponId === "number" && de.weaponId > 0) {
        const wRow = getWeaponRow(de.actorId, de.weaponId);
        wRow.shotsHit += 1;
        wRow.weaponDamage = round2(wRow.weaponDamage + dmg);
        if (de.data?.headshot === true || de.data?.hitboxZone === 1) {
          wRow.headshots += 1;
        }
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
  const gunfightLogs: GunfightLogEntry[] = [];

  // Index 0x06 damage hits by killer->victim pair for fast TTK / bullet-count lookup
  const hitsByPair = new Map<string, typeof damageEvents>();
  for (const de of damageEvents) {
    if (!de.actorId || !de.targetId) continue;
    const pk = `${de.actorId}\0${de.targetId}`;
    let list = hitsByPair.get(pk);
    if (!list) {
      list = [];
      hitsByPair.set(pk, list);
    }
    list.push(de);
  }

  // First pass: counts, distance buckets, trades, spawn kills, no-gun deaths
  for (let i = 0; i < killEvents.length; i++) {
    const k = killEvents[i];
    const killer = k.actorId ? playerById.get(k.actorId) : undefined;
    const victim = k.targetId ? playerById.get(k.targetId) : undefined;
    let killDistM: number | undefined;
    const kEntForStance = killer ? findEntityNearTime(indexed, killer.id, k.tMs, 500) : undefined;
    const vEntForStance = victim ? findEntityNearTime(indexed, victim.id, k.tMs, 500) : undefined;

    if (killer) {
      const km = metricsMap.get(killer.id)!;
      km.kills += 1;
      if (typeof k.weaponId === "number" && k.weaponId > 0) {
        getWeaponRow(killer.id, k.weaponId).kills += 1;
      }
      if (victim) {
        const pairKey = `${killer.id}\0${victim.id}`;
        h2hCounts.set(pairKey, (h2hCounts.get(pairKey) ?? 0) + 1);
      }

      // Distance bucket
      let distM: number | undefined;
      if (typeof k.data?.distanceM === "number") {
        distM = k.data.distanceM;
      } else {
        const kEnt = kEntForStance ?? findEntityNearTime(indexed, killer.id, k.tMs);
        const vEnt = victim ? vEntForStance ?? findEntityNearTime(indexed, victim.id, k.tMs) : undefined;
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
      killDistM = distM;
      if (distM !== undefined && Number.isFinite(distM)) {
        const bucket = classifyDistance(distM);
        km.distanceBuckets[bucket] += 1;
        km.duelRecordByDistance[bucket].wins += 1;
        if (victim) {
          const vmTmp = metricsMap.get(victim.id);
          if (vmTmp) {
            // Check whether victim was spawn-killed before counting a range loss
            const victimSp = spawnsByPlayer.get(victim.id);
            let isSpawnDeathTmp = false;
            if (victimSp) {
              let ls: number | undefined;
              for (const st of victimSp) {
                if (st <= k.tMs) ls = st;
                else break;
              }
              if (ls !== undefined && k.tMs - ls <= spawnKillWindowMs) {
                isSpawnDeathTmp = true;
              }
            }
            if (!isSpawnDeathTmp) {
              vmTmp.duelRecordByDistance[bucket].losses += 1;
            }
          }
        }
      }
    }

    if (victim) {
      const vm = metricsMap.get(victim.id)!;
      vm.deaths += 1;

      if (typeof k.weaponId === "number" && k.weaponId > 0) {
        const kw = lookupWeapon(k.weaponId);
        vm.killedByCategories[kw.category] = (vm.killedByCategories[kw.category] ?? 0) + 1;
        getWeaponRow(victim.id, k.weaponId).deathsFromWeapon += 1;
      }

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
      const isSprintingAtDeath = Boolean(
        vEntAtDeath && Math.hypot(vEntAtDeath.vx ?? 0, vEntAtDeath.vz ?? 0) >= 4.5,
      );
      if (isSprintingAtDeath) {
        vm.whyYouDied.caughtSprinting += 1;
        vm.sprintingDeathsCount += 1;
      }
      const activeRound = replay.rounds.find(
        (r) => k.tMs >= r.startMs && k.tMs <= r.endMs && r.hillCentroid,
      );
      let isOnObjAtDeath = false;
      if (activeRound?.hillCentroid && k.x !== undefined && k.z !== undefined) {
        if (dist2D(k.x, k.z, activeRound.hillCentroid.x, activeRound.hillCentroid.z) <= 6.5) {
          vm.whyYouDied.onObjective += 1;
          isOnObjAtDeath = true;
        }
      }

      // Spawn kill check (victim died within spawnKillWindowMs of their latest spawn)
      const victimSpawns = spawnsByPlayer.get(victim.id);
      let isSpawnKill = false;
      if (victimSpawns && victimSpawns.length > 0) {
        let lastSpawn: number | undefined;
        for (const st of victimSpawns) {
          if (st <= k.tMs) lastSpawn = st;
          else break;
        }
        if (lastSpawn !== undefined && k.tMs - lastSpawn <= spawnKillWindowMs) {
          vm.spawnKills += 1;
          vm.spawnDeaths += 1;
          if (killer && killer.id !== victim.id) {
            const kmVictimSpawn = metricsMap.get(killer.id);
            if (kmVictimSpawn) kmVictimSpawn.spawnKillsCommitted += 1;
          }
          isSpawnKill = true;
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

      // Isolated death check: no alive teammate within isolatedRadiusM at death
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
      if (!wasTraded) {
        if (!hasNearbyTeammate) {
          vm.untradedIsolatedDeaths += 1;
          vm.whyYouDied.alone += 1;
        } else {
          vm.whyYouDied.mateNearDidntTrade += 1;
        }
      }

      // Mutually-exclusive GSN priority order: spawn -> noGun -> caughtSprinting -> alone -> onObjective -> mateNearDidntTrade
      let exclReason: keyof WhyYouDiedExclusive = "mateNearDidntTrade";
      if (isSpawnKill) exclReason = "spawn";
      else if (heldNonGun) exclReason = "noGun";
      else if (isSprintingAtDeath) exclReason = "caughtSprinting";
      else if (!hasNearbyTeammate && !wasTraded) exclReason = "alone";
      else if (isOnObjAtDeath) exclReason = "onObjective";
      else exclReason = "mateNearDidntTrade";
      vm.whyYouDiedExclusive[exclReason] += 1;
      vm.deathClips.push({ tMs: k.tMs, reason: exclReason });
    }

    if (killer && victim) {
      const pairHits = (hitsByPair.get(`${killer.id}\0${victim.id}`) ?? []).filter(
        (h) => h.tMs >= k.tMs - 2500 && h.tMs <= k.tMs + 100,
      );
      const bulletsHit = pairHits.length;
      let headshotsInKill = 0;
      let totalDamage = 0;
      for (const h of pairHits) {
        if (h.data?.headshot === true || h.data?.hitboxZone === 1) headshotsInKill += 1;
        if (typeof h.data?.damage === "number") totalDamage += h.data.damage;
      }
      const ttkMs =
        bulletsHit >= 2
          ? Math.max(0, Math.round(k.tMs - pairHits[0].tMs))
          : bulletsHit === 1
            ? 0
            : null;
      const ttkAcc = ttkStatsByPlayer.get(killer.id);
      if (ttkAcc) {
        if (bulletsHit >= 1) {
          ttkAcc.btkSum += bulletsHit;
          ttkAcc.btkN += 1;
          if (headshotsInKill > 0) ttkAcc.hsKills += 1;
        }
        if (ttkMs !== null && bulletsHit >= 2) {
          ttkAcc.ttkSum += ttkMs;
          ttkAcc.ttkN += 1;
        }
      }
      gunfightLogs.push({
        tMs: k.tMs,
        killerId: killer.id,
        killerIgn: killer.ign,
        victimId: victim.id,
        victimIgn: victim.ign,
        weaponId: k.weaponId,
        weaponName: typeof k.weaponId === "number" && k.weaponId > 0 ? lookupWeapon(k.weaponId).name : "Unknown",
        distanceM: killDistM !== undefined && Number.isFinite(killDistM) ? round2(killDistM) : null,
        bulletsHit,
        headshots: headshotsInKill,
        totalDamage: round2(totalDamage),
        ttkMs,
        ...(kEntForStance?.stance ? { killerStance: kEntForStance.stance } : {}),
        ...(vEntForStance?.stance ? { victimStance: vEntForStance.stance } : {}),
      });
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
      spawnDeaths: 0,
      spawnKillsCommitted: 0,
      noGunDeaths: 0,
      whyYouDied: emptyWhyDied(),
      whyYouDiedExclusive: emptyWhyDiedExclusive(),
      distanceBuckets: emptyBuckets(),
      duelRecordByDistance: emptyDuelRecord(),
      killedByCategories: {},
      avgAliveMsPerLife: 0,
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
      spawnDeaths: 0,
      spawnKillsCommitted: 0,
      noGunDeaths: 0,
      whyYouDied: emptyWhyDied(),
      whyYouDiedExclusive: emptyWhyDiedExclusive(),
      distanceBuckets: emptyBuckets(),
      duelRecordByDistance: emptyDuelRecord(),
      killedByCategories: {},
      avgAliveMsPerLife: 0,
    },
  ];

  const teamAliveSums = [0, 0];
  const teamLivesSums = [0, 0];

  for (const p of activePlayers) {
    const m = metricsMap.get(p.id)!;
    m.kd = m.deaths > 0 ? round2(m.kills / m.deaths) : m.kills;
    m.adr = round2(m.damage / adrDenominator);
    const livesDenom = Math.max(1, m.deaths + 1);
    m.avgAliveMsPerLife = m.aliveMsTotal > 0 ? Math.round(m.aliveMsTotal / livesDenom) : 0;
    const ttkAcc = ttkStatsByPlayer.get(p.id);
    if (ttkAcc) {
      m.avgBulletsToKill = ttkAcc.btkN > 0 ? round2(ttkAcc.btkSum / ttkAcc.btkN) : null;
      m.avgTtkMs = ttkAcc.ttkN > 0 ? Math.round(ttkAcc.ttkSum / ttkAcc.ttkN) : null;
      m.headshotKillPct = ttkAcc.btkN > 0 ? round2((ttkAcc.hsKills / ttkAcc.btkN) * 100) : 0;
    }
    m.perWeaponStats = Array.from(weaponAggByPlayer.get(p.id)?.values() ?? []).sort(
      (a, b) => b.kills - a.kills || b.weaponDamage - a.weaponDamage,
    );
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
    ts.spawnDeaths += m.spawnDeaths;
    ts.spawnKillsCommitted += m.spawnKillsCommitted;
    ts.noGunDeaths += m.noGunDeaths;
    ts.whyYouDied.alone += m.whyYouDied.alone;
    ts.whyYouDied.caughtSprinting += m.whyYouDied.caughtSprinting;
    ts.whyYouDied.mateNearDidntTrade += m.whyYouDied.mateNearDidntTrade;
    ts.whyYouDied.onObjective += m.whyYouDied.onObjective;
    ts.whyYouDied.noGun += m.whyYouDied.noGun;
    ts.whyYouDiedExclusive.spawn += m.whyYouDiedExclusive.spawn;
    ts.whyYouDiedExclusive.noGun += m.whyYouDiedExclusive.noGun;
    ts.whyYouDiedExclusive.caughtSprinting += m.whyYouDiedExclusive.caughtSprinting;
    ts.whyYouDiedExclusive.alone += m.whyYouDiedExclusive.alone;
    ts.whyYouDiedExclusive.onObjective += m.whyYouDiedExclusive.onObjective;
    ts.whyYouDiedExclusive.mateNearDidntTrade += m.whyYouDiedExclusive.mateNearDidntTrade;
    ts.distanceBuckets["<10m"] += m.distanceBuckets["<10m"];
    ts.distanceBuckets["10-25m"] += m.distanceBuckets["10-25m"];
    ts.distanceBuckets[">25m"] += m.distanceBuckets[">25m"];
    for (const db of ["<10m", "10-25m", ">25m"] as const) {
      ts.duelRecordByDistance[db].wins += m.duelRecordByDistance[db].wins;
      ts.duelRecordByDistance[db].losses += m.duelRecordByDistance[db].losses;
    }
    for (const [cat, cnt] of Object.entries(m.killedByCategories)) {
      ts.killedByCategories[cat] = (ts.killedByCategories[cat] ?? 0) + cnt;
    }
    teamAliveSums[p.team] += m.aliveMsTotal;
    teamLivesSums[p.team] += livesDenom;
  }

  for (const ts of teams) {
    ts.kd = ts.deaths > 0 ? round2(ts.kills / ts.deaths) : ts.kills;
    ts.headshotPct = ts.shotsHit > 0 ? round2((ts.headshots / ts.shotsHit) * 100) : 0;
    ts.avgAliveMsPerLife =
      teamAliveSums[ts.team] > 0 && teamLivesSums[ts.team] > 0
        ? Math.round(teamAliveSums[ts.team] / teamLivesSums[ts.team])
        : 0;
  }

  const matrix5v5: HeadToHeadCell[] = Array.from(h2hCounts.entries()).map(([pair, kills]) => {
    const [killerId, victimId] = pair.split("\0");
    return { killerId, victimId, kills };
  });

  return { includeBots, players, teams, matrix5v5, gunfightLogs };
}
