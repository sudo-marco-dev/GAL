import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseReplay, type MatchReplayV1, type PlayerInfo } from "@codm/replay-parser";
import {
  aggregateUtilityMeta,
  analyzeCoaching,
  analyzeControl,
  analyzeGunfights,
  analyzeHardpoint,
  analyzeHardpointSpawns,
  analyzeMapControl,
  analyzeMatchDebrief,
  analyzeMatchRating,
  analyzePlayerProfile,
  analyzeScouting,
  analyzeSessionDebrief,
  analyzeSnD,
  analyzeSpawnRelay,
  analyzeUtility,
  applyAffine,
  buildHeatmap,
  classifyHillZone,
  compareHardpointRotations,
  computeAffineFromTwoPoints,
  evaluateMetricForPlayerOrTeam,
  fitAffineFromLandmarks,
  inferTeamLabelFromPlayers,
  resolveFocusTeamForReplay,
  fitBoundsTransform,
  formatDebriefMarkdown,
  inverseAffine,
  inverseSmoothWarp,
  projectWithSmoothWarp,
} from "../src/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SAMPLES_DIR = path.resolve(__dirname, "../../../samples/raw_replays");
const SND_SAMPLE = path.join(SAMPLES_DIR, "268500997__10557760381970539514__2026-12-15_13--56__59.bin");
const HP_SAMPLE = path.join(SAMPLES_DIR, "269549592__10557637236754431893__2026-12-15_14--18__59.bin");
const TRAIN_SAMPLE = path.join(SAMPLES_DIR, "271712512__10557769177756945862__2026-12-15_12--38__59.bin");
const HAS_REAL_SAMPLES = fs.existsSync(SND_SAMPLE) && fs.existsSync(HP_SAMPLE);

function makePlayer(
  id: string,
  team: 0 | 1,
  slot: number,
  opts?: Partial<PlayerInfo>,
): PlayerInfo {
  return {
    id,
    entityId: 10000 + team * 10 + slot,
    ign: opts?.ign ?? `Player_${id}`,
    team,
    slot,
    isSpectator: opts?.isSpectator,
    isBot: opts?.isBot,
    weaponLoadouts: opts?.weaponLoadouts ?? [10141001],
    stats: opts?.stats ?? {
      kills: 0,
      deaths: 0,
      assists: 0,
      score: 0,
      damage: 0,
      objectiveTicks: 0,
    },
  };
}

function makeBaseReplay(mode: MatchReplayV1["meta"]["mode"]): MatchReplayV1 {
  return {
    schemaVersion: 1,
    parserPlugin: "codm-garena-2026-v1",
    meta: {
      replayHash: "deadbeef",
      matchSessionId: "1001",
      region: "garena",
      recordedAt: 1765800000000,
      mapId: 269549592,
      mapName: "Test Map",
      mode,
      durationMs: 120_000,
      finalScore: [0, 0],
      povPlayerIds: ["p0"],
      formatVersion: 5002,
      bounds: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 },
    },
    players: [],
    ticks: [],
    events: [],
    rounds: [],
  };
}

describe("@codm/analytics", () => {
  describe("affine.ts", () => {
    it("computes Z-reflected 2-point affine transform (det < 0) with exact inverse round-trip", () => {
      // World: East (+x), North (+z) -> Screen: Right (+px), Up (-py)
      const w1 = { x: -20, z: -10 };
      const w2 = { x: 20, z: 30 };
      const p1 = { x: 100, y: 500 };
      const p2 = { x: 500, y: 100 }; // scale=10, East=+px, North=-py

      const m = computeAffineFromTwoPoints(w1, w2, p1, p2);
      const det = m[0] * m[4] - m[1] * m[3];
      expect(det).toBeLessThan(0);

      const out1 = applyAffine(m, w1.x, w1.z);
      const out2 = applyAffine(m, w2.x, w2.z);
      expect(out1.x).toBeCloseTo(p1.x, 6);
      expect(out1.y).toBeCloseTo(p1.y, 6);
      expect(out2.x).toBeCloseTo(p2.x, 6);
      expect(out2.y).toBeCloseTo(p2.y, 6);

      // Going North (+z) must move Up (-py) without mirroring
      const north = applyAffine(m, 0, 10);
      const south = applyAffine(m, 0, -10);
      expect(north.y).toBeLessThan(south.y);

      const back = inverseAffine(m, 345.5, 212.25);
      const fwd = applyAffine(m, back.x, back.z);
      expect(fwd.x).toBeCloseTo(345.5, 6);
      expect(fwd.y).toBeCloseTo(212.25, 6);
    });

    it("supports reflectZ: false (det > 0) with rotated pair and exact inverse", () => {
      const w1 = { x: 0, z: 0 };
      const w2 = { x: 10, z: 0 };
      const p1 = { x: 50, y: 50 };
      const p2 = { x: 50, y: 150 }; // 90 deg rotation, scale 10

      const m = computeAffineFromTwoPoints(w1, w2, p1, p2, { reflectZ: false });
      const det = m[0] * m[4] - m[1] * m[3];
      expect(det).toBeGreaterThan(0);

      const out2 = applyAffine(m, w2.x, w2.z);
      expect(out2.x).toBeCloseTo(50, 6);
      expect(out2.y).toBeCloseTo(150, 6);

      const testPt = { x: 4.5, z: -3.2 };
      const px = applyAffine(m, testPt.x, testPt.z);
      const inv = inverseAffine(m, px.x, px.y);
      expect(inv.x).toBeCloseTo(testPt.x, 6);
      expect(inv.z).toBeCloseTo(testPt.z, 6);
    });

    it("fits world bounds into viewport with North-up Z-reflection and padding", () => {
      const m = fitBoundsTransform({ minX: -50, maxX: 50, minZ: -50, maxZ: 50 }, 1000, 1000, 50);
      const det = m[0] * m[4] - m[1] * m[3];
      expect(det).toBeLessThan(0);

      const topLeft = applyAffine(m, -50, 50); // minX, maxZ (North)
      const bottomRight = applyAffine(m, 50, -50); // maxX, minZ (South)
      expect(topLeft.x).toBeCloseTo(50, 6);
      expect(topLeft.y).toBeCloseTo(50, 6);
      expect(bottomRight.x).toBeCloseTo(950, 6);
      expect(bottomRight.y).toBeCloseTo(950, 6);
    });

    it("rejects degenerate zero-distance pairs and singular matrices", () => {
      expect(() =>
        computeAffineFromTwoPoints({ x: 1, z: 2 }, { x: 1, z: 2 }, { x: 0, y: 0 }, { x: 10, y: 10 }),
      ).toThrow();
      expect(() =>
        computeAffineFromTwoPoints({ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 5, y: 5 }, { x: 5, y: 5 }),
      ).toThrow();
      expect(() => inverseAffine([1, 2, 0, 2, 4, 0], 10, 10)).toThrow();
    });

    it("fits 6-DOF affine and smooth Gaussian RBF local warp from Gamecoach landmark correspondences", () => {
      const targetMat = [-0.2, -7.5, 960, -8.1, 0.15, 987] as const;
      const worlds = [
        { x: -5, z: -0.3 },
        { x: -24, z: -38 },
        { x: 31, z: 22 },
        { x: -25, z: -5 },
      ];
      // Add nonlinear local offset on P3 (+18px X, -14px Y) mimicking hand-drawn map variance
      const pairs = worlds.map((w, idx) => {
        const p = applyAffine([...targetMat], w.x, w.z);
        return {
          label: `P${idx + 1}`,
          world: w,
          pixel: idx === 2 ? { x: p.x + 18, y: p.y - 14 } : p,
        };
      });

      const fit = fitAffineFromLandmarks(pairs);
      expect(fit.method).toBe("least_squares_affine");
      expect(fit.warpAnchors).toHaveLength(4);

      for (const pair of pairs) {
        const snapped = projectWithSmoothWarp(fit.matrix, fit.warpAnchors, pair.world.x, pair.world.z);
        expect(Math.hypot(snapped.x - pair.pixel.x, snapped.y - pair.pixel.y)).toBeLessThan(0.5);
        const invWorld = inverseSmoothWarp(fit.matrix, fit.warpAnchors, snapped.x, snapped.y);
        expect(Math.hypot(invWorld.x - pair.world.x, invWorld.z - pair.world.z)).toBeLessThan(0.02);
      }

      const sim2 = fitAffineFromLandmarks(pairs.slice(0, 2), [...targetMat]);
      expect(sim2.method).toBe("two_point_similarity");
      expect(sim2.meanErrorPx).toBeLessThan(0.1);

      const shift1 = fitAffineFromLandmarks([pairs[0]], [...targetMat]);
      expect(shift1.method).toBe("translation_shift");
      expect(shift1.meanErrorPx).toBeLessThan(0.01);
    });
  });

  describe("hardpoint.ts", () => {
    it("classifies hill zones, arrivals, late rotation reasons, and ghost comparison", () => {
      expect(classifyHillZone(4.0)).toBe("on_hill");
      expect(classifyHillZone(5.5)).toBe("on_hill");
      expect(classifyHillZone(6.8)).toBe("edge");
      expect(classifyHillZone(8.0)).toBe("edge");
      expect(classifyHillZone(8.1)).toBe("outside");

      const replayA = makeBaseReplay("hardpoint");
      replayA.players = [
        makePlayer("a1", 0, 0),
        makePlayer("a2", 0, 1),
        makePlayer("a3", 0, 2),
        makePlayer("b1", 1, 0),
        makePlayer("b2", 1, 1),
        makePlayer("b3", 1, 2),
      ];
      replayA.hills = [{ index: 0, label: "P1", x: 0, z: 0, radiusM: 5.5 }];
      replayA.rounds = [
        { index: 1, label: "P1", startMs: 10_000, endMs: 50_000, hillIndex: 0, hillCentroid: { x: 0, z: 0 } },
      ];
      replayA.events = [
        { tMs: 10_000, type: "hill_change", data: { hillIndex: 0, controlState: 255 } },
        { tMs: 20_000, type: "hill_change", team: 0, data: { hillIndex: 0, controlState: 1 } },
        { tMs: 35_000, type: "hill_change", data: { hillIndex: 0, controlState: 3 } },
        { tMs: 40_000, type: "hill_change", team: 1, data: { hillIndex: 0, controlState: 2 } },
        // Spawns around unlock (20_000): Team 0 spawns close (10m), Team 1 spawns far (35m)
        { tMs: 15_000, type: "spawn", actorId: "a1", team: 0, x: 8, z: 6 },
        { tMs: 16_000, type: "spawn", actorId: "b1", team: 1, x: 35, z: 0 },
        // b2 dies on route before arriving
        { tMs: 18_000, type: "kill", actorId: "a1", targetId: "b2", team: 0, x: 12, z: 0 },
        // b3 respawns far (> 20m) and arrives late
        { tMs: 19_000, type: "spawn", actorId: "b3", team: 1, x: -30, z: 0 },
      ];
      replayA.ticks = [
        {
          tMs: 18_000, // -2000ms before unlockMs(20_000)
          entities: [
            { playerId: "a1", x: 2, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "a2", x: 3, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 25, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
          ],
        },
        {
          tMs: 22_000, // +2000ms after unlock
          entities: [
            { playerId: "a1", x: 1, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "a2", x: 6, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "a3", x: 4, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true }, // 3rd player on team 0
            { playerId: "b1", x: 7, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
          ],
        },
        {
          tMs: 28_000, // +8000ms late arrival (> 5000ms)
          entities: [
            { playerId: "b2", x: 5, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b3", x: 5, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
          ],
        },
      ];

      const res = analyzeHardpoint(replayA);
      expect(res.rotations.length).toBe(1);
      const r1 = res.rotations[0];
      expect(r1.unlockMs).toBe(20_000);
      expect(r1.hillTimeMs).toEqual([15_000, 10_000]);
      expect(r1.contestedMs).toBe(5_000);
      expect(r1.pointsScored).toEqual([15, 10]);
      expect(r1.spawnsHeldTeam).toBe(0);
      expect(r1.arrivals[0].firstPlayerOffsetMs).toBe(-2_000);
      expect(r1.arrivals[0].thirdPlayerOffsetMs).toBe(2_000);
      expect(r1.arrivals[1].firstPlayerOffsetMs).toBe(2_000);
      expect(r1.arrivals[1].thirdPlayerOffsetMs).toBe(8_000);
      expect(r1.lateRotationReasons.b2).toBe("died_on_route");
      expect(r1.lateRotationReasons.b3).toBe("respawned_far");

      const replayB = structuredClone(replayA);
      replayB.events[1].tMs = 25_000; // Team 0 loses 5s of hill time
      const cmp = compareHardpointRotations(replayA, replayB);
      expect(cmp.rotations[0].hillTimeDeltaMs).toEqual([5_000, 0]);
      expect(cmp.rotations[0].spawnsHeldMatch).toBe(true);
    });

    it.skipIf(!HAS_REAL_SAMPLES)("analyzes real Hardpoint replay 269549592 accurately", () => {
      const buf = new Uint8Array(fs.readFileSync(HP_SAMPLE));
      const replay = parseReplay(buf);
      const hp = analyzeHardpoint(replay);

      expect(hp.mode).toBe("hardpoint");
      expect(hp.rotations.length).toBeGreaterThanOrEqual(4);
      expect(hp.totalPointsScored[0]).toBeGreaterThan(hp.totalPointsScored[1]);
      expect(hp.totalHillTimeMs[0]).toBeGreaterThan(150_000);
      expect(hp.totalContestedMs).toBeGreaterThan(0);
      const hasPresence = hp.rotations.some(
        (r) => r.zonePresenceMs.onHill[0] > 0 || r.zonePresenceMs.onHill[1] > 0,
      );
      expect(hasPresence).toBe(true);
    });
  });

  describe("snd.ts", () => {
    it("computes halftime swap, first blood, man-advantage timeline, 1vX clutches, and survival rate", () => {
      const replay = makeBaseReplay("snd");
      replay.meta.scoreLimit = 5; // swap after 4 rounds
      replay.players = [
        makePlayer("a1", 0, 0),
        makePlayer("a2", 0, 1),
        makePlayer("b1", 1, 0),
        makePlayer("b2", 1, 1),
      ];
      replay.rounds = [
        { index: 1, label: "R1", startMs: 0, endMs: 20_000, winnerTeam: 0, outcome: "Bomb Detonated" },
        { index: 5, label: "R5", startMs: 30_000, endMs: 50_000, winnerTeam: 1, outcome: "Bomb Defused" },
      ];
      // Wait: if rounds array has index 1..5, rIdx=1 is index 1 (0-based < 4 -> atkTeam 0), let's include 5 rounds to test swap!
      replay.rounds = [
        { index: 1, label: "R1", startMs: 0, endMs: 10_000, winnerTeam: 0, outcome: "Bomb Detonated" },
        { index: 2, label: "R2", startMs: 10_000, endMs: 20_000, winnerTeam: 0, outcome: "Elimination" },
        { index: 3, label: "R3", startMs: 20_000, endMs: 30_000, winnerTeam: 1, outcome: "Elimination" },
        { index: 4, label: "R4", startMs: 30_000, endMs: 40_000, winnerTeam: 1, outcome: "Time" },
        { index: 5, label: "R5", startMs: 40_000, endMs: 60_000, winnerTeam: 0, outcome: "Bomb Defused" },
      ];
      replay.events = [
        // R1: b1 kills a2 (1v2 clutch for a1!), then a1 kills b1 & b2 and plants bomb -> a1 wins 1v2!
        { tMs: 2_000, type: "kill", actorId: "b1", targetId: "a2", team: 1 },
        { tMs: 4_000, type: "bomb_plant", actorId: "a1", x: 12, z: -4, team: 0 },
        { tMs: 5_000, type: "kill", actorId: "a1", targetId: "b1", team: 0 },
        { tMs: 6_000, type: "kill", actorId: "a1", targetId: "b2", team: 0 },
        // R5: post-halftime (atkTeam=1), a1 defuses
        { tMs: 52_000, type: "bomb_defuse", actorId: "a1", x: -5, z: 7, team: 0 },
      ];

      const snd = analyzeSnD(replay);
      expect(snd.rounds[0].atkTeam).toBe(0);
      expect(snd.rounds[4].atkTeam).toBe(1); // Halftime swapped after scoreLimit - 1 = 4
      expect(snd.rounds[0].firstBlood?.killerId).toBe("b1");
      expect(snd.rounds[0].plantCoords).toEqual({ tMs: 4_000, x: 12, y: undefined, z: -4, actorId: "a1" });
      expect(snd.rounds[4].defuseCoords).toEqual({ tMs: 52_000, x: -5, y: undefined, z: 7, actorId: "a1" });
      expect(snd.rounds[0].manAdvantageTimeline.map((s) => s.state)).toEqual([
        "2v2",
        "1v2",
        "1v1",
        "1v0",
      ]);

      // a1 won 1v2 clutch; b2 entered 1v1 after b1 died and lost
      const a1Clutch = snd.clutches.find((c) => c.playerId === "a1");
      expect(a1Clutch).toMatchObject({ label: "1v2", won: true });
      const b2Clutch = snd.clutches.find((c) => c.playerId === "b2");
      expect(b2Clutch).toMatchObject({ label: "1v1", won: false });

      const a1Surv = snd.playerSurvival.find((s) => s.playerId === "a1")!;
      expect(a1Surv.survivalRate).toBe(100);
      const b1Surv = snd.playerSurvival.find((s) => s.playerId === "b1")!;
      expect(b1Surv.survivalRate).toBe(80);
    });

    it.skipIf(!HAS_REAL_SAMPLES)("analyzes real 15-round S&D replay 268500997 accurately", () => {
      const buf = new Uint8Array(fs.readFileSync(SND_SAMPLE));
      const replay = parseReplay(buf);
      const snd = analyzeSnD(replay);

      expect(snd.rounds.length).toBe(15);
      for (let i = 0; i < 8; i++) expect(snd.rounds[i].atkTeam).toBe(1);
      for (let i = 8; i < 15; i++) expect(snd.rounds[i].atkTeam).toBe(0);

      expect(snd.playerSurvival.length).toBe(10);
      expect(snd.rounds[0].manAdvantageTimeline[0].state).toBe("5v5");
      expect(snd.rounds.every((r) => r.firstBlood !== null)).toBe(true);
      expect(snd.rounds.some((r) => r.plantCoords !== null)).toBe(true);
      expect(snd.clutches.length).toBeGreaterThan(0);
    });
  });

  describe("control.ts", () => {
    it("tracks 30-life pool countdown, % of team lives used, Zone A/B capture ticks, and win conditions", () => {
      const replay = makeBaseReplay("control");
      replay.players = [
        makePlayer("a1", 0, 0),
        makePlayer("a2", 0, 1),
        makePlayer("b1", 1, 0),
        makePlayer("b2", 1, 1),
      ];
      replay.rounds = [
        { index: 1, label: "R1", startMs: 0, endMs: 60_000, atkTeam: 0, winnerTeam: 0 },
        { index: 2, label: "R2", startMs: 60_000, endMs: 120_000, atkTeam: 1, winnerTeam: 0 },
      ];
      // R1: Team 0 captures Zone A & Zone B -> "Zones Captured"
      // R2: Team 1 loses all 30 lives -> "Lives Depleted"
      const r2Kills = Array.from({ length: 30 }, (_, idx) => ({
        tMs: 61_000 + idx * 1000,
        type: "kill" as const,
        actorId: "a1",
        targetId: idx % 2 === 0 ? "b1" : "b2",
        team: 0 as const,
      }));
      replay.events = [
        { tMs: 5_000, type: "kill", actorId: "a1", targetId: "b1", team: 0 },
        { tMs: 10_000, type: "kill", actorId: "a1", targetId: "b1", team: 0 },
        { tMs: 15_000, type: "kill", actorId: "a2", targetId: "b2", team: 0 },
        { tMs: 20_000, type: "zone_capture", team: 0, data: { zone: "A", ticks: 2, captured: false } },
        { tMs: 25_000, type: "zone_capture", team: 0, data: { zone: "A", ticks: 1, captured: true } },
        { tMs: 40_000, type: "zone_capture", team: 0, data: { zone: "B", ticks: 3, captured: true } },
        ...r2Kills,
      ];

      const ctrl = analyzeControl(replay);
      expect(ctrl.rounds.length).toBe(2);

      const r1 = ctrl.rounds[0];
      expect(r1.livesRemaining).toEqual([30, 27]);
      expect(r1.winCondition).toBe("Zones Captured");
      expect(r1.zoneA.ticks).toBe(3);
      expect(r1.zoneA.captureTimestampsMs).toEqual([20_000, 25_000]);
      expect(r1.zoneA.captured).toBe(true);
      expect(r1.zoneB.captured).toBe(true);
      const b1UsageR1 = r1.playerLivesUsed.find((p) => p.playerId === "b1")!;
      expect(b1UsageR1.deaths).toBe(2);
      expect(b1UsageR1.pctOfTeamLivesUsed).toBeCloseTo(6.67, 2);

      const r2 = ctrl.rounds[1];
      expect(r2.livesRemaining).toEqual([30, 0]);
      expect(r2.winCondition).toBe("Lives Depleted");
      const b1UsageR2 = r2.playerLivesUsed.find((p) => p.playerId === "b1")!;
      expect(b1UsageR2.deaths).toBe(15);
      expect(b1UsageR2.pctOfTeamLivesUsed).toBe(50);
    });
  });

  describe("gunfights.ts", () => {
    it("computes trades (3s), untraded isolated deaths (12m), spawn kills (5s), distance buckets, and non-gun deaths", () => {
      const replay = makeBaseReplay("hardpoint");
      replay.players = [
        makePlayer("a1", 0, 0, { stats: { kills: 0, deaths: 0, assists: 2, score: 0, damage: 600, objectiveTicks: 0 } }),
        makePlayer("a2", 0, 1),
        makePlayer("b1", 1, 0),
        makePlayer("b2", 1, 1),
        makePlayer("spec", 0, 2, { isSpectator: true }),
        makePlayer("bot", 1, 2, { isBot: true }),
      ];
      replay.ticks = [
        {
          tMs: 10_000,
          entities: [
            { playerId: "a1", x: 0, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "a2", x: 5, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true }, // teammate within 12m
            { playerId: "b1", x: 4, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true }, // <10m
          ],
        },
        {
          tMs: 20_000,
          entities: [
            { playerId: "a1", x: 0, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "a2", x: 40, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true }, // >12m -> isolated!
            { playerId: "b1", x: 18, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true }, // 10-25m
          ],
        },
        {
          tMs: 30_000,
          entities: [
            { playerId: "a1", x: 0, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b2", x: 35, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true }, // >25m
          ],
        },
      ];
      replay.events = [
        // 1. Traded death: b1 kills a1 at 10s (<10m, AR), a2 trades b1 at 12.5s (<=3s)
        { tMs: 10_000, type: "kill", actorId: "b1", targetId: "a1", weaponId: 10141001, x: 0, z: 0 },
        { tMs: 12_500, type: "kill", actorId: "a2", targetId: "b1", weaponId: 10141001, x: 4, z: 0 },
        // 2. Spawn + untraded isolated death: a1 spawns at 16s, b1 kills a1 at 20s (4s <= 5s, Spear Melee no-gun death, a2 at 40m > 12m, no trade)
        { tMs: 16_000, type: "spawn", actorId: "a1", x: 0, z: 0 },
        { tMs: 20_000, type: "kill", actorId: "b1", targetId: "a1", weaponId: 10720009, x: 0, z: 0 },
        // 3. Long-range >25m kill by a1 on b2 at 30s
        { tMs: 30_000, type: "kill", actorId: "a1", targetId: "b2", weaponId: 10208001, x: 35, z: 0 },
      ];

      const gf = analyzeGunfights(replay);
      expect(gf.players.some((p) => p.playerId === "spec")).toBe(false);
      expect(gf.players.some((p) => p.playerId === "bot")).toBe(false);

      const a1 = gf.players.find((p) => p.playerId === "a1")!;
      const a2 = gf.players.find((p) => p.playerId === "a2")!;
      const b1 = gf.players.find((p) => p.playerId === "b1")!;

      expect(a1.kills).toBe(1);
      expect(a1.deaths).toBe(2);
      expect(a1.tradedDeaths).toBe(1);
      expect(a1.untradedIsolatedDeaths).toBe(1);
      expect(a1.spawnKills).toBe(1);
      expect(a1.spawnDeaths).toBe(1);
      expect(a1.spawnKillsCommitted).toBe(0);
      expect(a1.noGunDeaths).toBe(1);
      expect(a1.distanceBuckets[">25m"]).toBe(1);

      expect(a2.trades).toBe(1);
      expect(b1.spawnKillsCommitted).toBe(1);
      expect(b1.spawnDeaths).toBe(0);
      expect(b1.distanceBuckets["<10m"]).toBe(1);
      expect(b1.distanceBuckets["10-25m"]).toBe(1);
    });

    it.skipIf(!HAS_REAL_SAMPLES)("analyzes gunfights on real S&D & Hardpoint replays cleanly", () => {
      const sndReplay = parseReplay(new Uint8Array(fs.readFileSync(SND_SAMPLE)));
      const hpReplay = parseReplay(new Uint8Array(fs.readFileSync(HP_SAMPLE)));

      const gfSnd = analyzeGunfights(sndReplay);
      expect(gfSnd.players.length).toBe(10);
      expect(gfSnd.teams[0].kills + gfSnd.teams[1].kills).toBe(114);
      const sndBucketSum =
        gfSnd.teams[0].distanceBuckets["<10m"] +
        gfSnd.teams[0].distanceBuckets["10-25m"] +
        gfSnd.teams[0].distanceBuckets[">25m"] +
        gfSnd.teams[1].distanceBuckets["<10m"] +
        gfSnd.teams[1].distanceBuckets["10-25m"] +
        gfSnd.teams[1].distanceBuckets[">25m"];
      expect(sndBucketSum).toBe(114);

      const gfHp = analyzeGunfights(hpReplay);
      expect(gfHp.players.length).toBe(10);
      expect(gfHp.teams[0].kills + gfHp.teams[1].kills).toBe(386);
    }, 25_000);
  });

  describe("heatmaps.ts", () => {
    it("clusters points with DBSCAN, computes % shares summing to 100%, and emits killer vectors", () => {
      const replay = makeBaseReplay("snd");
      replay.players = [makePlayer("a1", 0, 0), makePlayer("b1", 1, 0)];
      replay.ticks = [
        {
          tMs: 1_000,
          entities: [
            { playerId: "a1", x: 0, z: 0, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 10, z: 10, y: 0, yawDeg: 0, hp: 100, alive: true },
          ],
        },
        {
          tMs: 2_000,
          entities: [
            { playerId: "a1", x: 25, z: -10, y: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 30, z: -12, y: 0, yawDeg: 0, hp: 100, alive: true },
          ],
        },
      ];
      replay.events = [
        // Cluster 1 near (10, 10)
        { tMs: 1_000, type: "kill", actorId: "a1", targetId: "b1", x: 10, z: 10 },
        { tMs: 1_050, type: "kill", actorId: "a1", targetId: "b1", x: 11, z: 10.5 },
        { tMs: 1_100, type: "kill", actorId: "a1", targetId: "b1", x: 10.5, z: 11 },
        // Cluster 2 near (30, -12)
        { tMs: 2_000, type: "kill", actorId: "a1", targetId: "b1", x: 30, z: -12 },
        { tMs: 2_050, type: "kill", actorId: "a1", targetId: "b1", x: 31, z: -12.5 },
      ];

      const training = makeBaseReplay("training");
      training.players = [makePlayer("t1", 0, 0), makePlayer("t2", 1, 0, { isBot: true })];
      training.events = [{ tMs: 500, type: "kill", actorId: "t1", targetId: "t2", x: -40, z: -40 }];

      // Training replay excluded automatically when mixed with non-training
      const hm = buildHeatmap([replay, training], { kind: "deaths", epsM: 3.5, minPoints: 2 });
      expect(hm.totalPoints).toBe(5);
      expect(hm.clusters.length).toBe(2);
      expect(hm.clusters[0].count).toBe(3);
      expect(hm.clusters[1].count).toBe(2);

      const shareSum = hm.clusters.reduce((s, c) => s + c.sharePct, 0);
      expect(shareSum).toBeCloseTo(100, 1);

      expect(hm.clusters[0].killerVectors.length).toBe(3);
      expect(hm.clusters[0].killerVectors[0]).toMatchObject({
        fromX: 0,
        fromZ: 0,
        toX: 10,
        toZ: 10,
      });
    });

    it.skipIf(!HAS_REAL_SAMPLES)("builds real death heatmap & killer vectors from 269549592 and excludes training", () => {
      const hpReplay = parseReplay(new Uint8Array(fs.readFileSync(HP_SAMPLE)));
      const replays = fs.existsSync(TRAIN_SAMPLE)
        ? [hpReplay, parseReplay(new Uint8Array(fs.readFileSync(TRAIN_SAMPLE)))]
        : [hpReplay];

      const hm = buildHeatmap(replays, { kind: "deaths", epsM: 3.5, minPoints: 2 });
      expect(hm.totalPoints).toBe(386); // training replay excluded
      expect(hm.clusters.length).toBeGreaterThan(3);
      const shareSum = hm.clusters.reduce((s, c) => s + c.sharePct, 0);
      expect(shareSum).toBeCloseTo(100, 0);
      expect(hm.clusters[0].killerVectors.length).toBe(hm.clusters[0].count);
    });

    it.skipIf(!HAS_REAL_SAMPLES)("clusters 80k+ real 20Hz positions fast via spatial hash grid", () => {
      const hpReplay = parseReplay(new Uint8Array(fs.readFileSync(HP_SAMPLE)));
      const t0 = performance.now();
      const hm = buildHeatmap([hpReplay], { kind: "positions", epsM: 1.0, minPoints: 15 });
      const elapsedMs = performance.now() - t0;

      expect(hm.totalPoints).toBeGreaterThan(70_000);
      expect(hm.clusters.length).toBeGreaterThanOrEqual(8);
      expect(elapsedMs).toBeLessThan(3000);
    });
  });

  describe("utility.ts", () => {
    it("classifies Direct, Pressure, Intercepted, and Wasted utility projectiles + loadout presets", () => {
      const replay = makeBaseReplay("hardpoint");
      replay.players = [
        makePlayer("a1", 0, 0, { ign: "EPR Alpha" }),
        makePlayer("a2", 0, 1, { ign: "EPR Bravo" }),
        makePlayer("b1", 1, 0, { ign: "OPP Charlie" }),
        makePlayer("b2", 1, 1, { ign: "OPP Delta" }),
      ];
      replay.rounds = [
        { index: 0, label: "P1", startMs: 0, endMs: 60_000, hillIndex: 1, hillCentroid: { x: 10, z: 10 } },
      ];
      replay.ticks = [
        {
          tMs: 14_000,
          entities: [
            { playerId: "a1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "a2", x: 5, y: 0, z: 5, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 10, y: 0, z: 10, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b2", x: 50, y: 0, z: 50, yawDeg: 0, hp: 100, alive: true },
          ],
        },
        {
          tMs: 25_000,
          entities: [
            { playerId: "a1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 12, y: 0, z: 12, yawDeg: 0, hp: 100, alive: true },
          ],
        },
      ];
      replay.events = [
        { tMs: 15_000, type: "kill", actorId: "a1", targetId: "b1", weaponId: 40101001, x: 10, z: 10, team: 0 },
      ];
      replay.utilityProjectiles = [
        // Trophy placed at (10,10) by b1 at 18s -> eats a2's frag thrown at 21s
        {
          objectId: 100,
          itemId: 40207001,
          kind: "trophy",
          ownerId: "b1",
          team: 1,
          spawnMs: 18_000,
          spawnPos: { x: 10, y: 0, z: 10 },
          landMs: 18_500,
          landPos: { x: 10, y: 0, z: 10 },
        },
        // Direct lethal kill by a1 at 14s
        {
          objectId: 101,
          itemId: 40101001,
          kind: "lethal",
          ownerId: "a1",
          team: 0,
          spawnMs: 10_000,
          spawnPos: { x: 0, y: 0, z: 0 },
          detonateMs: 14_500,
          detonatePos: { x: 10, y: 0, z: 10 },
        },
        // Intercepted lethal by a2 (no detonateMs, near b1's trophy)
        {
          objectId: 102,
          itemId: 40101001,
          kind: "lethal",
          ownerId: "a2",
          team: 0,
          spawnMs: 21_000,
          spawnPos: { x: 2, y: 0, z: 2 },
          landMs: 21_800,
          landPos: { x: 11, y: 0, z: 10 },
        },
        // Pressure smoke near b1 at 25s
        {
          objectId: 103,
          itemId: 40202001,
          kind: "smoke",
          ownerId: "a1",
          team: 0,
          spawnMs: 24_000,
          spawnPos: { x: 0, y: 0, z: 0 },
          detonateMs: 25_000,
          detonatePos: { x: 13, y: 0, z: 12 },
        },
        // Wasted flashbang at (-80, -80)
        {
          objectId: 104,
          itemId: 40203001,
          kind: "tactical",
          ownerId: "a2",
          team: 0,
          spawnMs: 30_000,
          spawnPos: { x: -70, y: 0, z: -70 },
          detonateMs: 32_000,
          detonatePos: { x: -80, y: 0, z: -80 },
        },
      ];
      replay.loadoutPresets = [
        {
          playerId: "a1",
          slot: 1,
          name: "OBJ AR",
          primaryId: 10141001,
          attachmentIds: [1, 2],
          lethalId: 40101001,
          tacticalId: 40202001,
          perkIds: [501],
        },
      ];

      const res = analyzeUtility(replay);
      expect(res.totalProjectiles).toBe(5);
      const byObj = new Map(res.events.map((e) => [e.objectId, e]));
      expect(byObj.get(101)?.impact).toBe("Direct");
      expect(byObj.get(102)?.impact).toBe("Intercepted");
      expect(byObj.get(100)?.impact).toBe("Direct");
      expect(byObj.get(103)?.impact).toBe("Pressure");
      expect(byObj.get(104)?.impact).toBe("Wasted");
      expect(res.teams[1].trophyIntercepts).toBe(1);
      expect(res.players.find((p) => p.playerId === "a1")?.lethalTacticalTotal).toBe(2);
      expect(res.players.find((p) => p.playerId === "a1")?.propScore).toBeGreaterThanOrEqual(115);
      expect(res.loadoutMeta.primaryWeapons.length).toBeGreaterThanOrEqual(1);
      expect(aggregateUtilityMeta([replay]).replaysAnalyzed).toBe(1);
    });

    it("detects operator skill activation sessions from 110xx ticks and operator/scorestreak kills", () => {
      const replay = makeBaseReplay("hardpoint");
      replay.players = [
        makePlayer("a1", 0, 0, { ign: "EPR Alpha" }),
        makePlayer("b1", 1, 0, { ign: "OPP Charlie" }),
      ];
      replay.ticks = [
        { tMs: 10_000, entities: [{ playerId: "a1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 11008002 }] },
        { tMs: 14_000, entities: [{ playerId: "a1", x: 5, y: 0, z: 2, yawDeg: 0, hp: 100, alive: true, weaponId: 11008002 }] },
        // Second activation 60s later
        { tMs: 80_000, entities: [{ playerId: "a1", x: 10, y: 0, z: 5, yawDeg: 0, hp: 100, alive: true, weaponId: 11008002 }] },
      ];
      replay.events = [
        { tMs: 12_000, type: "kill", actorId: "a1", targetId: "b1", weaponId: 11008002, x: 5, z: 2, team: 0 },
      ];
      const res = analyzeUtility(replay);
      const p = res.players.find((x) => x.playerId === "a1")!;
      expect(p.operatorActivations).toBe(2);
      expect(p.operatorKills).toBe(1);
      expect(p.operatorNames.length).toBeGreaterThan(0);
      expect(p.propScore).toBe(125);
      expect(res.teams[0].operatorActivations).toBe(2);
    });

    it("merges loadoutMeta variants sharing a canonical weapon name across presets and kills", () => {
      const rep = makeBaseReplay("hardpoint");
      rep.players = [
        makePlayer("a1", 0, 0, { ign: "A1" }),
        makePlayer("a2", 0, 1, { ign: "A2" }),
        makePlayer("b1", 1, 0, { ign: "B1" }),
      ];
      rep.loadoutPresets = [
        { playerId: "a1", slot: 0, name: "Main", primaryId: 10141001, perkIds: [] },
        { playerId: "a2", slot: 0, name: "Main2", primaryId: 10141002, perkIds: [] },
      ];
      rep.events = [
        { tMs: 10_000, type: "kill", actorId: "a1", targetId: "b1", weaponId: 10141001, x: 0, z: 0, team: 0 },
        { tMs: 20_000, type: "kill", actorId: "a2", targetId: "b1", weaponId: 10141002, x: 0, z: 0, team: 0 },
      ];

      const res = analyzeUtility(rep, { includeBots: false });
      const balEntries = res.loadoutMeta.primaryWeapons.filter((w) => w.name === "BAL-27");
      expect(balEntries).toHaveLength(1);
      expect(balEntries[0].picks).toBe(2);
      expect(balEntries[0].kills).toBe(2);
      expect(balEntries[0].sharePct).toBe(100);
    });

    it.skipIf(!HAS_REAL_SAMPLES)("analyzes real utility projectiles & loadout presets on 269549592 HP", () => {
      const hp = parseReplay(new Uint8Array(fs.readFileSync(HP_SAMPLE)));
      const res = analyzeUtility(hp);
      expect(res.totalProjectiles).toBeGreaterThan(200);
      expect(res.teams[0].direct + res.teams[0].pressure + res.teams[0].intercepted + res.teams[0].wasted).toBe(
        res.teams[0].throwsTotal,
      );
      expect(res.loadoutMeta.playerPresets.some((p) => p.presets.length > 0)).toBe(true);
    });
  });

  describe("rating.ts & debrief.ts", () => {
    it("computes normalized 1.00 Match Rating excluding spawnKills and builds Markdown debrief", () => {
      const hp = fs.existsSync(HP_SAMPLE)
        ? parseReplay(new Uint8Array(fs.readFileSync(HP_SAMPLE)))
        : makeBaseReplay("hardpoint");
      if (!fs.existsSync(HP_SAMPLE)) {
        hp.players = [makePlayer("a1", 0, 0), makePlayer("b1", 1, 0)];
        hp.events = [{ tMs: 1000, type: "kill", actorId: "a1", targetId: "b1", x: 1, z: 1, team: 0 }];
      }

      const rating = analyzeMatchRating(hp);
      expect(rating.players.length).toBeGreaterThan(0);
      const avg = rating.players.reduce((s, p) => s + p.rating, 0) / rating.players.length;
      expect(avg).toBeCloseTo(1.0, 1);
      expect(rating.players[0].rank).toBe(1);

      const debrief = analyzeMatchDebrief(hp);
      expect(debrief.whatWorked.length).toBeGreaterThan(0);
      expect(debrief.toFix.length).toBeGreaterThan(0);
      expect(debrief.nextSessionGoal.length).toBeGreaterThan(10);
      const md = formatDebriefMarkdown(debrief);
      expect(md).toContain("## Match Rating Leaderboard");
      expect(md).toContain("## What Worked");
    }, 25_000);

    it("separates victim spawnDeaths from killer spawnKillsCommitted in Match Rating", () => {
      const hp = makeBaseReplay("hardpoint");
      hp.durationMs = 120_000;
      hp.players = [
        makePlayer("a1", 0, 0, { ign: "A1" }),
        makePlayer("b1", 1, 0, { ign: "B1" }),
      ];
      hp.events = [
        { tMs: 10_000, type: "spawn", actorId: "a1", x: 0, z: 0 },
        { tMs: 13_000, type: "kill", actorId: "b1", targetId: "a1", weaponId: 10141001, x: 0, z: 0, team: 1 },
        { tMs: 30_000, type: "kill", actorId: "a1", targetId: "b1", weaponId: 10141001, x: 10, z: 0, team: 0 },
        { tMs: 45_000, type: "kill", actorId: "a1", targetId: "b1", weaponId: 10141001, x: 12, z: 0, team: 0 },
        { tMs: 60_000, type: "kill", actorId: "a1", targetId: "b1", weaponId: 10141001, x: 14, z: 0, team: 0 },
        { tMs: 75_000, type: "kill", actorId: "b1", targetId: "a1", weaponId: 10141001, x: 16, z: 0, team: 1 },
      ];

      const rating = analyzeMatchRating(hp);
      const a1 = rating.players.find((p) => p.playerId === "a1")!;
      const b1 = rating.players.find((p) => p.playerId === "b1")!;

      // a1 died once right after spawn (spawnDeaths=1) and earned 3 normal kills -> effectiveKills stays 3, adjDeaths=1
      expect(a1.effectiveKills).toBe(3);
      expect(a1.spawnKillsExcluded).toBe(0);
      expect(a1.adjustedKd).toBe(1.5);
      expect(a1.factors.kills).toBe(1.2);
      expect(a1.factors.surv).toBe(2);

      // b1 got 1 spawn-kill + 1 normal kill -> 1 spawnKill excluded from effectiveKills
      expect(b1.effectiveKills).toBe(1);
      expect(b1.spawnKillsExcluded).toBe(1);
      expect(b1.adjustedKd).toBe(0.33);
      expect(b1.factors.kills).toBe(0.8);
      expect(b1.factors.surv).toBe(0.67);
    });
  });

  describe("spawns.ts & scouting.ts", () => {
    it("clusters synthetic HP spawns by timing bucket and produces opponent scouting report", () => {
      const m1 = makeBaseReplay("hardpoint");
      m1.meta.replayHash = "m1";
      m1.meta.finalScore = [250, 180];
      m1.meta.povPlayerIds = ["a1"];
      m1.players = [
        makePlayer("a1", 0, 0, { ign: "EPR Cloud", isPov: true }),
        makePlayer("b1", 1, 0, { ign: "XYZ Ace", stats: { kills: 25, deaths: 18, assists: 4, score: 2400, damage: 2600, objectiveTicks: 10 } }),
        makePlayer("b2", 1, 1, { ign: "XYZ Bolt" }),
      ];
      m1.rounds = [{ index: 0, label: "P1", startMs: 0, endMs: 60_000, hillIndex: 1, hillCentroid: { x: 0, z: 0 } }];
      m1.ticks = [
        {
          tMs: 1_000,
          entities: [
            { playerId: "a1", x: -40, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 40, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true },
          ],
        },
        {
          tMs: 8_000,
          entities: [
            { playerId: "a1", x: -10, y: 0, z: 2, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 10, y: 0, z: 5, yawDeg: 180, hp: 100, alive: true },
          ],
        },
      ];
      m1.events = [
        { tMs: 4_000, type: "spawn", actorId: "a1", team: 0, x: -38, z: -2 },
        { tMs: 5_000, type: "spawn", actorId: "a1", team: 0, x: -37, z: -1 },
        { tMs: 25_000, type: "spawn", actorId: "b1", team: 1, x: 42, z: 4 },
        { tMs: 12_000, type: "kill", actorId: "b1", targetId: "a1", weaponId: 10141001, x: -5, z: 1, team: 1 },
      ];

      const allSpawns = analyzeHardpointSpawns([m1], { hillIndex: 1, timing: "all" });
      expect(allSpawns.totalSpawns).toBe(3);
      expect(allSpawns.clusters.length).toBe(2);

      const first15 = analyzeHardpointSpawns([m1], { hillIndex: 1, timing: "first_15s" });
      expect(first15.totalSpawns).toBe(2);

      const scout = analyzeScouting([m1]);
      expect(scout.opponents.length).toBe(1);
      expect(scout.opponents[0].displayName).toContain("XYZ");
      expect(scout.opponents[0].confidence).toBe("first_lead");
      expect(scout.opponents[0].opening25sRoutes.length).toBeGreaterThanOrEqual(1);
      expect(scout.opponents[0].threeLineGamePlan.length).toBe(3);
    });

    it.skipIf(!HAS_REAL_SAMPLES)("computes real Hardpoint spawn clusters and opponent scouting report", () => {
      const hp1 = parseReplay(new Uint8Array(fs.readFileSync(HP_SAMPLE)));
      const snd = parseReplay(new Uint8Array(fs.readFileSync(SND_SAMPLE)));

      const spawns = analyzeHardpointSpawns([hp1], { mapId: hp1.meta.mapId, timing: "first_15s" });
      expect(spawns.replayCount).toBe(1);
      expect(spawns.totalSpawns).toBeGreaterThan(10);
      expect(spawns.clusters.length).toBeGreaterThanOrEqual(2);
      const sumPct = spawns.clusters.reduce((s, c) => s + c.totalPct, 0);
      expect(sumPct).toBeCloseTo(100, 0);

      const scouting = analyzeScouting([hp1, snd]);
      expect(scouting.totalMatches).toBe(2);
      expect(scouting.opponents.length).toBeGreaterThanOrEqual(1);
      expect(scouting.opponents[0].threeLineGamePlan.length).toBe(3);
      expect(scouting.opponents[0].standoutPlayers.length).toBeGreaterThan(0);

      const mc = analyzeMapControl(hp1);
      expect(mc.hasAxis).toBe(true);
      expect(mc.teamSharePct[0] + mc.teamSharePct[1]).toBeCloseTo(100, 1);
      expect(mc.timeline.length).toBeGreaterThan(20);

      const gf = analyzeGunfights(hp1);
      expect(gf.teams[0].shotsHit + gf.teams[1].shotsHit).toBeGreaterThan(100);
      expect(gf.matrix5v5.length).toBeGreaterThan(0);

      const relay = analyzeSpawnRelay(hp1);
      expect(relay.spawnsFavorPct[0] + relay.spawnsFavorPct[1]).toBeCloseTo(100, 1);
    }, 25_000);
  });

  describe("v5 GSN parity analytics (mapControl, spawnRelay, 0x06 hits, native Control)", () => {
    it("computes Map Control thirds, Spawn Relay held vs open flips, and 0x06 damage/headshot stats", () => {
      const rep = makeBaseReplay("hardpoint");
      rep.meta.liveStartMs = 10_000;
      rep.meta.durationMs = 70_000;
      rep.players = [
        makePlayer("a1", 0, 0, { ign: "A1" }),
        makePlayer("a2", 0, 1, { ign: "A2" }),
        makePlayer("b1", 1, 0, { ign: "B1" }),
        makePlayer("b2", 1, 1, { ign: "B2" }),
      ];
      rep.rounds = [{ index: 1, label: "P1", startMs: 10_000, unlockMs: 18_000, endMs: 70_000, hillIndex: 0, hillCentroid: { x: 0, z: 0 } }];
      rep.ticks = [
        {
          tMs: 10_500,
          entities: [
            { playerId: "a1", x: -40, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "a2", x: -40, y: 0, z: 2, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 40, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true },
            { playerId: "b2", x: 40, y: 0, z: 2, yawDeg: 180, hp: 100, alive: true },
          ],
        },
        {
          tMs: 36_700,
          entities: [
            { playerId: "a1", x: -38, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, vx: 5.5, vz: 0 },
            { playerId: "a2", x: 2, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b1", x: 5, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true },
            { playerId: "b2", x: 10, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true },
          ],
        },
      ];
      rep.events = [
        { tMs: 32_000, type: "spawn", actorId: "a1", team: 0, x: -40, z: 0 },
        { tMs: 35_000, type: "spawn", actorId: "a2", team: 0, x: -38, z: 1 },
        { tMs: 36_000, type: "spawn", actorId: "b1", team: 1, x: 40, z: 0 },
        { tMs: 37_000, type: "spawn", actorId: "a1", team: 0, x: 42, z: 1 }, // flip A->B while a1 anchored near A!
        {
          tMs: 36_800,
          type: "damage",
          actorId: "a2",
          targetId: "b1",
          weaponId: 10141002,
          team: 0,
          data: { damage: 40.5, headshot: true, hitboxZone: 1 },
        },
        {
          tMs: 36_900,
          type: "damage",
          actorId: "a2",
          targetId: "b1",
          weaponId: 10141002,
          team: 0,
          data: { damage: 35.0, headshot: false, hitboxZone: 12 },
        },
        {
          tMs: 36_950,
          type: "kill",
          actorId: "b1",
          targetId: "a1",
          weaponId: 10141002,
          x: -38,
          z: 0,
          team: 1,
        },
      ];

      const mc = analyzeMapControl(rep);
      expect(mc.hasAxis).toBe(true);
      expect(mc.thirds.length).toBe(3);

      const relay = analyzeSpawnRelay(rep);
      expect(relay.hasSplit).toBe(true);
      expect(relay.flips.length).toBe(1);
      expect(relay.flips[0].attribution).toBe("held");

      const gf = analyzeGunfights(rep);
      const a2 = gf.players.find((p) => p.playerId === "a2")!;
      expect(a2.shotsHit).toBe(2);
      expect(a2.headshots).toBe(1);
      expect(a2.headshotPct).toBe(50);
      expect(a2.weaponDamage).toBeCloseTo(75.5, 1);
      expect(a2.weakEscapes).toBe(1);
      expect(gf.players.find((p) => p.playerId === "a1")!.whyYouDied.caughtSprinting).toBe(1);
      expect(gf.matrix5v5).toEqual([{ killerId: "b1", victimId: "a1", kills: 1 }]);
    });

    it("integrates native 0xb5 Control captures and 0x0127/0x0128 lives into analyzeControl", () => {
      const ctrl = makeBaseReplay("control");
      ctrl.players = [makePlayer("a1", 0, 0), makePlayer("b1", 1, 0)];
      ctrl.rounds = [{ index: 1, label: "R1", startMs: 10_000, endMs: 80_000, winnerTeam: 0, outcome: "Zones Captured", livesRemaining: [24, 19] }];
      ctrl.controlLives = [
        { tMs: 10_000, roundIndex: 1, lives: [30, 30] },
        { tMs: 75_000, roundIndex: 1, lives: [24, 19] },
      ];
      ctrl.controlCaptures = [
        { tMs: 30_000, roundIndex: 1, zone: "A", zoneIdx: 0, state: 4, progress: 3000, rate: 100 },
        { tMs: 79_000, roundIndex: 1, zone: "B", zoneIdx: 1, state: 4, progress: 3000, rate: 133 },
      ];
      const res = analyzeControl(ctrl);
      expect(res.rounds[0].livesRemaining).toEqual([24, 19]);
      expect(res.rounds[0].livesUsed).toEqual([6, 11]);
      expect(res.rounds[0].zoneA.captured).toBe(true);
      expect(res.rounds[0].zoneB.captured).toBe(true);
      expect(res.rounds[0].winCondition).toBe("Zones Captured");
    });
  });

  describe("debrief & playerStats (GSN parity)", () => {
    it("computes distance duel W/L, exclusive whyYouDied, 9-factor ratings, evaluateMetricForPlayerOrTeam, session debrief, and full player profile", () => {
      const rep = makeBaseReplay("hardpoint");
      rep.meta.mapName = "Takeoff";
      rep.meta.recordedAt = 1765800000000;
      rep.meta.finalScore = [250, 180];
      rep.players = [
        makePlayer("p0", 0, 0, {
          ign: "AE V0ID RV",
          isPov: true,
          stats: { kills: 2, deaths: 1, assists: 1, score: 1200, damage: 600, objectiveTicks: 20 },
        }),
        makePlayer("p1", 0, 1, { ign: "AE Shiru", stats: { kills: 1, deaths: 0, assists: 0, score: 500, damage: 200, objectiveTicks: 10 } }),
        makePlayer("b0", 1, 0, { ign: "Opp1", stats: { kills: 1, deaths: 2, assists: 0, score: 600, damage: 300, objectiveTicks: 5 } }),
      ];
      rep.ticks = [
        {
          tMs: 10_000,
          entities: [
            { playerId: "p0", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, sprintFlag: 0 },
            { playerId: "p1", x: 30, y: 0, z: 30, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b0", x: 6, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true },
          ],
        },
        {
          tMs: 25_000,
          entities: [
            { playerId: "p0", x: 10, y: 0, z: 0, yawDeg: 0, vx: 6.2, vz: 0, hp: 100, alive: true },
            { playerId: "p1", x: 50, y: 0, z: 50, yawDeg: 0, hp: 100, alive: true },
            { playerId: "b0", x: 26, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true },
          ],
        },
      ];
      rep.events = [
        { tMs: 10_000, type: "damage", actorId: "p0", targetId: "b0", weaponId: 10141002, team: 0, data: { damage: 42, headshot: true } },
        { tMs: 10_200, type: "kill", actorId: "p0", targetId: "b0", weaponId: 10141002, x: 6, z: 0, team: 0 },
        { tMs: 18_000, type: "kill", actorId: "p0", targetId: "b0", weaponId: 10141002, x: 20, z: 0, team: 0 },
        { tMs: 25_000, type: "kill", actorId: "b0", targetId: "p0", weaponId: 10424001, x: 10, z: 0, team: 1 },
      ];

      const gf = analyzeGunfights(rep);
      const p0Gf = gf.players.find((p) => p.playerId === "p0")!;
      expect(p0Gf.duelRecordByDistance["<10m"].wins).toBe(1);
      expect(p0Gf.duelRecordByDistance["10-25m"].losses).toBe(1);
      expect(p0Gf.whyYouDiedExclusive.caughtSprinting).toBe(1);
      expect(p0Gf.deathClips.length).toBeGreaterThanOrEqual(1);

      const rating = analyzeMatchRating(rep);
      const p0Rating = rating.players.find((p) => p.playerId === "p0")!;
      expect(p0Rating.factors.kills).toBeGreaterThan(0);
      expect(p0Rating.factors.rot).toBeGreaterThanOrEqual(0);

      expect(evaluateMetricForPlayerOrTeam(rep, "caught_sprinting_pct", { playerId: "p0" })).toBe(100);
      expect(evaluateMetricForPlayerOrTeam(rep, "duel_close_pct", { playerId: "p0" })).toBe(100);

      const entries = [
        { replayId: "r1", recordedAt: 1765800000000, opponent: "Bravo", roomType: "custom" as const, replay: rep },
      ];

      const debrief = analyzeSessionDebrief(entries, { focusPlayerId: "p0" });
      expect(debrief.mapsCount).toBe(1);
      expect(debrief.wins).toBe(1);
      expect(debrief.focusIgn).toBe("AE V0ID RV");
      expect(debrief.whyYouDied.totalDeaths).toBe(1);
      expect(debrief.mapByMap[0].replayId).toBe("r1");

      const profile = analyzePlayerProfile(entries, {
        playerId: "p0",
        mapId: rep.meta.mapId,
        progressionMetric: "duel_close_pct",
      });
      expect(profile.focusPlayerId).toBe("p0");
      expect(profile.totals.maps).toBe(1);
      expect(profile.totals.wins).toBe(1);
      expect(profile.totals.shotsHit).toBe(1);
      expect(profile.totals.headshotPct).toBe(100);
      expect(profile.spotMap).not.toBeNull();
      expect(profile.spotMap?.kills.length).toBe(2);
      expect(profile.spotMap?.deaths.length).toBe(1);
    });

    it("computes gunfightLogs, avgBulletsToKill, avgTtkMs, mechanics rollups, precomputed equivalence, and scouting hardware", () => {
      const rep = makeBaseReplay("hardpoint");
      rep.meta.mapId = 269549592;
      rep.meta.mapName = "Takeoff";
      rep.meta.povPlayerIds = ["p0"];
      rep.meta.finalScore = [250, 180];
      rep.players = [
        {
          ...makePlayer("p0", 0, 0, { ign: "AE V0ID RV", isPov: true, kills: 1, deaths: 0, damage: 100 }),
          movement: { slides: 24, jumps: 16, crouches: 4, prones: 2, mantles: 3, distanceM: 420, maxSpeedMs: 10.8 },
          profile: {
            accountBind: "garena",
            deviceModel: "iPhone 15 Pro",
            osVersion: "iOS 18",
            mpRankPoints: 10200,
            clan: "AE",
            minPingMs: 19,
          },
        },
        {
          ...makePlayer("e0", 1, 0, { ign: "BRV Slayer", kills: 0, deaths: 1, damage: 25 }),
          movement: { slides: 12, jumps: 8, crouches: 2, prones: 1, mantles: 0, distanceM: 310, maxSpeedMs: 9.8 },
          profile: {
            accountBind: "facebook",
            deviceModel: "ROG Phone 8",
            osVersion: "Android 14",
            gpu: "Adreno 750",
            mpRankPoints: 9500,
            clan: "BRV",
            minPingMs: 22,
          },
        },
      ];
      rep.rounds = [
        { index: 1, label: "P1", startMs: 0, unlockMs: 0, endMs: 20_000, hillIndex: 0, hillCentroid: { x: 0, z: 0 } },
      ];
      rep.ticks = [
        {
          tMs: 4_800,
          entities: [
            { playerId: "p0", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 10141002, stance: "slide" },
            { playerId: "e0", x: 10, y: 0, z: 0, yawDeg: 180, hp: 100, alive: true, weaponId: 10437001, stance: "stand" },
          ],
        },
        {
          tMs: 5_000,
          entities: [
            { playerId: "p0", x: 2, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, weaponId: 10141002, stance: "slide" },
            { playerId: "e0", x: 10, y: 0, z: 0, yawDeg: 180, hp: 25, alive: true, weaponId: 10437001, stance: "crouch" },
          ],
        },
      ];
      rep.events = [
        { tMs: 4_800, type: "damage", actorId: "p0", targetId: "e0", weaponId: 10141002, x: 10, z: 0, data: { damage: 36, headshot: true } },
        { tMs: 4_920, type: "damage", actorId: "p0", targetId: "e0", weaponId: 10141002, x: 10, z: 0, data: { damage: 32, headshot: false } },
        { tMs: 5_050, type: "damage", actorId: "p0", targetId: "e0", weaponId: 10141002, x: 10, z: 0, data: { damage: 32, headshot: false } },
        { tMs: 5_050, type: "kill", actorId: "p0", targetId: "e0", weaponId: 10141002, x: 10, z: 0 },
      ];

      const gf = analyzeGunfights(rep, { includeBots: false });
      expect(gf.gunfightLogs.length).toBe(1);
      expect(gf.gunfightLogs[0].bulletsHit).toBe(3);
      expect(gf.gunfightLogs[0].headshots).toBe(1);
      expect(gf.gunfightLogs[0].ttkMs).toBe(250);
      expect(gf.gunfightLogs[0].killerStance).toBe("slide");

      const p0Gf = gf.players.find((p) => p.playerId === "p0")!;
      expect(p0Gf.avgBulletsToKill).toBe(3);
      expect(p0Gf.avgTtkMs).toBe(250);
      expect(p0Gf.slides).toBe(24);

      const entry = { replayId: "r-v6", recordedAt: 1765800000000, opponent: "BRV", roomType: "custom" as const, replay: rep };
      const precomputed = {
        gunfights: gf,
        rating: analyzeMatchRating(rep, { includeBots: false }),
        utility: analyzeUtility(rep, { includeBots: false }),
        hardpoint: analyzeHardpoint(rep, { includeBots: false }),
        snd: null,
        control: null,
      };

      const debrief = analyzeSessionDebrief([{ ...entry, precomputed }], { focusPlayerId: "p0" });
      expect(debrief.mechanics?.slidesPerMap).toBe(24);
      expect(debrief.mechanics?.jumpsPerMap).toBe(16);
      expect(debrief.mechanics?.avgBulletsToKill).toBe(3);
      expect(debrief.mechanics?.avgTtkMs).toBe(250);
      expect(debrief.playerCards[0]?.slides).toBe(24);

      const profRaw = analyzePlayerProfile([entry], { playerId: "p0" });
      const profCached = analyzePlayerProfile([{ ...entry, precomputed }], { playerId: "p0" });
      expect(profCached.mechanics?.avgTtkMs).toBe(250);
      expect(profCached.mechanics?.slidesPerMap).toBe(24);
      expect(profCached.totals.rating).toBe(profRaw.totals.rating);

      // Verify rawDiff vs relativeGap on youVsLobbies (!hiBetter Caught sprinting lower than lobby -> negative rawDiff, positive relativeGap)
      const repSpr = makeBaseReplay("hardpoint");
      repSpr.durationMs = 120_000;
      repSpr.players = [
        makePlayer("p0", 0, 0, { ign: "AE V0ID RV", isPov: true, stats: { kills: 2, deaths: 2, assists: 0, score: 200, damage: 200, objectiveTicks: 0 } }),
        makePlayer("e0", 1, 0, { ign: "BRV Slayer", stats: { kills: 2, deaths: 2, assists: 0, score: 200, damage: 200, objectiveTicks: 0 } }),
      ];
      repSpr.ticks = [
        {
          tMs: 9_900,
          entities: [
            { playerId: "p0", x: 0, y: 0, z: 0, vx: 0, vz: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "e0", x: 5, y: 0, z: 0, vx: 5.5, vz: 0, yawDeg: 180, hp: 100, alive: true },
          ],
        },
        {
          tMs: 19_900,
          entities: [
            { playerId: "p0", x: 0, y: 0, z: 0, vx: 0, vz: 0, yawDeg: 0, hp: 100, alive: true },
            { playerId: "e0", x: 5, y: 0, z: 0, vx: 5.5, vz: 0, yawDeg: 180, hp: 100, alive: true },
          ],
        },
      ];
      repSpr.events = [
        { tMs: 10_000, type: "kill", actorId: "e0", targetId: "p0", weaponId: 10141001, x: 0, z: 0 },
        { tMs: 15_000, type: "kill", actorId: "p0", targetId: "e0", weaponId: 10141001, x: 5, z: 0 },
        { tMs: 20_000, type: "kill", actorId: "p0", targetId: "e0", weaponId: 10141001, x: 5, z: 0 },
      ];
      const sprProf = analyzePlayerProfile([{ replayId: "r-spr", recordedAt: 1765800000000, opponent: "BRV", replay: repSpr }], { playerId: "p0" });
      const sprintRow = sprProf.youVsLobbies.rows.find((r) => r.key === "sprint")!;
      expect(sprintRow.mine).toBe(0);
      expect(sprintRow.lobby).toBe(50);
      expect(sprintRow.rawDiff).toBe(-50);
      expect(sprintRow.relativeGap).toBe(1);

      const scout = analyzeScouting([rep]);
      expect(scout.opponents.length).toBeGreaterThanOrEqual(1);
      expect(scout.opponents[0]?.standoutPlayers[0]?.deviceModel).toBe("ROG Phone 8");
      expect(scout.opponents[0]?.standoutPlayers[0]?.accountBind).toBe("facebook");
      expect(scout.opponents[0]?.standoutPlayers[0]?.minPingMs).toBe(22);

      // Verify teamRanks populates dmgPerMap/headshotPct/tradesPerMap and excludes opponents from peerIds
      const peerEntries = [0, 1, 2].map((idx) => {
        const mr = makeBaseReplay("hardpoint");
        mr.meta.replayHash = `peer-${idx}`;
        mr.players = [
          makePlayer("p0", 0, 0, { ign: "Us0", stats: { kills: 20, deaths: 10, assists: 2, score: 2000, damage: 300, objectiveTicks: 0 } }),
          makePlayer("p1", 0, 1, { ign: "Us1", stats: { kills: 15, deaths: 12, assists: 2, score: 1500, damage: 240, objectiveTicks: 0 } }),
          makePlayer("p2", 0, 2, { ign: "Us2", stats: { kills: 12, deaths: 14, assists: 1, score: 1200, damage: 180, objectiveTicks: 0 } }),
          makePlayer("oppOnly", 1, 0, { ign: "OppStar", stats: { kills: 30, deaths: 5, assists: 0, score: 3000, damage: 3500, objectiveTicks: 0 } }),
        ];
        mr.events = [
          { tMs: 4000, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: true } },
          { tMs: 4100, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 4200, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 4300, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 4400, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 4500, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 4600, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 4700, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 4800, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 4900, type: "damage", actorId: "p0", targetId: "oppOnly", weaponId: 10141001, data: { damage: 30, headshot: false } },
          { tMs: 5000, type: "damage", actorId: "p1", targetId: "oppOnly", weaponId: 10141001, data: { damage: 60, headshot: false } },
          { tMs: 5050, type: "damage", actorId: "p1", targetId: "oppOnly", weaponId: 10141001, data: { damage: 60, headshot: false } },
          { tMs: 5100, type: "damage", actorId: "p1", targetId: "oppOnly", weaponId: 10141001, data: { damage: 60, headshot: false } },
          { tMs: 5150, type: "damage", actorId: "p1", targetId: "oppOnly", weaponId: 10141001, data: { damage: 60, headshot: false } },
          { tMs: 5200, type: "damage", actorId: "p2", targetId: "oppOnly", weaponId: 10141001, data: { damage: 45, headshot: false } },
          { tMs: 5250, type: "damage", actorId: "p2", targetId: "oppOnly", weaponId: 10141001, data: { damage: 45, headshot: false } },
          { tMs: 5300, type: "damage", actorId: "p2", targetId: "oppOnly", weaponId: 10141001, data: { damage: 45, headshot: false } },
          { tMs: 5350, type: "damage", actorId: "p2", targetId: "oppOnly", weaponId: 10141001, data: { damage: 45, headshot: false } },
        ];
        return { replayId: `peer-${idx}`, recordedAt: 1765800000000 + idx * 86_400_000, opponent: "OPP", replay: mr };
      });
      const peerProf = analyzePlayerProfile(peerEntries, { playerId: "p0" });
      expect(peerProf.teamRanks["kd"]?.totalPeers).toBe(3); // opponent oppOnly excluded!
      expect(peerProf.teamRanks["dmgPerMap"]?.value).toBe(300);
      expect(peerProf.teamRanks["tradesPerMap"]).toBeDefined();
      expect(peerProf.teamRanks["headshotPct"]?.value).toBe(10);
    });
  });

  describe("coaching.ts", () => {
    it("detects corner pre-aim errors, over-sliding, missed trades, and generates training drills", () => {
      const rep = makeBaseReplay("hardpoint");
      rep.players = [
        {
          ...makePlayer("a1", 0, 0, {
            ign: "SloppyEntry",
            weaponLoadouts: [10424006],
            stats: { kills: 0, deaths: 3, assists: 0, score: 0, damage: 0, objectiveTicks: 0 },
          }),
          movement: { slides: 30, jumps: 5, crouches: 2, prones: 0, mantles: 0, distanceM: 400, maxSpeedMs: 7.5 },
        },
        makePlayer("a2", 0, 1, { ign: "BaitMate", weaponLoadouts: [10141001] }),
        makePlayer("b1", 1, 0, {
          ign: "CornerCamper",
          weaponLoadouts: [10141001],
          stats: { kills: 3, deaths: 0, assists: 0, score: 300, damage: 300, objectiveTicks: 0 },
        }),
      ];
      rep.ammoShotsFired = { a1: 50, b1: 15 };
      rep.pingTracks = { a1: [[5000, 35], [10000, 160], [15000, 38], [20000, 36]] };
      // b1 is East (+X, bearing 90 deg from a1 at (0,0)). a1 is facing North (yaw=0 -> 90 deg off) or West (yaw=270 -> 180 deg off).
      rep.ticks = [
        {
          tMs: 9_850,
          entities: [
            { playerId: "a1", x: 0, y: 0, z: 0, yawDeg: 270, hp: 100, alive: true, stance: "slide", ammoInMag: 2 },
            { playerId: "a2", x: 0, y: 0, z: -8, yawDeg: 180, hp: 100, alive: true, stance: "stand" },
            { playerId: "b1", x: 6, y: 0, z: 0, yawDeg: 270, hp: 100, alive: true, stance: "stand" },
          ],
        },
        {
          tMs: 14_850,
          entities: [
            { playerId: "a1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "slide", ammoInMag: 25 },
            { playerId: "a2", x: 0, y: 0, z: -8, yawDeg: 180, hp: 100, alive: true, stance: "stand" },
            { playerId: "b1", x: 6, y: 0, z: 0, yawDeg: 270, hp: 100, alive: true, stance: "stand" },
          ],
        },
        {
          tMs: 19_850,
          entities: [
            { playerId: "a1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "slide", ammoInMag: 25 },
            { playerId: "a2", x: 0, y: 0, z: -8, yawDeg: 180, hp: 100, alive: true, stance: "stand" },
            { playerId: "b1", x: 6, y: 0, z: 0, yawDeg: 270, hp: 100, alive: true, stance: "stand" },
          ],
        },
      ];
      rep.events = [
        // Death 1 (10s): a1 faces 270 vs bearing 90 (180 deg blind-side), over-slide, lowMag, ping spike (160ms), a2 within 8m facing away (180 vs 37 deg) & misses trade
        { tMs: 9_900, type: "damage", actorId: "b1", targetId: "a1", weaponId: 10141001, data: { damage: 100, ax: 6, az: 0, tx: 0, tz: 0, shotSeq: 1 } },
        { tMs: 10_000, type: "kill", actorId: "b1", targetId: "a1", weaponId: 10141001, x: 0, z: 0 },
        // Death 2 (15s): a1 shoots first then whiffs & loses, faces 0 vs 90 (90 deg off-angle corner)
        { tMs: 14_750, type: "damage", actorId: "a1", targetId: "b1", weaponId: 10424006, data: { damage: 25, ax: 0, az: 0, tx: 6, tz: 0, shotSeq: 1 } },
        { tMs: 14_900, type: "damage", actorId: "b1", targetId: "a1", weaponId: 10141001, data: { damage: 100, ax: 6, az: 0, tx: 0, tz: 0, shotSeq: 2 } },
        { tMs: 15_000, type: "kill", actorId: "b1", targetId: "a1", weaponId: 10141001, x: 0, z: 0 },
        // Death 3 (20s): off-angle corner + over-slide + close duel loss
        { tMs: 19_900, type: "damage", actorId: "b1", targetId: "a1", weaponId: 10141001, data: { damage: 100, ax: 6, az: 0, tx: 0, tz: 0, shotSeq: 3 } },
        { tMs: 20_000, type: "kill", actorId: "b1", targetId: "a1", weaponId: 10141001, x: 0, z: 0 },
      ];

      const coaching = analyzeCoaching(rep, { includeBots: false });
      const a1 = coaching.players.find((p) => p.playerId === "a1")!;
      const a2 = coaching.players.find((p) => p.playerId === "a2")!;
      const b1 = coaching.players.find((p) => p.playerId === "b1")!;

      expect(a1.blindSideDeaths).toBe(1);
      expect(a1.offAngleCornerDeaths).toBe(2);
      expect(a1.avgDeathPreAimErrorDeg).toBe(90);
      expect(a1.overSlideDeaths).toBe(2);
      expect(a1.lowMagDeaths).toBe(1);
      expect(a1.pingSpikeDeaths).toBe(1);
      expect(a1.closeDuelWinPct).toBe(0);
      expect(a1.accuracyPct).toBe(2);
      expect(a1.leaks.some((l) => l.id === "pre_aim_corner")).toBe(true);
      expect(a1.leaks.some((l) => l.id === "close_duels")).toBe(true);
      expect(a1.leaks.some((l) => l.id === "unready_overslide")).toBe(true);
      expect(a1.drills.some((d) => d.id === "corner-preaim")).toBe(true);
      expect(a1.drills.some((d) => d.id === "close-tracking")).toBe(true);

      expect(a2.missedTrades).toBe(3);
      expect(a2.missedTradesFacingAway).toBe(3);
      expect(b1.preAimCleanKills).toBe(3);
    });

    it.skipIf(!HAS_REAL_SAMPLES)("produces coaching profiles on real S&D replay 268500997", () => {
      const sndReplay = parseReplay(new Uint8Array(fs.readFileSync(SND_SAMPLE)));
      const coaching = analyzeCoaching(sndReplay);
      expect(coaching.players.length).toBe(10);
      expect(coaching.players.some((p) => p.avgDeathPreAimErrorDeg !== null)).toBe(true);
      expect(coaching.players.some((p) => p.medianPingMs !== null)).toBe(true);
    });

    it("reads core-v1 0x06 data.attackerPos & top-level x/z coordinates for pre-aim bearings", () => {
      const rep = makeBaseReplay("hardpoint");
      rep.players = [
        makePlayer("a1", 0, 0, { ign: "Target" }),
        makePlayer("b1", 1, 0, { ign: "Attacker" }),
      ];
      // a1 faces North (yaw=0). At k.tMs (10s), k.x/k.z are moved away, while 0x06 first-hit has attackerPos North (z=10) -> 0 deg error!
      rep.ticks = [
        {
          tMs: 9_650,
          entities: [
            { playerId: "a1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
            { playerId: "b1", x: 0, y: 0, z: 10, yawDeg: 180, hp: 100, alive: true, stance: "stand" },
          ],
        },
        {
          tMs: 10_000,
          entities: [
            { playerId: "a1", x: 30, y: 0, z: 0, yawDeg: 0, hp: 0, alive: false, stance: "stand" },
            { playerId: "b1", x: 0, y: 0, z: -10, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
          ],
        },
      ];
      rep.events = [
        {
          tMs: 9_800,
          type: "damage",
          actorId: "b1",
          targetId: "a1",
          weaponId: 10141001,
          x: 0,
          z: 0,
          data: { damage: 40, attackerPos: { x: 0, y: 0, z: 10 }, shotSeq: 1 },
        },
        {
          tMs: 10_000,
          type: "kill",
          actorId: "b1",
          targetId: "a1",
          weaponId: 10141001,
          x: 30,
          z: 0,
        },
      ];

      const res = analyzeCoaching(rep, { includeBots: false });
      const a1 = res.players.find((p) => p.playerId === "a1")!;
      const b1 = res.players.find((p) => p.playerId === "b1")!;
      expect(a1.avgDeathPreAimErrorDeg).toBe(0);
      expect(b1.avgKillPreAimErrorDeg).toBe(0);
      expect(b1.preAimCleanKills).toBe(1);
    });
  });

  describe("whole-team & roster debrief", () => {
    it("resolves roster/clan team identity, flips side, and computes teamBrief + per-player Pros/Cons", () => {
      const rep = makeBaseReplay("hardpoint");
      rep.meta.mapId = 269549592;
      rep.meta.mapName = "Takeoff";
      rep.meta.povPlayerIds = ["b1"]; // Friend/Enemy POV on Team 1!
      rep.meta.finalScore = [250, 190];
      rep.hills = [
        { index: 0, label: "P1", x: 0, z: 0, radiusM: 5.5 },
        { index: 1, label: "P2", x: 30, z: 0, radiusM: 5.5 },
      ];
      rep.players = [
        makePlayer("a1", 0, 0, {
          ign: "AE StarSlayer",
          kills: 10,
          deaths: 2,
          damage: 1000,
          profile: { clan: "AE" },
        }),
        makePlayer("a2", 0, 1, {
          ign: "AE LeakyMate",
          kills: 1,
          deaths: 6,
          damage: 250,
          profile: { clan: "AE" },
        }),
        makePlayer("b1", 1, 0, {
          ign: "BRV Anchor",
          isPov: true,
          kills: 6,
          deaths: 6,
          damage: 600,
          profile: { clan: "BRV" },
        }),
        makePlayer("b2", 1, 1, {
          ign: "BRV Flex",
          kills: 2,
          deaths: 5,
          damage: 300,
          profile: { clan: "BRV" },
        }),
      ];
      rep.rounds = [
        { index: 1, label: "P1", startMs: 0, unlockMs: 0, endMs: 20_000, hillIndex: 0, hillCentroid: { x: 0, z: 0 } },
        { index: 2, label: "P2", startMs: 20_000, unlockMs: 25_000, endMs: 60_000, hillIndex: 1, hillCentroid: { x: 30, z: 0 } },
      ];
      rep.ticks = [
        {
          tMs: 22_000, // Team 0 reaches P2 early (-3s before unlock 25s) while Team 1 is far
          entities: [
            { playerId: "a1", x: 29, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
            { playerId: "a2", x: 29, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
            { playerId: "b1", x: -10, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
            { playerId: "b2", x: -10, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
          ],
        },
        {
          tMs: 32_000, // Team 1 arrives +7s late
          entities: [
            { playerId: "a1", x: 30, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
            { playerId: "a2", x: -30, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "sprint" },
            { playerId: "b1", x: 30, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
            { playerId: "b2", x: 31, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true, stance: "stand" },
          ],
        },
      ];
      rep.events = [
        // a1 gets 4 kills on P2
        { tMs: 26_000, type: "kill", actorId: "a1", targetId: "b1", weaponId: 10141001, x: 30, z: 0, team: 0 },
        { tMs: 28_000, type: "kill", actorId: "a1", targetId: "b2", weaponId: 10141001, x: 30, z: 0, team: 0 },
        { tMs: 33_000, type: "kill", actorId: "a1", targetId: "b1", weaponId: 10141001, x: 30, z: 0, team: 0 },
        { tMs: 35_000, type: "kill", actorId: "a1", targetId: "b2", weaponId: 10141001, x: 30, z: 0, team: 0 },
        // a2 dies isolated & sprinting repeatedly (>15m from a1)
        { tMs: 31_000, type: "kill", actorId: "b1", targetId: "a2", weaponId: 10141001, x: -30, z: 0, team: 1 },
        { tMs: 32_100, type: "kill", actorId: "b1", targetId: "a2", weaponId: 10141001, x: -30, z: 0, team: 1 },
        { tMs: 34_000, type: "kill", actorId: "b1", targetId: "a2", weaponId: 10141001, x: -30, z: 0, team: 1 },
        { tMs: 36_000, type: "kill", actorId: "b1", targetId: "a2", weaponId: 10141001, x: -30, z: 0, team: 1 },
      ];

      // Without roster/clan override, POV resolves Team 1 ("BRV"); with roster IDs ["a1","a2"], resolves Team 0 ("AE")!
      expect(resolveFocusTeamForReplay(rep)).toBe(1);
      expect(resolveFocusTeamForReplay(rep, { focusPlayerIds: ["a1", "a2"] })).toBe(0);
      expect(resolveFocusTeamForReplay(rep, { focusPlayerIds: ["a1", "a2"], focusSide: "opponent" })).toBe(1);
      expect(inferTeamLabelFromPlayers(rep.players, 0)).toBe("AE");
      expect(inferTeamLabelFromPlayers(rep.players, 1)).toBe("BRV");

      const matchDebrief = analyzeMatchDebrief(rep, { focusPlayerIds: ["a1", "a2"] });
      expect(matchDebrief.focusTeam).toBe(0);
      expect(matchDebrief.focusTeamLabel).toBe("AE");
      expect(matchDebrief.opponentTeamLabel).toBe("BRV");
      expect(matchDebrief.teamBrief.rotFasterPct).toBe(100);
      expect(matchDebrief.teamBrief.standoutPlayer?.playerId).toBe("a1");
      expect(matchDebrief.teamBrief.needsImprovementPlayer?.playerId).toBe("a2");
      expect(matchDebrief.playerCards.length).toBe(2);
      const a2Card = matchDebrief.playerCards.find((c) => c.playerId === "a2")!;
      expect(a2Card.needsFocus).toBe(true);
      expect(a2Card.pros.length).toBeGreaterThan(0);
      expect(a2Card.cons.length).toBeGreaterThan(0);
      expect(a2Card.whatWorked.length).toBeGreaterThan(0);
      expect(a2Card.focusNext.length).toBeGreaterThan(0);

      const sessionDebrief = analyzeSessionDebrief(
        [{ replayId: "r-team", recordedAt: 1765800000000, opponent: "BRV", roomType: "custom", replay: rep }],
        { focusPlayerIds: ["a1", "a2"] },
      );
      expect(sessionDebrief.focusTeamLabel).toBe("AE");
      expect(sessionDebrief.teamBrief.rotFasterPct).toBe(100);
      expect(sessionDebrief.teamBrief.utilityThrowsPerMap).toBe(0);
      expect(sessionDebrief.teamBrief.utilityVerdict).toContain("nades/smokes");
      expect(sessionDebrief.teamBrief.standoutPlayer?.playerId).toBe("a1");
      expect(sessionDebrief.teamBrief.needsImprovementPlayer?.playerId).toBe("a2");
      expect(sessionDebrief.playerCards).toHaveLength(2);
      expect(sessionDebrief.playerCards.every((c) => c.pros.length > 0 && c.cons.length > 0)).toBe(true);
    });
  });
});
