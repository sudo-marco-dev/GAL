import type { AffineMatrix } from "@codm/analytics";
import {
  lookupWeapon,
  type EntitySample,
  type GameMode,
  type MatchReplayV1,
  type PlayerInfo,
  type PlayerStance,
  type ReplayEvent,
  type TeamId,
  type TickSample,
} from "@codm/replay-parser";

export interface InterpolatedEntity extends EntitySample {
  player: PlayerInfo;
}

export interface SmoothedEntityFrame extends InterpolatedEntity {
  isEstimated: boolean;
  stale: number;
  hasFreshView: boolean;
  isMeleeOut: boolean;
  isSprinting: boolean;
  elevation: "upper" | "level" | "lower";
  yOffsetM: number;
  weaponName?: string;
  spawnPopMs?: number;
}

export interface GsnTrackSegment {
  t0: number;
  t1: number;
  xs: Float32Array;
  zs: Float32Array;
  ys: Float32Array;
  est: Uint8Array;
}

export interface PlayerStateKeyframe {
  tMs: number;
  hp: number;
  weaponId?: number;
  stance?: PlayerStance;
  vy?: number;
  ammoInMag?: number;
  ammoReserve?: number;
}

export interface ViewKeyframe {
  tMs: number;
  yawDeg: number;
}

export interface SmoothTrailPoint {
  x: number;
  z: number;
  estimated: boolean;
}

export interface SmoothMotionCache {
  replayHash: string;
  medianY: number;
  segmentsByPlayer: Map<string, GsnTrackSegment[]>;
  viewTracksByPlayer: Map<string, ViewKeyframe[]>;
  stateFramesByPlayer: Map<string, PlayerStateKeyframe[]>;
  deathTimesByPlayer: Map<string, number[]>;
  spawnTimesByPlayer: Map<string, number[]>;
}

export interface LiveMatchHudState {
  score0: number;
  score1: number;
  phaseLabel: string;
  subLabel: string;
  countdownSec: number | null;
  holderTeam: TeamId | null;
  isContested: boolean;
  isRotating: boolean;
  lives0?: number;
  lives1?: number;
  zoneAProgressPct?: number;
  zoneBProgressPct?: number;
  zoneACaptured?: boolean;
  zoneBCaptured?: boolean;
}

export function formatClockMs(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  const totalSec = Math.floor(clamped / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const tenths = Math.floor((clamped % 1000) / 100);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function formatSignedMatchClockMs(ms: number, liveStartMs = 0): string {
  if (liveStartMs > 0 && ms < liveStartMs) {
    const remMs = Math.max(0, liveStartMs - ms);
    const totalSec = Math.ceil(remMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `-${mins}:${String(secs).padStart(2, "0")}`;
  }
  return formatClockMs(Math.max(0, ms - liveStartMs));
}

export function formatDurationCompact(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

export function formatModeLabel(mode: GameMode): string {
  switch (mode) {
    case "hardpoint":
      return "Hardpoint";
    case "snd":
      return "Search & Destroy";
    case "control":
      return "Control";
    case "training":
      return "Training";
    default:
      return "Unknown";
  }
}

export function lerpAngleDeg(a: number, b: number, t: number): number {
  const diff = ((((b - a) % 360) + 540) % 360) - 180;
  return (a + diff * t + 360) % 360;
}

export function findTickBracket(
  ticks: TickSample[],
  tMs: number,
): { prevIdx: number; nextIdx: number; alpha: number } {
  if (ticks.length === 0) {
    return { prevIdx: -1, nextIdx: -1, alpha: 0 };
  }
  if (tMs <= ticks[0].tMs) {
    return { prevIdx: 0, nextIdx: 0, alpha: 0 };
  }
  const last = ticks.length - 1;
  if (tMs >= ticks[last].tMs) {
    return { prevIdx: last, nextIdx: last, alpha: 0 };
  }

  let lo = 0;
  let hi = last;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const midT = ticks[mid].tMs;
    if (midT === tMs) {
      return { prevIdx: mid, nextIdx: mid, alpha: 0 };
    }
    if (midT < tMs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const prevIdx = Math.max(0, hi);
  const nextIdx = Math.min(last, lo);
  const span = ticks[nextIdx].tMs - ticks[prevIdx].tMs;
  const alpha = span > 0 ? Math.min(1, Math.max(0, (tMs - ticks[prevIdx].tMs) / span)) : 0;
  return { prevIdx, nextIdx, alpha };
}

export function interpolateEntitiesAtTime(
  replay: MatchReplayV1,
  tMs: number,
  playerMap: Map<string, PlayerInfo>,
): InterpolatedEntity[] {
  const { ticks } = replay;
  if (ticks.length === 0) return [];

  const { prevIdx, nextIdx, alpha } = findTickBracket(ticks, tMs);
  if (prevIdx < 0) return [];

  const prevTick = ticks[prevIdx];
  const nextTick = ticks[nextIdx];
  const nextByPlayer = new Map(nextTick.entities.map((e) => [e.playerId, e]));
  const result: InterpolatedEntity[] = [];
  const seen = new Set<string>();

  for (const e0 of prevTick.entities) {
    const player = playerMap.get(e0.playerId);
    if (!player || player.isSpectator) continue;
    seen.add(e0.playerId);
    const e1 = nextByPlayer.get(e0.playerId);
    if (!e1 || prevIdx === nextIdx || alpha === 0) {
      result.push({ ...e0, player });
      continue;
    }

    // Avoid interpolating across sudden respawn teleports (> 20m in one tick)
    const jumpDist = Math.hypot(e1.x - e0.x, e1.z - e0.z);
    if (!e0.alive || !e1.alive || jumpDist > 20) {
      result.push({ ...(alpha >= 0.5 ? e1 : e0), player });
    } else {
      result.push({
        playerId: e0.playerId,
        x: e0.x + (e1.x - e0.x) * alpha,
        y: e0.y + (e1.y - e0.y) * alpha,
        z: e0.z + (e1.z - e0.z) * alpha,
        yawDeg: lerpAngleDeg(e0.yawDeg, e1.yawDeg, alpha),
        hp: Math.round(e0.hp + (e1.hp - e0.hp) * alpha),
        alive: e0.alive,
        weaponId: e1.weaponId ?? e0.weaponId,
        player,
      });
    }
  }

  for (const e1 of nextTick.entities) {
    if (seen.has(e1.playerId)) continue;
    const player = playerMap.get(e1.playerId);
    if (!player || player.isSpectator) continue;
    result.push({ ...e1, player });
  }

  return result;
}

export function extractPlayerTrails(
  replay: MatchReplayV1,
  tMs: number,
  windowMs = 6000,
): Map<string, Array<{ x: number; z: number }>> {
  const trails = new Map<string, Array<{ x: number; z: number }>>();
  const startMs = Math.max(0, tMs - windowMs);
  for (const tick of replay.ticks) {
    if (tick.tMs < startMs) continue;
    if (tick.tMs > tMs) break;
    for (const ent of tick.entities) {
      if (!ent.alive) continue;
      let pts = trails.get(ent.playerId);
      if (!pts) {
        pts = [];
        trails.set(ent.playerId, pts);
      }
      const last = pts[pts.length - 1];
      // Reset trail on respawn teleport
      if (last && Math.hypot(ent.x - last.x, ent.z - last.z) > 20) {
        pts.length = 0;
      }
      pts.push({ x: ent.x, z: ent.z });
    }
  }
  return trails;
}

export function resolveBombStateAtTime(
  events: ReplayEvent[],
  tMs: number,
  roundStartMs: number,
  roundEndMs: number,
): {
  carrierId: string | null;
  planted: { x: number; z: number; tMs: number } | null;
  defused: boolean;
} {
  let carrierId: string | null = null;
  let planted: { x: number; z: number; tMs: number } | null = null;
  let defused = false;

  for (const ev of events) {
    if (ev.tMs < roundStartMs || ev.tMs > Math.min(tMs, roundEndMs)) continue;
    if (ev.type === "bomb_pickup" && ev.actorId) {
      carrierId = ev.actorId;
    } else if (ev.type === "bomb_plant") {
      carrierId = null;
      if (ev.x !== undefined && ev.z !== undefined) {
        planted = { x: ev.x, z: ev.z, tMs: ev.tMs };
      }
    } else if (ev.type === "bomb_defuse") {
      defused = true;
      planted = null;
    } else if (ev.type === "kill" && ev.targetId && ev.targetId === carrierId) {
      carrierId = null;
    }
  }

  return { carrierId, planted, defused };
}

const TRACK_GRID_MS = 100; // 0.1 s uniform grid (matches GSN _0x2e2ac4 = 0.1)
const TRACK_MAX_GAP_MS = 10_000;
const TRACK_EST_SPAN_MS = 1_500;
const STALE_FADE_MS = 8_000;
const STALE_HIDE_MS = 12_000;
const VIEW_MAX_AGE_MS = 1_500;
const VIEW_LERP_MAX_GAP_MS = 400;

interface RawSparsePoint {
  tMs: number;
  x: number;
  z: number;
  y: number;
}

function isMeleeWeaponId(weaponId: number | undefined): boolean {
  if (!weaponId || weaponId <= 0) return false;
  if (lookupWeapon(weaponId).category === "Melee") return true;
  return String(weaponId).startsWith("107");
}

function evalElevation(y: number, medianY: number): {
  elevation: "upper" | "level" | "lower";
  yOffsetM: number;
} {
  const yOffsetM = y - medianY;
  return {
    elevation: yOffsetM >= 1.45 ? "upper" : yOffsetM <= -1.45 ? "lower" : "level",
    yOffsetM,
  };
}

function buildTrackSegmentsForPlayer(
  rawPoints: RawSparsePoint[],
  deathTimes: number[],
  roundBreakTimes: number[],
): GsnTrackSegment[] {
  if (rawPoints.length === 0) return [];

  const groups: RawSparsePoint[][] = [];
  let current: RawSparsePoint[] = [];
  let deathPtr = 0;

  for (let i = 0; i < rawPoints.length; i++) {
    const cur = rawPoints[i];
    const prev = current[current.length - 1];
    let shouldBreak = false;

    if (prev) {
      while (deathPtr < deathTimes.length && deathTimes[deathPtr] < prev.tMs - 50) {
        deathPtr++;
      }
      if (
        deathPtr < deathTimes.length &&
        deathTimes[deathPtr] >= prev.tMs - 50 &&
        deathTimes[deathPtr] < cur.tMs - 50
      ) {
        shouldBreak = true;
      }

      if (!shouldBreak) {
        const dtMs = cur.tMs - prev.tMs;
        const distM = Math.hypot(cur.x - prev.x, cur.z - prev.z);
        if (dtMs > TRACK_MAX_GAP_MS || distM > 9.0 + 7.0 * (dtMs / 1000)) {
          shouldBreak = true;
        }
      }

      if (!shouldBreak && roundBreakTimes.length > 0) {
        for (let r = 0; r < roundBreakTimes.length; r++) {
          const rb = roundBreakTimes[r];
          if (rb > prev.tMs && rb <= cur.tMs) {
            shouldBreak = true;
            break;
          }
          if (rb > cur.tMs) break;
        }
      }
    }

    if (shouldBreak && current.length > 0) {
      groups.push(current);
      current = [];
    }
    current.push(cur);
  }
  if (current.length > 0) {
    groups.push(current);
  }

  return groups
    .filter((g) => g.length > 0)
    .map((g) => {
      const t0 = g[0].tMs;
      const lastT = g[g.length - 1].tMs;
      const n = Math.max(1, Math.round((lastT - t0) / TRACK_GRID_MS) + 1);
      const xs = new Float32Array(n);
      const zs = new Float32Array(n);
      const ys = new Float32Array(n);
      const est = new Uint8Array(n);

      let rawIdx = 0;
      for (let k = 0; k < n; k++) {
        const tg = t0 + k * TRACK_GRID_MS;
        while (rawIdx < g.length - 2 && g[rawIdx + 1].tMs <= tg) {
          rawIdx++;
        }
        const p0 = g[rawIdx];
        const p1 = g[Math.min(rawIdx + 1, g.length - 1)];
        const u =
          p1.tMs > p0.tMs ? Math.max(0, Math.min(1, (tg - p0.tMs) / (p1.tMs - p0.tMs))) : 0;

        xs[k] = p0.x + (p1.x - p0.x) * u;
        zs[k] = p0.z + (p1.z - p0.z) * u;
        ys[k] = u < 0.5 ? p0.y : p1.y;

        const nearestDt = Math.min(Math.abs(tg - p0.tMs), Math.abs(p1.tMs - tg));
        est[k] =
          p1.tMs - p0.tMs > TRACK_EST_SPAN_MS && nearestDt > 750 ? 1 : 0;
      }

      // GSN exact single 5-tap [1, 2, 3, 2, 1] / 9 triangular smoothing kernel
      const sxs = xs.slice();
      const szs = zs.slice();
      for (let k = 2; k < n - 2; k++) {
        sxs[k] =
          (xs[k - 2] + 2 * xs[k - 1] + 3 * xs[k] + 2 * xs[k + 1] + xs[k + 2]) / 9;
        szs[k] =
          (zs[k - 2] + 2 * zs[k - 1] + 3 * zs[k] + 2 * zs[k + 1] + zs[k + 2]) / 9;
      }

      return {
        t0,
        t1: t0 + (n - 1) * TRACK_GRID_MS,
        xs: sxs,
        zs: szs,
        ys,
        est,
      };
    });
}

function evaluateSegmentAtTime(
  seg: GsnTrackSegment,
  tMs: number,
): { x: number; z: number; y: number; speedMs: number; isEstimated: boolean } {
  const n = seg.xs.length;
  if (n === 0) {
    return { x: 0, z: 0, y: 0, speedMs: 0, isEstimated: false };
  }
  if (tMs <= seg.t0 || n === 1) {
    const speedMs =
      n > 1
        ? (Math.hypot(seg.xs[1] - seg.xs[0], seg.zs[1] - seg.zs[0]) * 1000) / TRACK_GRID_MS
        : 0;
    return {
      x: seg.xs[0],
      z: seg.zs[0],
      y: seg.ys[0],
      speedMs,
      isEstimated: Boolean(seg.est[0]),
    };
  }
  if (tMs >= seg.t1) {
    const last = n - 1;
    const speedMs =
      n > 1
        ? (Math.hypot(seg.xs[last] - seg.xs[last - 1], seg.zs[last] - seg.zs[last - 1]) * 1000) /
          TRACK_GRID_MS
        : 0;
    return {
      x: seg.xs[last],
      z: seg.zs[last],
      y: seg.ys[last],
      speedMs,
      isEstimated: Boolean(seg.est[last]),
    };
  }

  const posF = (tMs - seg.t0) / TRACK_GRID_MS;
  const idx = Math.min(n - 1, Math.max(0, Math.floor(posF)));
  const frac = posF - idx;
  const nextIdx = Math.min(n - 1, idx + 1);
  const dx = seg.xs[nextIdx] - seg.xs[idx];
  const dz = seg.zs[nextIdx] - seg.zs[idx];
  return {
    x: seg.xs[idx] + dx * frac,
    z: seg.zs[idx] + dz * frac,
    y: seg.ys[frac < 0.5 ? idx : nextIdx],
    speedMs: (Math.hypot(dx, dz) * 1000) / TRACK_GRID_MS,
    isEstimated: Boolean(seg.est[idx] && seg.est[nextIdx]),
  };
}

export function buildSmoothMotionTracks(replay: MatchReplayV1): SmoothMotionCache {
  const playerIds = new Set(replay.players.filter((p) => !p.isSpectator).map((p) => p.id));
  const deathTimesByPlayer = new Map<string, number[]>();
  const spawnTimesByPlayer = new Map<string, number[]>();
  const stateFramesByPlayer = new Map<string, PlayerStateKeyframe[]>();
  const tickRawPosByPlayer = new Map<string, RawSparsePoint[]>();
  const tickRawViewByPlayer = new Map<string, ViewKeyframe[]>();
  const roundBreakTimes =
    replay.meta.mode === "snd" || replay.meta.mode === "control"
      ? replay.rounds
          .map((r) => r.startMs)
          .filter((t) => t > 0)
          .sort((a, b) => a - b)
      : [];
  const yValues: number[] = [];

  for (const ev of replay.events) {
    if (ev.type === "kill" && ev.targetId) {
      let arr = deathTimesByPlayer.get(ev.targetId);
      if (!arr) {
        arr = [];
        deathTimesByPlayer.set(ev.targetId, arr);
      }
      arr.push(ev.tMs);
    } else if (ev.type === "spawn" && ev.actorId) {
      let sp = spawnTimesByPlayer.get(ev.actorId);
      if (!sp) {
        sp = [];
        spawnTimesByPlayer.set(ev.actorId, sp);
      }
      sp.push(ev.tMs);
    }
  }

  const prevAliveByPlayer = new Map<string, boolean>();
  for (const tk of replay.ticks) {
    for (const ent of tk.entities) {
      if (!playerIds.has(ent.playerId)) continue;
      const wasAlive = prevAliveByPlayer.get(ent.playerId);
      if (wasAlive === true && !ent.alive) {
        let arr = deathTimesByPlayer.get(ent.playerId);
        if (!arr) {
          arr = [];
          deathTimesByPlayer.set(ent.playerId, arr);
        }
        if (!arr.some((d) => Math.abs(d - tk.tMs) <= 600)) {
          arr.push(tk.tMs);
        }
      }
      prevAliveByPlayer.set(ent.playerId, ent.alive);

      if (ent.alive && Number.isFinite(ent.y)) {
        yValues.push(ent.y);
      }

      if (ent.alive) {
        let sf = stateFramesByPlayer.get(ent.playerId);
        if (!sf) {
          sf = [];
          stateFramesByPlayer.set(ent.playerId, sf);
        }
        const prevSf = sf[sf.length - 1];
        if (
          !prevSf ||
          prevSf.hp !== ent.hp ||
          prevSf.weaponId !== ent.weaponId ||
          prevSf.stance !== ent.stance ||
          prevSf.vy !== ent.vy ||
          prevSf.ammoInMag !== ent.ammoInMag ||
          prevSf.ammoReserve !== ent.ammoReserve
        ) {
          sf.push({
            tMs: tk.tMs,
            hp: ent.hp,
            weaponId: ent.weaponId,
            stance: ent.stance,
            vy: ent.vy,
            ammoInMag: ent.ammoInMag,
            ammoReserve: ent.ammoReserve,
          });
        }
      }

      if (ent.alive && ent.carried !== true) {
        let rp = tickRawPosByPlayer.get(ent.playerId);
        if (!rp) {
          rp = [];
          tickRawPosByPlayer.set(ent.playerId, rp);
        }
        const prev = rp[rp.length - 1];
        if (!prev) {
          rp.push({ tMs: tk.tMs, x: ent.x, z: ent.z, y: ent.y });
        } else if (tk.tMs - prev.tMs >= 20) {
          const sameCoord =
            ent.carried !== false &&
            tk.tMs - prev.tMs < 650 &&
            Math.hypot(ent.x - prev.x, ent.z - prev.z) <= 0.01 &&
            Math.abs(ent.y - prev.y) <= 0.01;
          if (!sameCoord) {
            rp.push({ tMs: tk.tMs, x: ent.x, z: ent.z, y: ent.y });
          }
        }

        let rv = tickRawViewByPlayer.get(ent.playerId);
        if (!rv) {
          rv = [];
          tickRawViewByPlayer.set(ent.playerId, rv);
        }
        if (rv.length === 0 || tk.tMs - rv[rv.length - 1].tMs >= 20) {
          rv.push({ tMs: tk.tMs, yawDeg: ent.yawDeg });
        }
      }
    }
  }

  for (const [pid, arr] of deathTimesByPlayer.entries()) {
    deathTimesByPlayer.set(pid, [...arr].sort((a, b) => a - b));
  }
  for (const [pid, arr] of spawnTimesByPlayer.entries()) {
    spawnTimesByPlayer.set(pid, [...arr].sort((a, b) => a - b));
  }

  if (replay.posTracks) {
    for (const pts of Object.values(replay.posTracks)) {
      for (const pt of pts) {
        if (Number.isFinite(pt[3])) {
          yValues.push(pt[3]);
        }
      }
    }
  }

  yValues.sort((a, b) => a - b);
  const medianY = yValues.length > 0 ? yValues[Math.floor(yValues.length / 2)] : 0;

  const segmentsByPlayer = new Map<string, GsnTrackSegment[]>();
  const viewTracksByPlayer = new Map<string, ViewKeyframe[]>();

  for (const pid of playerIds) {
    const rawFromTracks = replay.posTracks?.[pid];
    const sparsePoints: RawSparsePoint[] =
      rawFromTracks && rawFromTracks.length > 0
        ? rawFromTracks.map(([tMs, x, z, y]) => ({ tMs, x, z, y }))
        : (tickRawPosByPlayer.get(pid) ?? []);

    const deaths = deathTimesByPlayer.get(pid) ?? [];
    segmentsByPlayer.set(pid, buildTrackSegmentsForPlayer(sparsePoints, deaths, roundBreakTimes));

    const viewFromTracks = replay.viewTracks?.[pid];
    const views: ViewKeyframe[] =
      viewFromTracks && viewFromTracks.length > 0
        ? viewFromTracks.map(([tMs, yawDeg]) => ({ tMs, yawDeg }))
        : (tickRawViewByPlayer.get(pid) ?? []);
    viewTracksByPlayer.set(pid, views);
  }

  return {
    replayHash: replay.meta.replayHash,
    medianY,
    segmentsByPlayer,
    viewTracksByPlayer,
    stateFramesByPlayer,
    deathTimesByPlayer,
    spawnTimesByPlayer,
  };
}

function findFrameBracket<T extends { tMs: number }>(frames: T[], tMs: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].tMs <= tMs) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function evaluateViewAt(
  views: ViewKeyframe[],
  tMs: number,
  fallbackYaw = 0,
): { yawDeg: number; hasFreshView: boolean } {
  if (views.length === 0) {
    return { yawDeg: fallbackYaw, hasFreshView: false };
  }
  if (tMs < views[0].tMs) {
    if (views[0].tMs - tMs <= VIEW_MAX_AGE_MS) {
      return { yawDeg: views[0].yawDeg, hasFreshView: true };
    }
    return { yawDeg: views[0].yawDeg, hasFreshView: false };
  }

  const idx = findFrameBracket(views, tMs);
  const v0 = views[idx];
  const age = tMs - v0.tMs;
  if (age > VIEW_MAX_AGE_MS) {
    return { yawDeg: v0.yawDeg, hasFreshView: false };
  }

  const v1 = views[idx + 1];
  if (v1 && v1.tMs > v0.tMs && v1.tMs - v0.tMs <= VIEW_LERP_MAX_GAP_MS) {
    const u = Math.max(0, Math.min(1, (tMs - v0.tMs) / (v1.tMs - v0.tMs)));
    return {
      yawDeg: lerpAngleDeg(v0.yawDeg, v1.yawDeg, u),
      hasFreshView: true,
    };
  }
  return { yawDeg: v0.yawDeg, hasFreshView: true };
}

function findActiveSegment(segments: GsnTrackSegment[], tMs: number): number {
  if (segments.length === 0 || tMs < segments[0].t0) return -1;
  let lo = 0;
  let hi = segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segments[mid].t0 <= tMs) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function extractSmoothTrails(
  cache: SmoothMotionCache,
  tMs: number,
  windowMs = 4000,
): Map<string, SmoothTrailPoint[]> {
  const trails = new Map<string, SmoothTrailPoint[]>();
  const maxSteps = Math.max(2, Math.round(windowMs / TRACK_GRID_MS));

  for (const [playerId, segments] of cache.segmentsByPlayer.entries()) {
    const segIdx = findActiveSegment(segments, tMs);
    if (segIdx < 0) continue;
    const seg = segments[segIdx];
    if (tMs < seg.t0 || tMs > seg.t1 + 50) continue;

    const headIdx = Math.min(
      seg.xs.length - 1,
      Math.max(0, Math.floor((tMs - seg.t0) / TRACK_GRID_MS)),
    );
    const startIdx = Math.max(0, headIdx - maxSteps);
    const pts: SmoothTrailPoint[] = [];
    for (let k = startIdx; k <= headIdx; k++) {
      pts.push({
        x: seg.xs[k],
        z: seg.zs[k],
        estimated: Boolean(seg.est[k]),
      });
    }
    const curPos = evaluateSegmentAtTime(seg, Math.min(tMs, seg.t1));
    const lastPt = pts[pts.length - 1];
    if (!lastPt || Math.hypot(curPos.x - lastPt.x, curPos.z - lastPt.z) > 0.02) {
      pts.push({ x: curPos.x, z: curPos.z, estimated: curPos.isEstimated });
    }
    if (pts.length >= 2) {
      trails.set(playerId, pts);
    }
  }

  return trails;
}

export function evaluateSmoothFrame(
  cache: SmoothMotionCache,
  tMs: number,
  playerMap: Map<string, PlayerInfo>,
): SmoothedEntityFrame[] {
  const out: SmoothedEntityFrame[] = [];

  for (const [playerId, player] of playerMap.entries()) {
    if (player.isSpectator) continue;
    const segments = cache.segmentsByPlayer.get(playerId);
    if (!segments || segments.length === 0) continue;

    const segIdx = findActiveSegment(segments, tMs);
    if (segIdx < 0) continue;

    const seg = segments[segIdx];
    const nextSeg = segments[segIdx + 1];
    const deaths = cache.deathTimesByPlayer.get(playerId) ?? [];
    const views = cache.viewTracksByPlayer.get(playerId) ?? [];
    const stateFrames = cache.stateFramesByPlayer.get(playerId) ?? [];

    let x: number;
    let z: number;
    let y: number;
    let speedMs = 0;
    let isEstimated = false;
    let stale = 0;

    if (tMs <= seg.t1) {
      const p = evaluateSegmentAtTime(seg, tMs);
      x = p.x;
      z = p.z;
      y = p.y;
      speedMs = p.speedMs;
      isEstimated = p.isEstimated;
      stale = 0;
    } else {
      const diedAfterSeg = deaths.some(
        (d) => d >= seg.t1 - 100 && d <= tMs && (!nextSeg || d < nextSeg.t0),
      );
      if (diedAfterSeg) {
        const last = seg.xs.length - 1;
        out.push({
          playerId,
          player,
          x: seg.xs[last],
          y: seg.ys[last],
          z: seg.zs[last],
          yawDeg: 0,
          hp: 0,
          alive: false,
          isEstimated: false,
          stale: 0,
          hasFreshView: false,
          isMeleeOut: false,
          isSprinting: false,
          elevation: "level",
          yOffsetM: 0,
        });
        continue;
      }

      const staleDt = tMs - seg.t1;
      if (staleDt > STALE_HIDE_MS) {
        continue;
      }
      const last = seg.xs.length - 1;
      x = seg.xs[last];
      z = seg.zs[last];
      y = seg.ys[last];
      isEstimated = true;
      stale = Math.min(1, staleDt / STALE_FADE_MS);
    }

    const view = evaluateViewAt(views, tMs, 0);
    const sf =
      stateFrames.length > 0 ? stateFrames[findFrameBracket(stateFrames, tMs)] : undefined;
    const weaponId = sf?.weaponId ?? player.weaponLoadouts[0];
    const weaponInfo = weaponId && weaponId > 0 ? lookupWeapon(weaponId) : undefined;
    const elev = evalElevation(y, cache.medianY);

    let spawnPopMs: number | undefined;
    const spList = cache.spawnTimesByPlayer.get(playerId);
    if (spList && spList.length > 0) {
      for (let i = spList.length - 1; i >= 0; i--) {
        const dt = tMs - spList[i];
        if (dt >= 0 && dt <= 450) {
          spawnPopMs = dt;
          break;
        }
        if (spList[i] < tMs - 450) break;
      }
    }

    out.push({
      playerId,
      player,
      x,
      y,
      z,
      yawDeg: view.yawDeg,
      hp: sf?.hp ?? 100,
      alive: true,
      weaponId,
      stance: sf?.stance,
      vy: sf?.vy,
      ammoInMag: sf?.ammoInMag,
      ammoReserve: sf?.ammoReserve,
      isEstimated,
      stale,
      hasFreshView: view.hasFreshView && stale <= 0.25,
      isMeleeOut: isMeleeWeaponId(weaponId),
      isSprinting: speedMs >= 5.6,
      elevation: elev.elevation,
      yOffsetM: elev.yOffsetM,
      weaponName: weaponInfo?.name,
      spawnPopMs,
    });
  }

  return out;
}

export interface BulletTracerFrame {
  tMs: number;
  actorId?: string;
  targetId?: string;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  damage: number;
  headshot: boolean;
  team?: TeamId;
  ageRatio: number;
}

function resolvePointAtTime(
  replay: MatchReplayV1,
  playerId: string | undefined,
  tMs: number,
  smoothCache?: SmoothMotionCache,
): { x: number; z: number } | null {
  if (!playerId) return null;
  if (smoothCache) {
    const segs = smoothCache.segmentsByPlayer.get(playerId);
    if (segs && segs.length > 0) {
      const segIdx = findActiveSegment(segs, tMs);
      if (segIdx >= 0) {
        const s = segs[segIdx];
        if (tMs <= s.t1 + 250) {
          const p = evaluateSegmentAtTime(s, Math.min(s.t1, Math.max(s.t0, tMs)));
          return { x: p.x, z: p.z };
        }
      }
    }
  }
  const ticks = replay.ticks;
  if (ticks.length === 0) return null;
  let lo = 0;
  let hi = ticks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ticks[mid].tMs < tMs) lo = mid + 1;
    else hi = mid;
  }
  for (const cand of [lo, lo - 1, lo + 1]) {
    if (cand < 0 || cand >= ticks.length) continue;
    const ent = ticks[cand].entities.find((e) => e.playerId === playerId && e.alive);
    if (ent) return { x: ent.x, z: ent.z };
  }
  return null;
}

export function evaluateBulletTracersAtTime(
  replay: MatchReplayV1,
  tMs: number,
  windowMs = 220,
  smoothCache?: SmoothMotionCache,
): BulletTracerFrame[] {
  const events = replay.events;
  if (events.length === 0 || windowMs <= 0) return [];

  const minT = tMs - windowMs;
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].tMs < minT) lo = mid + 1;
    else hi = mid;
  }

  const teamById = new Map<string, TeamId>();
  for (const p of replay.players) teamById.set(p.id, p.team);

  const out: BulletTracerFrame[] = [];
  for (let i = lo; i < events.length; i++) {
    const ev = events[i];
    if (ev.tMs > tMs) break;
    if (ev.type !== "damage") continue;

    const fromPt = resolvePointAtTime(replay, ev.actorId, ev.tMs, smoothCache);
    const hasImpactCoords =
      typeof ev.x === "number" &&
      typeof ev.z === "number" &&
      Number.isFinite(ev.x) &&
      Number.isFinite(ev.z) &&
      (Math.abs(ev.x) > 0.01 || Math.abs(ev.z) > 0.01);
    const toPt = hasImpactCoords
      ? { x: ev.x!, z: ev.z! }
      : resolvePointAtTime(replay, ev.targetId, ev.tMs, smoothCache);

    if (!fromPt || !toPt) continue;
    if (Math.hypot(toPt.x - fromPt.x, toPt.z - fromPt.z) > 120) continue;

    const data = ev.data as Record<string, unknown> | undefined;
    const damage = typeof data?.damage === "number" ? data.damage : 0;
    const headshot = Boolean(data?.headshot);

    out.push({
      tMs: ev.tMs,
      actorId: ev.actorId,
      targetId: ev.targetId,
      fromX: fromPt.x,
      fromZ: fromPt.z,
      toX: toPt.x,
      toZ: toPt.z,
      damage,
      headshot,
      team: ev.actorId ? teamById.get(ev.actorId) : undefined,
      ageRatio: Math.min(1, Math.max(0, (tMs - ev.tMs) / windowMs)),
    });
  }
  return out;
}

export function resolveLiveMatchHudAtTime(
  replay: MatchReplayV1,
  tMs: number,
  rotations?: Array<{
    label: string;
    startMs: number;
    unlockMs: number;
    endMs: number;
    pointsScored: [number, number];
    spawnsHeldTeam?: TeamId | null;
  }>,
): LiveMatchHudState {
  if (replay.meta.mode === "hardpoint" && rotations && rotations.length > 0) {
    let s0 = 0;
    let s1 = 0;
    let activeRot = rotations[0];
    for (const rot of rotations) {
      if (tMs >= rot.endMs) {
        s0 += rot.pointsScored[0];
        s1 += rot.pointsScored[1];
        activeRot = rot;
      } else if (tMs >= rot.startMs) {
        activeRot = rot;
        if (tMs > rot.unlockMs) {
          const frac = Math.min(
            1,
            Math.max(0, (tMs - rot.unlockMs) / Math.max(1, rot.endMs - rot.unlockMs)),
          );
          s0 += Math.round(rot.pointsScored[0] * frac);
          s1 += Math.round(rot.pointsScored[1] * frac);
        }
        break;
      }
    }

    const isRotating = tMs < activeRot.unlockMs;
    const targetEnd = isRotating ? activeRot.unlockMs : activeRot.endMs;
    const countdownSec = Math.max(0, Math.ceil((targetEnd - tMs) / 1000));
    const hillEvt = [...replay.events]
      .filter((e) => e.type === "hill_change" && e.tMs <= tMs && e.tMs >= activeRot.startMs)
      .pop();

    const holderRaw = hillEvt?.team;
    const holderTeam: TeamId | null = holderRaw === 0 || holderRaw === 1 ? holderRaw : null;
    const isContested = Boolean(hillEvt?.data && (hillEvt.data as Record<string, unknown>).contested);

    return {
      score0: Math.min(replay.meta.finalScore[0], s0),
      score1: Math.min(replay.meta.finalScore[1], s1),
      phaseLabel: isRotating ? "Rotating" : activeRot.label,
      subLabel: isRotating
        ? `${activeRot.label} in ${countdownSec} s`
        : isContested
          ? `${countdownSec} s · Contested`
          : holderTeam !== null
            ? `${countdownSec} s · Held by T${holderTeam + 1}`
            : `${countdownSec} s`,
      countdownSec,
      holderTeam,
      isContested,
      isRotating,
    };
  }

  // S&D / Control live round score resolution
  const activeRnd =
    replay.rounds.find((r) => tMs >= r.startMs && tMs <= r.endMs) ?? replay.rounds[0];
  let score0 = 0;
  let score1 = 0;
  for (const r of replay.rounds) {
    if (tMs >= r.endMs) {
      if (r.scoreAfter) {
        score0 = r.scoreAfter[0];
        score1 = r.scoreAfter[1];
      } else if (r.winnerTeam === 0) score0++;
      else if (r.winnerTeam === 1) score1++;
    }
  }
  const remSec = activeRnd ? Math.max(0, Math.ceil((activeRnd.endMs - tMs) / 1000)) : null;

  let lives0: number | undefined;
  let lives1: number | undefined;
  let zoneAProgressPct: number | undefined;
  let zoneBProgressPct: number | undefined;
  let zoneACaptured: boolean | undefined;
  let zoneBCaptured: boolean | undefined;

  if (replay.meta.mode === "control") {
    const rndIdx = activeRnd?.index ?? 1;
    const livesList = (replay.controlLives ?? []).filter((l) => l.roundIndex === rndIdx && l.tMs <= tMs);
    const latestLives = livesList[livesList.length - 1];
    lives0 = latestLives ? latestLives.lives[0] : 30;
    lives1 = latestLives ? latestLives.lives[1] : 30;

    const caps = (replay.controlCaptures ?? []).filter((c) => c.roundIndex === rndIdx && c.tMs <= tMs);
    const lastA = [...caps].reverse().find((c) => c.zone === "A");
    const lastB = [...caps].reverse().find((c) => c.zone === "B");
    zoneAProgressPct = lastA ? Math.min(100, Math.round((lastA.progress / 3000) * 100)) : 0;
    zoneBProgressPct = lastB ? Math.min(100, Math.round((lastB.progress / 3000) * 100)) : 0;
    zoneACaptured = Boolean(lastA && (lastA.state === 4 || lastA.progress >= 3000));
    zoneBCaptured = Boolean(lastB && (lastB.state === 4 || lastB.progress >= 3000));
  }

  return {
    score0,
    score1,
    phaseLabel: activeRnd?.label ?? formatModeLabel(replay.meta.mode),
    subLabel: remSec !== null ? `${remSec} s` : formatDurationCompact(replay.meta.durationMs),
    countdownSec: remSec,
    holderTeam: null,
    isContested: false,
    isRotating: false,
    ...(lives0 !== undefined ? { lives0, lives1, zoneAProgressPct, zoneBProgressPct, zoneACaptured, zoneBCaptured } : {}),
  };
}

export function adjustAffineMatrix(
  base: AffineMatrix,
  opts: {
    rotationDeg?: number;
    scaleMul?: number;
    offsetX?: number;
    offsetY?: number;
    pivotPx?: number;
    pivotPy?: number;
  },
): AffineMatrix {
  const rotRad = ((opts.rotationDeg ?? 0) * Math.PI) / 180;
  const scale = opts.scaleMul ?? 1;
  const cos = Math.cos(rotRad) * scale;
  const sin = Math.sin(rotRad) * scale;
  const ox = opts.offsetX ?? 0;
  const oy = opts.offsetY ?? 0;
  const px = opts.pivotPx ?? 500;
  const py = opts.pivotPy ?? 500;

  // Apply scale+rotation around (px, py), then translate by (ox, oy)
  const [a, b, tx, c, d, ty] = base;
  const na = cos * a - sin * c;
  const nb = cos * b - sin * d;
  const nc = sin * a + cos * c;
  const nd = sin * b + cos * d;

  const dx = tx - px;
  const dy = ty - py;
  const ntx = cos * dx - sin * dy + px + ox;
  const nty = sin * dx + cos * dy + py + oy;

  return [na, nb, ntx, nc, nd, nty];
}

/**
 * Converts a screen-space drag delta `(dxPx, dyPx)` into the equivalent offset in `baseWorldMatrix`
 * space by inverting any active `mirrorReplayX` reflection and `rotationSteps * 90°` view rotation.
 */
export function screenDeltaToBaseOffset(
  dxPx: number,
  dyPx: number,
  mapScale: number,
  rotationSteps = 0,
  mirrorReplayX = false,
  flipReplayY = false,
): { offsetX: number; offsetY: number } {
  const safeScale = Math.max(0.1, mapScale);
  const rx = (mirrorReplayX ? -dxPx : dxPx) / safeScale;
  const ry = (flipReplayY ? -dyPx : dyPx) / safeScale;
  const rad = (((rotationSteps % 4) + 4) % 4) * (Math.PI / 2);
  const cos = Math.round(Math.cos(rad));
  const sin = Math.round(Math.sin(rad));
  return {
    offsetX: cos * rx + sin * ry,
    offsetY: -sin * rx + cos * ry,
  };
}
