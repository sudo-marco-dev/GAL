import type { MatchReplayV1, TeamId } from "@codm/replay-parser";
import { getActivePlayers, indexTicks, round2, shouldIncludeBots } from "./utils.js";

export type MapThirdZone = "our" | "mid" | "their";

export interface MapControlSample {
  tMs: number;
  ourCount: number;
  midCount: number;
  theirCount: number;
  ourT0: number;
  ourT1: number;
  midT0: number;
  midT1: number;
  theirT0: number;
  theirT1: number;
  /** Team 0 share percentage (0..100) in this 2s sample. */
  team0SharePct: number;
  /** Team 0 smoothed (20s window) player differential per third. */
  smoothedDiff: { our: number; mid: number; their: number };
}

export interface MapControlThirdSummary {
  zone: MapThirdZone;
  label: string;
  team0AvgAlive: number;
  team1AvgAlive: number;
  team0ControlPct: number;
  team1ControlPct: number;
}

export interface MapControlRotationVerdict {
  rotationIndex: number;
  label: string;
  startMs: number;
  endMs: number;
  team0SharePct: number;
  team1SharePct: number;
  winner: TeamId | "even";
}

export interface MapControlAnalysis {
  hasAxis: boolean;
  t0Ms: number;
  focusTeam: TeamId;
  /** Overall match % share held by Team 0 vs Team 1. */
  teamSharePct: [number, number];
  /** Total ms during which each team held > 50% map share. */
  majorityHoldMs: [number, number];
  /** % of sampled match duration each team held > 50% map share. */
  majorityHoldPct: [number, number];
  thirds: [MapControlThirdSummary, MapControlThirdSummary, MapControlThirdSummary];
  timeline: MapControlSample[];
  rotationVerdicts: MapControlRotationVerdict[];
  axis: { team0Spawn: { x: number; z: number }; team1Spawn: { x: number; z: number } } | null;
}

export interface AnalyzeMapControlOptions {
  focusTeam?: TeamId;
  includeBots?: boolean;
  stepMs?: number;
  smoothingWindowMs?: number;
}

export function analyzeMapControl(
  replay: MatchReplayV1,
  options?: AnalyzeMapControlOptions,
): MapControlAnalysis {
  const focusTeam: TeamId = options?.focusTeam ?? 0;
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const stepMs = Math.max(500, options?.stepMs ?? 2000);
  const smoothingWindowMs = options?.smoothingWindowMs ?? 20_000;

  const activePlayers = getActivePlayers(replay, includeBots);
  const playerById = new Map(activePlayers.map((p) => [p.id, p]));
  const indexed = indexTicks(replay);
  const ticks = indexed.ticks;

  const t0Ms = replay.meta.liveStartMs ?? 0;

  // Estimate Team 0 & Team 1 home spawn axis near t0 + 3s (or earliest ticks if t0 == 0)
  const spawnWindowEnd = t0Ms + 3000;
  const sumT0 = { x: 0, z: 0, n: 0 };
  const sumT1 = { x: 0, z: 0, n: 0 };

  for (const tk of ticks) {
    if (tk.tMs < Math.max(0, t0Ms - 1000)) continue;
    if (tk.tMs > spawnWindowEnd && sumT0.n > 0 && sumT1.n > 0) break;
    for (const ent of tk.entities) {
      if (!ent.alive) continue;
      const p = playerById.get(ent.playerId);
      if (!p) continue;
      if (p.team === 0) {
        sumT0.x += ent.x;
        sumT0.z += ent.z;
        sumT0.n += 1;
      } else {
        sumT1.x += ent.x;
        sumT1.z += ent.z;
        sumT1.n += 1;
      }
    }
  }

  if (sumT0.n === 0 || sumT1.n === 0 || ticks.length === 0) {
    return emptyMapControlAnalysis(t0Ms, focusTeam);
  }

  const a = { x: sumT0.x / sumT0.n, z: sumT0.z / sumT0.n };
  const b = { x: sumT1.x / sumT1.n, z: sumT1.z / sumT1.n };
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 25) {
    return emptyMapControlAnalysis(t0Ms, focusTeam);
  }

  const rawSamples: Array<{
    tMs: number;
    ourT0: number;
    ourT1: number;
    midT0: number;
    midT1: number;
    theirT0: number;
    theirT1: number;
    team0SharePct: number;
  }> = [];

  let ptr = 0;
  const maxT = Math.max(t0Ms, replay.meta.durationMs);
  for (let sampleT = t0Ms; sampleT <= maxT; sampleT += stepMs) {
    while (ptr + 1 < ticks.length && Math.abs(ticks[ptr + 1].tMs - sampleT) <= Math.abs(ticks[ptr].tMs - sampleT)) {
      ptr += 1;
    }
    const tk = ticks[ptr];
    if (!tk || Math.abs(tk.tMs - sampleT) > 4000) continue;

    let ourT0 = 0;
    let ourT1 = 0;
    let midT0 = 0;
    let midT1 = 0;
    let theirT0 = 0;
    let theirT1 = 0;

    for (const ent of tk.entities) {
      if (!ent.alive) continue;
      const p = playerById.get(ent.playerId);
      if (!p) continue;
      const f = ((ent.x - a.x) * dx + (ent.z - a.z) * dz) / lenSq;
      if (f < 1 / 3) {
        if (p.team === 0) ourT0 += 1;
        else ourT1 += 1;
      } else if (f < 2 / 3) {
        if (p.team === 0) midT0 += 1;
        else midT1 += 1;
      } else {
        if (p.team === 0) theirT0 += 1;
        else theirT1 += 1;
      }
    }

    // Score each third for Team 0: win = 1, tie = 0.5, loss = 0
    const scoreThird = (c0: number, c1: number) => (c0 > c1 ? 1 : c0 === c1 ? 0.5 : 0);
    const thirdsScore = (scoreThird(ourT0, ourT1) + scoreThird(midT0, midT1) + scoreThird(theirT0, theirT1)) / 3;
    rawSamples.push({
      tMs: sampleT,
      ourT0,
      ourT1,
      midT0,
      midT1,
      theirT0,
      theirT1,
      team0SharePct: round2(thirdsScore * 100),
    });
  }

  if (rawSamples.length === 0) {
    return emptyMapControlAnalysis(t0Ms, focusTeam);
  }

  const halfWin = smoothingWindowMs / 2;
  const timeline: MapControlSample[] = rawSamples.map((s) => {
    let sumOur = 0;
    let sumMid = 0;
    let sumTheir = 0;
    let nWin = 0;
    for (const w of rawSamples) {
      if (Math.abs(w.tMs - s.tMs) <= halfWin) {
        sumOur += w.ourT0 - w.ourT1;
        sumMid += w.midT0 - w.midT1;
        sumTheir += w.theirT0 - w.theirT1;
        nWin += 1;
      }
    }
    const div = Math.max(1, nWin);
    return {
      tMs: s.tMs,
      ourCount: s.ourT0 + s.ourT1,
      midCount: s.midT0 + s.midT1,
      theirCount: s.theirT0 + s.theirT1,
      ourT0: s.ourT0,
      ourT1: s.ourT1,
      midT0: s.midT0,
      midT1: s.midT1,
      theirT0: s.theirT0,
      theirT1: s.theirT1,
      team0SharePct: s.team0SharePct,
      smoothedDiff: {
        our: round2(sumOur / div),
        mid: round2(sumMid / div),
        their: round2(sumTheir / div),
      },
    };
  });

  let sumShare0 = 0;
  let majHold0 = 0;
  let majHold1 = 0;
  let sumOur0 = 0, sumOur1 = 0, winOur0 = 0, winOur1 = 0;
  let sumMid0 = 0, sumMid1 = 0, winMid0 = 0, winMid1 = 0;
  let sumTheir0 = 0, sumTheir1 = 0, winTheir0 = 0, winTheir1 = 0;

  for (const s of timeline) {
    sumShare0 += s.team0SharePct;
    if (s.team0SharePct > 50) majHold0 += stepMs;
    else if (s.team0SharePct < 50) majHold1 += stepMs;

    sumOur0 += s.ourT0;
    sumOur1 += s.ourT1;
    if (s.ourT0 > s.ourT1) winOur0 += 1;
    else if (s.ourT1 > s.ourT0) winOur1 += 1;

    sumMid0 += s.midT0;
    sumMid1 += s.midT1;
    if (s.midT0 > s.midT1) winMid0 += 1;
    else if (s.midT1 > s.midT0) winMid1 += 1;

    sumTheir0 += s.theirT0;
    sumTheir1 += s.theirT1;
    if (s.theirT0 > s.theirT1) winTheir0 += 1;
    else if (s.theirT1 > s.theirT0) winTheir1 += 1;
  }

  const n = timeline.length;
  const share0 = round2(sumShare0 / n);
  const share1 = round2(100 - share0);
  const totalSampledMs = n * stepMs;

  const thirds: [MapControlThirdSummary, MapControlThirdSummary, MapControlThirdSummary] = [
    {
      zone: "our",
      label: "Team 1 Side",
      team0AvgAlive: round2(sumOur0 / n),
      team1AvgAlive: round2(sumOur1 / n),
      team0ControlPct: round2((winOur0 / n) * 100),
      team1ControlPct: round2((winOur1 / n) * 100),
    },
    {
      zone: "mid",
      label: "Mid Map",
      team0AvgAlive: round2(sumMid0 / n),
      team1AvgAlive: round2(sumMid1 / n),
      team0ControlPct: round2((winMid0 / n) * 100),
      team1ControlPct: round2((winMid1 / n) * 100),
    },
    {
      zone: "their",
      label: "Team 2 Side",
      team0AvgAlive: round2(sumTheir0 / n),
      team1AvgAlive: round2(sumTheir1 / n),
      team0ControlPct: round2((winTheir0 / n) * 100),
      team1ControlPct: round2((winTheir1 / n) * 100),
    },
  ];

  const rotationVerdicts: MapControlRotationVerdict[] = replay.rounds.map((r) => {
    const rSamples = timeline.filter((s) => s.tMs >= r.startMs && s.tMs <= r.endMs);
    const mean0 =
      rSamples.length > 0
        ? round2(rSamples.reduce((acc, s) => acc + s.team0SharePct, 0) / rSamples.length)
        : 50;
    const mean1 = round2(100 - mean0);
    return {
      rotationIndex: r.index,
      label: r.label,
      startMs: r.startMs,
      endMs: r.endMs,
      team0SharePct: mean0,
      team1SharePct: mean1,
      winner: Math.abs(mean0 - 50) <= 3 ? "even" : mean0 > 50 ? 0 : 1,
    };
  });

  return {
    hasAxis: true,
    t0Ms,
    focusTeam,
    teamSharePct: [share0, share1],
    majorityHoldMs: [majHold0, majHold1],
    majorityHoldPct: [
      round2((majHold0 / Math.max(1, totalSampledMs)) * 100),
      round2((majHold1 / Math.max(1, totalSampledMs)) * 100),
    ],
    thirds,
    timeline,
    rotationVerdicts,
    axis: { team0Spawn: { x: round2(a.x), z: round2(a.z) }, team1Spawn: { x: round2(b.x), z: round2(b.z) } },
  };
}

function emptyMapControlAnalysis(t0Ms: number, focusTeam: TeamId): MapControlAnalysis {
  return {
    hasAxis: false,
    t0Ms,
    focusTeam,
    teamSharePct: [50, 50],
    majorityHoldMs: [0, 0],
    majorityHoldPct: [0, 0],
    thirds: [
      { zone: "our", label: "Team 1 Side", team0AvgAlive: 0, team1AvgAlive: 0, team0ControlPct: 0, team1ControlPct: 0 },
      { zone: "mid", label: "Mid Map", team0AvgAlive: 0, team1AvgAlive: 0, team0ControlPct: 0, team1ControlPct: 0 },
      { zone: "their", label: "Team 2 Side", team0AvgAlive: 0, team1AvgAlive: 0, team0ControlPct: 0, team1ControlPct: 0 },
    ],
    timeline: [],
    rotationVerdicts: [],
    axis: null,
  };
}
