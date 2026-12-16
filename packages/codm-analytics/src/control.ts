import { getTacticalMapById } from "@codm/maps";
import type { MatchReplayV1, TeamId } from "@codm/replay-parser";
import { dist2D, getActivePlayers, round2, shouldIncludeBots } from "./utils.js";

export type ControlWinCondition = "Zones Captured" | "Lives Depleted" | "Time" | "Unknown";

export interface ControlLifeStep {
  tMs: number;
  lives: [number, number];
  victimId?: string;
  victimTeam?: TeamId;
}

export interface ControlPlayerLifeUsage {
  playerId: string;
  ign: string;
  team: TeamId;
  deaths: number;
  pctOfTeamLivesUsed: number;
  shareOfTeamDeathsPct: number;
}

export interface ControlZoneSummary {
  zone: "A" | "B";
  ticks: number;
  captureTimestampsMs: number[];
  captured: boolean;
  capturedAtMs?: number;
  capturedByTeam?: TeamId;
  progressMax?: number;
  captureEventsCount?: number;
}

export interface ControlRoundAnalysis {
  index: number;
  label: string;
  startMs: number;
  endMs: number;
  atkTeam: TeamId;
  defTeam: TeamId;
  winnerTeam?: TeamId;
  winCondition: ControlWinCondition;
  startingLives: number;
  livesRemaining: [number, number];
  livesUsed: [number, number];
  livesTimeline: ControlLifeStep[];
  playerLivesUsed: ControlPlayerLifeUsage[];
  zoneA: ControlZoneSummary;
  zoneB: ControlZoneSummary;
}

export interface ControlAnalysis {
  livesPerTeam: number;
  rounds: ControlRoundAnalysis[];
  totalLivesUsed: [number, number];
  playerSummary: ControlPlayerLifeUsage[];
}

export interface AnalyzeControlOptions {
  livesPerTeam?: number;
  includeBots?: boolean;
}

function inferWinCondition(
  outcome: string | undefined,
  zoneA: ControlZoneSummary,
  zoneB: ControlZoneSummary,
  livesRemaining: [number, number],
  winnerTeam: TeamId | undefined,
): ControlWinCondition {
  if (
    outcome === "Zones Captured" ||
    outcome === "Lives Depleted" ||
    outcome === "Time"
  ) {
    return outcome;
  }
  if (zoneA.captured && zoneB.captured) {
    return "Zones Captured";
  }
  if (livesRemaining[0] === 0 || livesRemaining[1] === 0) {
    return "Lives Depleted";
  }
  if (winnerTeam !== undefined) {
    return "Time";
  }
  return "Unknown";
}

function parseZoneLabel(data?: Record<string, unknown>): "A" | "B" | null {
  const raw = data?.zone ?? data?.label;
  if (raw === "A" || raw === "a" || raw === 0) return "A";
  if (raw === "B" || raw === "b" || raw === 1) return "B";
  return null;
}

export function analyzeControl(
  replay: MatchReplayV1,
  options?: AnalyzeControlOptions,
): ControlAnalysis {
  const livesPerTeam = options?.livesPerTeam ?? 30;
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const activePlayers = getActivePlayers(replay, includeBots);
  const playerById = new Map(activePlayers.map((p) => [p.id, p]));

  const killEvents = replay.events
    .filter((e) => e.type === "kill")
    .sort((a, b) => a.tMs - b.tMs);
  const zoneEvents = replay.events
    .filter((e) => e.type === "zone_capture")
    .sort((a, b) => a.tMs - b.tMs);
  const rawCaptures = replay.controlCaptures ?? [];
  const rawLives = replay.controlLives ?? [];
  const tacticalMap = getTacticalMapById(replay.meta.mapId);
  const zoneAObj = tacticalMap?.objectives.find((o) => o.kind === "control_zone" && o.label === "A");
  const zoneBObj = tacticalMap?.objectives.find((o) => o.kind === "control_zone" && o.label === "B");

  const roundsInput =
    replay.rounds.length > 0
      ? replay.rounds
      : [
          {
            index: 1,
            label: "R1",
            startMs: 0,
            endMs: replay.meta.durationMs,
            atkTeam: 0 as TeamId,
          },
        ];

  const totalDeathsByPlayer = new Map<string, number>(activePlayers.map((p) => [p.id, 0]));
  const totalLivesUsed: [number, number] = [0, 0];
  const rounds: ControlRoundAnalysis[] = [];

  for (let rIdx = 0; rIdx < roundsInput.length; rIdx++) {
    const rnd = roundsInput[rIdx];
    const rLivesSnaps = rawLives.filter(
      (s) => s.roundIndex === rnd.index || (s.tMs >= rnd.startMs && s.tMs <= rnd.endMs),
    );
    const hasNativeLives = rLivesSnaps.length > 0;
    const roundDeathsByPlayer = new Map<string, number>(activePlayers.map((p) => [p.id, 0]));
    const roundLivesUsed: [number, number] = [0, 0];
    const livesRemaining: [number, number] = hasNativeLives
      ? [...rLivesSnaps[rLivesSnaps.length - 1].lives]
      : [livesPerTeam, livesPerTeam];
    const livesTimeline: ControlLifeStep[] = [
      { tMs: rnd.startMs, lives: [livesPerTeam, livesPerTeam] },
    ];

    for (const snap of rLivesSnaps) {
      livesTimeline.push({ tMs: snap.tMs, lives: [snap.lives[0], snap.lives[1]] });
    }

    for (const k of killEvents) {
      if (k.tMs < rnd.startMs || k.tMs > rnd.endMs) continue;
      if (!k.targetId) continue;
      const victim = playerById.get(k.targetId);
      if (!victim) continue;
      roundDeathsByPlayer.set(victim.id, (roundDeathsByPlayer.get(victim.id) ?? 0) + 1);
      totalDeathsByPlayer.set(victim.id, (totalDeathsByPlayer.get(victim.id) ?? 0) + 1);
      if (!hasNativeLives) {
        if (livesRemaining[victim.team] > 0) {
          livesRemaining[victim.team] -= 1;
          roundLivesUsed[victim.team] += 1;
          totalLivesUsed[victim.team] += 1;
        }
        livesTimeline.push({
          tMs: k.tMs,
          lives: [livesRemaining[0], livesRemaining[1]],
          victimId: victim.id,
          victimTeam: victim.team,
        });
      }
    }

    if (hasNativeLives) {
      const startSnap = rLivesSnaps[0].lives;
      const used0 = Math.max(0, startSnap[0] - livesRemaining[0]);
      const used1 = Math.max(0, startSnap[1] - livesRemaining[1]);
      roundLivesUsed[0] = used0;
      roundLivesUsed[1] = used1;
      totalLivesUsed[0] += used0;
      totalLivesUsed[1] += used1;
      livesTimeline.sort((a, b) => a.tMs - b.tMs);
    }

    const rCaptures = rawCaptures.filter(
      (c) => c.roundIndex === rnd.index || (c.tMs >= rnd.startMs && c.tMs <= rnd.endMs),
    );
    const zoneA: ControlZoneSummary = {
      zone: "A",
      ticks: 0,
      captureTimestampsMs: [],
      captured: false,
      progressMax: 0,
      captureEventsCount: 0,
    };
    const zoneB: ControlZoneSummary = {
      zone: "B",
      ticks: 0,
      captureTimestampsMs: [],
      captured: false,
      progressMax: 0,
      captureEventsCount: 0,
    };

    for (const cap of rCaptures) {
      const target = cap.zone === "B" ? zoneB : zoneA;
      target.captureEventsCount = (target.captureEventsCount ?? 0) + 1;
      if (cap.progress > (target.progressMax ?? 0)) target.progressMax = cap.progress;
      if (cap.rate > 0 || cap.state === 1) {
        target.captureTimestampsMs.push(cap.tMs);
      }
      if (cap.state === 4 || cap.progress >= 3000) {
        target.captured = true;
        target.capturedAtMs = target.capturedAtMs ?? cap.tMs;
      }
    }
    if (zoneA.progressMax) zoneA.ticks = Math.min(3, Math.floor(zoneA.progressMax / 1000));
    if (zoneB.progressMax) zoneB.ticks = Math.min(3, Math.floor(zoneB.progressMax / 1000));

    // Infer atkTeam: explicit rnd.atkTeam, OR team that stood on zones during positive cap rate, OR fallback alternating
    let inferredAtkTeam: TeamId = rnd.atkTeam ?? (rIdx % 2 === 0 ? 0 : 1);
    if (rnd.atkTeam === undefined && rCaptures.length > 0 && (zoneAObj || zoneBObj)) {
      const counts: [number, number] = [0, 0];
      for (const cap of rCaptures) {
        if (cap.rate <= 0 && cap.state !== 4) continue;
        const obj = cap.zone === "B" ? zoneBObj : zoneAObj;
        if (!obj) continue;
        const tk = replay.ticks.find((t) => Math.abs(t.tMs - cap.tMs) <= 600);
        if (!tk) continue;
        for (const ent of tk.entities) {
          if (!ent.alive) continue;
          const p = playerById.get(ent.playerId);
          if (!p) continue;
          if (dist2D(ent.x, ent.z, obj.x, obj.z) <= 10) counts[p.team] += 1;
        }
      }
      if (counts[0] !== counts[1]) inferredAtkTeam = counts[0] > counts[1] ? 0 : 1;
    }
    const atkTeam: TeamId = inferredAtkTeam;
    const defTeam: TeamId = atkTeam === 0 ? 1 : 0;

    for (const zev of zoneEvents) {
      if (zev.tMs < rnd.startMs || zev.tMs > rnd.endMs) continue;
      const zLabel = parseZoneLabel(zev.data);
      const target = zLabel === "B" ? zoneB : zoneA;
      if (rCaptures.length === 0) {
        const ticks = typeof zev.data?.ticks === "number" ? zev.data.ticks : 1;
        target.ticks += ticks;
      }
      target.captureTimestampsMs.push(zev.tMs);
      if (zev.data?.captured === true || (typeof zev.data?.progress === "number" && zev.data.progress >= 3000) || rCaptures.length === 0) {
        if (zev.data?.captured !== false) {
          target.captured = true;
          target.capturedAtMs = target.capturedAtMs ?? zev.tMs;
          target.capturedByTeam = zev.team ?? atkTeam;
        }
      }
    }
    if (zoneA.captured && zoneA.capturedByTeam === undefined) zoneA.capturedByTeam = atkTeam;
    if (zoneB.captured && zoneB.capturedByTeam === undefined) zoneB.capturedByTeam = atkTeam;

    const playerLivesUsed: ControlPlayerLifeUsage[] = activePlayers.map((p) => {
      const deaths = roundDeathsByPlayer.get(p.id) ?? 0;
      const teamUsed = roundLivesUsed[p.team];
      return {
        playerId: p.id,
        ign: p.ign,
        team: p.team,
        deaths,
        pctOfTeamLivesUsed: round2((deaths / livesPerTeam) * 100),
        shareOfTeamDeathsPct: teamUsed > 0 ? round2((deaths / teamUsed) * 100) : 0,
      };
    });

    const winCondition = inferWinCondition(
      rnd.outcome,
      zoneA,
      zoneB,
      livesRemaining,
      rnd.winnerTeam,
    );

    rounds.push({
      index: rnd.index,
      label: rnd.label,
      startMs: rnd.startMs,
      endMs: rnd.endMs,
      atkTeam,
      defTeam,
      winnerTeam: rnd.winnerTeam,
      winCondition,
      startingLives: livesPerTeam,
      livesRemaining,
      livesUsed: roundLivesUsed,
      livesTimeline,
      playerLivesUsed,
      zoneA,
      zoneB,
    });
  }

  const totalPoolPerTeam = livesPerTeam * Math.max(1, rounds.length);
  const playerSummary: ControlPlayerLifeUsage[] = activePlayers.map((p) => {
    const deaths = totalDeathsByPlayer.get(p.id) ?? 0;
    const teamUsed = totalLivesUsed[p.team];
    return {
      playerId: p.id,
      ign: p.ign,
      team: p.team,
      deaths,
      pctOfTeamLivesUsed: round2((deaths / totalPoolPerTeam) * 100),
      shareOfTeamDeathsPct: teamUsed > 0 ? round2((deaths / teamUsed) * 100) : 0,
    };
  });

  return {
    livesPerTeam,
    rounds,
    totalLivesUsed,
    playerSummary,
  };
}
