import type { MatchReplayV1, TeamId } from "@codm/replay-parser";
import { findEntityNearTime, getActivePlayers, indexTicks, round2, shouldIncludeBots } from "./utils.js";

export type SnDOutcome =
  | "Elimination"
  | "Bomb Detonated"
  | "Bomb Defused"
  | "Time"
  | "Unknown";

export interface SnDFirstBlood {
  tMs: number;
  offsetMs: number;
  killerId: string;
  killerIgn?: string;
  victimId: string;
  victimIgn?: string;
  killerTeam?: TeamId;
  victimTeam?: TeamId;
  weaponId?: number;
  x?: number;
  z?: number;
}

export interface SnDManAdvantageStep {
  tMs: number;
  offsetMs: number;
  atkAlive: number;
  defAlive: number;
  state: string;
  advantageTeam: TeamId | null;
}

export interface SnDClutch {
  roundIndex: number;
  roundLabel: string;
  playerId: string;
  ign: string;
  team: TeamId;
  versusCount: number;
  label: string;
  tMs: number;
  won: boolean;
}

export interface SnDBombCoords {
  tMs: number;
  x?: number;
  y?: number;
  z?: number;
  actorId?: string;
}

export interface SnDRoundAnalysis {
  index: number;
  label: string;
  startMs: number;
  endMs: number;
  atkTeam: TeamId;
  defTeam: TeamId;
  winnerTeam?: TeamId;
  outcome: SnDOutcome;
  scoreAfter?: [number, number];
  firstBlood: SnDFirstBlood | null;
  manAdvantageTimeline: SnDManAdvantageStep[];
  clutches: SnDClutch[];
  plantCoords: SnDBombCoords | null;
  defuseCoords: SnDBombCoords | null;
}

export interface SnDPlayerSurvival {
  playerId: string;
  ign: string;
  team: TeamId;
  roundsPlayed: number;
  roundsSurvived: number;
  survivalRate: number;
}

export interface SnDAnalysis {
  rounds: SnDRoundAnalysis[];
  playerSurvival: SnDPlayerSurvival[];
  clutches: SnDClutch[];
  firstBloodByTeam: [number, number];
  firstBloodWinRate: [number, number];
  outcomesCount: Record<SnDOutcome, number>;
}

export interface AnalyzeSnDOptions {
  includeBots?: boolean;
}

function normalizeOutcome(outcome: string | undefined): SnDOutcome {
  if (
    outcome === "Elimination" ||
    outcome === "Bomb Detonated" ||
    outcome === "Bomb Defused" ||
    outcome === "Time"
  ) {
    return outcome;
  }
  return "Unknown";
}

export function analyzeSnD(replay: MatchReplayV1, options?: AnalyzeSnDOptions): SnDAnalysis {
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const activePlayers = getActivePlayers(replay, includeBots);
  const playerById = new Map(activePlayers.map((p) => [p.id, p]));
  const teamPlayers: [typeof activePlayers, typeof activePlayers] = [
    activePlayers.filter((p) => p.team === 0),
    activePlayers.filter((p) => p.team === 1),
  ];
  const indexed = indexTicks(replay);

  const scoreLimit = replay.meta.scoreLimit && replay.meta.scoreLimit > 1 ? replay.meta.scoreLimit : 9;
  const swapAfter = scoreLimit > 1 ? scoreLimit - 1 : 8;

  const killEvents = replay.events
    .filter((e) => e.type === "kill")
    .sort((a, b) => a.tMs - b.tMs);
  const plantEvents = replay.events
    .filter((e) => e.type === "bomb_plant")
    .sort((a, b) => a.tMs - b.tMs);
  const defuseEvents = replay.events
    .filter((e) => e.type === "bomb_defuse")
    .sort((a, b) => a.tMs - b.tMs);

  const roundsInput =
    replay.rounds.length > 0
      ? replay.rounds
      : [
          {
            index: 1,
            label: "R1",
            startMs: 0,
            endMs: replay.meta.durationMs,
            winnerTeam: undefined,
            outcome: undefined,
          },
        ];

  const rounds: SnDRoundAnalysis[] = [];
  const allClutches: SnDClutch[] = [];
  const survivalCounts = new Map<string, number>(activePlayers.map((p) => [p.id, 0]));
  const firstBloodByTeam: [number, number] = [0, 0];
  const firstBloodWinsByTeam: [number, number] = [0, 0];
  const outcomesCount: Record<SnDOutcome, number> = {
    Elimination: 0,
    "Bomb Detonated": 0,
    "Bomb Defused": 0,
    Time: 0,
    Unknown: 0,
  };

  for (let rIdx = 0; rIdx < roundsInput.length; rIdx++) {
    const rnd = roundsInput[rIdx];
    const atkTeam: TeamId =
      rnd.atkTeam ?? (Math.floor(rIdx / swapAfter) % 2 === 0 ? 0 : 1);
    const defTeam: TeamId = atkTeam === 0 ? 1 : 0;
    const outcome = normalizeOutcome(rnd.outcome);
    outcomesCount[outcome] += 1;

    const roundKills = killEvents.filter(
      (k) =>
        k.tMs >= rnd.startMs &&
        k.tMs <= rnd.endMs &&
        (!k.targetId || playerById.has(k.targetId)),
    );

    // First blood
    let firstBlood: SnDFirstBlood | null = null;
    if (roundKills.length > 0) {
      const fb = roundKills[0];
      const killer = fb.actorId ? playerById.get(fb.actorId) : undefined;
      const victim = fb.targetId ? playerById.get(fb.targetId) : undefined;
      const kTeam = killer?.team ?? fb.team;
      firstBlood = {
        tMs: fb.tMs,
        offsetMs: fb.tMs - rnd.startMs,
        killerId: fb.actorId ?? "unknown",
        killerIgn: killer?.ign,
        victimId: fb.targetId ?? "unknown",
        victimIgn: victim?.ign,
        killerTeam: kTeam,
        victimTeam: victim?.team,
        weaponId: fb.weaponId,
        x: fb.x,
        z: fb.z,
      };
      if (kTeam === 0 || kTeam === 1) {
        firstBloodByTeam[kTeam] += 1;
        if (rnd.winnerTeam === kTeam) {
          firstBloodWinsByTeam[kTeam] += 1;
        }
      }
    }

    // Plant & Defuse coordinates
    const plantEv = plantEvents.find((e) => e.tMs >= rnd.startMs && e.tMs <= rnd.endMs);
    let plantCoords: SnDBombCoords | null = null;
    if (plantEv) {
      let px = plantEv.x;
      let py = plantEv.y;
      let pz = plantEv.z;
      if ((px === undefined || pz === undefined) && plantEv.actorId) {
        const ent = findEntityNearTime(indexed, plantEv.actorId, plantEv.tMs);
        if (ent) {
          px = ent.x;
          py = ent.y;
          pz = ent.z;
        }
      }
      plantCoords = {
        tMs: plantEv.tMs,
        x: px,
        y: py,
        z: pz,
        actorId: plantEv.actorId,
      };
    }

    const defuseEv = defuseEvents.find((e) => e.tMs >= rnd.startMs && e.tMs <= rnd.endMs);
    let defuseCoords: SnDBombCoords | null = null;
    if (defuseEv) {
      let dx = defuseEv.x;
      let dy = defuseEv.y;
      let dz = defuseEv.z;
      if ((dx === undefined || dz === undefined) && defuseEv.actorId) {
        const ent = findEntityNearTime(indexed, defuseEv.actorId, defuseEv.tMs);
        if (ent) {
          dx = ent.x;
          dy = ent.y;
          dz = ent.z;
        }
      }
      defuseCoords = {
        tMs: defuseEv.tMs,
        x: dx,
        y: dy,
        z: dz,
        actorId: defuseEv.actorId,
      };
    }

    // Man-advantage timeline & 1vX clutches
    let atkAlive = teamPlayers[atkTeam].length;
    let defAlive = teamPlayers[defTeam].length;
    const deadInRound = new Set<string>();
    const activeClutchTeam = new Set<TeamId>();
    const roundClutches: SnDClutch[] = [];

    const advantageFor = (a: number, d: number): TeamId | null =>
      a > d ? atkTeam : d > a ? defTeam : null;

    const manAdvantageTimeline: SnDManAdvantageStep[] = [
      {
        tMs: rnd.startMs,
        offsetMs: 0,
        atkAlive,
        defAlive,
        state: `${atkAlive}v${defAlive}`,
        advantageTeam: advantageFor(atkAlive, defAlive),
      },
    ];

    for (const k of roundKills) {
      if (!k.targetId || deadInRound.has(k.targetId)) continue;
      const victim = playerById.get(k.targetId);
      if (!victim) continue;
      deadInRound.add(victim.id);
      if (victim.team === atkTeam) atkAlive = Math.max(0, atkAlive - 1);
      else defAlive = Math.max(0, defAlive - 1);

      manAdvantageTimeline.push({
        tMs: k.tMs,
        offsetMs: k.tMs - rnd.startMs,
        atkAlive,
        defAlive,
        state: `${atkAlive}v${defAlive}`,
        advantageTeam: advantageFor(atkAlive, defAlive),
      });

      // Detect 1vX clutch onset
      const checkClutch = (team: TeamId, ownAlive: number, oppAlive: number): void => {
        if (ownAlive === 1 && oppAlive >= 1 && !activeClutchTeam.has(team)) {
          const survivor = teamPlayers[team].find((p) => !deadInRound.has(p.id));
          if (survivor) {
            activeClutchTeam.add(team);
            const clutch: SnDClutch = {
              roundIndex: rnd.index,
              roundLabel: rnd.label,
              playerId: survivor.id,
              ign: survivor.ign,
              team,
              versusCount: oppAlive,
              label: `1v${oppAlive}`,
              tMs: k.tMs,
              won: rnd.winnerTeam === team,
            };
            roundClutches.push(clutch);
            allClutches.push(clutch);
          }
        }
      };

      checkClutch(atkTeam, atkAlive, defAlive);
      checkClutch(defTeam, defAlive, atkAlive);
    }

    // Update survival counts for players who stayed alive this round
    for (const p of activePlayers) {
      if (!deadInRound.has(p.id)) {
        survivalCounts.set(p.id, (survivalCounts.get(p.id) ?? 0) + 1);
      }
    }

    rounds.push({
      index: rnd.index,
      label: rnd.label,
      startMs: rnd.startMs,
      endMs: rnd.endMs,
      atkTeam,
      defTeam,
      winnerTeam: rnd.winnerTeam,
      outcome,
      scoreAfter: rnd.scoreAfter,
      firstBlood,
      manAdvantageTimeline,
      clutches: roundClutches,
      plantCoords,
      defuseCoords,
    });
  }

  const roundsCount = rounds.length;
  const playerSurvival: SnDPlayerSurvival[] = activePlayers.map((p) => {
    const survived = survivalCounts.get(p.id) ?? 0;
    return {
      playerId: p.id,
      ign: p.ign,
      team: p.team,
      roundsPlayed: roundsCount,
      roundsSurvived: survived,
      survivalRate: roundsCount > 0 ? round2((survived / roundsCount) * 100) : 0,
    };
  });

  const firstBloodWinRate: [number, number] = [
    firstBloodByTeam[0] > 0 ? round2((firstBloodWinsByTeam[0] / firstBloodByTeam[0]) * 100) : 0,
    firstBloodByTeam[1] > 0 ? round2((firstBloodWinsByTeam[1] / firstBloodByTeam[1]) * 100) : 0,
  ];

  return {
    rounds,
    playerSurvival,
    clutches: allClutches,
    firstBloodByTeam,
    firstBloodWinRate,
    outcomesCount,
  };
}
