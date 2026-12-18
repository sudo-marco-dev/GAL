import {
  lookupOperatorSkill,
  lookupScorestreak,
  lookupWeapon,
  type MatchReplayV1,
  type PlayerInfo,
  type TeamId,
} from "@codm/replay-parser";
import type { SmoothedEntityFrame } from "./telemetry";

export type OperatorSkillHudState = "loading" | "ready" | "active" | "unknown";
export type ScorestreakHudState = "locked" | "ready" | "active" | "used";

export interface BroadcastScorestreakSlot {
  itemId: number;
  name: string;
  shortLabel: string;
  cost: number;
  state: ScorestreakHudState;
  progressPct: number;
}

export interface BroadcastPlayerSnapshot {
  player: PlayerInfo;
  slot: number;
  ign: string;
  team: TeamId;
  alive: boolean;
  hp: number;
  kills: number;
  deaths: number;
  combo: number;
  hillTimeSec: number;
  lifeScore: number;
  weaponId?: number;
  weaponName: string;
  weaponCategory: string;
  ammoInMag?: number;
  ammoReserve?: number;
  operatorSkill: {
    id?: number;
    name: string;
    shortLabel: string;
    chargePct: number | null;
    state: OperatorSkillHudState;
  };
  scorestreaks: BroadcastScorestreakSlot[];
}

interface PlayerHudTimeline {
  player: PlayerInfo;
  killTimes: number[];
  deathTimes: number[];
  lifeResetTimes: number[];
  hillCumMs: Array<[number, number]>;
  opCharges: Array<[number, number]>;
  opActiveIntervals: Array<[number, number]>;
  opFallbackId?: number;
  streakScores: Array<[number, number]>;
  equippedStreakIds: number[];
  streakUsedTimes: Map<number, number[]>;
  streakActiveIntervals: Map<number, Array<[number, number]>>;
}

export interface BroadcastHudIndex {
  replayHash: string;
  playersById: Map<string, PlayerHudTimeline>;
  matchTargetScore: number;
}

function upperBound(arr: number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function latestTupleValue(arr: Array<[number, number]>, tMs: number): number | null {
  if (arr.length === 0) return null;
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid][0] <= tMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? arr[ans][1] : null;
}

function isInIntervals(intervals: Array<[number, number]>, tMs: number): boolean {
  for (let i = 0; i < intervals.length; i++) {
    const [a, b] = intervals[i];
    if (tMs >= a && tMs <= b) return true;
  }
  return false;
}

function mergeIntervals(raw: Array<[number, number]>, bridgeGapMs = 1500): Array<[number, number]> {
  if (raw.length === 0) return [];
  const sorted = [...raw].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = out[out.length - 1];
    const [s, e] = sorted[i];
    if (s <= prev[1] + bridgeGapMs) {
      prev[1] = Math.max(prev[1], e);
    } else {
      out.push([s, e]);
    }
  }
  return out;
}

export function buildBroadcastHudIndex(replay: MatchReplayV1): BroadcastHudIndex {
  const playersById = new Map<string, PlayerHudTimeline>();
  const combatants = replay.players.filter((p) => !p.isSpectator);

  const roundResetTimes = replay.rounds
    .filter((r) => replay.meta.mode === "snd" || replay.meta.mode === "control")
    .map((r) => r.startMs);

  const hillByLabel = new Map<string, { x: number; z: number; radiusM: number }>();
  for (const h of replay.hills ?? []) {
    hillByLabel.set(h.label, { x: h.x, z: h.z, radiusM: h.radiusM });
  }

  for (const p of combatants) {
    playersById.set(p.id, {
      player: p,
      killTimes: [],
      deathTimes: [],
      lifeResetTimes: [...roundResetTimes],
      hillCumMs: [],
      opCharges: replay.operatorChargeTracks?.[p.id] ?? [],
      opActiveIntervals: [],
      opFallbackId: p.equippedOperatorSkillId,
      streakScores: replay.streakScoreTracks?.[p.id] ?? [],
      equippedStreakIds: [...(p.equippedScorestreaks ?? [])],
      streakUsedTimes: new Map(),
      streakActiveIntervals: new Map(),
    });
  }

  const rawOpWindowsByPlayer = new Map<string, Array<[number, number]>>();
  const rawStreakWindowsByPlayer = new Map<string, Map<number, Array<[number, number]>>>();

  for (const ev of replay.events) {
    if (ev.type === "kill") {
      if (ev.actorId) {
        const tl = playersById.get(ev.actorId);
        if (tl) tl.killTimes.push(ev.tMs);
      }
      if (ev.targetId) {
        const tl = playersById.get(ev.targetId);
        if (tl) {
          tl.deathTimes.push(ev.tMs);
          tl.lifeResetTimes.push(ev.tMs);
        }
      }
      if (ev.actorId && ev.weaponId !== undefined) {
        const w = lookupWeapon(ev.weaponId);
        const tl = playersById.get(ev.actorId);
        if (tl) {
          if (w.category === "Operator") {
            if (tl.opFallbackId === undefined) tl.opFallbackId = ev.weaponId;
            const list = rawOpWindowsByPlayer.get(ev.actorId) ?? [];
            list.push([Math.max(0, ev.tMs - 800), ev.tMs + 1200]);
            rawOpWindowsByPlayer.set(ev.actorId, list);
          } else if (w.category === "Scorestreak") {
            if (!tl.equippedStreakIds.includes(ev.weaponId) && tl.equippedStreakIds.length < 3) {
              tl.equippedStreakIds.push(ev.weaponId);
            }
            const used = tl.streakUsedTimes.get(ev.weaponId) ?? [];
            used.push(ev.tMs);
            tl.streakUsedTimes.set(ev.weaponId, used);
            const map = rawStreakWindowsByPlayer.get(ev.actorId) ?? new Map();
            const list = map.get(ev.weaponId) ?? [];
            list.push([Math.max(0, ev.tMs - 1500), ev.tMs + 2500]);
            map.set(ev.weaponId, list);
            rawStreakWindowsByPlayer.set(ev.actorId, map);
          }
        }
      }
    } else if (ev.type === "death" && ev.actorId) {
      const tl = playersById.get(ev.actorId);
      if (tl) {
        tl.deathTimes.push(ev.tMs);
        tl.lifeResetTimes.push(ev.tMs);
      }
    }
  }

  for (const util of replay.utilityProjectiles ?? []) {
    if (!util.ownerId) continue;
    const tl = playersById.get(util.ownerId);
    if (!tl) continue;
    if (util.kind === "operator") {
      if (tl.opFallbackId === undefined) tl.opFallbackId = util.itemId;
      const list = rawOpWindowsByPlayer.get(util.ownerId) ?? [];
      list.push([util.spawnMs, util.detonateMs ?? util.landMs ?? util.spawnMs + 4000]);
      rawOpWindowsByPlayer.set(util.ownerId, list);
    } else if (util.kind === "scorestreak") {
      if (!tl.equippedStreakIds.includes(util.itemId) && tl.equippedStreakIds.length < 3) {
        tl.equippedStreakIds.push(util.itemId);
      }
      const used = tl.streakUsedTimes.get(util.itemId) ?? [];
      used.push(util.spawnMs);
      tl.streakUsedTimes.set(util.itemId, used);
      const map = rawStreakWindowsByPlayer.get(util.ownerId) ?? new Map();
      const list = map.get(util.itemId) ?? [];
      list.push([util.spawnMs, util.detonateMs ?? util.landMs ?? util.spawnMs + 5000]);
      map.set(util.itemId, list);
      rawStreakWindowsByPlayer.set(util.ownerId, map);
    }
  }

  // Scan ticks once for:
  // 1) Operator Skill (110xx) & Scorestreak (60000xxx) held weapon intervals
  // 2) Cumulative Hardpoint Hill Time (TIME Xs) per player
  const hillRunningMs = new Map<string, number>();
  let rotIdx = 0;
  const hpRounds = replay.meta.mode === "hardpoint" ? replay.rounds : [];

  for (let ti = 0; ti < replay.ticks.length; ti++) {
    const tk = replay.ticks[ti];
    const nextTMs = ti + 1 < replay.ticks.length ? replay.ticks[ti + 1].tMs : tk.tMs + 50;
    const dtMs = Math.max(0, Math.min(250, nextTMs - tk.tMs));

    let activeHill: { x: number; z: number; radiusM: number } | undefined;
    if (hpRounds.length > 0 && hillByLabel.size > 0) {
      while (rotIdx + 1 < hpRounds.length && tk.tMs >= hpRounds[rotIdx].endMs) {
        rotIdx++;
      }
      const rot = hpRounds[rotIdx];
      const unlockMs = rot.unlockMs ?? rot.startMs;
      if (rot && tk.tMs >= unlockMs && tk.tMs <= rot.endMs) {
        activeHill = hillByLabel.get(rot.label);
      }
    }

    for (const ent of tk.entities) {
      const tl = playersById.get(ent.playerId);
      if (!tl) continue;

      if (ent.weaponId !== undefined) {
        if ((ent.weaponId >= 11_000_000 && ent.weaponId < 11_100_000) || ent.weaponId === 40400001) {
          if (tl.opFallbackId === undefined) tl.opFallbackId = ent.weaponId;
          const list = rawOpWindowsByPlayer.get(ent.playerId) ?? [];
          list.push([tk.tMs, tk.tMs + 100]);
          rawOpWindowsByPlayer.set(ent.playerId, list);
        } else if (ent.weaponId >= 60_000_000 && ent.weaponId < 61_000_000) {
          if (!tl.equippedStreakIds.includes(ent.weaponId) && tl.equippedStreakIds.length < 3) {
            tl.equippedStreakIds.push(ent.weaponId);
          }
          const map = rawStreakWindowsByPlayer.get(ent.playerId) ?? new Map();
          const list = map.get(ent.weaponId) ?? [];
          list.push([tk.tMs, tk.tMs + 100]);
          map.set(ent.weaponId, list);
          rawStreakWindowsByPlayer.set(ent.playerId, map);
        }
      }

      if (activeHill && ent.alive && dtMs > 0) {
        const dist = Math.hypot(ent.x - activeHill.x, ent.z - activeHill.z);
        if (dist <= activeHill.radiusM + 1.25) {
          const prev = hillRunningMs.get(ent.playerId) ?? 0;
          const next = prev + dtMs;
          hillRunningMs.set(ent.playerId, next);
          const lastEntry = tl.hillCumMs[tl.hillCumMs.length - 1];
          if (!lastEntry || Math.floor(next / 1000) !== Math.floor(lastEntry[1] / 1000)) {
            tl.hillCumMs.push([tk.tMs, next]);
          }
        }
      }
    }
  }

  for (const [pid, tl] of playersById.entries()) {
    tl.killTimes.sort((a, b) => a - b);
    tl.deathTimes.sort((a, b) => a - b);
    tl.lifeResetTimes.sort((a, b) => a - b);
    tl.opActiveIntervals = mergeIntervals(rawOpWindowsByPlayer.get(pid) ?? [], 1200);
    const sMap = rawStreakWindowsByPlayer.get(pid);
    if (sMap) {
      for (const [itemId, wins] of sMap.entries()) {
        tl.streakActiveIntervals.set(itemId, mergeIntervals(wins, 1500));
      }
    }
    for (const arr of tl.streakUsedTimes.values()) {
      arr.sort((a, b) => a - b);
    }
  }

  const defaultTarget =
    replay.meta.mode === "hardpoint"
      ? 250
      : replay.meta.mode === "snd"
        ? Math.max(replay.meta.finalScore[0], replay.meta.finalScore[1], 7)
        : replay.meta.mode === "control"
          ? Math.max(replay.meta.finalScore[0], replay.meta.finalScore[1], 3)
          : replay.meta.scoreLimit ?? 250;

  return {
    replayHash: replay.meta.replayHash,
    playersById,
    matchTargetScore:
      replay.meta.scoreLimit && replay.meta.scoreLimit >= 150 && replay.meta.mode === "hardpoint"
        ? replay.meta.scoreLimit
        : defaultTarget,
  };
}

export function evaluateBroadcastHudAtTime(
  index: BroadcastHudIndex,
  frames: SmoothedEntityFrame[],
  tMs: number,
): Map<string, BroadcastPlayerSnapshot> {
  const frameById = new Map<string, SmoothedEntityFrame>(frames.map((f) => [f.player.id, f]));
  const out = new Map<string, BroadcastPlayerSnapshot>();

  for (const [pid, tl] of index.playersById.entries()) {
    const f = frameById.get(pid);
    const kills = upperBound(tl.killTimes, tMs);
    const deaths = upperBound(tl.deathTimes, tMs);

    const resetIdx = upperBound(tl.lifeResetTimes, tMs);
    const lastResetMs = resetIdx > 0 ? tl.lifeResetTimes[resetIdx - 1] : -1;
    const killsAtReset = lastResetMs >= 0 ? upperBound(tl.killTimes, lastResetMs) : 0;
    const combo = Math.max(0, kills - killsAtReset);

    const hillMs = latestTupleValue(tl.hillCumMs, tMs) ?? 0;
    const hillTimeSec = Math.floor(hillMs / 1000);

    const curStreakScore = latestTupleValue(tl.streakScores, tMs) ?? 0;
    const baseStreakScore =
      lastResetMs >= 0 ? (latestTupleValue(tl.streakScores, lastResetMs) ?? 0) : 0;
    const lifeScore = Math.max(0, curStreakScore - baseStreakScore);

    const heldWeaponId = f?.weaponId ?? tl.player.weaponLoadouts[0];
    const resolvedWeapon =
      heldWeaponId !== undefined
        ? lookupWeapon(heldWeaponId)
        : { id: 0, name: "Loadout", category: "AR" as const };

    // Operator skill state
    const opInfo =
      tl.opFallbackId !== undefined
        ? lookupOperatorSkill(tl.opFallbackId)
        : { id: 0, name: "Operator Skill", shortLabel: "OS", maxCharge: 200000 };
    const isOpActive = isInIntervals(tl.opActiveIntervals, tMs);
    const rawCharge = latestTupleValue(tl.opCharges, tMs);
    let opState: OperatorSkillHudState = "unknown";
    if (isOpActive) {
      opState = "active";
    } else if (rawCharge !== null) {
      opState = rawCharge >= 99 ? "ready" : "loading";
    }

    // Scorestreaks state
    const scorestreaks: BroadcastScorestreakSlot[] = tl.equippedStreakIds.slice(0, 3).map((itemId) => {
      const meta = lookupScorestreak(itemId);
      const isActive = isInIntervals(tl.streakActiveIntervals.get(itemId) ?? [], tMs);
      const usedTimes = tl.streakUsedTimes.get(itemId) ?? [];
      const usedInLife = lastResetMs >= 0
        ? usedTimes.some((ut) => ut > lastResetMs && ut <= tMs)
        : usedTimes.some((ut) => ut <= tMs);

      let state: ScorestreakHudState = "locked";
      let progressPct = tl.streakScores.length > 0 ? Math.min(99, Math.round((lifeScore / meta.cost) * 100)) : 0;
      if (isActive) {
        state = "active";
        progressPct = 100;
      } else if (usedInLife) {
        state = "used";
        progressPct = 0;
      } else if (tl.streakScores.length > 0 && lifeScore >= meta.cost) {
        state = "ready";
        progressPct = 100;
      }

      return {
        itemId,
        name: meta.name,
        shortLabel: meta.shortLabel,
        cost: meta.cost,
        state,
        progressPct,
      };
    });

    out.set(pid, {
      player: tl.player,
      slot: tl.player.slot,
      ign: tl.player.ign,
      team: tl.player.team,
      alive: f ? f.alive : true,
      hp: f ? Math.max(0, Math.min(100, Math.round(f.hp))) : 100,
      kills,
      deaths,
      combo,
      hillTimeSec,
      lifeScore,
      weaponId: heldWeaponId,
      weaponName: resolvedWeapon.name,
      weaponCategory: resolvedWeapon.category,
      ammoInMag: f?.ammoInMag,
      ammoReserve: f?.ammoReserve,
      operatorSkill: {
        id: tl.opFallbackId,
        name: opInfo.name,
        shortLabel: opInfo.shortLabel,
        chargePct: rawCharge,
        state: opState,
      },
      scorestreaks,
    });
  }

  return out;
}
