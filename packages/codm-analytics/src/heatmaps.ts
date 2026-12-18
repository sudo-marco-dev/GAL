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

  // Deterministic exact DBSCAN clustering accelerated by epsM/sqrt(2) spatial cells:
  // Any two points inside the same square cell of side epsM / sqrt(2) are strictly <= epsM apart,
  // so dense cells (>= minPoints) are atomic core cliques explored at most once per neighbor cell.
  const n = samples.length;
  const labels = new Int32Array(n); // 0 = unvisited, -1 = noise, >0 = clusterId
  let clusterCount = 0;

  const epsSq = epsM * epsM;
  const cellSize = epsM > 0 ? epsM / Math.SQRT2 : 1e-6;

  interface GridCell {
    gx: number;
    gz: number;
    indices: number[];
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    isDense: boolean;
    claimedBy: number;
  }

  const grid = new Map<number, Map<number, GridCell>>();
  const allCells: GridCell[] = [];
  const pointCell: GridCell[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const p = samples[i].point;
    const gx = Math.floor(p.x / cellSize);
    const gz = Math.floor(p.z / cellSize);
    let col = grid.get(gx);
    if (!col) {
      col = new Map<number, GridCell>();
      grid.set(gx, col);
    }
    let cell = col.get(gz);
    if (!cell) {
      cell = {
        gx,
        gz,
        indices: [i],
        minX: p.x,
        maxX: p.x,
        minZ: p.z,
        maxZ: p.z,
        isDense: false,
        claimedBy: 0,
      };
      col.set(gz, cell);
      allCells.push(cell);
    } else {
      cell.indices.push(i);
      if (p.x < cell.minX) cell.minX = p.x;
      if (p.x > cell.maxX) cell.maxX = p.x;
      if (p.z < cell.minZ) cell.minZ = p.z;
      if (p.z > cell.maxZ) cell.maxZ = p.z;
    }
    pointCell[i] = cell;
  }

  for (const cell of allCells) {
    if (cell.indices.length >= minPoints) {
      cell.isDense = true;
    }
  }

  const isCore = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const cell = pointCell[i];
    if (cell.isDense) {
      isCore[i] = 1;
      continue;
    }
    const p = samples[i].point;
    const px = p.x;
    const pz = p.z;
    let hits = 0;
    outer: for (let dx = -2; dx <= 2; dx++) {
      const col = grid.get(cell.gx + dx);
      if (!col) continue;
      for (let dz = -2; dz <= 2; dz++) {
        const nbCell = col.get(cell.gz + dz);
        if (!nbCell) continue;
        if (
          px + epsM < nbCell.minX ||
          px - epsM > nbCell.maxX ||
          pz + epsM < nbCell.minZ ||
          pz - epsM > nbCell.maxZ
        ) {
          continue;
        }
        const idxs = nbCell.indices;
        for (let k = 0; k < idxs.length; k++) {
          const q = samples[idxs[k]].point;
          const ddx = px - q.x;
          const ddz = pz - q.z;
          if (ddx * ddx + ddz * ddz <= epsSq) {
            hits++;
            if (hits >= minPoints) {
              isCore[i] = 1;
              break outer;
            }
          }
        }
      }
    }
  }

  const cellsOverlapWithinEps = (a: GridCell, b: GridCell): boolean =>
    !(
      a.maxX + epsM < b.minX ||
      b.maxX + epsM < a.minX ||
      a.maxZ + epsM < b.minZ ||
      b.maxZ + epsM < a.minZ
    );

  const anyPairWithinEps = (a: GridCell, b: GridCell): boolean => {
    const ai = a.indices;
    const bi = b.indices;
    for (let u = 0; u < ai.length; u++) {
      const p = samples[ai[u]].point;
      const px = p.x;
      const pz = p.z;
      if (
        px + epsM < b.minX ||
        px - epsM > b.maxX ||
        pz + epsM < b.minZ ||
        pz - epsM > b.maxZ
      ) {
        continue;
      }
      for (let v = 0; v < bi.length; v++) {
        const q = samples[bi[v]].point;
        const ddx = px - q.x;
        const ddz = pz - q.z;
        if (ddx * ddx + ddz * ddz <= epsSq) {
          return true;
        }
      }
    }
    return false;
  };

  for (let i = 0; i < n; i++) {
    if (labels[i] !== 0) continue;
    if (isCore[i] === 0) {
      labels[i] = -1;
      continue;
    }

    const cid = ++clusterCount;
    const denseQueue: GridCell[] = [];
    const sparseQueue: number[] = [];

    const startCell = pointCell[i];
    if (startCell.isDense) {
      startCell.claimedBy = cid;
      for (let k = 0; k < startCell.indices.length; k++) {
        labels[startCell.indices[k]] = cid;
      }
      denseQueue.push(startCell);
    } else {
      labels[i] = cid;
      sparseQueue.push(i);
    }

    let dHead = 0;
    let sHead = 0;
    while (dHead < denseQueue.length || sHead < sparseQueue.length) {
      if (dHead < denseQueue.length) {
        const cellA = denseQueue[dHead++];
        for (let dx = -2; dx <= 2; dx++) {
          const col = grid.get(cellA.gx + dx);
          if (!col) continue;
          for (let dz = -2; dz <= 2; dz++) {
            const cellB: GridCell | undefined = col.get(cellA.gz + dz);
            if (!cellB || cellB.claimedBy === cid) continue;
            if (!cellsOverlapWithinEps(cellA, cellB)) continue;

            if (cellB.isDense) {
              if (anyPairWithinEps(cellA, cellB)) {
                cellB.claimedBy = cid;
                for (let k = 0; k < cellB.indices.length; k++) {
                  labels[cellB.indices[k]] = cid;
                }
                denseQueue.push(cellB);
              }
            } else {
              const bi: number[] = cellB.indices;
              const ai: number[] = cellA.indices;
              for (let v = 0; v < bi.length; v++) {
                const qIdx = bi[v];
                if (labels[qIdx] > 0) continue;
                const q = samples[qIdx].point;
                const qx = q.x;
                const qz = q.z;
                if (
                  qx + epsM < cellA.minX ||
                  qx - epsM > cellA.maxX ||
                  qz + epsM < cellA.minZ ||
                  qz - epsM > cellA.maxZ
                ) {
                  continue;
                }
                for (let u = 0; u < ai.length; u++) {
                  const p = samples[ai[u]].point;
                  const ddx = p.x - qx;
                  const ddz = p.z - qz;
                  if (ddx * ddx + ddz * ddz <= epsSq) {
                    labels[qIdx] = cid;
                    if (isCore[qIdx] === 1) {
                      sparseQueue.push(qIdx);
                    }
                    break;
                  }
                }
              }
            }
          }
        }
      } else {
        const uIdx = sparseQueue[sHead++];
        const uCell = pointCell[uIdx];
        const u = samples[uIdx].point;
        const ux = u.x;
        const uz = u.z;
        for (let dx = -2; dx <= 2; dx++) {
          const col = grid.get(uCell.gx + dx);
          if (!col) continue;
          for (let dz = -2; dz <= 2; dz++) {
            const cellB: GridCell | undefined = col.get(uCell.gz + dz);
            if (!cellB || cellB.claimedBy === cid) continue;
            if (
              ux + epsM < cellB.minX ||
              ux - epsM > cellB.maxX ||
              uz + epsM < cellB.minZ ||
              uz - epsM > cellB.maxZ
            ) {
              continue;
            }
            const bi: number[] = cellB.indices;
            if (cellB.isDense) {
              for (let v = 0; v < bi.length; v++) {
                const q = samples[bi[v]].point;
                const ddx = ux - q.x;
                const ddz = uz - q.z;
                if (ddx * ddx + ddz * ddz <= epsSq) {
                  cellB.claimedBy = cid;
                  for (let k = 0; k < bi.length; k++) {
                    labels[bi[k]] = cid;
                  }
                  denseQueue.push(cellB);
                  break;
                }
              }
            } else {
              for (let v = 0; v < bi.length; v++) {
                const qIdx = bi[v];
                if (labels[qIdx] > 0) continue;
                const q = samples[qIdx].point;
                const ddx = ux - q.x;
                const ddz = uz - q.z;
                if (ddx * ddx + ddz * ddz <= epsSq) {
                  labels[qIdx] = cid;
                  if (isCore[qIdx] === 1) {
                    sparseQueue.push(qIdx);
                  }
                }
              }
            }
          }
        }
      }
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
