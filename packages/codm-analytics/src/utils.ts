import type { EntitySample, MatchReplayV1, PlayerInfo, TickSample } from "@codm/replay-parser";

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function dist2D(x1: number, z1: number, x2: number, z2: number): number {
  return Math.hypot(x2 - x1, z2 - z1);
}

/**
 * Resolves whether bots should be included by default:
 * - Never includes spectators.
 * - Excludes bots by default unless `explicitIncludeBots` is true,
 *   OR `replay.meta.mode === "training"`,
 *   OR all non-spectator kills in the replay involve bots.
 */
export function shouldIncludeBots(replay: MatchReplayV1, explicitIncludeBots?: boolean): boolean {
  if (explicitIncludeBots !== undefined) {
    return explicitIncludeBots;
  }
  if (replay.meta.mode === "training") {
    return true;
  }
  const playerById = new Map(replay.players.map((p) => [p.id, p]));
  const kills = replay.events.filter((e) => e.type === "kill");
  if (kills.length === 0) {
    const humans = replay.players.filter((p) => !p.isSpectator && !p.isBot);
    const bots = replay.players.filter((p) => !p.isSpectator && p.isBot);
    return humans.length === 0 && bots.length > 0;
  }
  let sawAnyNonSpecKill = false;
  let allBotInvolved = true;
  for (const k of kills) {
    const actor = k.actorId ? playerById.get(k.actorId) : undefined;
    const target = k.targetId ? playerById.get(k.targetId) : undefined;
    if (actor?.isSpectator || target?.isSpectator) continue;
    sawAnyNonSpecKill = true;
    const isBotKill = Boolean(actor?.isBot) || Boolean(target?.isBot);
    if (!isBotKill) {
      allBotInvolved = false;
      break;
    }
  }
  return sawAnyNonSpecKill && allBotInvolved;
}

export function getActivePlayers(replay: MatchReplayV1, includeBots: boolean): PlayerInfo[] {
  return replay.players.filter((p) => !p.isSpectator && (includeBots || !p.isBot));
}

export interface IndexedTicks {
  ticks: TickSample[];
  entityByTick: Map<number, Map<string, EntitySample>>;
}

export function indexTicks(replay: MatchReplayV1): IndexedTicks {
  const ticks = [...replay.ticks].sort((a, b) => a.tMs - b.tMs);
  const entityByTick = new Map<number, Map<string, EntitySample>>();
  for (let i = 0; i < ticks.length; i++) {
    const map = new Map<string, EntitySample>();
    for (const ent of ticks[i].entities) {
      map.set(ent.playerId, ent);
    }
    entityByTick.set(i, map);
  }
  return { ticks, entityByTick };
}

/**
 * Binary search for the tick index closest to `tMs` (preferring `<= tMs` on exact tie or within `maxDeltaMs`).
 */
export function findClosestTickIndex(ticks: TickSample[], tMs: number): number {
  if (ticks.length === 0) return -1;
  let lo = 0;
  let hi = ticks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ticks[mid].tMs < tMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0) {
    const prevDiff = Math.abs(tMs - ticks[lo - 1].tMs);
    const currDiff = Math.abs(ticks[lo].tMs - tMs);
    if (prevDiff <= currDiff) {
      return lo - 1;
    }
  }
  return lo;
}

export function findEntityNearTime(
  indexed: IndexedTicks,
  playerId: string,
  tMs: number,
  maxDeltaMs = 3000,
): EntitySample | undefined {
  const idx = findClosestTickIndex(indexed.ticks, tMs);
  if (idx < 0) return undefined;
  const bestDiff = Math.abs(indexed.ticks[idx].tMs - tMs);
  if (bestDiff <= maxDeltaMs) {
    const hit = indexed.entityByTick.get(idx)?.get(playerId);
    if (hit) return hit;
  }
  // Search outward around idx within maxDeltaMs
  for (let offset = 1; offset <= 15; offset++) {
    const left = idx - offset;
    const right = idx + offset;
    let checked = false;
    if (left >= 0 && Math.abs(indexed.ticks[left].tMs - tMs) <= maxDeltaMs) {
      checked = true;
      const hit = indexed.entityByTick.get(left)?.get(playerId);
      if (hit) return hit;
    }
    if (right < indexed.ticks.length && Math.abs(indexed.ticks[right].tMs - tMs) <= maxDeltaMs) {
      checked = true;
      const hit = indexed.entityByTick.get(right)?.get(playerId);
      if (hit) return hit;
    }
    if (!checked) break;
  }
  return undefined;
}
