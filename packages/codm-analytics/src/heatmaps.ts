import type { MatchReplayV1, TeamId } from "@codm/replay-parser";
import { findEntityNearTime, indexTicks, round2 } from "./utils.js";

export type HeatmapKind = "deaths" | "kills" | "positions";

export interface HeatmapFilter {
  kind: HeatmapKind;
  playerIds?: string[];
  team?: TeamId;
  roundLabels?: string[];
  excludeTraining?: boolean;
  excludeBots?: boolean;
  epsM?: number;
  minPoints?: number;
}

export interface HeatmapPoint {
  x: number;
  z: number;
  tMs: number;
  playerId?: string;
  team?: TeamId;
}

export interface KillerOriginVector {
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  tMs: number;
  killerId?: string;
  victimId?: string;
}

export interface HeatmapCluster {
  id: number;
  cx: number;
  cz: number;
  count: number;
  sharePct: number;
  totalSharePct: number;
  points: HeatmapPoint[];
  killerVectors: KillerOriginVector[];
}

export interface HeatmapResult {
  kind: HeatmapKind;
  totalPoints: number;
  clusteredPoints: number;
  noisePoints: number;
  clusters: HeatmapCluster[];
}

interface ExtractedSample {
  point: HeatmapPoint;
  vector?: KillerOriginVector;
}

function inRoundWindows(
  tMs: number,
  windows: Array<{ startMs: number; endMs: number }> | null,
): boolean {
  if (!windows) return true;
  for (const w of windows) {
    if (tMs >= w.startMs && tMs <= w.endMs) return true;
  }
  return false;
}

export function buildHeatmap(replays: MatchReplayV1[], filter: HeatmapFilter): HeatmapResult {
  const epsM = filter.epsM ?? 3.5;
  const minPoints = Math.max(1, filter.minPoints ?? 2);
  const excludeTraining = filter.excludeTraining ?? true;

  const hasNonTraining = replays.some((r) => r.meta.mode !== "training");
  const filteredReplays =
    excludeTraining && hasNonTraining
      ? replays.filter((r) => r.meta.mode !== "training")
      : replays;

  const playerIdFilter = filter.playerIds ? new Set(filter.playerIds) : null;
  const roundLabelFilter = filter.roundLabels ? new Set(filter.roundLabels) : null;

  const samples: ExtractedSample[] = [];

  for (const replay of filteredReplays) {
    const excludeBots =
      filter.excludeBots ??
      (replay.meta.mode !== "training" && replay.players.some((p) => !p.isSpectator && !p.isBot));

    const playerById = new Map(replay.players.map((p) => [p.id, p]));
    const indexed = indexTicks(replay);

    const windows = roundLabelFilter
      ? replay.rounds
          .filter((r) => roundLabelFilter.has(r.label))
          .map((r) => ({ startMs: r.startMs, endMs: r.endMs }))
      : null;

    if (filter.kind === "positions") {
      for (const tick of indexed.ticks) {
        if (!inRoundWindows(tick.tMs, windows)) continue;
        for (const ent of tick.entities) {
          if (!ent.alive) continue;
          const p = playerById.get(ent.playerId);
          if (p?.isSpectator) continue;
          if (excludeBots && p?.isBot) continue;
          if (playerIdFilter && !playerIdFilter.has(ent.playerId)) continue;
          if (filter.team !== undefined && p?.team !== filter.team) continue;
          samples.push({
            point: {
              x: ent.x,
              z: ent.z,
              tMs: tick.tMs,
              playerId: ent.playerId,
              team: p?.team,
            },
          });
        }
      }
    } else {
      for (const ev of replay.events) {
        if (ev.type !== "kill") continue;
        if (!inRoundWindows(ev.tMs, windows)) continue;

        const killer = ev.actorId ? playerById.get(ev.actorId) : undefined;
        const victim = ev.targetId ? playerById.get(ev.targetId) : undefined;
        const subjectId = filter.kind === "kills" ? ev.actorId : ev.targetId;
        const subject = filter.kind === "kills" ? killer : victim;

        if (subject?.isSpectator) continue;
        if (excludeBots && subject?.isBot) continue;
        if (playerIdFilter && (!subjectId || !playerIdFilter.has(subjectId))) continue;
        if (filter.team !== undefined && subject?.team !== filter.team) continue;

        const killerEnt = ev.actorId ? findEntityNearTime(indexed, ev.actorId, ev.tMs) : undefined;
        const victimEnt = ev.targetId ? findEntityNearTime(indexed, ev.targetId, ev.tMs) : undefined;

        const toX = ev.x ?? victimEnt?.x;
        const toZ = ev.z ?? victimEnt?.z;
        const fromX = killerEnt?.x ?? toX;
        const fromZ = killerEnt?.z ?? toZ;

        const px = filter.kind === "kills" ? (killerEnt?.x ?? ev.x) : toX;
        const pz = filter.kind === "kills" ? (killerEnt?.z ?? ev.z) : toZ;
        if (px === undefined || pz === undefined) continue;

        const vector: KillerOriginVector | undefined =
          fromX !== undefined && fromZ !== undefined && toX !== undefined && toZ !== undefined
            ? {
                fromX: round2(fromX),
                fromZ: round2(fromZ),
                toX: round2(toX),
                toZ: round2(toZ),
                tMs: ev.tMs,
                killerId: ev.actorId,
                victimId: ev.targetId,
              }
            : undefined;

        samples.push({
          point: {
            x: round2(px),
            z: round2(pz),
            tMs: ev.tMs,
            playerId: subjectId,
            team: subject?.team,
          },
          vector,
        });
      }
    }
  }

  // Deterministic DBSCAN clustering with uniform 2D spatial hash grid (cell size = epsM)
  const n = samples.length;
  const labels = new Int32Array(n); // 0 = unvisited, -1 = noise, >0 = clusterId
  const inQueueCluster = new Int32Array(n);
  let clusterCount = 0;

  const epsSq = epsM * epsM;
  const cellSize = epsM > 0 ? epsM : 1e-6;
  const grid = new Map<number, Map<number, number[]>>();
  for (let i = 0; i < n; i++) {
    const p = samples[i].point;
    const gx = Math.floor(p.x / cellSize);
    const gz = Math.floor(p.z / cellSize);
    let col: Map<number, number[]> | undefined = grid.get(gx);
    if (!col) {
      col = new Map<number, number[]>();
      grid.set(gx, col);
    }
    let cell: number[] | undefined = col.get(gz);
    if (!cell) {
      cell = [];
      col.set(gz, cell);
    }
    cell.push(i);
  }

  const expandFrom = (idx: number, cid: number, queue: number[]): boolean => {
    const p = samples[idx].point;
    const px = p.x;
    const pz = p.z;
    const gx = Math.floor(px / cellSize);
    const gz = Math.floor(pz / cellSize);
    let hitCount = 0;
    const pending: number[] = [];

    for (let dx = -1; dx <= 1; dx++) {
      const gridCol: Map<number, number[]> | undefined = grid.get(gx + dx);
      if (!gridCol) continue;
      for (let dz = -1; dz <= 1; dz++) {
        const gridCell: number[] | undefined = gridCol.get(gz + dz);
        if (!gridCell) continue;
        for (let k = 0; k < gridCell.length; k++) {
          const j: number = gridCell[k];
          const alreadyHandled = inQueueCluster[j] === cid || labels[j] > 0;
          if (hitCount >= minPoints && alreadyHandled) {
            continue;
          }
          const q = samples[j].point;
          const ddx = px - q.x;
          const ddz = pz - q.z;
          if (ddx * ddx + ddz * ddz <= epsSq) {
            hitCount++;
            if (!alreadyHandled) {
              if (hitCount >= minPoints) {
                if (pending.length > 0) {
                  for (let pi = 0; pi < pending.length; pi++) {
                    const pj = pending[pi];
                    if (inQueueCluster[pj] !== cid) {
                      inQueueCluster[pj] = cid;
                      queue.push(pj);
                    }
                  }
                  pending.length = 0;
                }
                inQueueCluster[j] = cid;
                queue.push(j);
              } else {
                pending.push(j);
              }
            } else if (hitCount === minPoints && pending.length > 0) {
              for (let pi = 0; pi < pending.length; pi++) {
                const pj = pending[pi];
                if (inQueueCluster[pj] !== cid) {
                  inQueueCluster[pj] = cid;
                  queue.push(pj);
                }
              }
              pending.length = 0;
            }
          }
        }
      }
    }
    return hitCount >= minPoints;
  };

  for (let i = 0; i < n; i++) {
    if (labels[i] !== 0) continue;
    const nextCid = clusterCount + 1;
    const queue: number[] = [];
    if (!expandFrom(i, nextCid, queue)) {
      labels[i] = -1;
      continue;
    }
    clusterCount = nextCid;
    labels[i] = clusterCount;
    inQueueCluster[i] = clusterCount;
    for (let qi = 0; qi < queue.length; qi++) {
      const nb = queue[qi];
      if (labels[nb] === -1) {
        labels[nb] = clusterCount;
      }
      if (labels[nb] !== 0) continue;
      labels[nb] = clusterCount;
      expandFrom(nb, clusterCount, queue);
    }
  }

  const grouped = new Map<number, ExtractedSample[]>();
  let noisePoints = 0;
  for (let i = 0; i < n; i++) {
    const cid = labels[i];
    if (cid <= 0) {
      noisePoints++;
      continue;
    }
    let arr = grouped.get(cid);
    if (!arr) {
      arr = [];
      grouped.set(cid, arr);
    }
    arr.push(samples[i]);
  }

  const clusteredPoints = n - noisePoints;

  const rawClusters = Array.from(grouped.values()).map((items) => {
    const count = items.length;
    const cx = round2(items.reduce((s, it) => s + it.point.x, 0) / count);
    const cz = round2(items.reduce((s, it) => s + it.point.z, 0) / count);
    const points = items.map((it) => it.point);
    const killerVectors = items
      .map((it) => it.vector)
      .filter((v): v is KillerOriginVector => v !== undefined);
    return {
      cx,
      cz,
      count,
      sharePct: clusteredPoints > 0 ? round2((count / clusteredPoints) * 100) : 0,
      totalSharePct: n > 0 ? round2((count / n) * 100) : 0,
      points,
      killerVectors,
    };
  });

  rawClusters.sort((a, b) => b.count - a.count || a.cx - b.cx || a.cz - b.cz);

  const clusters: HeatmapCluster[] = rawClusters.map((c, idx) => ({
    id: idx + 1,
    ...c,
  }));

  return {
    kind: filter.kind,
    totalPoints: n,
    clusteredPoints,
    noisePoints,
    clusters,
  };
}
