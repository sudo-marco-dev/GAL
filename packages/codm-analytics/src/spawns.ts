import type { MatchReplayV1, TeamId } from "@codm/replay-parser";
import { analyzeHardpoint } from "./hardpoint.js";
import { dist2D, findEntityNearTime, getActivePlayers, indexTicks, round2, shouldIncludeBots } from "./utils.js";

export type SpawnTimingBucket = "all" | "first_15s" | "mid" | "last_15s";

export interface SpawnPointCluster {
  rank: number;
  x: number;
  z: number;
  radiusM: number;
  count: number;
  totalPct: number;
  team0Count: number;
  team1Count: number;
  team0Pct: number;
  team1Pct: number;
  first15sPct: number;
  matchesSeen: number;
  hillsSeen: number[];
}

export interface HardpointSpawnAnalysis {
  mapId: number | null;
  hillIndex: number | null;
  timing: SpawnTimingBucket;
  replayCount: number;
  totalSpawns: number;
  availableHills: number[];
  clusters: SpawnPointCluster[];
}

export interface AnalyzeHardpointSpawnsOptions {
  mapId?: number;
  hillIndex?: number;
  timing?: SpawnTimingBucket;
  team?: TeamId | "all";
  clusterRadiusM?: number;
  includeBots?: boolean;
}

interface RawSpawnPoint {
  x: number;
  z: number;
  team: TeamId;
  timing: Exclude<SpawnTimingBucket, "all">;
  hillIndex: number;
  replayHash: string;
}

export function analyzeHardpointSpawns(
  replays: MatchReplayV1[],
  options?: AnalyzeHardpointSpawnsOptions,
): HardpointSpawnAnalysis {
  const timingFilter = options?.timing ?? "all";
  const clusterRadiusM = options?.clusterRadiusM ?? 9.5;
  const hillFilter = options?.hillIndex ?? null;
  const teamFilter = options?.team ?? "all";

  const hpReplays = replays.filter((r) => {
    if (r.meta.mode !== "hardpoint") return false;
    if (options?.mapId !== undefined && r.meta.mapId !== options.mapId) return false;
    return true;
  });

  const rawPoints: RawSpawnPoint[] = [];
  const availableHillsSet = new Set<number>();

  for (const replay of hpReplays) {
    const includeBots = shouldIncludeBots(replay, options?.includeBots);
    const activePlayers = getActivePlayers(replay, includeBots);
    const playerById = new Map(activePlayers.map((p) => [p.id, p]));
    const hp = analyzeHardpoint(replay, { includeBots });

    for (const rot of hp.rotations) {
      availableHillsSet.add(rot.hillIndex);
    }

    for (const ev of replay.events) {
      if (ev.type !== "spawn" || ev.x === undefined || ev.z === undefined) continue;
      if (ev.actorId && !playerById.has(ev.actorId)) continue;
      const p = ev.actorId ? playerById.get(ev.actorId) : undefined;
      const team: TeamId = ev.team ?? p?.team ?? 0;
      if (teamFilter !== "all" && team !== teamFilter) continue;

      // Match spawn timestamp to active HP rotation
      let rot = hp.rotations.find((r) => ev.tMs >= r.startMs && ev.tMs <= r.endMs);
      if (!rot && hp.rotations.length > 0) {
        rot = hp.rotations[0];
      }
      const hillIdx = rot?.hillIndex ?? 1;
      availableHillsSet.add(hillIdx);
      if (hillFilter !== null && hillIdx !== hillFilter) continue;

      let bucket: Exclude<SpawnTimingBucket, "all"> = "mid";
      if (rot) {
        if (ev.tMs <= rot.unlockMs + 15_000) bucket = "first_15s";
        else if (ev.tMs >= rot.endMs - 15_000) bucket = "last_15s";
      }
      if (timingFilter !== "all" && bucket !== timingFilter) continue;

      rawPoints.push({
        x: ev.x,
        z: ev.z,
        team,
        timing: bucket,
        hillIndex: hillIdx,
        replayHash: replay.meta.replayHash,
      });
    }
  }

  // Greedy radius clustering sorted stably by coordinate
  const groups: Array<{
    points: RawSpawnPoint[];
    sumX: number;
    sumZ: number;
  }> = [];

  for (const pt of rawPoints) {
    let bestGroup: (typeof groups)[number] | undefined;
    let bestDist = Infinity;
    for (const g of groups) {
      const cx = g.sumX / g.points.length;
      const cz = g.sumZ / g.points.length;
      const d = dist2D(pt.x, pt.z, cx, cz);
      if (d <= clusterRadiusM && d < bestDist) {
        bestDist = d;
        bestGroup = g;
      }
    }
    if (bestGroup) {
      bestGroup.points.push(pt);
      bestGroup.sumX += pt.x;
      bestGroup.sumZ += pt.z;
    } else {
      groups.push({ points: [pt], sumX: pt.x, sumZ: pt.z });
    }
  }

  const totalSpawns = rawPoints.length;
  const clusters: SpawnPointCluster[] = groups
    .map((g) => {
      const cx = g.sumX / g.points.length;
      const cz = g.sumZ / g.points.length;
      let maxR = 2.0;
      let t0 = 0;
      let t1 = 0;
      let first15 = 0;
      const matches = new Set<string>();
      const hills = new Set<number>();

      for (const p of g.points) {
        const d = dist2D(p.x, p.z, cx, cz);
        if (d > maxR) maxR = d;
        if (p.team === 0) t0 += 1;
        else t1 += 1;
        if (p.timing === "first_15s") first15 += 1;
        matches.add(p.replayHash);
        hills.add(p.hillIndex);
      }

      return {
        rank: 0,
        x: round2(cx),
        z: round2(cz),
        radiusM: round2(maxR),
        count: g.points.length,
        totalPct: totalSpawns > 0 ? round2((g.points.length / totalSpawns) * 100) : 0,
        team0Count: t0,
        team1Count: t1,
        team0Pct: g.points.length > 0 ? round2((t0 / g.points.length) * 100) : 0,
        team1Pct: g.points.length > 0 ? round2((t1 / g.points.length) * 100) : 0,
        first15sPct: g.points.length > 0 ? round2((first15 / g.points.length) * 100) : 0,
        matchesSeen: matches.size,
        hillsSeen: Array.from(hills).sort((a, b) => a - b),
      };
    })
    .sort((a, b) => b.count - a.count || a.x - b.x);

  clusters.forEach((c, idx) => {
    c.rank = idx + 1;
  });

  const resolvedMapId =
    options?.mapId ?? (hpReplays.length === 1 ? hpReplays[0].meta.mapId : null);

  return {
    mapId: resolvedMapId,
    hillIndex: hillFilter,
    timing: timingFilter,
    replayCount: hpReplays.length,
    totalSpawns,
    availableHills: Array.from(availableHillsSet).sort((a, b) => a - b),
    clusters,
  };
}

export interface SpawnRelayFlip {
  tMs: number;
  team: TeamId;
  playerId: string;
  playerIgn: string;
  fromSide: "A" | "B";
  toSide: "A" | "B";
  attribution: "held" | "open";
  anchorPlayerId?: string;
  anchorIgn?: string;
  anchorDistM?: number;
}

export interface SpawnRelayAnalysis {
  hasSplit: boolean;
  centroidSeparationM: number;
  sideA: { x: number; z: number; count: number } | null;
  sideB: { x: number; z: number; count: number } | null;
  flips: SpawnRelayFlip[];
  teamFlipCounts: [number, number];
  teamHeldFlipCounts: [number, number];
  teamOpenFlipCounts: [number, number];
  spawnsFavorPct: [number, number];
}

export function analyzeSpawnRelay(
  replay: MatchReplayV1,
  options?: { includeBots?: boolean },
): SpawnRelayAnalysis {
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const activePlayers = getActivePlayers(replay, includeBots);
  const playerById = new Map(activePlayers.map((p) => [p.id, p]));
  const t0 = replay.meta.liveStartMs ?? 0;

  const hp = replay.meta.mode === "hardpoint" ? analyzeHardpoint(replay, { includeBots }) : null;
  const rotWindows = (hp?.rotations ?? []).map((r) => [r.unlockMs - 5000, r.unlockMs + 12_000] as const);

  // Cluster spawns at t > t0 + 20_000 ms via 2-means
  const spawns = replay.events
    .filter(
      (e) =>
        e.type === "spawn" &&
        e.tMs > t0 + 20_000 &&
        e.x !== undefined &&
        e.z !== undefined &&
        (!e.actorId || playerById.has(e.actorId)),
    )
    .sort((a, b) => a.tMs - b.tMs);

  let spawnsFavor0 = 0;
  let spawnsFavor1 = 0;
  if (hp) {
    for (const rot of hp.rotations) {
      if (rot.spawnsHeldTeam === 0) spawnsFavor0 += 1;
      else if (rot.spawnsHeldTeam === 1) spawnsFavor1 += 1;
    }
  }
  const totalFavored = spawnsFavor0 + spawnsFavor1;
  const spawnsFavorPct: [number, number] =
    totalFavored > 0
      ? [round2((spawnsFavor0 / totalFavored) * 100), round2((spawnsFavor1 / totalFavored) * 100)]
      : [50, 50];

  if (spawns.length < 4) {
    return {
      hasSplit: false,
      centroidSeparationM: 0,
      sideA: null,
      sideB: null,
      flips: [],
      teamFlipCounts: [0, 0],
      teamHeldFlipCounts: [0, 0],
      teamOpenFlipCounts: [0, 0],
      spawnsFavorPct,
    };
  }

  // Initialize 2-means seeds with farthest pair
  let seedA = { x: spawns[0].x!, z: spawns[0].z! };
  let seedB = { x: spawns[0].x!, z: spawns[0].z! };
  let maxD = -1;
  for (let i = 0; i < Math.min(spawns.length, 40); i++) {
    for (let j = i + 1; j < Math.min(spawns.length, 40); j++) {
      const d = dist2D(spawns[i].x!, spawns[i].z!, spawns[j].x!, spawns[j].z!);
      if (d > maxD) {
        maxD = d;
        seedA = { x: spawns[i].x!, z: spawns[i].z! };
        seedB = { x: spawns[j].x!, z: spawns[j].z! };
      }
    }
  }

  const assign = new Array<0 | 1>(spawns.length).fill(0);
  for (let iter = 0; iter < 12; iter++) {
    let sxA = 0, szA = 0, nA = 0;
    let sxB = 0, szB = 0, nB = 0;
    for (let i = 0; i < spawns.length; i++) {
      const dA = dist2D(spawns[i].x!, spawns[i].z!, seedA.x, seedA.z);
      const dB = dist2D(spawns[i].x!, spawns[i].z!, seedB.x, seedB.z);
      const side = dA <= dB ? 0 : 1;
      assign[i] = side;
      if (side === 0) {
        sxA += spawns[i].x!;
        szA += spawns[i].z!;
        nA += 1;
      } else {
        sxB += spawns[i].x!;
        szB += spawns[i].z!;
        nB += 1;
      }
    }
    if (nA > 0) seedA = { x: sxA / nA, z: szA / nA };
    if (nB > 0) seedB = { x: sxB / nB, z: szB / nB };
  }

  const sep = dist2D(seedA.x, seedA.z, seedB.x, seedB.z);
  const countA = assign.filter((s) => s === 0).length;
  const countB = assign.length - countA;
  if (sep < 30 || countA === 0 || countB === 0) {
    return {
      hasSplit: false,
      centroidSeparationM: round2(sep),
      sideA: { x: round2(seedA.x), z: round2(seedA.z), count: countA },
      sideB: { x: round2(seedB.x), z: round2(seedB.z), count: countB },
      flips: [],
      teamFlipCounts: [0, 0],
      teamHeldFlipCounts: [0, 0],
      teamOpenFlipCounts: [0, 0],
      spawnsFavorPct,
    };
  }

  const indexed = indexTicks(replay);
  const lastSideByTeam: Record<TeamId, 0 | 1 | null> = { 0: null, 1: null };
  const flips: SpawnRelayFlip[] = [];
  const teamFlipCounts: [number, number] = [0, 0];
  const teamHeldFlipCounts: [number, number] = [0, 0];
  const teamOpenFlipCounts: [number, number] = [0, 0];

  for (let i = 0; i < spawns.length; i++) {
    const sp = spawns[i];
    const p = sp.actorId ? playerById.get(sp.actorId) : undefined;
    const team: TeamId = sp.team ?? p?.team ?? 0;
    const side = assign[i];
    const prevSide = lastSideByTeam[team];
    lastSideByTeam[team] = side;

    if (prevSide === null || prevSide === side) continue;
    // Exclude natural rotation flips [-5s, +12s] around HP unlocks
    if (rotWindows.some(([ws, we]) => sp.tMs >= ws && sp.tMs <= we)) continue;

    const prevCentroid = prevSide === 0 ? seedA : seedB;
    const checkT = Math.max(0, sp.tMs - 300);
    let anchor: { id: string; ign: string; dist: number } | null = null;
    for (const mate of activePlayers) {
      if (mate.team !== team) continue;
      const ent = findEntityNearTime(indexed, mate.id, checkT, 1200);
      if (!ent || !ent.alive) continue;
      const d = dist2D(ent.x, ent.z, prevCentroid.x, prevCentroid.z);
      if (d <= 25 && (!anchor || d < anchor.dist)) {
        anchor = { id: mate.id, ign: mate.ign, dist: d };
      }
    }

    const attribution = anchor ? "held" : "open";
    teamFlipCounts[team] += 1;
    if (attribution === "held") teamHeldFlipCounts[team] += 1;
    else teamOpenFlipCounts[team] += 1;

    flips.push({
      tMs: sp.tMs,
      team,
      playerId: p?.id ?? sp.actorId ?? "unknown",
      playerIgn: p?.ign ?? "Player",
      fromSide: prevSide === 0 ? "A" : "B",
      toSide: side === 0 ? "A" : "B",
      attribution,
      ...(anchor
        ? {
            anchorPlayerId: anchor.id,
            anchorIgn: anchor.ign,
            anchorDistM: round2(anchor.dist),
          }
        : {}),
    });
  }

  return {
    hasSplit: true,
    centroidSeparationM: round2(sep),
    sideA: { x: round2(seedA.x), z: round2(seedA.z), count: countA },
    sideB: { x: round2(seedB.x), z: round2(seedB.z), count: countB },
    flips,
    teamFlipCounts,
    teamHeldFlipCounts,
    teamOpenFlipCounts,
    spawnsFavorPct,
  };
}
