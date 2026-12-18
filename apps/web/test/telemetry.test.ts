import { describe, expect, it } from "vitest";
import type { MatchReplayV1, PlayerInfo } from "@codm/replay-parser";
import {
  adjustAffineMatrix,
  buildSmoothMotionTracks,
  evaluateBulletTracersAtTime,
  evaluateSmoothFrame,
  extractSmoothTrails,
  resolveLiveMatchHudAtTime,
  screenDeltaToBaseOffset,
} from "../src/lib/telemetry";
import { ReplayAudioEngine } from "../src/lib/replayAudio";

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

  it("cuts cross-map respawn slide on 0x07 spawn event, exposes spawnPopMs, evaluates 0x06 tracers, and runs JSDOM-safe ReplayAudioEngine", () => {
    const base = makeReplayWithStaleCarry();
    const ticks: MatchReplayV1["ticks"] = [
      {
        tMs: 1000,
        entities: [
          { playerId: "p1", x: -40, y: 0, z: -40, yawDeg: 0, hp: 100, alive: true, weaponId: 10141002, stance: "slide", ammoInMag: 28, ammoReserve: 120 },
          { playerId: "p2", x: 5, y: 0, z: 5, yawDeg: 180, hp: 70, alive: true, weaponId: 10437001 },
        ],
      },
      {
        tMs: 1050,
        entities: [
          { playerId: "p1", x: 35, y: 0, z: 35, yawDeg: 180, hp: 100, alive: true, weaponId: 10141002, stance: "stand" },
          { playerId: "p2", x: 5, y: 0, z: 5, yawDeg: 180, hp: 70, alive: true, weaponId: 10437001 },
        ],
      },
      {
        tMs: 1150,
        entities: [
          { playerId: "p1", x: 36, y: 0, z: 35, yawDeg: 180, hp: 100, alive: true, weaponId: 10141002, stance: "jump", vy: 1.4 },
          { playerId: "p2", x: 5, y: 0, z: 5, yawDeg: 180, hp: 46, alive: true, weaponId: 10437001 },
        ],
      },
    ];
    const events: MatchReplayV1["events"] = [
      { tMs: 1040, type: "spawn", actorId: "p1", x: 35, z: 35 },
      { tMs: 1120, type: "damage", actorId: "p1", targetId: "p2", weaponId: 10141002, x: 5, z: 5, data: { damage: 24, headshot: true } },
    ];
    const rep: MatchReplayV1 = { ...base, ticks, events };
    const playerMap = new Map(rep.players.map((p) => [p.id, p]));
    const cache = buildSmoothMotionTracks(rep);

    const pre = evaluateSmoothFrame(cache, 1020, playerMap).find((e) => e.playerId === "p1")!;
    expect(pre.x).toBeLessThan(0);

    // At 1100ms (after 1040ms 0x07 spawn), p1 pops straight into new segment (x >= 35, never mid-map)
    const post = evaluateSmoothFrame(cache, 1100, playerMap).find((e) => e.playerId === "p1")!;
    expect(post.x).toBeGreaterThanOrEqual(35);
    expect(post.spawnPopMs).toBe(60);

    const tracers = evaluateBulletTracersAtTime(rep, 1180, 220, cache);
    expect(tracers).toHaveLength(1);
    expect(tracers[0].headshot).toBe(true);
    expect(tracers[0].damage).toBe(24);

    // JSDOM-safe audio engine checks
    const engine = new ReplayAudioEngine();
    expect(engine.ensureContext()).toBeNull();
    engine.updateSettings({ muted: true, volume: 0.4 });
    expect(engine.getSettings().muted).toBe(true);
    expect(() => engine.advance(1000, 1200, 4, rep, [{ playerId: "p1" }])).not.toThrow();
  });

  it("prevents occluded respawn drift, never blanks across Hardpoint rotations, smooths constantly, and enforces 8s/12s stale hold + 1.5s cone expiry", () => {
    const base = makeReplayWithStaleCarry();
    const rep: MatchReplayV1 = {
      ...base,
      meta: { ...base.meta, mode: "hardpoint", durationMs: 35_000 },
      rounds: [
        { index: 1, label: "P1", startMs: 0, unlockMs: 0, endMs: 5000, hillIndex: 0 },
        { index: 2, label: "P2", startMs: 5000, unlockMs: 5000, endMs: 35_000, hillIndex: 1 },
      ],
      posTracks: {
        p1: [
          // Constant speed moving into P2 rotation boundary (4600 -> 5400ms across round.startMs = 5000)
          [4600, 0, 0, 0],
          [4800, 2, 0, 0],
          [5200, 6, 0, 0],
          [5400, 8, 0, 0],
          // Turn 90 deg continuously (6000 -> 6200 -> 6400) -> constant speed, no Hermite stop-start surge
          [6000, 14, 0, 0],
          [6200, 16, 0, 0],
          [6400, 16, 2, 0],
          // Killed at 10000ms near (16, 2)
          [9950, 16, 2, 0],
          // 0x07 spawn fires at 13000ms at (-40, -40), first real 0xc1 arrives 6s later at 19000ms at (-10, -10)
          [19000, -10, -10, 0],
          [19200, -8, -10, 0],
        ],
      },
      viewTracks: {
        p1: [
          [4600, 90],
          [5000, 90],
          [6000, 90],
          [6200, 0],
          [19000, 80],
          [19100, 100],
        ],
      },
      ticks: [],
      events: [
        { tMs: 10_000, type: "kill", actorId: "p2", targetId: "p1", x: 16, z: 2 },
        { tMs: 13_000, type: "spawn", actorId: "p1", x: -40, z: -40, data: { native07: true } },
      ],
    };

    const playerMap = new Map(rep.players.map((p) => [p.id, p]));
    const cache = buildSmoothMotionTracks(rep);

    // 1. Continuous across Hardpoint P1 -> P2 rotation boundary (zero blanking)
    for (const t of [4800, 4950, 5000, 5100, 5200]) {
      const f = evaluateSmoothFrame(cache, t, playerMap).find((e) => e.playerId === "p1");
      expect(f?.alive).toBe(true);
    }

    // 2. Smooth constant motion around L-turn (no Hermite 0 m/s braking)
    const p61 = evaluateSmoothFrame(cache, 6100, playerMap).find((e) => e.playerId === "p1")!;
    const p62 = evaluateSmoothFrame(cache, 6200, playerMap).find((e) => e.playerId === "p1")!;
    const p63 = evaluateSmoothFrame(cache, 6300, playerMap).find((e) => e.playerId === "p1")!;
    const s1 = Math.hypot(p62.x - p61.x, p62.z - p61.z) * 10;
    const s2 = Math.hypot(p63.x - p62.x, p63.z - p62.z) * 10;
    expect(s1).toBeGreaterThan(5.0);
    expect(s2).toBeGreaterThan(5.0);

    // 3. Dead at 10000..18900ms with ZERO respawn drift between (-40,-40) and (-10,-10)
    const dead15000 = evaluateSmoothFrame(cache, 15_000, playerMap).find((e) => e.playerId === "p1");
    expect(dead15000?.alive).toBe(false);
    const live19000 = evaluateSmoothFrame(cache, 19_000, playerMap).find((e) => e.playerId === "p1")!;
    expect(live19000.alive).toBe(true);
    expect(live19000.x).toBeCloseTo(-10, 0);

    // 4. Short-window yaw lerp at 19050ms -> 90 deg, and fresh view cone
    const v19050 = evaluateSmoothFrame(cache, 19_050, playerMap).find((e) => e.playerId === "p1")!;
    expect(v19050.yawDeg).toBeCloseTo(90, 0);
    expect(v19050.hasFreshView).toBe(true);

    // 5. Non-death stale hold (4s -> stale 0.5, cone expired > 1.5s), hidden > 12s
    const held23200 = evaluateSmoothFrame(cache, 23_200, playerMap).find((e) => e.playerId === "p1")!;
    expect(held23200.alive).toBe(true);
    expect(held23200.stale).toBeCloseTo(0.5, 1);
    expect(held23200.hasFreshView).toBe(false);

    const hidden32000 = evaluateSmoothFrame(cache, 32_000, playerMap).find((e) => e.playerId === "p1");
    expect(hidden32000).toBeUndefined();
  });

  it("maps alignment screen drag deltas accurately across 0/90/180/270 rotations, mirrorReplayX, and flipReplayY", () => {
    const base: [number, number, number, number, number, number] = [5, 0, 500, 0, -5, 500];
    const scale = 0.5;
    const pivotX = 768;
    const pivotY = 443;

    const applyView = (
      m: [number, number, number, number, number, number],
      rotSteps: number,
      mirrorX: boolean,
      flipY: boolean,
    ): [number, number, number, number, number, number] => {
      let out = rotSteps !== 0 ? adjustAffineMatrix(m, { rotationDeg: rotSteps * 90, pivotPx: pivotX, pivotPy: pivotY }) : m;
      if (mirrorX) {
        out = [-out[0], -out[1], 2 * pivotX - out[2], out[3], out[4], out[5]];
      }
      if (flipY) {
        out = [out[0], out[1], out[2], -out[3], -out[4], 2 * pivotY - out[5]];
      }
      return out;
    };

    for (const rotSteps of [0, 1, 2, 3]) {
      for (const mirrorX of [false, true]) {
        for (const flipY of [false, true]) {
          const beforeView = applyView(base, rotSteps, mirrorX, flipY);
          const { offsetX, offsetY } = screenDeltaToBaseOffset(24, -14, scale, rotSteps, mirrorX, flipY);
          const shiftedBase = adjustAffineMatrix(base, { offsetX, offsetY });
          const afterView = applyView(shiftedBase, rotSteps, mirrorX, flipY);

          const wx = 10;
          const wz = -20;
          const x0 = beforeView[0] * wx + beforeView[1] * wz + beforeView[2];
          const y0 = beforeView[3] * wx + beforeView[4] * wz + beforeView[5];
          const x1 = afterView[0] * wx + afterView[1] * wz + afterView[2];
          const y1 = afterView[3] * wx + afterView[4] * wz + afterView[5];
          expect((x1 - x0) * scale).toBeCloseTo(24, 5);
          expect((y1 - y0) * scale).toBeCloseTo(-14, 5);
        }
      }
    }
  });
});
