import { getTacticalMapById, type MapObjective } from "@codm/maps";
import type { GameMode, HardpointHill, MatchReplayV1, TeamId } from "@codm/replay-parser";
import { dist2D, getActivePlayers, indexTicks, round2, shouldIncludeBots } from "./utils.js";

export type HillZone = "on_hill" | "edge" | "outside";
export type LateRotationReason = "died_on_route" | "respawned_far" | "pathing_delay";

export const DEFAULT_ON_HILL_RADIUS_M = 5.5;
export const DEFAULT_EDGE_RADIUS_M = 8.0;
export const ARRIVAL_PRE_UNLOCK_MS = 12_000;
export const ARRIVAL_POST_UNLOCK_MS = 30_000;
export const LATE_ARRIVAL_THRESHOLD_MS = 5_000;
export const FAR_RESPAWN_DIST_M = 20.0;

export function classifyHillZone(
  distM: number,
  radiusM = DEFAULT_ON_HILL_RADIUS_M,
  edgeRadiusM = DEFAULT_EDGE_RADIUS_M,
): HillZone {
  if (distM <= radiusM) return "on_hill";
  if (distM <= edgeRadiusM) return "edge";
  return "outside";
}

export interface HardpointTeamArrival {
  team: TeamId;
  firstPlayerOffsetMs: number | null;
  thirdPlayerOffsetMs: number | null;
  firstPlayerId?: string;
  thirdPlayerId?: string;
  arrivedPlayerIds: string[];
  arrivedCount: number;
}

export interface HardpointLateRotation {
  playerId: string;
  ign: string;
  team: TeamId;
  reason: LateRotationReason;
  arrivalOffsetMs: number | null;
}

export interface HardpointRotationAnalysis {
  rotationIndex: number;
  cycle: number;
  label: string;
  hillIndex: number;
  startMs: number;
  unlockMs: number;
  endMs: number;
  hillCentroid: { x: number; z: number } | null;
  radiusM: number;
  edgeRadiusM: number;
  pointsScored: [number, number];
  hillTimeMs: [number, number];
  contestedMs: number;
  spawnsHeldTeam: TeamId | null;
  arrivals: [HardpointTeamArrival, HardpointTeamArrival];
  lateRotations: HardpointLateRotation[];
  lateRotationReasons: Record<string, LateRotationReason>;
  zonePresenceMs: {
    onHill: [number, number];
    edge: [number, number];
    outside: [number, number];
  };
}

export interface PlayerHardpointZoneSummary {
  playerId: string;
  ign: string;
  team: TeamId;
  onHillMs: number;
  edgeMs: number;
  outsideMs: number;
}

export interface HardpointAnalysis {
  mode: GameMode;
  hills: HardpointHill[];
  rotations: HardpointRotationAnalysis[];
  totalHillTimeMs: [number, number];
  totalContestedMs: number;
  totalPointsScored: [number, number];
  avgFirstArrivalMs: [number | null, number | null];
  avgThirdArrivalMs: [number | null, number | null];
  playerZonePresence?: PlayerHardpointZoneSummary[];
}

export interface HardpointRotationComparison {
  rotationIndex: number;
  label: string;
  hillIndexA: number;
  hillIndexB: number | null;
  hillTimeDeltaMs: [number, number];
  pointsDelta: [number, number];
  contestedDeltaMs: number;
  firstArrivalDeltaMs: [number | null, number | null];
  thirdArrivalDeltaMs: [number | null, number | null];
  spawnsHeldMatch: boolean;
}

export interface HardpointComparisonResult {
  replayA: HardpointAnalysis;
  replayB: HardpointAnalysis;
  rotations: HardpointRotationComparison[];
}

export interface AnalyzeHardpointOptions {
  radiusM?: number;
  edgeRadiusM?: number;
  includeBots?: boolean;
}

function pointInPolygonXZ(px: number, pz: number, poly: Array<{ x: number; z: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, zi = poly[i].z;
    const xj = poly[j].x, zj = poly[j].z;
    const intersect = (zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq <= 1e-9) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / lenSq));
  return Math.hypot(px - (ax + t * vx), pz - (az + t * vz));
}

function distanceToObjectiveBoundaryM(
  px: number,
  py: number | undefined,
  pz: number,
  obj: MapObjective | undefined,
  fallbackCentroid: { x: number; z: number },
  fallbackRadiusM: number,
): number {
  if (obj && py !== undefined) {
    if (obj.yMin !== undefined && py < obj.yMin - 0.6) {
      return 20 + Math.abs(obj.yMin - py);
    }
    if (obj.yMax !== undefined && py > obj.yMax + 0.6) {
      return 20 + Math.abs(py - obj.yMax);
    }
  }
  if (obj?.shape === "polygon" && obj.polygon && obj.polygon.length >= 3) {
    const pad = obj.marginM ?? 0;
    if (pointInPolygonXZ(px, pz, obj.polygon)) return 0;
    let minEdge = Infinity;
    for (let i = 0, j = obj.polygon.length - 1; i < obj.polygon.length; j = i++) {
      const d = distToSegment(px, pz, obj.polygon[j].x, obj.polygon[j].z, obj.polygon[i].x, obj.polygon[i].z);
      if (d < minEdge) minEdge = d;
    }
    return Math.max(0, minEdge - pad);
  }
  if (obj?.shape === "rect" && obj.widthM && obj.depthM) {
    let dx = px - obj.x;
    let dz = pz - obj.z;
    if (obj.rotationDeg) {
      const rad = (-obj.rotationDeg * Math.PI) / 180;
      const c = Math.cos(rad), s = Math.sin(rad);
      const rx = dx * c - dz * s;
      const rz = dx * s + dz * c;
      dx = rx;
      dz = rz;
    }
    const pad = obj.marginM ?? 0;
    const ox = Math.max(0, Math.abs(dx) - obj.widthM / 2 - pad);
    const oz = Math.max(0, Math.abs(dz) - obj.depthM / 2 - pad);
    return Math.hypot(ox, oz);
  }
  const cx = obj?.x ?? fallbackCentroid.x;
  const cz = obj?.z ?? fallbackCentroid.z;
  const r = obj?.radiusM ?? fallbackRadiusM;
  return Math.max(0, dist2D(px, pz, cx, cz) - r);
}

function resolveHillCentroid(
  replay: MatchReplayV1,
  hillIndex: number | undefined,
  roundCentroid?: { x: number; z: number },
  mapObjectives?: MapObjective[],
): { centroid: { x: number; z: number } | null; radiusM: number; objective?: MapObjective } {
  const matchedMapObj =
    hillIndex !== undefined && mapObjectives
      ? mapObjectives.find((o) => o.kind === "hardpoint" && o.label.toUpperCase() === `P${hillIndex + 1}`)
      : undefined;
  const matchedHill =
    hillIndex !== undefined ? replay.hills?.find((h) => h.index === hillIndex) : undefined;
  if (roundCentroid) {
    if (matchedMapObj && dist2D(roundCentroid.x, roundCentroid.z, matchedMapObj.x, matchedMapObj.z) <= 15) {
      return {
        centroid: { x: matchedMapObj.x, z: matchedMapObj.z },
        radiusM: matchedMapObj.radiusM ?? matchedHill?.radiusM ?? DEFAULT_ON_HILL_RADIUS_M,
        objective: matchedMapObj,
      };
    }
    return { centroid: roundCentroid, radiusM: matchedHill?.radiusM ?? DEFAULT_ON_HILL_RADIUS_M };
  }
  if (matchedMapObj) {
    return {
      centroid: { x: matchedMapObj.x, z: matchedMapObj.z },
      radiusM: matchedMapObj.radiusM ?? matchedHill?.radiusM ?? DEFAULT_ON_HILL_RADIUS_M,
      objective: matchedMapObj,
    };
  }
  if (matchedHill) {
    return { centroid: { x: matchedHill.x, z: matchedHill.z }, radiusM: matchedHill.radiusM };
  }
  return { centroid: null, radiusM: DEFAULT_ON_HILL_RADIUS_M };
}

function avgOrNull(values: Array<number | null>): number | null {
  const valid = values.filter((v): v is number => v !== null);
  if (valid.length === 0) return null;
  return round2(valid.reduce((a, b) => a + b, 0) / valid.length);
}

export function analyzeHardpoint(
  replay: MatchReplayV1,
  options?: AnalyzeHardpointOptions,
): HardpointAnalysis {
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const activePlayers = getActivePlayers(replay, includeBots);
  const playerById = new Map(activePlayers.map((p) => [p.id, p]));
  const indexed = indexTicks(replay);
  const ticks = indexed.ticks;

  const hillChangeEvents = replay.events
    .filter((e) => e.type === "hill_change")
    .sort((a, b) => a.tMs - b.tMs);
  const killEvents = replay.events
    .filter((e) => e.type === "kill")
    .sort((a, b) => a.tMs - b.tMs);
  const spawnEvents = replay.events
    .filter((e) => e.type === "spawn")
    .sort((a, b) => a.tMs - b.tMs);

  const tacticalMap = getTacticalMapById(replay.meta.mapId);
  const mapObjectives = tacticalMap?.objectives;
  const playerZoneTotals = new Map<string, PlayerHardpointZoneSummary>(
    activePlayers.map((p) => [
      p.id,
      { playerId: p.id, ign: p.ign, team: p.team, onHillMs: 0, edgeMs: 0, outsideMs: 0 },
    ]),
  );

  const rotations: HardpointRotationAnalysis[] = [];
  let cycle = 1;
  let prevHillIdx = -1;

  for (let rIdx = 0; rIdx < replay.rounds.length; rIdx++) {
    const round = replay.rounds[rIdx];
    const hillIndex = round.hillIndex ?? (rIdx % 4);
    if (rIdx > 0 && hillIndex <= prevHillIdx) {
      cycle++;
    }
    prevHillIdx = hillIndex;

    const { centroid, radiusM: hillRadius, objective } = resolveHillCentroid(
      replay,
      round.hillIndex,
      round.hillCentroid,
      mapObjectives,
    );
    const radiusM = options?.radiusM ?? hillRadius;
    const edgeRadiusM = options?.edgeRadiusM ?? Math.max(DEFAULT_EDGE_RADIUS_M, radiusM + 2.5);

    const rotHillEvents = hillChangeEvents.filter(
      (e) =>
        e.tMs >= round.startMs &&
        e.tMs <= round.endMs &&
        (e.data?.hillIndex === undefined || e.data.hillIndex === hillIndex),
    );

    // Determine unlockMs (prefer decoded 0x7c lockTimerMs on round, then first active 0x7c event, else round.startMs)
    let unlockMs = round.unlockMs ?? round.startMs;
    if (round.unlockMs === undefined) {
      for (const ev of rotHillEvents) {
        const ctrl = ev.data?.controlState;
        if (ctrl !== undefined && ctrl !== 0xff && ctrl !== 255) {
          unlockMs = ev.tMs;
          break;
        }
      }
    }

    // Hill control time from hill_change events or tick occupancy fallback
    const hillTimeMs: [number, number] = [0, 0];
    let contestedMs = 0;

    if (rotHillEvents.length > 0) {
      for (let i = 0; i < rotHillEvents.length; i++) {
        const curr = rotHillEvents[i];
        const nextT = i + 1 < rotHillEvents.length ? rotHillEvents[i + 1].tMs : round.endMs;
        const dt = Math.max(0, nextT - curr.tMs);
        const ctrl = curr.data?.controlState;
        if (curr.team === 0) {
          hillTimeMs[0] += dt;
        } else if (curr.team === 1) {
          hillTimeMs[1] += dt;
        } else if (ctrl === 3) {
          contestedMs += dt;
        } else if (ctrl === 2) {
          hillTimeMs[0] += dt;
        } else if (ctrl === 1) {
          hillTimeMs[1] += dt;
        }
      }
    } else if (centroid) {
      // Fallback: integrate from ticks using on_hill (<= radiusM)
      const segTicks = ticks.filter((t) => t.tMs >= unlockMs && t.tMs <= round.endMs);
      for (let i = 0; i < segTicks.length; i++) {
        const t = segTicks[i];
        const dt =
          i + 1 < segTicks.length
            ? Math.min(2000, Math.max(0, segTicks[i + 1].tMs - t.tMs))
            : 100;
        let t0On = false;
        let t1On = false;
        for (const ent of t.entities) {
          if (!ent.alive) continue;
          const p = playerById.get(ent.playerId);
          if (!p) continue;
          if (
            distanceToObjectiveBoundaryM(ent.x, ent.y, ent.z, objective, centroid, radiusM) <= 0.1
          ) {
            if (p.team === 0) t0On = true;
            else t1On = true;
          }
        }
        if (t0On && t1On) contestedMs += dt;
        else if (t0On) hillTimeMs[0] += dt;
        else if (t1On) hillTimeMs[1] += dt;
      }
    }

    const pointsScored: [number, number] = [
      Math.round(hillTimeMs[0] / 1000),
      Math.round(hillTimeMs[1] / 1000),
    ];

    // Zone presence time across ticks in [unlockMs, round.endMs]
    const zonePresenceMs = {
      onHill: [0, 0] as [number, number],
      edge: [0, 0] as [number, number],
      outside: [0, 0] as [number, number],
    };
    if (centroid) {
      const segTicks = ticks.filter((t) => t.tMs >= unlockMs && t.tMs <= round.endMs);
      for (let i = 0; i < segTicks.length; i++) {
        const t = segTicks[i];
        const dt =
          i + 1 < segTicks.length
            ? Math.min(2000, Math.max(0, segTicks[i + 1].tMs - t.tMs))
            : 100;
        for (const ent of t.entities) {
          if (!ent.alive) continue;
          const p = playerById.get(ent.playerId);
          if (!p) continue;
          const pz = playerZoneTotals.get(p.id);
          if (objective) {
            const bDist = distanceToObjectiveBoundaryM(ent.x, ent.y, ent.z, objective, centroid, radiusM);
            const zone: HillZone = bDist <= 0.1 ? "on_hill" : bDist <= DEFAULT_EDGE_RADIUS_M ? "edge" : "outside";
            if (zone === "on_hill") { zonePresenceMs.onHill[p.team] += dt; if (pz) pz.onHillMs += dt; }
            else if (zone === "edge") { zonePresenceMs.edge[p.team] += dt; if (pz) pz.edgeMs += dt; }
            else { zonePresenceMs.outside[p.team] += dt; if (pz) pz.outsideMs += dt; }
          } else {
            const d = dist2D(ent.x, ent.z, centroid.x, centroid.z);
            const zone = classifyHillZone(d, radiusM, edgeRadiusM);
            if (zone === "on_hill") { zonePresenceMs.onHill[p.team] += dt; if (pz) pz.onHillMs += dt; }
            else if (zone === "edge") { zonePresenceMs.edge[p.team] += dt; if (pz) pz.edgeMs += dt; }
            else { zonePresenceMs.outside[p.team] += dt; if (pz) pz.outsideMs += dt; }
          }
        }
      }
    }

    // Spawns held team (closest mean spawn/anchor distance to hill around unlock)
    let spawnsHeldTeam: TeamId | null = null;
    if (centroid) {
      const spawnDistSum: [number, number] = [0, 0];
      const spawnCount: [number, number] = [0, 0];
      const windowSpawns = spawnEvents.filter(
        (e) =>
          e.tMs >= unlockMs - ARRIVAL_PRE_UNLOCK_MS &&
          e.tMs <= round.endMs &&
          e.x !== undefined &&
          e.z !== undefined,
      );
      for (const sp of windowSpawns) {
        const p = sp.actorId ? playerById.get(sp.actorId) : undefined;
        const team = sp.team ?? p?.team;
        if (team === undefined || sp.x === undefined || sp.z === undefined) continue;
        spawnDistSum[team] += dist2D(sp.x, sp.z, centroid.x, centroid.z);
        spawnCount[team] += 1;
      }
      if (spawnCount[0] > 0 && spawnCount[1] > 0) {
        const mean0 = spawnDistSum[0] / spawnCount[0];
        const mean1 = spawnDistSum[1] / spawnCount[1];
        if (Math.abs(mean0 - mean1) >= 1.0) {
          spawnsHeldTeam = mean0 < mean1 ? 0 : 1;
        }
      } else {
        // Fallback: average alive player proximity at unlockMs..unlockMs+10s
        const anchorDistSum: [number, number] = [0, 0];
        const anchorCount: [number, number] = [0, 0];
        for (const t of ticks) {
          if (t.tMs < unlockMs - 2000 || t.tMs > unlockMs + 10_000) continue;
          for (const ent of t.entities) {
            if (!ent.alive) continue;
            const p = playerById.get(ent.playerId);
            if (!p) continue;
            anchorDistSum[p.team] += dist2D(ent.x, ent.z, centroid.x, centroid.z);
            anchorCount[p.team] += 1;
          }
        }
        if (anchorCount[0] > 0 && anchorCount[1] > 0) {
          const mean0 = anchorDistSum[0] / anchorCount[0];
          const mean1 = anchorDistSum[1] / anchorCount[1];
          if (Math.abs(mean0 - mean1) >= 1.0) {
            spawnsHeldTeam = mean0 < mean1 ? 0 : 1;
          }
        }
      }
    }

    // Arrivals per team within [unlockMs - 12000, unlockMs + 30000]
    const winStart = Math.max(0, unlockMs - ARRIVAL_PRE_UNLOCK_MS);
    const winEnd = Math.min(round.endMs, unlockMs + ARRIVAL_POST_UNLOCK_MS);
    const arrivalTimeByPlayer = new Map<string, number>();

    if (centroid) {
      for (const t of ticks) {
        if (t.tMs < winStart) continue;
        if (t.tMs > winEnd) break;
        for (const ent of t.entities) {
          if (!ent.alive) continue;
          if (arrivalTimeByPlayer.has(ent.playerId)) continue;
          if (!playerById.has(ent.playerId)) continue;
          if (
            distanceToObjectiveBoundaryM(ent.x, ent.y, ent.z, objective, centroid, radiusM) <=
            DEFAULT_EDGE_RADIUS_M
          ) {
            arrivalTimeByPlayer.set(ent.playerId, t.tMs);
          }
        }
      }
    }

    const buildTeamArrival = (team: TeamId): HardpointTeamArrival => {
      const teamArrivals = activePlayers
        .filter((p) => p.team === team && arrivalTimeByPlayer.has(p.id))
        .map((p) => ({ playerId: p.id, tMs: arrivalTimeByPlayer.get(p.id)! }))
        .sort((a, b) => a.tMs - b.tMs);

      return {
        team,
        firstPlayerOffsetMs:
          teamArrivals[0] !== undefined ? teamArrivals[0].tMs - unlockMs : null,
        thirdPlayerOffsetMs:
          teamArrivals[2] !== undefined ? teamArrivals[2].tMs - unlockMs : null,
        firstPlayerId: teamArrivals[0]?.playerId,
        thirdPlayerId: teamArrivals[2]?.playerId,
        arrivedPlayerIds: teamArrivals.map((a) => a.playerId),
        arrivedCount: teamArrivals.length,
      };
    };

    const arrivals: [HardpointTeamArrival, HardpointTeamArrival] = [
      buildTeamArrival(0),
      buildTeamArrival(1),
    ];

    // Late rotation classification
    const lateRotations: HardpointLateRotation[] = [];
    const lateRotationReasons: Record<string, LateRotationReason> = {};

    for (const p of activePlayers) {
      const arrMs = arrivalTimeByPlayer.get(p.id);
      const offsetMs = arrMs !== undefined ? arrMs - unlockMs : null;
      if (offsetMs !== null && offsetMs <= LATE_ARRIVAL_THRESHOLD_MS) {
        continue;
      }
      const routeEnd = Math.min(arrMs ?? unlockMs + 15_000, unlockMs + 15_000);
      const diedOnRoute = killEvents.some(
        (k) => k.targetId === p.id && k.tMs >= winStart && k.tMs <= routeEnd,
      );
      let reason: LateRotationReason;
      if (diedOnRoute) {
        reason = "died_on_route";
      } else {
        const farSpawn =
          centroid !== null &&
          spawnEvents.some(
            (s) =>
              s.actorId === p.id &&
              s.tMs >= winStart &&
              s.tMs <= routeEnd &&
              s.x !== undefined &&
              s.z !== undefined &&
              dist2D(s.x, s.z, centroid.x, centroid.z) > FAR_RESPAWN_DIST_M,
          );
        reason = farSpawn ? "respawned_far" : "pathing_delay";
      }
      lateRotationReasons[p.id] = reason;
      lateRotations.push({
        playerId: p.id,
        ign: p.ign,
        team: p.team,
        reason,
        arrivalOffsetMs: offsetMs,
      });
    }

    rotations.push({
      rotationIndex: round.index,
      cycle,
      label: round.label,
      hillIndex,
      startMs: round.startMs,
      unlockMs,
      endMs: round.endMs,
      hillCentroid: centroid,
      radiusM,
      edgeRadiusM,
      pointsScored,
      hillTimeMs,
      contestedMs,
      spawnsHeldTeam,
      arrivals,
      lateRotations,
      lateRotationReasons,
      zonePresenceMs,
    });
  }

  const totalHillTimeMs: [number, number] = [0, 0];
  let totalContestedMs = 0;
  const totalPointsScored: [number, number] = [0, 0];
  for (const r of rotations) {
    totalHillTimeMs[0] += r.hillTimeMs[0];
    totalHillTimeMs[1] += r.hillTimeMs[1];
    totalContestedMs += r.contestedMs;
    totalPointsScored[0] += r.pointsScored[0];
    totalPointsScored[1] += r.pointsScored[1];
  }

  return {
    mode: replay.meta.mode,
    hills: replay.hills ?? [],
    rotations,
    totalHillTimeMs,
    totalContestedMs,
    totalPointsScored,
    avgFirstArrivalMs: [
      avgOrNull(rotations.map((r) => r.arrivals[0].firstPlayerOffsetMs)),
      avgOrNull(rotations.map((r) => r.arrivals[1].firstPlayerOffsetMs)),
    ],
    avgThirdArrivalMs: [
      avgOrNull(rotations.map((r) => r.arrivals[0].thirdPlayerOffsetMs)),
      avgOrNull(rotations.map((r) => r.arrivals[1].thirdPlayerOffsetMs)),
    ],
    playerZonePresence: Array.from(playerZoneTotals.values()),
  };
}

export function compareHardpointRotations(
  replayA: MatchReplayV1,
  replayB: MatchReplayV1,
  options?: AnalyzeHardpointOptions,
): HardpointComparisonResult {
  const a = analyzeHardpoint(replayA, options);
  const b = analyzeHardpoint(replayB, options);

  const rotations: HardpointRotationComparison[] = a.rotations.map((rotA, idx) => {
    const rotB = b.rotations[idx];
    const diffOrNull = (x: number | null, y: number | null): number | null =>
      x !== null && y !== null ? x - y : null;

    return {
      rotationIndex: rotA.rotationIndex,
      label: rotA.label,
      hillIndexA: rotA.hillIndex,
      hillIndexB: rotB ? rotB.hillIndex : null,
      hillTimeDeltaMs: [
        rotA.hillTimeMs[0] - (rotB?.hillTimeMs[0] ?? 0),
        rotA.hillTimeMs[1] - (rotB?.hillTimeMs[1] ?? 0),
      ],
      pointsDelta: [
        rotA.pointsScored[0] - (rotB?.pointsScored[0] ?? 0),
        rotA.pointsScored[1] - (rotB?.pointsScored[1] ?? 0),
      ],
      contestedDeltaMs: rotA.contestedMs - (rotB?.contestedMs ?? 0),
      firstArrivalDeltaMs: [
        diffOrNull(rotA.arrivals[0].firstPlayerOffsetMs, rotB?.arrivals[0].firstPlayerOffsetMs ?? null),
        diffOrNull(rotA.arrivals[1].firstPlayerOffsetMs, rotB?.arrivals[1].firstPlayerOffsetMs ?? null),
      ],
      thirdArrivalDeltaMs: [
        diffOrNull(rotA.arrivals[0].thirdPlayerOffsetMs, rotB?.arrivals[0].thirdPlayerOffsetMs ?? null),
        diffOrNull(rotA.arrivals[1].thirdPlayerOffsetMs, rotB?.arrivals[1].thirdPlayerOffsetMs ?? null),
      ],
      spawnsHeldMatch: rotB !== undefined && rotA.spawnsHeldTeam === rotB.spawnsHeldTeam,
    };
  });

  return { replayA: a, replayB: b, rotations };
}
