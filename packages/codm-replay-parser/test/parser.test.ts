import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decodeCrepV1, encodeCrepV1 } from "../src/crep.js";
import {
  GARENA_V1_PLUGIN_ID,
  GLOBAL_V1_PLUGIN_ID,
  ReplayDecodeError,
  decodeC3Packet,
  getDecoders,
  lookupMap,
  lookupMode,
  lookupWeapon,
  mergePovReplays,
  normalizeIgn,
  parseReplay,
  resolvePlayerAlias,
  unpackSubpackets,
  type MatchReplayV1,
} from "../src/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SAMPLES_DIR = path.resolve(__dirname, "../../../samples/raw_replays");
const HAS_SAMPLES = fs.existsSync(SAMPLES_DIR);

interface SampleExpectation {
  file: string;
  mapId: number;
  mode: "snd" | "hardpoint" | "training";
  score: [number, number];
  kills: number;
  humans: number;
  spectators: number;
  bots: number;
  povIgnNormalized: string;
  footerWord?: number;
}

const EXPECTED_SAMPLES: SampleExpectation[] = [
  {
    file: "268500997__10557760381970539514__2026-12-15_13--56__59.bin",
    mapId: 268500997,
    mode: "snd",
    score: [9, 6],
    kills: 114,
    humans: 10,
    spectators: 2,
    bots: 0,
    povIgnNormalized: "AE V0ID RV",
  },
  {
    file: "269549592__10557637236754431893__2026-12-15_14--18__59.bin",
    mapId: 269549592,
    mode: "hardpoint",
    score: [250, 153],
    kills: 386,
    humans: 10,
    spectators: 0,
    bots: 0,
    povIgnNormalized: "AE V0ID RV",
  },
  {
    file: "269549592__10557760381787023912__2026-12-15_13--09__59.bin",
    mapId: 269549592,
    mode: "hardpoint",
    score: [154, 250],
    kills: 353,
    humans: 10,
    spectators: 1,
    bots: 0,
    povIgnNormalized: "AE V0ID RV",
  },
  {
    file: "269549600__10557637236809944956__2026-12-15_14--32__59.bin",
    mapId: 269549600,
    mode: "hardpoint",
    score: [155, 250],
    kills: 343,
    humans: 10,
    spectators: 0,
    bots: 0,
    povIgnNormalized: "AE V0ID RV",
  },
  {
    file: "269549600__10557760381839915730__2026-12-15_13--23__59.bin",
    mapId: 269549600,
    mode: "hardpoint",
    score: [250, 173],
    kills: 374,
    humans: 10,
    spectators: 1,
    bots: 0,
    povIgnNormalized: "AE V0ID RV",
    footerWord: 4294932685,
  },
  {
    file: "269549652__10557637236859886835__2026-12-15_14--45__59.bin",
    mapId: 269549652,
    mode: "hardpoint",
    score: [250, 246],
    kills: 425,
    humans: 10,
    spectators: 0,
    bots: 0,
    povIgnNormalized: "AE V0ID RV",
  },
  {
    file: "269549687__10557760381896084742__2026-12-15_13--37__59.bin",
    mapId: 269549687,
    mode: "hardpoint",
    score: [244, 250],
    kills: 468,
    humans: 10,
    spectators: 2,
    bots: 0,
    povIgnNormalized: "AE V0ID RV",
  },
  {
    file: "271712512__10557769177756945862__2026-12-15_12--38__59.bin",
    mapId: 271712512,
    mode: "training",
    score: [944, 0],
    kills: 944,
    humans: 1,
    spectators: 0,
    bots: 5,
    povIgnNormalized: "AE V0ID RV",
  },
];

function encodeVarint(value: number | bigint): number[] {
  let v = BigInt(value);
  const out: number[] = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

function protoVarint(fieldNum: number, value: number | bigint): number[] {
  return [...encodeVarint((fieldNum << 3) | 0), ...encodeVarint(value)];
}

function protoBytes(fieldNum: number, data: number[] | Uint8Array): number[] {
  return [...encodeVarint((fieldNum << 3) | 2), ...encodeVarint(data.length), ...data];
}

function buildSyntheticReplay(opts: {
  formatVersion?: number;
  voiceUri?: string;
  mapId?: number;
  sessionId?: bigint;
  modeEnum?: number;
  playlistTag?: number;
  chunks?: Array<{ idx: number; tsSec: number; payload: Uint8Array }>;
  footerWord?: number;
  finalTsSec?: number;
}): Uint8Array {
  const f1 = protoVarint(1, opts.formatVersion ?? 5002);
  const voiceBytes = new TextEncoder().encode(opts.voiceUri ?? "udp://sg.voice.gcloudcs.com:8700");
  const f2 = [
    ...protoVarint(7, opts.mapId ?? 269549592),
    ...protoVarint(12, 10001n),
    ...protoVarint(19, opts.sessionId ?? 9988776655n),
    ...protoBytes(23, voiceBytes),
    ...protoVarint(28, opts.modeEnum ?? 3),
    ...protoVarint(30, 1765800000000n),
    ...protoVarint(42, opts.playlistTag ?? 201101),
  ];
  const header = new Uint8Array([...protoBytes(1, f1), ...protoBytes(2, f2)]);
  const chunks = opts.chunks ?? [];
  let chunkBytesLen = 0;
  for (const c of chunks) {
    chunkBytesLen += 12 + c.payload.byteLength;
  }
  const totalLen = 4 + header.byteLength + chunkBytesLen + 8;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, header.byteLength, true);
  out.set(header, 4);
  let off = 4 + header.byteLength;
  for (const c of chunks) {
    view.setInt32(off, c.idx, true);
    view.setFloat32(off + 4, c.tsSec, true);
    view.setUint32(off + 8, c.payload.byteLength, true);
    out.set(c.payload, off + 12);
    off += 12 + c.payload.byteLength;
  }
  view.setUint32(off, opts.footerWord ?? 0, true);
  view.setFloat32(off + 4, opts.finalTsSec ?? 0, true);
  return out;
}

describe("@codm/replay-parser", () => {
  describe("real 8 Garena .bin corpus", () => {
    it.skipIf(!HAS_SAMPLES)("contains all 8 expected .bin files locally", () => {
      const files = fs.readdirSync(SAMPLES_DIR).filter((f) => f.endsWith(".bin"));
      expect(files.length).toBe(8);
    });

    for (const expected of EXPECTED_SAMPLES) {
      it.skipIf(!HAS_SAMPLES)(`decodes ${expected.file} accurately`, () => {
        const buf = new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, expected.file)));
        const replay = parseReplay(buf);

        expect(replay.schemaVersion).toBe(1);
        expect(replay.parserPlugin).toBe(GARENA_V1_PLUGIN_ID);
        expect(replay.meta.region).toBe("garena");
        expect(replay.meta.formatVersion).toBe(5002);
        expect(replay.meta.replayHash).toMatch(/^[0-9a-f]{64}$/);
        expect(replay.meta.mapId).toBe(expected.mapId);
        expect(replay.meta.mode).toBe(expected.mode);
        expect(replay.meta.finalScore).toEqual(expected.score);
        expect(replay.meta.durationMs).toBeGreaterThan(100_000);
        if (expected.footerWord !== undefined) {
          expect(replay.meta.footerWord).toBe(expected.footerWord);
        }

        const killEvents = replay.events.filter((e) => e.type === "kill");
        expect(killEvents.length).toBe(expected.kills);

        const humans = replay.players.filter((p) => !p.isSpectator && !p.isBot);
        const spectators = replay.players.filter((p) => p.isSpectator);
        const bots = replay.players.filter((p) => p.isBot);
        expect(humans.length).toBe(expected.humans);
        expect(spectators.length).toBe(expected.spectators);
        expect(bots.length).toBe(expected.bots);

        const povPlayers = replay.players.filter((p) => p.isPov);
        expect(povPlayers.length).toBe(1);
        expect(normalizeIgn(povPlayers[0].ign)).toBe(expected.povIgnNormalized);
        expect(replay.meta.povPlayerIds).toEqual([povPlayers[0].id]);

        // Verify every active combat player (including local POV) has non-empty tick positions
        expect(replay.ticks.length).toBeGreaterThan(50);
        const seenPlayerTickCounts = new Map<string, number>();
        for (const tick of replay.ticks) {
          for (const ent of tick.entities) {
            seenPlayerTickCounts.set(ent.playerId, (seenPlayerTickCounts.get(ent.playerId) ?? 0) + 1);
          }
        }
        for (const h of humans) {
          expect(seenPlayerTickCounts.get(h.id) ?? 0).toBeGreaterThan(10);
        }
        expect(seenPlayerTickCounts.get(povPlayers[0].id) ?? 0).toBeGreaterThan(100);

        if (expected.mode === "snd") {
          expect(replay.rounds.length).toBe(15);
          // Halftime swap after R8 (scoreLimit = 9 -> swapAfter = 8)
          for (let i = 0; i < 8; i++) {
            expect(replay.rounds[i].atkTeam).toBe(1);
          }
          for (let i = 8; i < 15; i++) {
            expect(replay.rounds[i].atkTeam).toBe(0);
          }
          expect(replay.rounds[3].outcome).toBe("Bomb Defused");
          expect(replay.events.some((e) => e.type === "round_start")).toBe(true);
          expect(replay.events.some((e) => e.type === "round_end")).toBe(true);
          expect(replay.events.some((e) => e.type === "bomb_pickup")).toBe(true);
          expect(replay.events.some((e) => e.type === "bomb_plant")).toBe(true);
          expect(replay.events.some((e) => e.type === "utility_use")).toBe(true);
          expect(replay.utilityProjectiles?.length ?? 0).toBeGreaterThan(20);
          expect(replay.loadoutPresets?.length ?? 0).toBeGreaterThan(5);
          expect(Object.keys(replay.pingTracks ?? {}).length).toBeGreaterThanOrEqual(5);
          expect(Object.keys(replay.combatActionTracks ?? {}).length).toBeGreaterThanOrEqual(5);
          expect(Object.keys(replay.ammoShotsFired ?? {}).length).toBeGreaterThanOrEqual(1);
        }

        if (expected.mode === "hardpoint") {
          expect(replay.hills).toBeDefined();
          expect(replay.hills!.length).toBe(4);
          expect(replay.hills!.map((h) => h.label)).toEqual(["P1", "P2", "P3", "P4"]);
          expect(replay.rounds.length).toBeGreaterThanOrEqual(4);
          expect(replay.events.some((e) => e.type === "hill_change")).toBe(true);
          expect(replay.events.some((e) => e.type === "spawn")).toBe(true);

          // Verify 0x7c hill_change team polarity matches finalScore on decisive Hardpoint matches (e.g. 269549592__14--18)
          const hillChanges = replay.events.filter((e) => e.type === "hill_change");
          const heldMs: [number, number] = [0, 0];
          for (let i = 0; i < hillChanges.length; i++) {
            const ev = hillChanges[i];
            const nextT = i + 1 < hillChanges.length ? hillChanges[i + 1].tMs : replay.meta.durationMs;
            if (ev.team === 0 || ev.team === 1) {
              heldMs[ev.team] += Math.max(0, nextT - ev.tMs);
            }
          }
          if (expected.score[0] - expected.score[1] > 20) {
            expect(heldMs[0]).toBeGreaterThan(heldMs[1]);
          } else if (expected.score[1] - expected.score[0] > 20) {
            expect(heldMs[1]).toBeGreaterThan(heldMs[0]);
          }
        }
      });
    }
  });

  describe("multi-POV mergePovReplays", () => {
    it("merges secondary POV replay, aligns offset, fills occluded ticks, and deduplicates events", () => {
      const primary: MatchReplayV1 = {
        schemaVersion: 1,
        parserPlugin: GARENA_V1_PLUGIN_ID,
        meta: {
          replayHash: "aaa",
          matchSessionId: "1234567890",
          region: "garena",
          recordedAt: 1765800000000,
          mapId: 269549592,
          mapName: "Map 269549592 (Hardpoint)",
          mode: "hardpoint",
          durationMs: 10000,
          finalScore: [250, 200],
          povPlayerIds: ["p1"],
          formatVersion: 5002,
          bounds: { minX: -20, maxX: 20, minZ: -20, maxZ: 20 },
        },
        players: [
          {
            id: "p1",
            entityId: 10001,
            ign: "PlayerOne",
            team: 0,
            slot: 0,
            isPov: true,
            weaponLoadouts: [10141001],
            stats: { kills: 10, deaths: 5, assists: 2, score: 1500, damage: 1200, objectiveTicks: 4 },
          },
          {
            id: "p2",
            entityId: 10002,
            ign: "PlayerTwo",
            team: 1,
            slot: 0,
            weaponLoadouts: [],
            stats: { kills: 0, deaths: 0, assists: 0, score: 0, damage: 0, objectiveTicks: 0 },
          },
        ],
        ticks: [
          {
            tMs: 1000,
            entities: [{ playerId: "p1", x: 1, y: 0, z: 2, yawDeg: 90, hp: 100, alive: true }],
          },
          {
            tMs: 2000,
            entities: [{ playerId: "p1", x: 3, y: 0, z: 4, yawDeg: 90, hp: 100, alive: true }],
          },
        ],
        events: [
          { tMs: 1500, type: "kill", actorId: "p1", targetId: "p2", weaponId: 10141001, team: 0 },
        ],
        rounds: [{ index: 1, label: "P1", startMs: 0, endMs: 10000, hillIndex: 0 }],
      };

      // Secondary replay shifted by -300ms with occluded p2 position & extra kill
      const secondary: MatchReplayV1 = {
        ...structuredClone(primary),
        meta: {
          ...structuredClone(primary.meta),
          replayHash: "bbb",
          povPlayerIds: ["p2"],
          bounds: { minX: -25, maxX: 25, minZ: -20, maxZ: 30 },
        },
        players: [
          {
            ...structuredClone(primary.players[0]),
            isPov: false,
          },
          {
            ...structuredClone(primary.players[1]),
            isPov: true,
            weaponLoadouts: [10424006],
            stats: { kills: 8, deaths: 7, assists: 1, score: 1100, damage: 950, objectiveTicks: 3 },
          },
        ],
        ticks: [
          {
            tMs: 700, // +300ms offset => 1000ms
            entities: [{ playerId: "p2", x: -10, y: 1, z: 12, yawDeg: 180, hp: 100, alive: true }],
          },
          {
            tMs: 1700, // +300ms offset => 2000ms
            entities: [{ playerId: "p2", x: -8, y: 1, z: 14, yawDeg: 180, hp: 100, alive: true }],
          },
        ],
        events: [
          { tMs: 1200, type: "kill", actorId: "p1", targetId: "p2", weaponId: 10141001, team: 0 },
          { tMs: 2200, type: "kill", actorId: "p2", targetId: "p1", weaponId: 10424006, team: 1 },
        ],
      };

      const merged = mergePovReplays([primary, secondary]);
      expect(merged.meta.povPlayerIds).toEqual(["p1", "p2"]);
      expect(merged.players.find((p) => p.id === "p2")?.isPov).toBe(true);
      expect(merged.players.find((p) => p.id === "p2")?.stats.kills).toBe(8);
      expect(merged.ticks[0].entities.map((e) => e.playerId).sort()).toEqual(["p1", "p2"]);
      expect(merged.ticks[1].entities.find((e) => e.playerId === "p2")?.x).toBe(-8);
      // Duplicate kill at ~1500ms deduplicated; unique kill at 2500ms kept
      const kills = merged.events.filter((e) => e.type === "kill");
      expect(kills.length).toBe(2);
      expect(kills[1].tMs).toBe(2500);
      expect(merged.meta.bounds.minX).toBe(-25);
      expect(merged.meta.bounds.maxZ).toBe(30);
    });

    it("throws ReplayDecodeError when merging unrelated matches", () => {
      const base = parseReplay(buildSyntheticReplay({ sessionId: 111n, mapId: 269549592 }));
      const other = parseReplay(buildSyntheticReplay({ sessionId: 222n, mapId: 268500997, modeEnum: 5, playlistTag: 200101 }));
      expect(() => mergePovReplays([base, other])).toThrow(ReplayDecodeError);
    });

    it("merges unsorted/dense out-of-range secondary ticks cleanly without <99ms duplicates", () => {
      const primary = parseReplay(buildSyntheticReplay({ sessionId: 901n, mapId: 269549592 }));
      const secondary = parseReplay(buildSyntheticReplay({ sessionId: 901n, mapId: 269549592 }));
      primary.meta.povPlayerIds = ["p1"];
      primary.players = [
        { id: "p1", entityId: 1, ign: "P1", team: 0, slot: 0, isPov: true, weaponLoadouts: [], stats: { kills: 1, deaths: 0, assists: 0, score: 100, damage: 100, objectiveTicks: 0 } },
        { id: "p2", entityId: 2, ign: "P2", team: 0, slot: 1, isPov: false, weaponLoadouts: [], stats: { kills: 0, deaths: 0, assists: 0, score: 0, damage: 0, objectiveTicks: 0 } },
      ];
      primary.events = [{ tMs: 1000, type: "kill", actorId: "p1", targetId: "p2", weaponId: 10141001, team: 0 }];
      primary.ticks = [
        { tMs: 5000, entities: [{ playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true }] },
      ];
      secondary.meta.povPlayerIds = ["p2"];
      secondary.players = [
        { id: "p1", entityId: 1, ign: "P1", team: 0, slot: 0, isPov: false, weaponLoadouts: [], stats: { kills: 1, deaths: 0, assists: 0, score: 100, damage: 100, objectiveTicks: 0 } },
        { id: "p2", entityId: 2, ign: "P2", team: 0, slot: 1, isPov: true, weaponLoadouts: [], stats: { kills: 2, deaths: 0, assists: 0, score: 200, damage: 200, objectiveTicks: 0 } },
      ];
      secondary.events = [{ tMs: 1000, type: "kill", actorId: "p1", targetId: "p2", weaponId: 10141001, team: 0 }];
      // Out-of-order + dense (>5s beyond primary end) secondary ticks
      secondary.ticks = [
        { tMs: 9000, entities: [{ playerId: "p2", x: 9, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true }] },
        { tMs: 7050, entities: [{ playerId: "p2", x: 7, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true }] },
        { tMs: 7000, entities: [{ playerId: "p2", x: 7, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true }] },
        { tMs: 8500, entities: [{ playerId: "p2", x: 8, y: 0, z: 0, yawDeg: 0, hp: 100, alive: true }] },
      ];

      const merged = mergePovReplays([primary, secondary]);
      const tMsList = merged.ticks.map((t) => t.tMs);
      expect(tMsList).toEqual([...tMsList].sort((a, b) => a - b));
      for (let i = 1; i < tMsList.length; i++) {
        expect(tMsList[i] - tMsList[i - 1]).toBeGreaterThan(99);
      }
      expect(tMsList).toEqual([5000, 7000, 8500, 9000]);
    });
  });

  describe("error handling, regions, unpacker & registries", () => {
    it("rejects truncated, invalid headerLen, unknown version, and corrupt chunk streams", () => {
      expect(() => parseReplay(new Uint8Array(10))).toThrow(ReplayDecodeError);

      const badHlen = buildSyntheticReplay({});
      new DataView(badHlen.buffer).setUint32(0, 4, true);
      expect(() => parseReplay(badHlen)).toThrow(ReplayDecodeError);

      const badVersion = buildSyntheticReplay({ formatVersion: 9999 });
      expect(() => parseReplay(badVersion)).toThrow(ReplayDecodeError);

      // Corrupt/truncated .crep binary validation (AUD-017)
      const validCrep = encodeCrepV1(
        mergePovReplays([parseReplay(buildSyntheticReplay({}))]),
        (b) => zlib.gzipSync(b),
      );
      const decodedOk = decodeCrepV1(validCrep, (b) => zlib.gunzipSync(b));
      expect(decodedOk.meta.mapId).toBe(269549592);

      // Craft raw uncompressed .crep with oversized jsonLen -> must reject cleanly
      const rawBadJson = new Uint8Array(16);
      rawBadJson.set([0x43, 0x52, 0x45, 0x50], 0);
      new DataView(rawBadJson.buffer).setUint16(4, 1, true);
      new DataView(rawBadJson.buffer).setUint16(6, 0, true);
      new DataView(rawBadJson.buffer).setUint32(8, 99999, true);
      expect(() => decodeCrepV1(rawBadJson)).toThrow(ReplayDecodeError);

      // Craft raw uncompressed .crep with truncated tick/entity byte span
      const rawTruncEnt = new Uint8Array(64);
      rawTruncEnt.set([0x43, 0x52, 0x45, 0x50], 0);
      const tv = new DataView(rawTruncEnt.buffer);
      tv.setUint16(4, 1, true);
      tv.setUint16(6, 0, true);
      const hdrBytes = new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          replay: { schemaVersion: 1, parserPlugin: "t", meta: {}, players: [], events: [], rounds: [] },
          playerIdTable: ["p1"],
          tickCount: 1,
          entityCount: 5,
        }),
      );
      if (12 + hdrBytes.byteLength + 6 <= rawTruncEnt.byteLength) {
        // Test impossible tickCount against short payload
        const smallHdr = new TextEncoder().encode(JSON.stringify({ v: 1, replay: {}, playerIdTable: [], tickCount: 50, entityCount: 0 }));
        const buf2 = new Uint8Array(12 + smallHdr.byteLength + 6);
        buf2.set([0x43, 0x52, 0x45, 0x50], 0);
        const bv = new DataView(buf2.buffer);
        bv.setUint16(4, 1, true);
        bv.setUint16(6, 0, true);
        bv.setUint32(8, smallHdr.byteLength, true);
        buf2.set(smallHdr, 12);
        expect(() => decodeCrepV1(buf2)).toThrow(ReplayDecodeError);
      }
      // Can decode when custom formatVersions option explicitly allows 9999
      const customAllowed = parseReplay(badVersion, { formatVersions: [9999] });
      expect(customAllowed.meta.formatVersion).toBe(9999);

      const badFooterTs = buildSyntheticReplay({
        chunks: [{ idx: 0, tsSec: 10.0, payload: new Uint8Array([0x04, 0, 0, 0, 0, 1, 0]) }],
        finalTsSec: 5.0,
      });
      expect(() => parseReplay(badFooterTs)).toThrow(ReplayDecodeError);

      const truncatedChunk = buildSyntheticReplay({
        chunks: [{ idx: 0, tsSec: 1.0, payload: new Uint8Array(10) }],
        finalTsSec: 1.0,
      });
      // Corrupt payloadLen to exceed streamEnd
      const hlen = new DataView(truncatedChunk.buffer).getUint32(0, true);
      new DataView(truncatedChunk.buffer).setUint32(4 + hlen + 8, 9999, true);
      expect(() => parseReplay(truncatedChunk)).toThrow(ReplayDecodeError);

      // Reject NaN / negative chunk timestamp so NaN cannot bypass trailer check
      const nanChunk = buildSyntheticReplay({
        chunks: [{ idx: 0, tsSec: Number.NaN, payload: new Uint8Array([0x04, 0, 0, 0, 0, 1, 0]) }],
        finalTsSec: 1.0,
      });
      expect(() => parseReplay(nanChunk)).toThrow(ReplayDecodeError);
    });

    it("infers S&D firstHalfAtkTeam across rounds when a round lacks 0x0104 carrier telemetry", () => {
      const make0x10 = (pairs: Array<[number, number]>): Uint8Array => {
        const out = new Uint8Array(3 + pairs.length * 6);
        const dv = new DataView(out.buffer);
        out[0] = 0x10;
        dv.setUint16(1, pairs.length, true);
        pairs.forEach(([pid, val], i) => {
          dv.setUint16(3 + i * 6, pid, true);
          dv.setUint32(3 + i * 6 + 2, val, true);
        });
        return out;
      };
      const make0x04 = (eid: number, rawTeam: number, ign: string): Uint8Array => {
        const ignBytes = new TextEncoder().encode(ign);
        const out = new Uint8Array(7 + ignBytes.length);
        const dv = new DataView(out.buffer);
        out[0] = 0x04;
        dv.setUint32(1, eid, true);
        out[5] = rawTeam;
        out.set(ignBytes, 6);
        return out;
      };

      const rosterEntry1 = [
        ...protoVarint(1, 1001n),
        ...protoVarint(2, 1),
        ...protoVarint(3, 0),
        ...protoBytes(6, protoBytes(2, new TextEncoder().encode("Alpha1"))),
      ];
      const rosterEntry2 = [
        ...protoVarint(1, 1002n),
        ...protoVarint(2, 2),
        ...protoVarint(3, 0),
        ...protoBytes(6, protoBytes(2, new TextEncoder().encode("Bravo1"))),
      ];
      const f1 = protoVarint(1, 5002);
      const rules = [...protoVarint(1, 120), ...protoVarint(2, 3)]; // scoreLimit=3 => swapAfter=2
      const f2 = [
        ...protoBytes(6, rosterEntry1),
        ...protoBytes(6, rosterEntry2),
        ...protoVarint(7, 268500997),
        ...protoVarint(12, 1001n),
        ...protoVarint(19, 55555n),
        ...protoBytes(23, new TextEncoder().encode("udp://sg.voice.gcloudcs.com:8700")),
        ...protoVarint(28, 5),
        ...protoVarint(30, 1765800000000n),
        ...protoBytes(32, rules),
        ...protoVarint(42, 200101),
      ];
      const header = new Uint8Array([...protoBytes(1, f1), ...protoBytes(2, f2)]);

      const chunks: Array<{ idx: number; tsSec: number; payload: Uint8Array }> = [
        { idx: -1, tsSec: 0, payload: make0x04(10001, 1, "Alpha1") },
        { idx: 0, tsSec: 0.1, payload: make0x04(10002, 2, "Bravo1") },
        // R1: NO 0x0104 carrier packet, ends with Team 1 scoring
        { idx: 1, tsSec: 1.0, payload: make0x10([[0x010d, 3], [0x0101, 120]]) },
        { idx: 2, tsSec: 5.0, payload: make0x10([[0x0101, 0], [0x010e, 1]]) },
        // R2: Team 2 (eid 10002, team=1) carries bomb via 0x0104
        { idx: 3, tsSec: 6.0, payload: make0x10([[0x0101, 120], [0x0104, 10002]]) },
        { idx: 4, tsSec: 10.0, payload: make0x10([[0x0101, 0], [0x0104, 0], [0x010f, 1]]) },
        // R3 (post-halftime after R2): NO 0x0104 carrier packet -> should flip to Team 0
        { idx: 5, tsSec: 11.0, payload: make0x10([[0x0101, 120]]) },
        { idx: 6, tsSec: 15.0, payload: make0x10([[0x0101, 0], [0x010e, 2]]) },
      ];

      let chunkLen = 0;
      for (const c of chunks) chunkLen += 12 + c.payload.byteLength;
      const out = new Uint8Array(4 + header.byteLength + chunkLen + 8);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, header.byteLength, true);
      out.set(header, 4);
      let off = 4 + header.byteLength;
      for (const c of chunks) {
        dv.setInt32(off, c.idx, true);
        dv.setFloat32(off + 4, c.tsSec, true);
        dv.setUint32(off + 8, c.payload.byteLength, true);
        out.set(c.payload, off + 12);
        off += 12 + c.payload.byteLength;
      }
      dv.setUint32(off, 0, true);
      dv.setFloat32(off + 4, 15.0, true);

      const parsed = parseReplay(out);
      expect(parsed.rounds.length).toBe(3);
      expect(parsed.rounds[0].atkTeam).toBe(1); // Inferred from R2!
      expect(parsed.rounds[1].atkTeam).toBe(1); // Observed via 0x0104
      expect(parsed.rounds[2].atkTeam).toBe(0); // Halftime swap after R2 (scoreLimit=3)
    });

    it("detects global vs garena region and respects options.region", () => {
      expect(getDecoders().length).toBeGreaterThanOrEqual(2);

      const globalBuf = buildSyntheticReplay({ voiceUri: "udp://us.voice.activision.com:8700" });
      const parsedGlobal = parseReplay(globalBuf);
      expect(parsedGlobal.parserPlugin).toBe(GLOBAL_V1_PLUGIN_ID);
      expect(parsedGlobal.meta.region).toBe("global");

      const garenaBuf = buildSyntheticReplay({ voiceUri: "udp://sg.voice.gcloudcs.com:8700" });
      const forcedGlobal = parseReplay(garenaBuf, { region: "global" });
      expect(forcedGlobal.parserPlugin).toBe(GLOBAL_V1_PLUGIN_ID);
      expect(forcedGlobal.meta.region).toBe("global");
    });

    it("enforces unpackSubpackets boundary invariant for 0x2a, 0xc5, and 0xad", () => {
      const innerA = new Uint8Array([0x08, 1, 2, 3]);
      const innerB = new Uint8Array([0x9b, 4, 5]);
      const wrappedAd = new Uint8Array([0xad, innerB.length, 0, ...innerB]);
      const batch = new Uint8Array([
        0x2a,
        2,
        innerA.length,
        0,
        ...innerA,
        wrappedAd.length,
        0,
        ...wrappedAd,
      ]);
      const unpacked = unpackSubpackets(batch);
      expect(unpacked.length).toBe(2);
      expect(Array.from(unpacked[0])).toEqual(Array.from(innerA));
      expect(Array.from(unpacked[1])).toEqual(Array.from(innerB));

      // Failing boundary invariant (trailing extra byte) must keep atomic
      const badBatch = new Uint8Array([...batch, 0xff]);
      const atomic = unpackSubpackets(badBatch);
      expect(atomic.length).toBe(1);
      expect(atomic[0]).toBe(badBatch);
    });

    it("looks up maps, modes, weapons, and player aliases cleanly", () => {
      expect(lookupMap(271712512).slug).toBe("training-range");
      expect(lookupMap(999999999).displayName).toBe("Map #999999999");
      expect(lookupMode(200101, 5).mode).toBe("snd");
      expect(lookupMode(202101, 4).mode).toBe("control");
      expect(lookupWeapon(10141001)).toEqual({ id: 10141001, name: "BAL-27", category: "AR" });
      expect(lookupWeapon(10424006)).toEqual({
        id: 10424006,
        name: "Switchblade X9",
        category: "SMG",
      });
      expect(lookupWeapon(11202051)).toEqual({ id: 11202051, name: "SKS", category: "Marksman" });
      expect(lookupWeapon(10720009)).toEqual({ id: 10720009, name: "Spear", category: "Melee" });
      expect(lookupWeapon(10608001).category).toBe("Pistol");
      expect(lookupWeapon(99999999)).toEqual({
        id: 99999999,
        name: "Weapon #99999999",
        category: "Unknown",
      });
      expect(lookupWeapon(40101119).category).toBe("Lethal");
      expect(lookupWeapon(40107998).category).toBe("Lethal");
      expect(lookupWeapon(40202002).category).toBe("Smoke");
      expect(lookupWeapon(40203002).category).toBe("Tactical");
      expect(lookupWeapon(40207098).category).toBe("Trophy");
      expect(lookupWeapon(40208085)).toEqual({ id: 40208085, name: "Stim Shot", category: "Tactical" });
      expect(lookupWeapon(10801001).category).toBe("Launcher");
      expect(lookupWeapon(10903001).category).toBe("Launcher");
      expect(lookupWeapon(60000006).category).toBe("Scorestreak");
      expect(lookupMap(270139493).slug).toBe("crossroads-strike");
      expect(lookupMode(210001, 3).mode).toBe("control");
      expect(lookupMode(400002, 3).mode).toBe("snd");
      expect(lookupMode(400008, 3).mode).toBe("hardpoint");
      expect(resolvePlayerAlias("AE\u00a0V0ID\u00a0RV", { "AE V0ID RV": ["void", "AE V0ID RV"] })).toBe(
        "AE V0ID RV",
      );
      expect(resolvePlayerAlias("void", { "AE V0ID RV": ["void"] })).toBe("AE V0ID RV");
    });

    it("decodes roomType, 0x06 damage/headshot events, 0x7c unlockMs, liveStartMs, and Control 0xb5/lives", () => {
      const wrapBatch = (subs: Uint8Array[]) => {
        const len = 2 + subs.reduce((s, b) => s + 2 + b.length, 0);
        const out = new Uint8Array(len);
        const dv = new DataView(out.buffer);
        out[0] = 0x2a;
        out[1] = subs.length;
        let o = 2;
        for (const s of subs) {
          dv.setUint16(o, s.length, true);
          out.set(s, o + 2);
          o += 2 + s.length;
        }
        return out;
      };

      const makeSub04 = (eid: number, rawTeam: number, ign: string) => {
        const enc = new TextEncoder().encode(ign);
        const buf = new Uint8Array(7 + enc.length);
        const dv = new DataView(buf.buffer);
        buf[0] = 0x04;
        dv.setUint32(1, eid, true);
        buf[5] = rawTeam;
        buf.set(enc, 6);
        return buf;
      };

      const makeSub06 = (attacker: number, target: number, dmgX100: number, hb: number, wid: number) => {
        const buf = new Uint8Array(45);
        const dv = new DataView(buf.buffer);
        buf[0] = 0x06;
        dv.setUint32(1, attacker, true);
        dv.setUint32(5, target, true);
        dv.setUint32(35, dmgX100, true);
        buf[39] = 1;
        buf[40] = hb;
        dv.setUint32(41, wid, true);
        return buf;
      };

      const makeSub7c = (hillIdx: number, ctrl: number, lockMs: number) => {
        const buf = new Uint8Array(15);
        const dv = new DataView(buf.buffer);
        buf[0] = 0x7c;
        buf[1] = hillIdx;
        buf[6] = ctrl;
        dv.setUint32(11, lockMs, true);
        return buf;
      };

      const hpCustomBuf = buildSyntheticReplay({
        mapId: 269549600,
        playlistTag: 201101,
        chunks: [
          { idx: 0, tsSec: 2, payload: wrapBatch([makeSub04(101, 1, "Alpha"), makeSub04(102, 2, "Bravo")]) },
          { idx: 1, tsSec: 24, payload: wrapBatch([makeSub7c(0, 255, 8000), makeSub06(101, 102, 4050, 1, 10141002)]) },
        ],
        finalTsSec: 30,
      });
      const hpParsed = parseReplay(hpCustomBuf);
      expect(hpParsed.meta.roomType).toBe("custom");
      expect(hpParsed.meta.liveStartMs).toBe(24000);
      expect(hpParsed.rounds[0]?.unlockMs).toBe(32000);
      const dmgEv = hpParsed.events.find((e) => e.type === "damage");
      expect(dmgEv).toBeDefined();
      expect(dmgEv?.data?.damage).toBe(40.5);
      expect(dmgEv?.data?.headshot).toBe(true);
      expect(dmgEv?.weaponId).toBe(10141002);

      // Verify Ranked classification via playlistTag 400008 + no rules
      const rankedBuf = buildSyntheticReplay({ playlistTag: 400008 });
      const rankedParsed = parseReplay(rankedBuf);
      expect(rankedParsed.meta.roomType).toBe("ranked");

      // Verify Control 0xb5 + 0x10 round/lives decoding
      const makeSub10 = (pairs: Array<[number, number]>) => {
        const buf = new Uint8Array(3 + pairs.length * 6);
        const dv = new DataView(buf.buffer);
        buf[0] = 0x10;
        dv.setUint16(1, pairs.length, true);
        pairs.forEach(([pid, val], i) => {
          dv.setUint16(3 + i * 6, pid, true);
          dv.setUint32(3 + i * 6 + 2, val, true);
        });
        return buf;
      };
      const makeSubB5 = (zoneIdx: number, state: number, progress: number, rate: number) => {
        const buf = new Uint8Array(7);
        const dv = new DataView(buf.buffer);
        buf[0] = 0xb5;
        buf[1] = zoneIdx;
        buf[2] = state;
        dv.setUint16(3, progress, true);
        dv.setInt16(5, rate, true);
        return buf;
      };
      const ctrlBuf = buildSyntheticReplay({
        mapId: 270139493,
        playlistTag: 210001,
        chunks: [
          { idx: 0, tsSec: 25, payload: wrapBatch([makeSub10([[0x0101, 90], [0x0127, 30], [0x0128, 30]])]) },
          { idx: 1, tsSec: 40, payload: wrapBatch([makeSubB5(0, 4, 3000, 100), makeSub10([[0x0127, 24], [0x0128, 22]])]) },
          { idx: 2, tsSec: 80, payload: wrapBatch([makeSubB5(1, 4, 3000, 133), makeSub10([[0x010e, 1]])]) },
        ],
        finalTsSec: 90,
      });
      const ctrlParsed = parseReplay(ctrlBuf);
      expect(ctrlParsed.meta.mode).toBe("control");
      expect(ctrlParsed.meta.mapName).toBe("Crossroads Strike");
      expect(ctrlParsed.meta.liveStartMs).toBe(25000);
      expect(ctrlParsed.controlCaptures?.length).toBe(2);
      expect(ctrlParsed.controlLives?.some((l) => l.lives[0] === 24 && l.lives[1] === 22)).toBe(true);
      expect(ctrlParsed.rounds[0]?.outcome).toBe("Zones Captured");
      expect(ctrlParsed.events.filter((e) => e.type === "zone_capture").length).toBe(2);

      // Truncated S&D replay ending mid-round must finalize active round cleanly at durationMs
      const sndEofBuf = buildSyntheticReplay({
        mapId: 268500997,
        modeEnum: 5,
        playlistTag: 200101,
        chunks: [
          { idx: 0, tsSec: 20, payload: wrapBatch([makeSub10([[0x0101, 120]])]) },
          { idx: 1, tsSec: 38, payload: wrapBatch([makeSub10([[0x0101, 102]])]) },
        ],
        finalTsSec: 45,
      });
      const sndEofParsed = parseReplay(sndEofBuf);
      expect(sndEofParsed.meta.mode).toBe("snd");
      expect(sndEofParsed.rounds).toHaveLength(1);
      expect(sndEofParsed.rounds[0].startMs).toBe(20000);
      expect(sndEofParsed.rounds[0].endMs).toBe(45000);
    });

    it.skipIf(!HAS_SAMPLES)(
      "decodes 20 Hz ticks, 0x07 atomic spawns, calibrated LOS, f2.f6.f6 forensics, and CREP round-trip < 50% JSON",
      () => {
        const samplePath = path.join(SAMPLES_DIR, EXPECTED_SAMPLES[0].file);
        const buf = new Uint8Array(fs.readFileSync(samplePath));
        const replay = parseReplay(buf);

        // 20 Hz tick cadence (50ms active sample interval)
        expect(replay.ticks.length).toBeGreaterThan(200);
        const dtSamples: number[] = [];
        for (let i = 1; i < Math.min(200, replay.ticks.length); i++) {
          dtSamples.push(replay.ticks[i].tMs - replay.ticks[i - 1].tMs);
        }
        expect(dtSamples).toContain(50);

        // Forensic header & opcode telemetry
        expect(replay.forensics).toBeDefined();
        expect(replay.forensics!.nativeSpawnCount).toBeGreaterThan(50);
        expect(replay.forensics!.damageHitCount).toBeGreaterThan(50);
        expect(replay.forensics!.totalSubpackets).toBeGreaterThan(500);

        // 0x07 atomic spawns + calibrated 0x06 hit coordinates
        const spawns = replay.events.filter((e) => e.type === "spawn");
        expect(spawns.length).toBeGreaterThan(40);
        const hitsWithHp = replay.events.filter(
          (e) => e.type === "damage" && typeof (e.data as Record<string, unknown>)?.hpAfter === "number",
        );
        expect(hitsWithHp.length).toBeGreaterThan(10);

        // f2.f6.f6 player hardware profiles & offline binds + 0xc1 movement stances
        const profiled = replay.players.filter((p) => p.profile?.deviceModel);
        expect(profiled.length).toBeGreaterThan(0);
        expect(
          replay.players.some((p) => (p.movement?.slides ?? 0) > 0 || (p.movement?.jumps ?? 0) > 0),
        ).toBe(true);

        // Calibrated LOS vs fast sprint velocity alignment (0 deg = +Z, median signed error < 10 deg)
        const signedErrors: number[] = [];
        const absErrors: number[] = [];
        for (let i = 1; i < replay.ticks.length; i++) {
          const prev = replay.ticks[i - 1];
          const cur = replay.ticks[i];
          const stepSec = (cur.tMs - prev.tMs) / 1000;
          if (stepSec <= 0 || stepSec > 0.1) continue;
          const prevById = new Map(prev.entities.map((e) => [e.playerId, e]));
          for (const ent of cur.entities) {
            if (!ent.alive || ent.carried) continue;
            const pe = prevById.get(ent.playerId);
            if (!pe || !pe.alive || pe.carried) continue;
            const dx = ent.x - pe.x;
            const dz = ent.z - pe.z;
            const speed = Math.hypot(dx, dz) / stepSec;
            if (speed < 5.5 || speed > 13.0) continue;
            const moveDeg = ((Math.atan2(dx, dz) * 180) / Math.PI + 360) % 360;
            const signed = ((moveDeg - ent.yawDeg + 540) % 360) - 180;
            signedErrors.push(signed);
            absErrors.push(Math.abs(signed));
          }
        }
        signedErrors.sort((a, b) => a - b);
        absErrors.sort((a, b) => a - b);
        const medianSigned = signedErrors[Math.floor(signedErrors.length / 2)] ?? 0;
        const medianAbs = absErrors[Math.floor(absErrors.length / 2)] ?? 0;
        expect(signedErrors.length).toBeGreaterThan(100);
        expect(Math.abs(medianSigned)).toBeLessThan(10);
        expect(medianAbs).toBeLessThan(45);

        // .crep columnar gzip round-trip fidelity + < 50% size vs raw JSON
        const jsonBytes = Buffer.byteLength(JSON.stringify(replay), "utf8");
        const crepBytes = encodeCrepV1(replay, (raw) =>
          new Uint8Array(zlib.gzipSync(raw, { level: 6 })),
        );
        expect(crepBytes.byteLength).toBeLessThan(jsonBytes * 0.5);

        const decoded = decodeCrepV1(crepBytes, (c) => new Uint8Array(zlib.gunzipSync(c)));
        expect(decoded.meta.mapId).toBe(replay.meta.mapId);
        expect(decoded.ticks.length).toBe(replay.ticks.length);
        expect(decoded.players.length).toBe(replay.players.length);
        expect(decoded.events.length).toBe(replay.events.length);
        expect(decoded.forensics?.nativeSpawnCount).toBe(replay.forensics?.nativeSpawnCount);

        // Raw sparse posTracks & viewTracks survive parser & .crep round-trip
        expect(replay.posTracks).toBeDefined();
        expect(replay.viewTracks).toBeDefined();
        const povId = replay.meta.povPlayerIds[0] ?? Object.keys(replay.posTracks!)[0];
        expect(replay.posTracks![povId]?.length).toBeGreaterThan(50);
        expect(replay.viewTracks![povId]?.length).toBeGreaterThan(50);
        expect(decoded.posTracks?.[povId]?.length).toBe(replay.posTracks![povId]?.length);
        expect(decoded.viewTracks?.[povId]?.length).toBe(replay.viewTracks![povId]?.length);

        // Multi-POV merge merges and deduplicates (< 20ms) posTracks and viewTracks
        const mergedSelf = mergePovReplays([replay, structuredClone(replay)]);
        expect(mergedSelf.posTracks?.[povId]?.length).toBe(replay.posTracks![povId]?.length);
      },
      30_000,
    );

    it(
      "decodes 0xc3 ~30Hz full+delta packets cleanly and eliminates >3.5s mid-game spawn gaps",
      () => {
        // Real full keyframe packet (0x01 flag, 1 full record for slot 2 = -1.21, 1.67, -80.07)
        const fullHex = "c3019d00000187ff3fa70040b9e03f00000000000012000000000f0002";
        const fullPkt = decodeC3Packet(new Uint8Array(Buffer.from(fullHex, "hex")));
        expect(fullPkt).not.toBeNull();
        expect(fullPkt!.records).toHaveLength(1);
        expect(fullPkt!.records[0]).toMatchObject({ full: true, slot: 2 });
        if (fullPkt!.records[0].full) {
          expect(fullPkt!.records[0].x).toBeCloseTo(-1.21, 2);
          expect(fullPkt!.records[0].z).toBeCloseTo(-80.07, 2);
        }

        // Mixed keyframe+delta packet (0x81 flag, mask 0x4f & 0x57 & 0x5f)
        const mixedHex =
          "c381000000b10d000924c1c0b01298460088bf014f2c039d7e03014fc6b3b2bd8600008800055708000de7bfc2215688dcd28752037fe60a48900301c8bebf6701a9df0088ef042fef0c9984030ba0c0be8600580700b89a0a0f7b00dabd0302c0c2ab0988db0078bd085f0108b59c0366c0bfcc0058c300b832060f9703be6e036dbebedc0088680098a90b0f7a09b85203b8bebdec07681a00984e095f99038a8503";
        const mixedPkt = decodeC3Packet(new Uint8Array(Buffer.from(mixedHex, "hex")));
        expect(mixedPkt).not.toBeNull();
        expect(mixedPkt!.records).toHaveLength(9);

        if (!HAS_SAMPLES) return;
        const hpPath = path.join(SAMPLES_DIR, EXPECTED_SAMPLES[1].file);
        const hpBuf = new Uint8Array(fs.readFileSync(hpPath));
        const hp = parseReplay(hpBuf);
        const liveFloor = (hp.meta.liveStartMs ?? 0) + 5000;
        let gapsOver3500 = 0;
        for (const ev of hp.events) {
          if (ev.type !== "spawn" || ev.tMs < liveFloor || !ev.actorId) continue;
          const pts = hp.posTracks?.[ev.actorId] ?? [];
          const next = pts.find((p) => p[0] >= ev.tMs - 50);
          if (next && next[0] - ev.tMs > 3500) gapsOver3500++;
        }
        expect(gapsOver3500).toBe(0);

        // Verify 0xba OS charge, 0x65(0x0062) equipped scorestreaks, 0x0f(0x0120) streak score, and .crep preservation
        const povPlayer = hp.players.find((p) => p.isPov);
        expect(povPlayer).toBeDefined();
        expect(povPlayer!.equippedOperatorSkillId).toBeGreaterThanOrEqual(150_000_000);
        expect(povPlayer!.equippedScorestreaks?.length).toBeGreaterThanOrEqual(3);
        expect(povPlayer!.movement?.slides ?? 0).toBeGreaterThan(20);
        expect(povPlayer!.movement?.jumps ?? 0).toBeGreaterThan(10);
        expect(povPlayer!.movement?.distanceM ?? 0).toBeGreaterThan(500);
        const humansWith3Streaks = hp.players.filter(
          (p) => !p.isSpectator && (p.equippedScorestreaks?.length ?? 0) >= 3,
        );
        expect(humansWith3Streaks.length).toBeGreaterThanOrEqual(8);
        expect(hp.operatorChargeTracks?.[povPlayer!.id]?.length ?? 0).toBeGreaterThan(20);
        expect(hp.streakScoreTracks?.[povPlayer!.id]?.length ?? 0).toBeGreaterThan(3);
        const hpCrep = encodeCrepV1(hp, (raw) => new Uint8Array(zlib.gzipSync(raw, { level: 6 })));
        const hpDecoded = decodeCrepV1(hpCrep, (c) => new Uint8Array(zlib.gunzipSync(c)));
        const hpDecodedPov = hpDecoded.players.find((p) => p.id === povPlayer!.id);
        expect(hpDecodedPov?.equippedScorestreaks).toEqual(povPlayer!.equippedScorestreaks);
        expect(hpDecoded.operatorChargeTracks?.[povPlayer!.id]).toEqual(
          hp.operatorChargeTracks?.[povPlayer!.id],
        );
      },
      30_000,
    );
  });
});
