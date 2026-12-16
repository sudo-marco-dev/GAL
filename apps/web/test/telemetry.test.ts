import { describe, expect, it } from "vitest";
import type { MatchReplayV1, PlayerInfo } from "@codm/replay-parser";
import {
  buildSmoothMotionTracks,
  evaluateSmoothFrame,
  extractSmoothTrails,
  resolveLiveMatchHudAtTime,
} from "../src/lib/telemetry";

function makePlayer(id: string, team: 0 | 1): PlayerInfo {
  return {
    id,
    entityId: team === 0 ? 1001 : 2001,
    ign: id,
    team,
    slot: 0,
    weaponLoadouts: [10141001],
    stats: { kills: 0, deaths: 0, assists: 0, score: 0, damage: 0, objectiveTicks: 0 },
  };
}

function makeReplayWithStaleCarry(): MatchReplayV1 {
  return {
    schemaVersion: 1,
    parserPlugin: "test",
    meta: {
      replayHash: "h1",
      matchSessionId: "s1",
      region: "garena",
      recordedAt: 1700000000000,
      mapId: 269549592,
      mapName: "Takeoff",
      mode: "hardpoint",
      durationMs: 20_000,
      finalScore: [15, 5],
      povPlayerIds: ["p1"],
      formatVersion: 5002,
      bounds: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 },
    },
    players: [makePlayer("p1", 0), makePlayer("p2", 1)],
    // Simulate 3Hz real network packets carried forward across 100ms buckets
    ticks: [
      { tMs: 0, entities: [{ playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 10141001 }] },
      { tMs: 100, entities: [{ playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 10141001 }] },
      { tMs: 200, entities: [{ playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 10141001 }] },
      { tMs: 300, entities: [{ playerId: "p1", x: 3, y: 0, z: 0, yawDeg: 45, hp: 100, alive: true, weaponId: 10720009 }] },
      { tMs: 400, entities: [{ playerId: "p1", x: 3, y: 0, z: 0, yawDeg: 45, hp: 100, alive: true, weaponId: 10720009 }] },
      { tMs: 600, entities: [{ playerId: "p1", x: 6, y: 3.5, z: 0, yawDeg: 90, hp: 100, alive: true, weaponId: 11202051 }] },
      // Sudden respawn teleport (>16m) -> must break spline cleanly without sweeping across map
      { tMs: 700, entities: [{ playerId: "p1", x: -40, y: 0, z: -40, yawDeg: 180, hp: 100, alive: true, weaponId: 10141001 }] },
    ],
    events: [],
    rounds: [
      { index: 0, label: "P1", startMs: 0, endMs: 20_000, hillIndex: 1 },
    ],
  };
}

describe("smooth motion spline engine", () => {
  it("collapses carried-forward stale ticks so x progresses continuously at 60fps", () => {
    const replay = makeReplayWithStaleCarry();
    const playerMap = new Map(replay.players.map((p) => [p.id, p]));
    const cache = buildSmoothMotionTracks(replay);

    const f150 = evaluateSmoothFrame(cache, 150, playerMap)[0];
    const f450 = evaluateSmoothFrame(cache, 450, playerMap)[0];
    const f600 = evaluateSmoothFrame(cache, 600, playerMap)[0];
    const f700 = evaluateSmoothFrame(cache, 700, playerMap)[0];

    // At 150ms (midway between true packets 0ms@0 and 300ms@3), spline produces continuous movement > 0.8m!
    expect(f150.x).toBeGreaterThan(0.8);
    expect(f150.x).toBeLessThan(2.5);

    // At 450ms, weapon switched to Melee Spear (10720009) -> isMeleeOut flagged; at 600ms switched to SKS (11202051, Marksman) -> NOT melee!
    expect(f450.isMeleeOut).toBe(true);
    expect(f450.weaponName).toBe("Spear");
    expect(f450.x).toBeGreaterThan(3.5);
    expect(f450.x).toBeLessThan(5.5);

    // Upper level detection at y = 3.5 when medianY = 0; SKS marksman is not melee
    expect(f600.elevation).toBe("upper");
    expect(f600.isMeleeOut).toBe(false);
    expect(f600.weaponName).toBe("SKS");

    // Respawn jump resets cleanly without interpolating mid-map
    expect(f700.x).toBe(-40);
    expect(f700.z).toBe(-40);
  });

  it("computes Hardpoint live HUD countdown and ownership", () => {
    const replay = makeReplayWithStaleCarry();
    const hudRot = resolveLiveMatchHudAtTime(replay, 5_000, [
      { label: "P1", startMs: 0, unlockMs: 12_000, endMs: 20_000, pointsScored: [15, 5] },
    ]);
    expect(hudRot.isRotating).toBe(true);
    expect(hudRot.subLabel).toContain("P1 in 7 s");

    const hudActive = resolveLiveMatchHudAtTime(replay, 16_000, [
      { label: "P1", startMs: 0, unlockMs: 12_000, endMs: 20_000, pointsScored: [15, 5] },
    ]);
    expect(hudActive.isRotating).toBe(false);
    expect(hudActive.score0).toBe(8);
  });

  it("glides smoothly across multi-second carried occlusion gaps without freezing or snapping", () => {
    const base = makeReplayWithStaleCarry();
    const ticks: MatchReplayV1["ticks"] = [];
    for (let t = 0; t <= 2300; t += 100) {
      ticks.push({
        tMs: t,
        entities: [
          {
            playerId: "p1",
            x: 0,
            y: -2.5,
            z: 0,
            yawDeg: 0,
            hp: 100,
            alive: true,
            weaponId: 10141001,
            carried: t > 0,
          },
          {
            playerId: "p2",
            x: -10,
            y: 0,
            z: 10,
            yawDeg: 0,
            hp: 100,
            alive: true,
            weaponId: 10141001,
          },
        ],
      });
    }
    ticks.push({
      tMs: 2400,
      entities: [
        {
          playerId: "p1",
          x: 20,
          y: -2.5,
          z: 0,
          yawDeg: 90,
          hp: 100,
          alive: true,
          weaponId: 11202051,
          carried: false,
        },
        {
          playerId: "p2",
          x: -10,
          y: 0,
          z: 10,
          yawDeg: 0,
          hp: 100,
          alive: true,
          weaponId: 10141001,
        },
      ],
    });
    ticks.push({
      tMs: 2500,
      entities: [
        {
          playerId: "p1",
          x: 20,
          y: 0,
          z: 0,
          yawDeg: 90,
          hp: 0,
          alive: false,
          weaponId: 10141001,
          carried: false,
        },
      ],
    });
    ticks.push({
      tMs: 3000,
      entities: [
        {
          playerId: "p1",
          x: -35,
          y: 0,
          z: 35,
          yawDeg: 180,
          hp: 100,
          alive: true,
          weaponId: 10141001,
          carried: false,
        },
      ],
    });

    const replay: MatchReplayV1 = { ...base, ticks };
    const playerMap = new Map(replay.players.map((p) => [p.id, p]));
    const cache = buildSmoothMotionTracks(replay);

    const f600 = evaluateSmoothFrame(cache, 600, playerMap)[0];
    const f1200 = evaluateSmoothFrame(cache, 1200, playerMap)[0];
    const f1800 = evaluateSmoothFrame(cache, 1800, playerMap)[0];
    const f2300 = evaluateSmoothFrame(cache, 2300, playerMap)[0];
    const f2500 = evaluateSmoothFrame(cache, 2500, playerMap)[0];
    const f3000 = evaluateSmoothFrame(cache, 3000, playerMap)[0];

    expect(f600.x).toBeGreaterThan(3);
    expect(f1200.x).toBeGreaterThan(f600.x);
    expect(f1800.x).toBeGreaterThan(f1200.x);
    expect(f2300.x).toBeGreaterThan(17.5);
    expect(f1200.isEstimated).toBe(true);
    expect(f1200.elevation).toBe("lower");

    const trails1800 = extractSmoothTrails(cache, 1800, 3000).get("p1") ?? [];
    expect(trails1800.length).toBeGreaterThanOrEqual(4);
    expect(trails1800.some((pt) => pt.estimated)).toBe(true);

    expect(f2500.alive).toBe(false);
    expect(f3000.alive).toBe(true);
    expect(f3000.x).toBe(-35);
    expect(f3000.z).toBe(35);
    const trails3000 = extractSmoothTrails(cache, 3000, 3000).get("p1");
    expect(trails3000).toBeUndefined();
  });
});
