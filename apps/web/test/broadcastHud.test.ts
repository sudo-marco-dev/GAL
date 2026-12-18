import { describe, expect, it } from "vitest";
import type { MatchReplayV1, PlayerInfo } from "@codm/replay-parser";
import { buildBroadcastHudIndex, evaluateBroadcastHudAtTime } from "../src/lib/broadcastHud";
import { buildSmoothMotionTracks, evaluateSmoothFrame } from "../src/lib/telemetry";

function makePlayer(id: string, team: 0 | 1, slot: number): PlayerInfo {
  return {
    id,
    entityId: team === 0 ? 10000 + slot : 10005 + slot,
    ign: id,
    team,
    slot,
    isPov: id === "p1",
    weaponLoadouts: [10141211, 11027001],
    equippedOperatorSkillId: 150063008, // Claw
    equippedScorestreaks: [60000006, 60000003, 60000019], // HKD (500), Pred (700), EMP (1300)
    stats: { kills: 3, deaths: 1, assists: 0, score: 600, damage: 300, objectiveTicks: 0 },
  };
}

function makeBroadcastFixture(): MatchReplayV1 {
  return {
    schemaVersion: 1,
    parserPlugin: "test",
    meta: {
      replayHash: "broadcast-test-hash",
      matchSessionId: "s1",
      region: "garena",
      recordedAt: 1700000000000,
      mapId: 269549600,
      mapName: "Hacienda",
      mode: "hardpoint",
      durationMs: 25_000,
      finalScore: [15, 4],
      povPlayerIds: ["p1"],
      formatVersion: 5002,
      scoreLimit: 250,
      bounds: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 },
    },
    players: [makePlayer("p1", 0, 1), makePlayer("p2", 1, 1)],
    hills: [{ index: 0, label: "P1", x: 0, z: 0, radiusM: 5 }],
    rounds: [{ index: 1, label: "P1", startMs: 0, unlockMs: 0, endMs: 25_000, hillIndex: 0 }],
    operatorChargeTracks: {
      p1: [
        [0, 0],
        [5_000, 50],
        [9_000, 100],
        [12_000, 0],
      ],
    },
    streakScoreTracks: {
      p1: [
        [0, 0],
        [4_000, 500],
        [7_000, 750],
        [16_000, 750],
      ],
    },
    ticks: [
      {
        tMs: 1_000,
        entities: [
          { playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 10141211, ammoInMag: 60, ammoReserve: 240 },
          { playerId: "p2", x: 25, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true, weaponId: 10424006 },
        ],
      },
      {
        tMs: 1_200,
        entities: [
          { playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 10141211, ammoInMag: 58, ammoReserve: 240 },
          { playerId: "p2", x: 25, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true, weaponId: 10424006 },
        ],
      },
      {
        tMs: 12_000,
        entities: [
          { playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 11027001 },
          { playerId: "p2", x: 25, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true, weaponId: 10424006 },
        ],
      },
      {
        tMs: 12_400,
        entities: [
          { playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 11027001 },
          { playerId: "p2", x: 25, y: 0, z: 0, yawDeg: 180, hp: 0, alive: false },
        ],
      },
    ],
    events: [
      { tMs: 4_000, type: "kill", actorId: "p1", targetId: "p2", weaponId: 10141211 },
      { tMs: 7_000, type: "kill", actorId: "p1", targetId: "p2", weaponId: 60000006 },
      { tMs: 12_200, type: "kill", actorId: "p1", targetId: "p2", weaponId: 11027001 },
      { tMs: 15_000, type: "death", actorId: "p1" },
    ],
  };
}

describe("broadcastHud live telemetry evaluation", () => {
  it("tracks live kills, combo reset on death, hill time, OS charge states, and scorestreaks", () => {
    const replay = makeBroadcastFixture();
    const index = buildBroadcastHudIndex(replay);
    const cache = buildSmoothMotionTracks(replay);
    const pMap = new Map(replay.players.map((p) => [p.id, p]));

    // At 5,000ms: p1 has 1 kill, combo 1, 50% Claw charge, 500 pts (HKD ready, Pred/EMP locked)
    const snap5 = evaluateBroadcastHudAtTime(index, evaluateSmoothFrame(cache, 5_000, pMap), 5_000).get("p1")!;
    expect(snap5.kills).toBe(1);
    expect(snap5.combo).toBe(1);
    expect(snap5.weaponName).toBe("BAL-27");
    expect(snap5.operatorSkill.name).toBe("Claw");
    expect(snap5.operatorSkill.state).toBe("loading");
    expect(snap5.operatorSkill.chargePct).toBe(50);
    expect(snap5.scorestreaks.map((s) => [s.shortLabel, s.state])).toEqual([
      ["HKD", "ready"],
      ["PRED", "locked"],
      ["EMP", "locked"],
    ]);

    // At 7,500ms (during HKD strike): HKD active; Pred ready
    const snap75 = evaluateBroadcastHudAtTime(index, evaluateSmoothFrame(cache, 7_500, pMap), 7_500).get("p1")!;
    expect(snap75.scorestreaks.map((s) => [s.shortLabel, s.state])).toEqual([
      ["HKD", "active"],
      ["PRED", "ready"],
      ["EMP", "locked"],
    ]);

    // At 9,800ms: OS reaches 100% READY; HKD already used at 7,000ms and Pred (700) is ready at 750 pts
    const snap95 = evaluateBroadcastHudAtTime(index, evaluateSmoothFrame(cache, 9_800, pMap), 9_800).get("p1")!;
    expect(snap95.kills).toBe(2);
    expect(snap95.combo).toBe(2);
    expect(snap95.operatorSkill.state).toBe("ready");
    expect(snap95.operatorSkill.chargePct).toBe(100);
    expect(snap95.scorestreaks.map((s) => [s.shortLabel, s.state])).toEqual([
      ["HKD", "used"],
      ["PRED", "ready"],
      ["EMP", "locked"],
    ]);

    // At 12,200ms: Claw is ACTIVE
    const snap122 = evaluateBroadcastHudAtTime(index, evaluateSmoothFrame(cache, 12_200, pMap), 12_200).get("p1")!;
    expect(snap122.kills).toBe(3);
    expect(snap122.combo).toBe(3);
    expect(snap122.operatorSkill.state).toBe("active");

    // At 16,000ms (after death at 15,000ms): combo resets to 0 and lifeScore resets to 0
    const snap16 = evaluateBroadcastHudAtTime(index, evaluateSmoothFrame(cache, 16_000, pMap), 16_000).get("p1")!;
    expect(snap16.kills).toBe(3);
    expect(snap16.deaths).toBe(1);
    expect(snap16.combo).toBe(0);
    expect(snap16.lifeScore).toBe(0);
  });
});
