import type { AffineMatrix } from "@codm/analytics";
import {
  lookupWeapon,
  type EntitySample,
  type GameMode,
  type MatchReplayV1,
  type PlayerInfo,
  type ReplayEvent,
  type TeamId,
  type TickSample,
} from "@codm/replay-parser";

export interface InterpolatedEntity extends EntitySample {
  player: PlayerInfo;
}

export interface SmoothedEntityFrame extends InterpolatedEntity {
  isEstimated: boolean;
  isMeleeOut: boolean;
  isSprinting: boolean;
  elevation: "upper" | "level" | "lower";
  yOffsetM: number;
  weaponName?: string;
}

export interface MotionKeyframe {
  tMs: number;
  x: number;
  y: number;
  z: number;
  yawDeg: number;
  hp: number;
  weaponId?: number;
  isHold?: boolean;
}

export interface LifeMotionSegment {
  startMs: number;
  endMs: number;
  frames: MotionKeyframe[];
  yawFrames: Array<{ tMs: number; yawDeg: number }>;
  weaponFrames: Array<{ tMs: number; weaponId: number }>;
  deadUntilMs?: number;
  deathPos?: { x: number; z: number };
}

export interface SmoothTrailPoint {
  x: number;
  z: number;
  estimated: boolean;
}

export interface SmoothMotionCache {
  replayHash: string;
  medianY: number;
  segmentsByPlayer: Map<string, LifeMotionSegment[]>;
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

const MAX_PLAUSIBLE_RUN_MS = 16.5;
const MIN_IMPOSSIBLE_TELEPORT_DIST_M = 22.0;
const STALE_CARRY_WINDOW_MS = 650;
const ESTIMATED_GAP_MS = 650;

function hasLifeBreakEventBetween(
  breakTimes: number[],
  afterMs: number,
  upToMs: number,
): boolean {
  if (breakTimes.length === 0 || upToMs <= afterMs) return false;
  for (let i = 0; i < breakTimes.length; i++) {
    const bt = breakTimes[i];
    if (bt > afterMs && bt <= upToMs) return true;
    if (bt > upToMs) break;
  }
  return false;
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

function evaluateSegmentPositionAtTime(
  seg: LifeMotionSegment,
  tMs: number,
): { x: number; y: number; z: number; speedMs: number; isEstimated: boolean } {
  const frames = seg.frames;
  const idx = findFrameBracket(frames, tMs);
  const k1 = frames[idx];
  const k2 = frames[Math.min(frames.length - 1, idx + 1)];
  const k0 = frames[Math.max(0, idx - 1)];
  const k3 = frames[Math.min(frames.length - 1, idx + 2)];

  let x = k1.x;
  let y = k1.y;
  let z = k1.z;
  let speedMs = 0;
  const spanMs = k2.tMs - k1.tMs;
  const isEstimated = spanMs > ESTIMATED_GAP_MS;

  if (k2 !== k1 && spanMs > 0) {
    const u = Math.min(1, Math.max(0, (tMs - k1.tMs) / spanMs));
    const dx = k2.x - k1.x;
    const dz = k2.z - k1.z;
    speedMs = (Math.hypot(dx, dz) * 1000) / spanMs;

    if (k1.isHold && k2.isHold) {
      x = k1.x;
      z = k1.z;
    } else {
      const dt02 = Math.max(1, k2.tMs - k0.tMs);
      const dt13 = Math.max(1, k3.tMs - k1.tMs);
      const rawMx1 = k1.isHold ? 0 : ((k2.x - k0.x) / dt02) * spanMs;
      const rawMx2 = k2.isHold ? 0 : ((k3.x - k1.x) / dt13) * spanMs;
      const rawMz1 = k1.isHold ? 0 : ((k2.z - k0.z) / dt02) * spanMs;
      const rawMz2 = k2.isHold ? 0 : ((k3.z - k1.z) / dt13) * spanMs;

      x = evalHermite1D(k1.x, k2.x, clampTangent(dx, rawMx1), clampTangent(dx, rawMx2), u);
      z = evalHermite1D(k1.z, k2.z, clampTangent(dz, rawMz1), clampTangent(dz, rawMz2), u);
    }
    y = k1.y + (k2.y - k1.y) * u;
  }

  return { x, y, z, speedMs, isEstimated };
}

export function buildSmoothMotionTracks(replay: MatchReplayV1): SmoothMotionCache {
  const playerIds = new Set(replay.players.filter((p) => !p.isSpectator).map((p) => p.id));
  const rawSamples = new Map<
    string,
    Array<{ tMs: number; ent: EntitySample }>
  >();
  const breakTimesByPlayer = new Map<string, number[]>();
  const roundStarts = replay.rounds.map((r) => r.startMs).filter((t) => t > 0);
  const yValues: number[] = [];

  for (const ev of replay.events) {
    if (ev.type === "kill" && ev.targetId) {
      let arr = breakTimesByPlayer.get(ev.targetId);
      if (!arr) {
        arr = [];
        breakTimesByPlayer.set(ev.targetId, arr);
      }
      arr.push(ev.tMs);
    } else if (ev.type === "spawn" && ev.actorId) {
      let arr = breakTimesByPlayer.get(ev.actorId);
      if (!arr) {
        arr = [];
        breakTimesByPlayer.set(ev.actorId, arr);
      }
      arr.push(ev.tMs);
    }
  }
  for (const [pid, arr] of breakTimesByPlayer.entries()) {
    breakTimesByPlayer.set(
      pid,
      [...arr, ...roundStarts].sort((a, b) => a - b),
    );
  }

  for (const tk of replay.ticks) {
    for (const ent of tk.entities) {
      if (!playerIds.has(ent.playerId)) continue;
      if (ent.alive && Number.isFinite(ent.y)) {
        yValues.push(ent.y);
      }
      let arr = rawSamples.get(ent.playerId);
      if (!arr) {
        arr = [];
        rawSamples.set(ent.playerId, arr);
      }
      arr.push({ tMs: tk.tMs, ent });
    }
  }

  yValues.sort((a, b) => a - b);
  const medianY = yValues.length > 0 ? yValues[Math.floor(yValues.length / 2)] : 0;

  const segmentsByPlayer = new Map<string, LifeMotionSegment[]>();

  for (const [playerId, samples] of rawSamples.entries()) {
    const playerBreaks = breakTimesByPlayer.get(playerId) ?? roundStarts;
    const segments: LifeMotionSegment[] = [];
    let cur: LifeMotionSegment | null = null;
    let lastConfirmedPos: { x: number; z: number; tMs: number } | null = null;
    let lastSeenSampleMs = -Infinity;
    let lastYaw: number | null = null;
    let lastYawMs = -Infinity;

    for (let i = 0; i < samples.length; i++) {
      const { tMs, ent } = samples[i];
      if (!ent.alive) {
        if (cur) {
          cur.endMs = tMs;
          cur.deadUntilMs = cur.deadUntilMs ?? tMs;
          cur.deathPos = cur.deathPos ?? { x: ent.x, z: ent.z };
          segments.push(cur);
          cur = null;
        }
        lastConfirmedPos = null;
        lastSeenSampleMs = tMs;
        continue;
      }

      const lifeBreak =
        cur !== null &&
        hasLifeBreakEventBetween(playerBreaks, lastSeenSampleMs, tMs);

      const dtSinceAnchorSec = Math.max(
        0.1,
        (tMs - (lastConfirmedPos?.tMs ?? tMs)) / 1000,
      );
      const jumpFromAnchor = lastConfirmedPos
        ? Math.hypot(ent.x - lastConfirmedPos.x, ent.z - lastConfirmedPos.z)
        : 0;
      const impliedSpeedMs = jumpFromAnchor / dtSinceAnchorSec;
      const isImpossibleTeleport =
        jumpFromAnchor > MIN_IMPOSSIBLE_TELEPORT_DIST_M &&
        impliedSpeedMs > MAX_PLAUSIBLE_RUN_MS;

      if (!cur || lifeBreak || isImpossibleTeleport) {
        if (cur) {
          cur.endMs = samples[i - 1]?.tMs ?? tMs;
          segments.push(cur);
        }
        const wf =
          ent.weaponId && ent.weaponId > 0
            ? [{ tMs, weaponId: ent.weaponId }]
            : [];
        cur = {
          startMs: tMs,
          endMs: tMs,
          frames: [
            {
              tMs,
              x: ent.x,
              y: ent.y,
              z: ent.z,
              yawDeg: ent.yawDeg,
              hp: ent.hp,
              weaponId: ent.weaponId,
            },
          ],
          yawFrames: [{ tMs, yawDeg: ent.yawDeg }],
          weaponFrames: wf,
        };
        lastConfirmedPos = { x: ent.x, z: ent.z, tMs };
        lastSeenSampleMs = tMs;
        lastYaw = ent.yawDeg;
        lastYawMs = tMs;
        continue;
      }

      cur.endMs = tMs;
      lastSeenSampleMs = tMs;

      if (ent.weaponId && ent.weaponId > 0) {
        const lastWf = cur.weaponFrames[cur.weaponFrames.length - 1];
        if (!lastWf || lastWf.weaponId !== ent.weaponId) {
          cur.weaponFrames.push({ tMs, weaponId: ent.weaponId });
        }
      }

      const lastKf = cur.frames[cur.frames.length - 1];
      const movedSinceKf = Math.hypot(ent.x - lastKf.x, ent.z - lastKf.z);
      const isExplicitCarry = ent.carried === true;

      if (movedSinceKf > 0.04) {
        // Only insert a stationary hold anchor when a genuine slow creep (< 1.8m) followed a confirmed wait,
        // NEVER before multi-meter occlusion glides so occluded runners interpolate continuously without snapping.
        const silentGapMs = tMs - lastKf.tMs;
        if (
          movedSinceKf <= 1.8 &&
          silentGapMs >= STALE_CARRY_WINDOW_MS &&
          lastConfirmedPos &&
          lastConfirmedPos.tMs > lastKf.tMs &&
          !isExplicitCarry
        ) {
          cur.frames.push({
            ...lastKf,
            tMs: lastConfirmedPos.tMs,
            isHold: true,
          });
        }

        cur.frames.push({
          tMs,
          x: ent.x,
          y: ent.y,
          z: ent.z,
          yawDeg: ent.yawDeg,
          hp: ent.hp,
          weaponId: ent.weaponId,
        });
        lastConfirmedPos = { x: ent.x, z: ent.z, tMs };
      } else if (!isExplicitCarry && ent.carried === false) {
        // Explicit stationary confirmation (real decoded packet at same spot)
        if (tMs - lastKf.tMs >= STALE_CARRY_WINDOW_MS) {
          cur.frames.push({
            ...lastKf,
            tMs,
            isHold: true,
          });
        }
        lastConfirmedPos = { x: ent.x, z: ent.z, tMs };
      } else {
        if (ent.weaponId !== undefined) lastKf.weaponId = ent.weaponId;
        lastKf.hp = ent.hp;
      }

      if (lastYaw !== null) {
        const dyaw = Math.abs((((ent.yawDeg - lastYaw + 540) % 360) - 180));
        if (dyaw > 0.6 || (ent.carried === false && tMs - lastYawMs >= STALE_CARRY_WINDOW_MS)) {
          cur.yawFrames.push({ tMs, yawDeg: ent.yawDeg });
          lastYaw = ent.yawDeg;
          lastYawMs = tMs;
        }
      }
    }

    if (cur) {
      segments.push(cur);
    }
    segmentsByPlayer.set(playerId, segments);
  }

  return {
    replayHash: replay.meta.replayHash,
    medianY,
    segmentsByPlayer,
  };
}

function clampTangent(delta: number, tangent: number, maxRatio = 1.8): number {
  if (Math.abs(delta) < 1e-4) return 0;
  const maxAbs = Math.abs(delta) * maxRatio;
  if (tangent * delta <= 0) return 0;
  return Math.sign(tangent) * Math.min(Math.abs(tangent), maxAbs);
}

function evalHermite1D(p0: number, p1: number, m0: number, m1: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    (2 * u3 - 3 * u2 + 1) * p0 +
    (u3 - 2 * u2 + u) * m0 +
    (-2 * u3 + 3 * u2) * p1 +
    (u3 - u2) * m1
  );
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

export function extractSmoothTrails(
  cache: SmoothMotionCache,
  tMs: number,
  windowMs = 5500,
): Map<string, SmoothTrailPoint[]> {
  const trails = new Map<string, SmoothTrailPoint[]>();
  const stepMs = 180;

  for (const [playerId, segments] of cache.segmentsByPlayer.entries()) {
    let activeSeg: LifeMotionSegment | null = null;
    for (let i = 0; i < segments.length; i++) {
      if (tMs >= segments[i].startMs && tMs <= segments[i].endMs) {
        activeSeg = segments[i];
        break;
      }
    }
    if (!activeSeg) continue;

    const startT = Math.max(activeSeg.startMs, tMs - windowMs);
    if (tMs <= startT) continue;

    const pts: SmoothTrailPoint[] = [];
    for (let st = startT; st < tMs; st += stepMs) {
      const p = evaluateSegmentPositionAtTime(activeSeg, st);
      pts.push({ x: p.x, z: p.z, estimated: p.isEstimated });
    }
    const endP = evaluateSegmentPositionAtTime(activeSeg, tMs);
    pts.push({ x: endP.x, z: endP.z, estimated: endP.isEstimated });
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

    let segIdx = -1;
    for (let i = 0; i < segments.length; i++) {
      if (tMs >= segments[i].startMs && tMs <= segments[i].endMs) {
        segIdx = i;
        break;
      }
      if (segments[i].endMs < tMs) {
        segIdx = i;
      }
    }

    if (segIdx < 0) {
      const first = segments[0];
      if (tMs < first.startMs && first.startMs - tMs <= 5000 && first.frames[0]) {
        const k = first.frames[0];
        const weaponInfo = k.weaponId ? lookupWeapon(k.weaponId) : undefined;
        const elev = evalElevation(k.y, cache.medianY);
        out.push({
          playerId,
          player,
          x: k.x,
          y: k.y,
          z: k.z,
          yawDeg: k.yawDeg,
          hp: k.hp,
          alive: true,
          weaponId: k.weaponId,
          isEstimated: true,
          isMeleeOut: isMeleeWeaponId(k.weaponId),
          isSprinting: false,
          elevation: elev.elevation,
          yOffsetM: elev.yOffsetM,
          weaponName: weaponInfo?.name,
        });
      }
      continue;
    }

    const seg = segments[segIdx];
    if (tMs > seg.endMs || (seg.deadUntilMs !== undefined && tMs >= seg.deadUntilMs)) {
      const dp = seg.deathPos ?? seg.frames[seg.frames.length - 1];
      out.push({
        playerId,
        player,
        x: dp.x,
        y: seg.frames[seg.frames.length - 1]?.y ?? cache.medianY,
        z: dp.z,
        yawDeg: seg.frames[seg.frames.length - 1]?.yawDeg ?? 0,
        hp: 0,
        alive: false,
        isEstimated: false,
        isMeleeOut: false,
        isSprinting: false,
        elevation: "level",
        yOffsetM: 0,
      });
      continue;
    }

    const pos = evaluateSegmentPositionAtTime(seg, tMs);

    // Smooth yaw interpolation
    const yf = seg.yawFrames;
    const yIdx = findFrameBracket(yf, tMs);
    const y1 = yf[yIdx];
    const y2 = yf[Math.min(yf.length - 1, yIdx + 1)];
    let yawDeg = y1?.yawDeg ?? seg.frames[0]?.yawDeg ?? 0;
    if (y1 && y2 && y2.tMs > y1.tMs) {
      const uy = Math.min(1, Math.max(0, (tMs - y1.tMs) / (y2.tMs - y1.tMs)));
      const smoothU = uy * uy * (3 - 2 * uy);
      yawDeg = lerpAngleDeg(y1.yawDeg, y2.yawDeg, smoothU);
    }

    let weaponId: number | undefined;
    if (seg.weaponFrames.length > 0) {
      const wIdx = findFrameBracket(seg.weaponFrames, tMs);
      weaponId = seg.weaponFrames[wIdx]?.weaponId;
    }
    if (weaponId === undefined) {
      const idx = findFrameBracket(seg.frames, tMs);
      weaponId = seg.frames[idx]?.weaponId;
    }
    const weaponInfo = weaponId && weaponId > 0 ? lookupWeapon(weaponId) : undefined;
    const elev = evalElevation(pos.y, cache.medianY);

    out.push({
      playerId,
      player,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      yawDeg,
      hp: seg.frames[findFrameBracket(seg.frames, tMs)]?.hp ?? 100,
      alive: true,
      weaponId,
      isEstimated: pos.isEstimated,
      isMeleeOut: isMeleeWeaponId(weaponId),
      isSprinting: pos.speedMs >= 5.6,
      elevation: elev.elevation,
      yOffsetM: elev.yOffsetM,
      weaponName: weaponInfo?.name,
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
