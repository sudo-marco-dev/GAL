import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer, type ServerInstance } from "../src/app.js";
import type { AdbRunner, DriveRunner } from "../src/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SAMPLES_DIR = path.resolve(__dirname, "../../../samples/raw_replays");

const HP_LARGE_FILE = "269549652__10557637236859886835__2026-12-15_14--45__59.bin"; // ~12.5 MB
const SND_FILE = "268500997__10557760381970539514__2026-12-15_13--56__59.bin";
const TRAIN_FILE = "271712512__10557769177756945862__2026-12-15_12--38__59.bin";

const HAS_SAMPLES =
  fs.existsSync(path.join(SAMPLES_DIR, HP_LARGE_FILE)) &&
  fs.existsSync(path.join(SAMPLES_DIR, SND_FILE)) &&
  fs.existsSync(path.join(SAMPLES_DIR, TRAIN_FILE));

// Minimal 1x1 PNG bytes
const VALID_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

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

function makeChunk(idx: number, tsSec: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setInt32(0, idx, true);
  view.setFloat32(4, tsSec, true);
  view.setUint32(8, payload.byteLength, true);
  out.set(payload, 12);
  return out;
}

function packSubpackets(subs: Uint8Array[]): Uint8Array {
  let total = 2;
  for (const s of subs) total += 2 + s.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out[0] = 0x2a;
  out[1] = subs.length;
  let off = 2;
  for (const s of subs) {
    view.setUint16(off, s.byteLength, true);
    off += 2;
    out.set(s, off);
    off += s.byteLength;
  }
  return out;
}

function buildSyntheticReplayBin(opts: {
  voiceUri?: string;
  mapId?: number;
  sessionId?: bigint;
  modeEnum?: number;
  playlistTag?: number;
  localPlayerId?: bigint;
  durationSec?: number;
  humanPlayers?: number;
  score?: [number, number];
}): Uint8Array {
  const f1 = protoVarint(1, 5002);
  const voiceBytes = new TextEncoder().encode(opts.voiceUri ?? "udp://sg.voice.gcloudcs.com:8700");
  const playerCount = opts.humanPlayers ?? 10;
  const half = Math.ceil(playerCount / 2);
  const rosterEntries: number[] = [];
  const subs: Uint8Array[] = [];
  for (let i = 0; i < playerCount; i++) {
    const rawTeam = i < half ? 1 : 2;
    const slot = i < half ? i : i - half;
    const uid = BigInt(10001 + i);
    const ign = `Player${i + 1}`;
    const ignBytes = new TextEncoder().encode(ign);
    const prof = protoBytes(2, ignBytes);
    const entry = [
      ...protoVarint(1, uid),
      ...protoVarint(2, rawTeam),
      ...protoVarint(3, slot),
      ...protoBytes(6, prof),
    ];
    rosterEntries.push(...protoBytes(6, entry));

    const eid = i + 1;
    const s04 = new Uint8Array(6 + ignBytes.byteLength + 1);
    const v04 = new DataView(s04.buffer);
    s04[0] = 0x04;
    v04.setUint32(1, eid, true);
    s04[5] = rawTeam;
    s04.set(ignBytes, 6);
    subs.push(s04);

    const uidBytes = new TextEncoder().encode(uid.toString());
    const sdb = new Uint8Array(10 + uidBytes.byteLength + 1);
    const vdb = new DataView(sdb.buffer);
    sdb[0] = 0xdb;
    vdb.setUint32(1, eid, true);
    sdb.set(uidBytes, 10);
    subs.push(sdb);
  }

  const [score0, score1] = opts.score ?? [250, 150];
  const s10 = new Uint8Array(3 + 2 * 6);
  const v10 = new DataView(s10.buffer);
  s10[0] = 0x10;
  v10.setUint16(1, 2, true);
  v10.setUint16(3, 0x010e, true);
  v10.setUint32(5, score0, true);
  v10.setUint16(9, 0x010f, true);
  v10.setUint32(11, score1, true);
  subs.push(s10);

  const f2 = [
    ...rosterEntries,
    ...protoVarint(7, opts.mapId ?? 269549652),
    ...protoVarint(12, opts.localPlayerId ?? 10001n),
    ...protoVarint(19, opts.sessionId ?? 9988776655n),
    ...protoBytes(23, voiceBytes),
    ...protoVarint(28, opts.modeEnum ?? 3),
    ...protoVarint(30, 1765800000000n),
    ...protoVarint(42, opts.playlistTag ?? 201101),
  ];
  const header = new Uint8Array([...protoBytes(1, f1), ...protoBytes(2, f2)]);
  const durSec = opts.durationSec ?? 360;
  const chunk = makeChunk(0, durSec > 1 ? 1 : durSec, packSubpackets(subs));
  const out = new Uint8Array(4 + header.byteLength + chunk.byteLength + 8);
  const view = new DataView(out.buffer);
  view.setUint32(0, header.byteLength, true);
  out.set(header, 4);
  out.set(chunk, 4 + header.byteLength);
  view.setUint32(4 + header.byteLength + chunk.byteLength, 0, true);
  view.setFloat32(4 + header.byteLength + chunk.byteLength + 4, durSec, true);
  return out;
}

function createMultipartPayload(
  fieldName: string,
  filename: string,
  content: Buffer | Uint8Array,
  extraFields?: Record<string, string>,
): { body: Buffer; contentType: string } {
  const boundary = "----CodmTestBoundary7MA4YWxkTrZu0gW";
  const parts: Buffer[] = [];

  if (extraFields) {
    for (const [k, v] of Object.entries(extraFields)) {
      parts.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
          "utf8",
        ),
      );
    }
  }

  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      "utf8",
    ),
  );
  parts.push(Buffer.from(content));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));

  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function createMultipartBulkPayload(
  files: Array<{ fieldName?: string; filename: string; content: Buffer | Uint8Array }>,
  extraFields?: Record<string, string>,
): { body: Buffer; contentType: string } {
  const boundary = "----CodmTestBulkBoundary7MA4YWxkTrZu0gW";
  const parts: Buffer[] = [];

  if (extraFields) {
    for (const [k, v] of Object.entries(extraFields)) {
      parts.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
          "utf8",
        ),
      );
    }
  }

  for (const file of files) {
    const fieldName = file.fieldName ?? "file";
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${file.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        "utf8",
      ),
    );
    parts.push(Buffer.from(file.content));
    parts.push(Buffer.from("\r\n", "utf8"));
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));

  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

describe("@codm/server API", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  async function createTestServer(opts?: {
    adbRunner?: AdbRunner;
    driveRunner?: DriveRunner;
  }): Promise<{
    app: ServerInstance;
    tempDir: string;
  }> {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codm-server-test-"));
    const app = await buildServer({
      dbPath: ":memory:",
      dataDir: tempDir,
      samplesDir: SAMPLES_DIR,
      adbRunner: opts?.adbRunner,
      driveRunner: opts?.driveRunner,
    });
    cleanups.push(async () => {
      await app.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });
    return { app, tempDir };
  }

  it("reports health and initializes node:sqlite schema", async () => {
    const { app } = await createTestServer();
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.dbReady).toBe(true);
    expect(body.nodeVersion).toBe(process.version);

    const tables = app.db.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "scrims",
        "replays",
        "replay_povs",
        "player_aliases",
        "map_calibrations",
        "annotations",
      ]),
    );
  });

  it.skipIf(!HAS_SAMPLES)(
    "uploads >10MB real .bin via multipart, deduplicates by SHA-256, excludes training/bots from overview by default",
    async () => {
      const { app } = await createTestServer();

      // 1. Create a scrim
      const scrimRes = await app.inject({
        method: "POST",
        url: "/api/scrims",
        payload: { name: "Week 1 Scrims", opponent: "Team Alpha" },
      });
      expect(scrimRes.statusCode).toBe(201);
      const scrimId = scrimRes.json().scrim.id as string;

      // 2. Upload > 10 MB Hardpoint sample (12.5 MB) via multipart/form-data
      const hpBuf = fs.readFileSync(path.join(SAMPLES_DIR, HP_LARGE_FILE));
      expect(hpBuf.byteLength).toBeGreaterThan(10 * 1024 * 1024);

      const mp = createMultipartPayload("file", HP_LARGE_FILE, hpBuf, { scrimId });
      const uploadRes = await app.inject({
        method: "POST",
        url: "/api/replays/upload",
        headers: { "content-type": mp.contentType },
        payload: mp.body,
      });
      expect(uploadRes.statusCode).toBe(201);
      const uploadBody = uploadRes.json();
      expect(uploadBody.duplicate).toBe(false);
      expect(uploadBody.summary.mode).toBe("hardpoint");
      expect(uploadBody.summary.scrimId).toBe(scrimId);
      const hpId = uploadBody.id as string;

      // 3. Re-uploading the exact same .bin deduplicates cleanly (HTTP 200, duplicate: true)
      const dupRes = await app.inject({
        method: "POST",
        url: `/api/replays/upload?filename=${encodeURIComponent(HP_LARGE_FILE)}`,
        headers: { "content-type": "application/octet-stream" },
        payload: hpBuf,
      });
      expect(dupRes.statusCode).toBe(200);
      expect(dupRes.json().duplicate).toBe(true);
      expect(dupRes.json().id).toBe(hpId);

      // 4. Upload SnD sample via application/octet-stream
      const sndBuf = fs.readFileSync(path.join(SAMPLES_DIR, SND_FILE));
      const sndRes = await app.inject({
        method: "POST",
        url: `/api/replays/upload?scrimId=${encodeURIComponent(scrimId)}`,
        headers: {
          "content-type": "application/octet-stream",
          "x-filename": SND_FILE,
        },
        payload: sndBuf,
      });
      expect(sndRes.statusCode).toBe(201);
      const sndId = sndRes.json().id as string;

      // 5. Reject Training sample (271712512) under custom-only scrim policy
      const trainBuf = fs.readFileSync(path.join(SAMPLES_DIR, TRAIN_FILE));
      const trainRes = await app.inject({
        method: "POST",
        url: "/api/replays/upload",
        headers: {
          "content-type": "application/octet-stream",
          "x-filename": TRAIN_FILE,
        },
        payload: trainBuf,
      });
      expect(trainRes.statusCode).toBe(400);
      expect(trainRes.json().code).toBe("NON_CUSTOM_ROOM_REJECTED");

      // 6. Overview contains only the 2 uploaded custom matches (excludes bots by default)
      const overviewDefault = await app.inject({
        method: "GET",
        url: "/api/analytics/overview",
      });
      expect(overviewDefault.statusCode).toBe(200);
      const ov = overviewDefault.json();
      expect(ov.matchCount).toBe(2);
      expect(ov.includeBots).toBe(false);
      expect(ov.modeBreakdown.some((m: { mode: string }) => m.mode === "training")).toBe(false);

      // Opponent filter works
      const overviewOpp = await app.inject({
        method: "GET",
        url: "/api/analytics/overview?opponent=Alpha",
      });
      expect(overviewOpp.statusCode).toBe(200);
      expect(overviewOpp.json().matchCount).toBe(2);

      // 7. Per-replay analytics for Hardpoint and SnD
      const hpAnalytics = await app.inject({
        method: "GET",
        url: `/api/analytics/replay/${hpId}`,
      });
      expect(hpAnalytics.statusCode).toBe(200);
      expect(hpAnalytics.json().mode).toBe("hardpoint");
      expect(hpAnalytics.json().hardpoint.rotations.length).toBeGreaterThanOrEqual(4);
      expect(hpAnalytics.json().gunfights.players.length).toBe(10);

      const sndAnalytics = await app.inject({
        method: "GET",
        url: `/api/analytics/replay/${sndId}`,
      });
      expect(sndAnalytics.statusCode).toBe(200);
      expect(sndAnalytics.json().mode).toBe("snd");
      expect(sndAnalytics.json().snd.rounds.length).toBe(15);

      // 8. Heatmap endpoint
      const heatmapRes = await app.inject({
        method: "POST",
        url: "/api/analytics/heatmap",
        payload: {
          replayIds: [hpId],
          kind: "deaths",
          epsM: 4.0,
          minPoints: 2,
        },
      });
      expect(heatmapRes.statusCode).toBe(200);
      expect(heatmapRes.json().kind).toBe("deaths");
      expect(heatmapRes.json().totalPoints).toBeGreaterThan(100);
      expect(heatmapRes.json().clusters.length).toBeGreaterThan(0);

      // 9. Scrim listing & update & replay patch & export/import
      const scrimsList = await app.inject({ method: "GET", url: "/api/scrims" });
      expect(scrimsList.statusCode).toBe(200);
      expect(scrimsList.json().scrims[0].replayCount).toBe(2);

      const patchReplayRes = await app.inject({
        method: "PATCH",
        url: `/api/replays/${hpId}`,
        payload: { notes: "VOD reviewed" },
      });
      expect(patchReplayRes.statusCode).toBe(200);
      expect(patchReplayRes.json().summary.notes).toBe("VOD reviewed");

      const exportRes = await app.inject({ method: "GET", url: "/api/replays/export" });
      expect(exportRes.statusCode).toBe(200);
      const bundle = exportRes.json();
      expect(bundle.version).toBe(1);
      expect(bundle.replays.length).toBe(2);

      const { app: app2 } = await createTestServer();
      const importRes = await app2.inject({
        method: "POST",
        url: "/api/replays/import",
        payload: bundle,
      });
      expect(importRes.statusCode).toBe(200);
      expect(importRes.json().imported.replays).toBe(2);
    },
    60_000,
  );

  it.skipIf(!HAS_SAMPLES)(
    "merges a secondary POV replay via POST /api/replays/:id/merge-pov",
    async () => {
      const { app } = await createTestServer();
      const hpBuf = fs.readFileSync(path.join(SAMPLES_DIR, HP_LARGE_FILE));

      const uploadRes = await app.inject({
        method: "POST",
        url: `/api/replays/upload?filename=${encodeURIComponent(HP_LARGE_FILE)}`,
        headers: { "content-type": "application/octet-stream" },
        payload: hpBuf,
      });
      expect(uploadRes.statusCode).toBe(201);
      const primaryId = uploadRes.json().id as string;
      const sessionId = BigInt(uploadRes.json().summary.matchSessionId);
      const mapId = Number(uploadRes.json().summary.mapId);

      // Build a valid secondary POV .bin sharing the same matchSessionId
      const secBin = buildSyntheticReplayBin({
        mapId,
        sessionId,
        localPlayerId: 999999n,
      });

      const mergeRes = await app.inject({
        method: "POST",
        url: `/api/replays/${primaryId}/merge-pov`,
        headers: { "content-type": "application/octet-stream" },
        payload: Buffer.from(secBin),
      });
      expect(mergeRes.statusCode).toBe(200);
      const mergeBody = mergeRes.json();
      expect(mergeBody.id).toBe(primaryId);
      expect(mergeBody.povs.length).toBe(1);
    },
  );

  it("supports mocked ADB status and sync for Garena default and Global secondary packages", async () => {
    const garenaBin = buildSyntheticReplayBin({
      playlistTag: 201101,
      voiceUri: "udp://sg.voice.gcloudcs.com:8700",
      sessionId: 111111n,
    });
    const rankedBin = buildSyntheticReplayBin({
      playlistTag: 400008,
      voiceUri: "udp://sg.voice.gcloudcs.com:8700",
      sessionId: 333333n,
    });
    const trainingBin = buildSyntheticReplayBin({
      playlistTag: 106101,
      modeEnum: 0,
      voiceUri: "udp://sg.voice.gcloudcs.com:8700",
      sessionId: 444444n,
    });
    const globalBin = buildSyntheticReplayBin({
      playlistTag: 201101,
      voiceUri: "udp://us.voice.activision.com:8700",
      sessionId: 222222n,
    });

    const listedPackages: string[] = [];
    const pulledFullPaths: string[] = [];
    const mockAdb: AdbRunner = {
      async devices() {
        return [{ serial: "emulator-5554", state: "device", model: "Pixel_8" }];
      },
      async listReplayFiles(packageName) {
        listedPackages.push(packageName);
        if (packageName === "com.garena.game.codm") {
          return [
            "/sdcard/Android/data/com.garena.game.codm/files/RecordFiles/HistoryFiles/garena_1.bin",
            "/sdcard/Android/data/com.garena.game.codm/files/RecordFiles/HistoryFiles/ranked_1.bin",
            "/sdcard/Android/data/com.garena.game.codm/files/RecordFiles/HistoryFiles/practice_1.bin",
          ];
        }
        return [
          "/sdcard/Android/data/com.activision.callofduty.shooter/files/RecordFiles/HistoryFiles/global_1.bin",
        ];
      },
      async pullReplayHeader(remotePath, maxBytes = 65_536) {
        const src = remotePath.includes("ranked")
          ? rankedBin
          : remotePath.includes("practice")
            ? trainingBin
            : remotePath.includes("garena")
              ? garenaBin
              : globalBin;
        return src.subarray(0, Math.min(maxBytes, src.byteLength));
      },
      async pullReplayFile(remotePath) {
        pulledFullPaths.push(remotePath);
        if (remotePath.includes("ranked")) return rankedBin;
        if (remotePath.includes("practice")) return trainingBin;
        return remotePath.includes("garena") ? garenaBin : globalBin;
      },
    };

    const { app } = await createTestServer({ adbRunner: mockAdb });

    const statusRes = await app.inject({ method: "GET", url: "/api/adb/status" });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().available).toBe(true);
    expect(statusRes.json().defaultPackage).toBe("com.garena.game.codm");
    expect(statusRes.json().devices).toHaveLength(1);

    // Default package sync -> com.garena.game.codm: pulls ONLY custom replay, skips ranked & practice at header!
    const syncDefault = await app.inject({
      method: "POST",
      url: "/api/adb/sync",
      payload: {},
    });
    expect(syncDefault.statusCode).toBe(200);
    expect(syncDefault.json().packageName).toBe("com.garena.game.codm");
    expect(syncDefault.json().readOnly).toBe(true);
    expect(syncDefault.json().customOnly).toBe(true);
    expect(syncDefault.json().found).toBe(3);
    expect(syncDefault.json().imported).toBe(1);
    expect(syncDefault.json().skippedRanked).toBe(1);
    expect(syncDefault.json().skippedTraining).toBe(1);
    expect(syncDefault.json().skippedNonCustom).toBe(2);
    expect(syncDefault.json().errors).toEqual([]);
    expect(syncDefault.json().replays[0].region).toBe("garena");
    expect(pulledFullPaths).toEqual([
      "/sdcard/Android/data/com.garena.game.codm/files/RecordFiles/HistoryFiles/garena_1.bin",
    ]);

    // Re-syncing deduplicates without re-pulling full file
    const syncDup = await app.inject({
      method: "POST",
      url: "/api/adb/sync",
      payload: {},
    });
    expect(syncDup.statusCode).toBe(200);
    expect(syncDup.json().imported).toBe(0);
    expect(syncDup.json().duplicates).toBe(1);
    expect(syncDup.json().skippedNonCustom).toBe(2);
    expect(pulledFullPaths).toHaveLength(1);

    // Secondary package sync -> com.activision.callofduty.shooter
    const syncGlobal = await app.inject({
      method: "POST",
      url: "/api/adb/sync",
      payload: { packageName: "com.activision.callofduty.shooter", serial: "emulator-5554" },
    });
    expect(syncGlobal.statusCode).toBe(200);
    expect(syncGlobal.json().packageName).toBe("com.activision.callofduty.shooter");
    expect(syncGlobal.json().imported).toBe(1);
    expect(syncGlobal.json().replays[0].region).toBe("global");

    expect(listedPackages).toEqual([
      "com.garena.game.codm",
      "com.garena.game.codm",
      "com.activision.callofduty.shooter",
    ]);
  });

  it("handles local user map image upload, rejects path traversal, persists 2-point affine calibration, and manages annotations CRUD", async () => {
    const { app } = await createTestServer();

    // Path traversal rejection -> 400
    const badMapRes1 = await app.inject({
      method: "POST",
      url: "/api/maps/..%2Fevil/image",
      headers: { "content-type": "image/png" },
      payload: VALID_PNG,
    });
    expect(badMapRes1.statusCode).toBe(400);

    const badMapRes2 = await app.inject({
      method: "POST",
      url: "/api/maps/bad.id/image",
      headers: { "content-type": "image/png" },
      payload: VALID_PNG,
    });
    expect(badMapRes2.statusCode).toBe(400);

    // Invalid image magic bytes -> 400
    const badImgBytes = await app.inject({
      method: "POST",
      url: "/api/maps/269549592/image",
      headers: { "content-type": "image/png" },
      payload: Buffer.from("not-an-image"),
    });
    expect(badImgBytes.statusCode).toBe(400);

    // Valid PNG upload -> 201 and GET returns image/png
    const mpImg = createMultipartPayload("file", "custom-map.png", VALID_PNG);
    const uploadImgRes = await app.inject({
      method: "POST",
      url: "/api/maps/269549592/image",
      headers: { "content-type": mpImg.contentType },
      payload: mpImg.body,
    });
    expect(uploadImgRes.statusCode).toBe(201);
    expect(uploadImgRes.json().imageFilename).toBe("269549592.png");

    const getImgRes = await app.inject({
      method: "GET",
      url: "/api/maps/269549592/image",
    });
    expect(getImgRes.statusCode).toBe(200);
    expect(getImgRes.headers["content-type"]).toBe("image/png");
    expect(Buffer.compare(getImgRes.rawPayload, VALID_PNG)).toBe(0);

    // Degenerate 2-point calibration (w1 === w2 and p1 === p2) -> 400
    const degenerateWorldCal = await app.inject({
      method: "PUT",
      url: "/api/maps/269549592/calibration",
      payload: {
        mode: "local_image",
        w1: { x: 10, z: 10 },
        w2: { x: 10, z: 10 },
        p1: { x: 100, y: 500 },
        p2: { x: 500, y: 100 },
        reflectZ: true,
      },
    });
    expect(degenerateWorldCal.statusCode).toBe(400);

    const degeneratePixelCal = await app.inject({
      method: "PUT",
      url: "/api/maps/269549592/calibration",
      payload: {
        mode: "local_image",
        w1: { x: -20, z: -10 },
        w2: { x: 20, z: 30 },
        p1: { x: 250, y: 250 },
        p2: { x: 250, y: 250 },
        reflectZ: true,
      },
    });
    expect(degeneratePixelCal.statusCode).toBe(400);

    // Singular direct affine matrix -> 400
    const singularCal = await app.inject({
      method: "PUT",
      url: "/api/maps/269549592/calibration",
      payload: {
        mode: "local_image",
        worldToPixel: [0, 0, 0, 0, 0, 0],
      },
    });
    expect(singularCal.statusCode).toBe(400);

    // 2-point affine calibration persistence
    const calRes = await app.inject({
      method: "PUT",
      url: "/api/maps/269549592/calibration",
      payload: {
        mode: "local_image",
        w1: { x: -20, z: -10 },
        w2: { x: 20, z: 30 },
        p1: { x: 100, y: 500 },
        p2: { x: 500, y: 100 },
        reflectZ: true,
        notes: "2-point calibrated",
      },
    });
    expect(calRes.statusCode).toBe(200);
    const cal = calRes.json().calibration;
    expect(cal.mode).toBe("local_image");
    const [a, b, , c, d] = cal.worldToPixel as number[];
    expect(a * d - b * c).toBeLessThan(0); // Z-reflected orientation preserved

    const getMapRes = await app.inject({
      method: "GET",
      url: "/api/maps/269549592",
    });
    expect(getMapRes.statusCode).toBe(200);
    expect(getMapRes.json().calibration.notes).toBe("2-point calibrated");
    expect(getMapRes.json().userImageUrl).toBe("/api/maps/269549592/image");

    // Upload synthetic replay for annotation CRUD
    const synthBuf = buildSyntheticReplayBin({});
    const upRes = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=synth.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(synthBuf),
    });
    expect(upRes.statusCode).toBe(201);
    const replayId = upRes.json().id as string;

    const createAnn = await app.inject({
      method: "POST",
      url: `/api/annotations/${replayId}`,
      payload: {
        roundLabel: "P1",
        tMs: 12500,
        kind: "arrow",
        geometry: {
          type: "arrow",
          from: { x: -12.5, z: 4.2 },
          to: { x: 8.0, z: -3.1 },
        },
        label: "Pinch route",
        color: "#22c55e",
      },
    });
    expect(createAnn.statusCode).toBe(201);
    const annId = createAnn.json().annotation.id as string;

    const listAnn = await app.inject({
      method: "GET",
      url: `/api/annotations/${replayId}`,
    });
    expect(listAnn.statusCode).toBe(200);
    expect(listAnn.json().annotations).toHaveLength(1);
    expect(listAnn.json().annotations[0].label).toBe("Pinch route");

    const delAnn = await app.inject({
      method: "DELETE",
      url: `/api/annotations/${replayId}/${annId}`,
    });
    expect(delAnn.statusCode).toBe(200);
    expect(delAnn.json().deleted).toBe(true);

    const listAnnAfter = await app.inject({
      method: "GET",
      url: `/api/annotations/${replayId}`,
    });
    expect(listAnnAfter.json().annotations).toHaveLength(0);
  });

  it("reports Drive status and imports local Drive-pulled .bin files with deduplication", async () => {
    const { app, tempDir } = await createTestServer();

    const statusRes = await app.inject({ method: "GET", url: "/api/drive/status" });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().folderId).toBe("1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq");

    const localPullDir = path.join(tempDir, "drive_pull");
    fs.mkdirSync(localPullDir, { recursive: true });
    fs.writeFileSync(path.join(localPullDir, "a.bin"), buildSyntheticReplayBin({ sessionId: 501n }));
    fs.writeFileSync(path.join(localPullDir, "b.bin"), buildSyntheticReplayBin({ sessionId: 502n }));

    const imp1 = await app.inject({
      method: "POST",
      url: "/api/drive/import-local",
      payload: { dir: localPullDir },
    });
    expect(imp1.statusCode).toBe(200);
    expect(imp1.json().imported).toBe(2);
    expect(imp1.json().duplicates).toBe(0);

    const imp2 = await app.inject({
      method: "POST",
      url: "/api/drive/import-local",
      payload: { dir: localPullDir },
    });
    expect(imp2.statusCode).toBe(200);
    expect(imp2.json().imported).toBe(0);
    expect(imp2.json().duplicates).toBe(2);
  });

  it("syncs remote Drive replays with mocked DriveRunner and exposes v2/v3 endpoints", async () => {
    const remoteBytes = HAS_SAMPLES
      ? new Uint8Array(fs.readFileSync(path.join(SAMPLES_DIR, SND_FILE)))
      : buildSyntheticReplayBin({ sessionId: 901n });

    const driveRunner: DriveRunner = {
      listBinFiles: async () => [{ id: "file-1", name: "scrim_sync.bin" }],
      downloadFile: async () => remoteBytes,
    };

    const { app } = await createTestServer({ driveRunner });

    const sync1 = await app.inject({
      method: "POST",
      url: "/api/drive/sync",
      payload: {},
    });
    expect(sync1.statusCode).toBe(200);
    expect(sync1.json().imported).toBe(1);
    const replayId = sync1.json().replays[0].id as string;

    const sync2 = await app.inject({
      method: "POST",
      url: "/api/drive/sync",
      payload: {},
    });
    expect(sync2.statusCode).toBe(200);
    expect(sync2.json().imported).toBe(0);
    expect(sync2.json().duplicates).toBe(1);

    // v2 Analytics: debrief, debrief markdown, utility, spawns, scouting
    const debriefRes = await app.inject({
      method: "GET",
      url: `/api/analytics/debrief/${replayId}`,
    });
    expect(debriefRes.statusCode).toBe(200);
    expect(debriefRes.json().debrief.whatWorked.length).toBeGreaterThan(0);

    const debriefMdRes = await app.inject({
      method: "GET",
      url: `/api/analytics/debrief/${replayId}?format=markdown`,
    });
    expect(debriefMdRes.statusCode).toBe(200);
    expect(debriefMdRes.body).toContain("## Match Rating Leaderboard");

    const utilRes = await app.inject({
      method: "GET",
      url: `/api/analytics/utility/${replayId}`,
    });
    expect(utilRes.statusCode).toBe(200);
    expect(utilRes.json().utility).toBeDefined();

    const multiUtil = await app.inject({ method: "GET", url: "/api/analytics/utility" });
    expect(multiUtil.statusCode).toBe(200);
    expect(multiUtil.json().replaysAnalyzed).toBe(1);

    const spawnsRes = await app.inject({
      method: "POST",
      url: "/api/analytics/spawns",
      payload: { timing: "all" },
    });
    expect(spawnsRes.statusCode).toBe(200);
    expect(spawnsRes.json().clusters).toBeDefined();

    const scoutRes = await app.inject({ method: "GET", url: "/api/analytics/scouting" });
    expect(scoutRes.statusCode).toBe(200);
    expect(scoutRes.json().totalMatches).toBeGreaterThanOrEqual(0);

    // v3 Objectives + Strats + Callouts + Mental Check-in
    const objCreate = await app.inject({
      method: "POST",
      url: "/api/objectives",
      payload: {
        title: "Keep untraded isolated deaths <= 35%",
        metricKey: "untraded_isolated_pct",
        targetValue: 35,
        comparator: "lte",
        scopeMode: "all",
      },
    });
    expect(objCreate.statusCode).toBe(201);
    const objId = objCreate.json().objective.id as string;
    expect(objCreate.json().objective.evaluatedMaps).toBeGreaterThanOrEqual(1);

    const objList = await app.inject({ method: "GET", url: "/api/objectives" });
    expect(objList.statusCode).toBe(200);
    expect(objList.json().objectives).toHaveLength(1);

    const stratRes = await app.inject({
      method: "POST",
      url: "/api/strats",
      payload: {
        mapId: "268500997",
        mode: "snd",
        title: "A Split Post-Plant",
        side: "ATK",
        tags: ["default", "smoke"],
        strokes: [{ kind: "arrow", from: { x: 0, z: 0 }, to: { x: 10, z: -10 } }],
      },
    });
    expect(stratRes.statusCode).toBe(201);
    const stratsList = await app.inject({ method: "GET", url: "/api/strats?mapId=268500997" });
    expect(stratsList.json().strats).toHaveLength(1);

    const calloutRes = await app.inject({
      method: "POST",
      url: "/api/callouts",
      payload: { mapId: "268500997", name: "Wine", x: 12.5, z: -8.2 },
    });
    expect(calloutRes.statusCode).toBe(201);
    expect((await app.inject({ method: "GET", url: "/api/callouts?mapId=268500997" })).json().callouts).toHaveLength(1);

    const today = new Date().toISOString().slice(0, 10);
    const mentalRes = await app.inject({
      method: "POST",
      url: "/api/mental",
      payload: { loggedDate: today, energy: 8, sleep: 8, stress: 3, mood: 9, notes: "Sharp scrims" },
    });
    expect(mentalRes.statusCode).toBe(201);
    const mentalGet = await app.inject({ method: "GET", url: "/api/mental" });
    expect(mentalGet.statusCode).toBe(200);
    expect(mentalGet.json().rolling7d.daysLogged).toBe(1);

    const delObj = await app.inject({ method: "DELETE", url: `/api/objectives/${objId}` });
    expect(delObj.json().deleted).toBe(true);
  });

  it("serves blueprint, tactical, and ingame PNG assets and persists zoneOverrides transform metadata", async () => {
    const { app } = await createTestServer();

    for (const url of [
      "/maps/scene-269549592.png",
      "/maps/tactical/scene-269549592.png",
      "/maps/ingame/scene-269549592.png",
    ]) {
      const pngRes = await app.inject({ method: "GET", url });
      expect(pngRes.statusCode).toBe(200);
      expect(pngRes.headers["content-type"]).toContain("image/png");
      expect(Array.from(pngRes.rawPayload.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }

    const saveCalRes = await app.inject({
      method: "PUT",
      url: "/api/maps/269549592/calibration",
      payload: {
        mode: "tactical",
        worldToPixel: [0, 12.4, 1560, 12.4, 0, 1148],
        reflectZ: true,
        transform: {
          presetSlug: "takeoff",
          imageStyle: "tactical",
          opacity: 0.9,
          contrast: 1.1,
          mirrorX: false,
          zoneOverrides: [
            { id: "hp-0", label: "P1", x: -12.5, z: -45.3, widthM: 12, depthM: 12 },
          ],
        },
        notes: "Preset alignment with P1 nudge",
      },
    });
    expect(saveCalRes.statusCode).toBe(200);
    expect(saveCalRes.json().calibration.mode).toBe("tactical");
    expect(saveCalRes.json().calibration.transform.imageStyle).toBe("tactical");
    expect(saveCalRes.json().calibration.transform.zoneOverrides).toHaveLength(1);

    const getMapRes = await app.inject({
      method: "GET",
      url: "/api/maps/269549592",
    });
    expect(getMapRes.statusCode).toBe(200);
    expect(getMapRes.json().calibration.mode).toBe("tactical");
    expect(getMapRes.json().calibration.transform.zoneOverrides[0].label).toBe("P1");
  });

  it("rejects ranked .bin uploads cleanly, purges legacy non-custom rows, and returns v5 replay telemetry", async () => {
    const { app } = await createTestServer();
    const customBuf = buildSyntheticReplayBin({ playlistTag: 201101, mapId: 269549600, sessionId: 111n });
    const rankedBuf = buildSyntheticReplayBin({ playlistTag: 400008, mapId: 269549600, sessionId: 222n });

    const upCustom = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=custom_summit.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(customBuf),
    });
    expect(upCustom.statusCode).toBe(201);
    expect(upCustom.json().summary.roomType).toBe("custom");

    const upRanked = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=ranked_summit.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(rankedBuf),
    });
    expect(upRanked.statusCode).toBe(400);
    expect(upRanked.json().code).toBe("NON_CUSTOM_ROOM_REJECTED");

    app.db.upsertReplay(
      {
        id: "legacy-ranked",
        sha256: "sha-legacy-ranked",
        filename: "legacy_ranked.bin",
        rawPath: "nonexistent-ranked.bin",
        region: "garena",
        packageName: "com.garena.game.codm",
        matchSessionId: "legacy-ranked-sess",
        recordedAt: Date.now() - 5000,
        mapId: 269549600,
        mapName: "Summit",
        mode: "hardpoint",
        roomType: "ranked",
        durationMs: 300_000,
        scoreTeam0: 250,
        scoreTeam1: 200,
        scrimId: null,
        notes: null,
        createdAt: Date.now() - 5000,
      },
      {
        ...upCustom.json().summary,
        id: "legacy-ranked",
        sha256: "sha-legacy-ranked",
        roomType: "ranked",
      },
      {
        meta: {
          replayHash: "sha-legacy-ranked",
          matchSessionId: "legacy-ranked-sess",
          region: "garena",
          recordedAt: Date.now() - 5000,
          mapId: 269549600,
          mapName: "Summit",
          mode: "hardpoint",
          roomType: "ranked",
          durationMs: 300_000,
          finalScore: [250, 200],
          povPlayerIds: [],
          formatVersion: 5002,
          bounds: { minX: -50, maxX: 50, minY: 0, maxY: 10, minZ: -50, maxZ: 50 },
        },
        players: [],
        ticks: [],
        events: [],
        rounds: [],
        utilityProjectiles: [],
        loadoutPresets: [],
      },
    );

    const purgeRes = await app.inject({ method: "POST", url: "/api/replays/purge-non-custom" });
    expect(purgeRes.statusCode).toBe(200);
    expect(purgeRes.json().deletedReplays).toBe(1);

    const listAll = await app.inject({ method: "GET", url: "/api/replays" });
    expect(listAll.json().replays).toHaveLength(1);
    expect(listAll.json().replays[0].roomType).toBe("custom");

    const ovCustom = await app.inject({ method: "GET", url: "/api/analytics/overview?roomType=custom&includeBots=true" });
    expect(ovCustom.statusCode).toBe(200);
    expect(ovCustom.json().roomCounts).toEqual({ custom: 1, ranked: 0, training: 0 });
    expect(ovCustom.json().matchCount).toBe(1);

    const replayAnalytics = await app.inject({
      method: "GET",
      url: `/api/analytics/replay/${upCustom.json().id}`,
    });
    expect(replayAnalytics.statusCode).toBe(200);
    expect(replayAnalytics.json().mapControl).toBeDefined();
    expect(replayAnalytics.json().rating).toBeDefined();

    const mDebriefUs = await app.inject({ method: "GET", url: `/api/analytics/debrief/${upCustom.json().id}` });
    expect(mDebriefUs.statusCode).toBe(200);
    expect(mDebriefUs.json().debrief.teamBrief).toBeDefined();
    expect(Array.isArray(mDebriefUs.json().debrief.playerCards)).toBe(true);

    const mDebriefOpp = await app.inject({
      method: "GET",
      url: `/api/analytics/debrief/${upCustom.json().id}?focusSide=opponent`,
    });
    expect(mDebriefOpp.statusCode).toBe(200);
    expect(mDebriefOpp.json().debrief.focusTeam).not.toBe(mDebriefUs.json().debrief.focusTeam);

    // Dark-theme HTML, PDF & PNG export test
    const pdfRes = await app.inject({
      method: "POST",
      url: "/api/analytics/debrief/pdf",
      payload: {
        kind: "match",
        preset: "one_page",
        replayId: upCustom.json().id,
      },
    });
    expect([200, 501]).toContain(pdfRes.statusCode);
    if (pdfRes.statusCode === 200) {
      expect(pdfRes.headers["content-type"]).toContain("application/pdf");
      expect(pdfRes.rawPayload.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    }

    const pngRes = await app.inject({
      method: "POST",
      url: "/api/analytics/debrief/png",
      payload: {
        kind: "match",
        preset: "one_page",
        replayId: upCustom.json().id,
      },
    });
    expect([200, 501]).toContain(pngRes.statusCode);
    if (pngRes.statusCode === 200) {
      expect(pngRes.headers["content-type"]).toContain("image/png");
      expect(pngRes.rawPayload.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    }

    const chunksRes = await app.inject({
      method: "POST",
      url: "/api/analytics/debrief/png-chunks",
      payload: {
        kind: "match",
        preset: "full",
        replayId: upCustom.json().id,
      },
    });
    expect([200, 501]).toContain(chunksRes.statusCode);
    if (chunksRes.statusCode === 200) {
      const chBody = chunksRes.json() as {
        total: number;
        chunks: Array<{ width: number; height: number; base64: string; mimeType: string }>;
      };
      expect(chBody.total).toBeGreaterThanOrEqual(2);
      for (const ch of chBody.chunks) {
        expect(ch.mimeType).toBe("image/png");
        expect(Math.max(ch.width, ch.height)).toBeLessThanOrEqual(2048);
        expect(Buffer.from(ch.base64, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      }
    }
  });

  it("bulk-uploads multiple .bin files via POST /api/replays/upload-bulk, deduplicates, and isolates per-file errors", async () => {
    const { app } = await createTestServer();
    const scrimRes = await app.inject({
      method: "POST",
      url: "/api/scrims",
      payload: { name: "Bulk Scrim", opponent: "Team Beta" },
    });
    const scrimId = scrimRes.json().scrim.id as string;

    const bin1 = buildSyntheticReplayBin({ sessionId: 7001n, mapId: 269549600 });
    const bin2 = buildSyntheticReplayBin({ sessionId: 7002n, mapId: 269549652 });
    const badBin = Buffer.from("not-a-valid-replay");

    const mp1 = createMultipartBulkPayload(
      [
        { filename: "match1.bin", content: bin1 },
        { filename: "match2.bin", content: bin2 },
        { filename: "corrupt.bin", content: badBin },
      ],
      { scrimId },
    );

    const res1 = await app.inject({
      method: "POST",
      url: "/api/replays/upload-bulk",
      headers: { "content-type": mp1.contentType },
      payload: mp1.body,
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json();
    expect(body1.total).toBe(3);
    expect(body1.imported).toBe(2);
    expect(body1.duplicates).toBe(0);
    expect(body1.errors).toHaveLength(1);
    expect(body1.errors[0].file).toBe("corrupt.bin");
    expect(body1.replays).toHaveLength(2);
    expect(body1.replays.every((r: { scrimId: string | null }) => r.scrimId === scrimId)).toBe(true);

    // Re-uploading the valid files deduplicates cleanly
    const mp2 = createMultipartBulkPayload([
      { filename: "match1.bin", content: bin1 },
      { filename: "match2.bin", content: bin2 },
    ]);
    const res2 = await app.inject({
      method: "POST",
      url: "/api/replays/upload-bulk",
      headers: { "content-type": mp2.contentType },
      payload: mp2.body,
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().imported).toBe(0);
    expect(res2.json().duplicates).toBe(2);
    expect(res2.json().errors).toHaveLength(0);
  });

  it("imports nested .bin folders recursively and extracts folder IDs from Drive URLs", async () => {
    const seenFolderIds: string[] = [];
    const driveRunner: DriveRunner = {
      listBinFiles: async (folderId: string) => {
        seenFolderIds.push(folderId);
        return [{ id: "file-url-1", name: "url_sync.bin" }];
      },
      downloadFile: async () => buildSyntheticReplayBin({ sessionId: 8801n }),
    };

    const { app, tempDir } = await createTestServer({ driveRunner });

    const nestedDir = path.join(tempDir, "nested_bins", "day1", "sub");
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, "nested_a.bin"), buildSyntheticReplayBin({ sessionId: 8802n }));
    fs.writeFileSync(path.join(tempDir, "nested_bins", "ignore.txt"), "ignore");

    const localRes = await app.inject({
      method: "POST",
      url: "/api/drive/import-local",
      payload: { dir: path.join(tempDir, "nested_bins") },
    });
    expect(localRes.statusCode).toBe(200);
    expect(localRes.json().found).toBe(1);
    expect(localRes.json().imported).toBe(1);

    const driveRes = await app.inject({
      method: "POST",
      url: "/api/drive/sync",
      payload: { folderId: "https://drive.google.com/drive/folders/14h4fPpunVfEkcAUzM64PxpbjUsHZRizs?usp=sharing" },
    });
    expect(driveRes.statusCode).toBe(200);
    expect(driveRes.json().folderId).toBe("14h4fPpunVfEkcAUzM64PxpbjUsHZRizs");
    expect(driveRes.json().imported).toBe(1);
    expect(seenFolderIds).toEqual(["14h4fPpunVfEkcAUzM64PxpbjUsHZRizs"]);
  });

  it("populates replay_analytics_cache on ingest, backfills missing cache rows lazily, and scopes analytics by teamTag", async () => {
    const { app } = await createTestServer();

    const s1 = await app.inject({
      method: "POST",
      url: "/api/scrims",
      payload: { name: "Main Team Scrim", opponent: "Alpha", teamTag: "MainRoster" },
    });
    const s2 = await app.inject({
      method: "POST",
      url: "/api/scrims",
      payload: { name: "Academy Scrim", opponent: "Beta", teamTag: "Academy" },
    });
    const scrim1 = s1.json().scrim.id as string;
    const scrim2 = s2.json().scrim.id as string;

    const b1 = buildSyntheticReplayBin({ sessionId: 9101n, mapId: 269549600, playlistTag: 201101 });
    const b2 = buildSyntheticReplayBin({ sessionId: 9102n, mapId: 269549652, playlistTag: 201101 });

    const up1 = await app.inject({
      method: "POST",
      url: `/api/replays/upload?filename=main.bin&scrimId=${encodeURIComponent(scrim1)}`,
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(b1),
    });
    const id1 = up1.json().id as string;

    await app.inject({
      method: "POST",
      url: `/api/replays/upload?filename=acad.bin&scrimId=${encodeURIComponent(scrim2)}`,
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(b2),
    });

    // Verify replay_analytics_cache populated on ingest
    const cachedCount = app.db.db
      .prepare("SELECT COUNT(*) AS cnt FROM replay_analytics_cache")
      .get() as { cnt: number };
    expect(cachedCount.cnt).toBe(2);

    // Delete one cache row to verify lazy backfill works transparently
    app.db.db.prepare("DELETE FROM replay_analytics_cache WHERE replay_id = ?").run(id1);

    const teamsRes = await app.inject({ method: "GET", url: "/api/teams" });
    expect(teamsRes.statusCode).toBe(200);
    expect(teamsRes.json().teams).toEqual(["Academy", "MainRoster"]);

    const ovMain = await app.inject({
      method: "GET",
      url: "/api/analytics/overview?teamTag=MainRoster&includeBots=true",
    });
    expect(ovMain.statusCode).toBe(200);
    expect(ovMain.json().matchCount).toBe(1);

    const ovMainHumanOnly = await app.inject({
      method: "GET",
      url: "/api/analytics/overview?teamTag=MainRoster",
    });
    expect(ovMainHumanOnly.statusCode).toBe(200);
    // Backfilled cache row should now exist again
    const refilled = app.db.db
      .prepare("SELECT COUNT(*) AS cnt FROM replay_analytics_cache WHERE replay_id = ?")
      .get(id1) as { cnt: number };
    expect(refilled.cnt).toBe(1);
  });

  it("orients win rates & map groups around active IGN/Roster, resolves Summit 268501024, and deduplicates Raid alternates", async () => {
    const { app } = await createTestServer();
    const now = Date.now();

    const makeFixture = (opts: {
      id: string;
      mapId: number;
      mapName: string;
      mode: "hardpoint" | "snd" | "control";
      score: [number, number];
      povId: string;
      players: Array<{ id: string; ign: string; team: 0 | 1 }>;
    }) => {
      const summary = {
        id: opts.id,
        sha256: `sha-${opts.id}`,
        filename: `${opts.id}.bin`,
        region: "garena" as const,
        packageName: "com.garena.game.codm",
        matchSessionId: opts.id,
        recordedAt: now,
        mapId: opts.mapId,
        mapName: opts.mapName,
        mode: opts.mode,
        roomType: "custom" as const,
        durationMs: 600000,
        finalScore: opts.score,
        scrimId: null,
        notes: null,
        povPlayerIds: [opts.povId],
        players: opts.players.map((p) => ({
          id: p.id,
          ign: p.ign,
          team: p.team,
          isBot: false,
          isSpectator: false,
          isPov: p.id === opts.povId,
          kills: 20,
          deaths: 15,
          assists: 5,
          score: 2500,
          damage: 2400,
        })),
        roundsCount: 1,
        killsCount: 40,
        createdAt: now,
      };
      const replay = {
        schemaVersion: 1 as const,
        parserPlugin: "codm-core-v1",
        meta: {
          replayHash: `sha-${opts.id}`,
          matchSessionId: opts.id,
          region: "garena" as const,
          recordedAt: now,
          mapId: opts.mapId,
          mapName: opts.mapName,
          mode: opts.mode,
          roomType: "custom" as const,
          durationMs: 600000,
          finalScore: opts.score,
          povPlayerIds: [opts.povId],
          formatVersion: 5002,
          bounds: { minX: -50, maxX: 50, minY: 0, maxY: 10, minZ: -50, maxZ: 50 },
        },
        players: opts.players.map((p, idx) => ({
          id: p.id,
          entityId: 10000 + idx,
          ign: p.ign,
          team: p.team,
          slot: idx,
          isBot: false,
          isPov: p.id === opts.povId,
          weaponLoadouts: [],
          stats: { kills: 20, deaths: 15, assists: 5, score: 2500, damage: 2400, objectiveTicks: 10 },
        })),
        ticks: [],
        events: [],
        rounds: [],
        utilityProjectiles: [],
        loadoutPresets: [],
      };
      app.db.upsertReplay(
        {
          id: opts.id,
          sha256: `sha-${opts.id}`,
          filename: `${opts.id}.bin`,
          rawPath: `${opts.id}.bin`,
          region: "garena",
          packageName: "com.garena.game.codm",
          matchSessionId: opts.id,
          recordedAt: now,
          mapId: opts.mapId,
          mapName: opts.mapName,
          mode: opts.mode,
          roomType: "custom",
          durationMs: 600000,
          scoreTeam0: opts.score[0],
          scoreTeam1: opts.score[1],
          scrimId: null,
          notes: null,
          createdAt: now,
        },
        summary,
        replay,
      );
    };

    // Match 1: Opponent POV (AG Vin on T0) won 250-84 on Raid Control (270139414); AE V0ID RV + sub cleira. are on T1 (LOSS)
    makeFixture({
      id: "m-raid-ctrl",
      mapId: 270139414,
      mapName: "Raid",
      mode: "control",
      score: [250, 84],
      povId: "opp-pov",
      players: [
        { id: "opp-pov", ign: "AG Vin", team: 0 },
        { id: "void-uid", ign: "AE V0ID RV", team: 1 },
        { id: "sub-uid", ign: "cleira.", team: 1 },
      ],
    });
    // Match 2: Raid S&D (268501014) won by Team 0 where AE V0ID RV + sub are on Team 0 (WIN)
    makeFixture({
      id: "m-raid-snd",
      mapId: 268501014,
      mapName: "Raid",
      mode: "snd",
      score: [9, 6],
      povId: "void-uid",
      players: [
        { id: "void-uid", ign: "AE V0ID RV", team: 0 },
        { id: "sub-uid", ign: "cleira.", team: 0 },
        { id: "other-opp", ign: "Enemy1", team: 1 },
      ],
    });
    // Match 3: Summit S&D using alternate mapId 268501024 played by another team (neither void nor sub)
    makeFixture({
      id: "m-summit-alt",
      mapId: 268501024,
      mapName: "Map #268501024",
      mode: "snd",
      score: [9, 4],
      povId: "stranger-uid",
      players: [
        { id: "stranger-uid", ign: "Stranger", team: 0 },
        { id: "stranger-opp", ign: "StrangerOpp", team: 1 },
      ],
    });

    // Summit 268501024 should resolve cleanly to "Summit"
    const allRep = await app.inject({ method: "GET", url: "/api/replays" });
    expect(allRep.statusCode).toBe(200);
    const summitRow = allRep.json().replays.find((r: { id: string }) => r.id === "m-summit-alt");
    expect(summitRow.mapName).toBe("Summit");

    // Set perspective to AE V0ID RV and create a combined roster (void + clanless sub)
    const perspRes = await app.inject({
      method: "PUT",
      url: "/api/perspective",
      payload: { playerId: "void-uid" },
    });
    expect(perspRes.statusCode).toBe(200);

    const rosterRes = await app.inject({
      method: "POST",
      url: "/api/rosters",
      payload: {
        name: "AE + Subs",
        anchorPlayerId: "void-uid",
        memberIds: ["void-uid", "sub-uid"],
        isDefault: true,
      },
    });
    expect(rosterRes.statusCode).toBe(201);
    const rosterId = rosterRes.json().roster.id as string;

    // Filtering by combined roster matches ONLY m-raid-ctrl and m-raid-snd, with m-raid-ctrl oriented to team 1 (LOSS)
    const rosterOverview = await app.inject({
      method: "GET",
      url: `/api/analytics/overview?teamTag=${encodeURIComponent(`roster:${rosterId}`)}`,
    });
    expect(rosterOverview.statusCode).toBe(200);
    const ov = rosterOverview.json();
    expect(ov.matchCount).toBe(2);
    expect(ov.wins).toBe(1);
    expect(ov.losses).toBe(1);
    expect(ov.winRate).toBe(50);
    // Raid alternates (270139414 + 268501014) should be grouped into a single mapBreakdown entry
    expect(ov.mapBreakdown).toHaveLength(1);
    expect(ov.mapBreakdown[0].mapName).toBe("Raid");
    expect(ov.mapBreakdown[0].matches).toBe(2);

    // Custom map display name endpoint should persist cleanly
    const renameRes = await app.inject({
      method: "PATCH",
      url: "/api/maps/268501042",
      payload: { displayName: "Standoff Alt" },
    });
    expect(renameRes.statusCode).toBe(200);
    expect(renameRes.json().displayName).toBe("Standoff Alt");

    // GSN-parity Debrief, My Stats, Session Reviews & 15-metric Objectives
    const debSessions = await app.inject({
      method: "GET",
      url: "/api/analytics/debrief/sessions?roomType=custom",
    });
    expect(debSessions.statusCode).toBe(200);
    expect(debSessions.json().sessions.length).toBeGreaterThanOrEqual(1);
    const firstSessKey = debSessions.json().sessions[0].sessionKey as string;

    const debSession = await app.inject({
      method: "GET",
      url: `/api/analytics/debrief/session?sessionKey=${encodeURIComponent(firstSessKey)}&focusPlayerId=void-uid`,
    });
    expect(debSession.statusCode).toBe(200);
    expect(debSession.json().debrief.mapsCount).toBeGreaterThanOrEqual(1);

    const revCreate = await app.inject({
      method: "POST",
      url: "/api/reviews",
      payload: {
        sessionKey: firstSessKey,
        reviewerName: "Coach",
        focusPlayerId: "void-uid",
        stars: 4,
        comms: 5,
        teamwork: 4,
        mental: 4,
        aim: 3,
        notes: "Good rotations on hill 2",
      },
    });
    expect(revCreate.statusCode).toBe(201);
    const revId = revCreate.json().review.id as string;

    const revList = await app.inject({
      method: "GET",
      url: `/api/reviews?sessionKey=${encodeURIComponent(firstSessKey)}`,
    });
    expect(revList.statusCode).toBe(200);
    expect(revList.json().reviews.length).toBe(1);

    const newObjRes = await app.inject({
      method: "POST",
      url: "/api/objectives",
      payload: {
        title: "Keep sprinting deaths low",
        metricKey: "caught_sprinting_pct",
        targetValue: 18,
        comparator: "lte",
        scopeMode: "all",
      },
    });
    expect(newObjRes.statusCode).toBe(201);
    expect(newObjRes.json().objective.evaluatedMaps).toBeGreaterThanOrEqual(1);

    const myStatsRes = await app.inject({
      method: "GET",
      url: "/api/analytics/my-stats?playerId=void-uid&roomType=custom",
    });
    expect(myStatsRes.statusCode).toBe(200);
    expect(myStatsRes.json().profile.focusPlayerId).toBe("void-uid");
    expect(myStatsRes.json().profile.totals.maps).toBe(2);

    const revDel = await app.inject({ method: "DELETE", url: `/api/reviews/${revId}` });
    expect(revDel.statusCode).toBe(200);
  });

  it("auto-merges secondary POV replays sharing matchSessionId on upload", async () => {
    const { app } = await createTestServer();
    const binA = buildSyntheticReplayBin({
      sessionId: 888999777n,
      localPlayerId: 10001n,
    });
    const binB = buildSyntheticReplayBin({
      sessionId: 888999777n,
      localPlayerId: 20002n,
    });

    const upA = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=povA.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(binA),
    });
    expect(upA.statusCode).toBe(201);
    expect(upA.json().merged).toBe(false);
    const primaryId = upA.json().id as string;

    const upB = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=povB.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(binB),
    });
    expect(upB.statusCode).toBe(201);
    expect(upB.json().merged).toBe(true);
    expect(upB.json().id).toBe(primaryId);

    const listRes = await app.inject({ method: "GET", url: "/api/replays?includeTraining=true" });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().replays).toHaveLength(1);

    // Reject import-local directories outside samples/ and data/ (AUD-011)
    const outsideDir = os.tmpdir();
    const blockedRes = await app.inject({
      method: "POST",
      url: "/api/drive/import-local",
      payload: { dir: outsideDir },
    });
    expect(blockedRes.statusCode).toBe(403);
  });

  it("stores .crep columnar files with empty parsed_json, bulk-parses in parallel, and serves fast debrief/sessions", async () => {
    const { app, tempDir } = await createTestServer();
    const binA = buildSyntheticReplayBin({ sessionId: 55112233n, localPlayerId: 3001n });
    const binB = buildSyntheticReplayBin({ sessionId: 55112244n, localPlayerId: 3002n });

    // Single upload creates .crep on disk and clears parsed_json
    const single = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=crep-check.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(binA),
    });
    expect(single.statusCode).toBe(201);
    const idA = single.json().id as string;

    const rowA = app.db.db
      .prepare("SELECT crep_path, parsed_json FROM replays WHERE id = ?")
      .get(idA) as { crep_path: string | null; parsed_json: string };
    expect(rowA.crep_path).toBeTruthy();
    expect(fs.existsSync(rowA.crep_path!)).toBe(true);
    expect(rowA.parsed_json).toBe("");
    expect(rowA.crep_path!).toContain(path.join(tempDir, "parsed"));

    // GET /api/replays/:id hydrates cleanly from .crep
    const detail = await app.inject({ method: "GET", url: `/api/replays/${idA}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().metaRow.crepPath).toBe(rowA.crep_path);
    expect(detail.json().replay.meta.mapId).toBeGreaterThan(0);

    // Parallel bulk upload on 2+ buffers (1 duplicate + 1 new)
    const boundary = "----crepBulkBoundary";
    const partA = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="dup.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      Buffer.from(binA),
      Buffer.from("\r\n"),
    ]);
    const partB = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="second.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      Buffer.from(binB),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const bulk = await app.inject({
      method: "POST",
      url: "/api/replays/upload-bulk",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([partA, partB]),
    });
    expect(bulk.statusCode).toBe(200);
    const bulkBody = bulk.json();
    expect(bulkBody.duplicates).toBe(1);
    expect(bulkBody.imported).toBe(1);

    // Fast summary-only debrief/sessions route
    const t0 = performance.now();
    const sessRes = await app.inject({
      method: "GET",
      url: "/api/analytics/debrief/sessions?roomType=all",
    });
    expect(sessRes.statusCode).toBe(200);
    expect(performance.now() - t0).toBeLessThan(250);
  });

  it("serves Version 1 1:1 maps, ZIP export pack, and persists Point Geometry Studio polygons", async () => {
    const { app } = await createTestServer();

    const v1ImgRes = await app.inject({ method: "GET", url: "/maps/v1/arsenal.png" });
    expect(v1ImgRes.statusCode).toBe(200);
    expect(v1ImgRes.headers["content-type"]).toContain("image/png");
    expect(Array.from(v1ImgRes.rawPayload.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const zipRes = await app.inject({ method: "GET", url: "/api/maps/v1/export.zip" });
    expect(zipRes.statusCode).toBe(200);
    expect(zipRes.headers["content-type"]).toContain("application/zip");
    expect(Array.from(zipRes.rawPayload.subarray(0, 2))).toEqual([0x50, 0x4b]);

    const putRes = await app.inject({
      method: "PUT",
      url: "/api/maps/arsenal/point-geometry",
      payload: {
        shapes: [
          {
            id: "p1-custom",
            label: "P1",
            kind: "hardpoint",
            shape: "polygon",
            polygon: [
              { x: -10, z: -5 },
              { x: 0, z: -5 },
              { x: 0, z: 5 },
              { x: -10, z: 5 },
            ],
            pixelPolygon: [
              { x: 940, y: 960 },
              { x: 1020, y: 960 },
              { x: 1020, y: 1040 },
              { x: 940, y: 1040 },
            ],
            center: { x: -5, z: 0 },
          },
        ],
        fittedMatrix: [-0.15, -7.8, 960, -8.0, 0.14, 987],
        smoothWarpAnchors: [{ wx: -5, wz: 0, weightX: 1.5, weightY: -1.2, sigmaM: 28 }],
        useLocalWarp: true,
        pins: [{ label: "P1", kind: "hardpoint", pixel: { x: 980, y: 1000 } }],
        applyToReplays: true,
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().record.shapes).toHaveLength(1);
    expect(putRes.json().record.pins).toHaveLength(1);
    expect(putRes.json().updatedCalibrations).toBeGreaterThanOrEqual(1);

    const getRes = await app.inject({ method: "GET", url: "/api/maps/arsenal/point-geometry" });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().record.shapes[0].label).toBe("P1");
    expect(getRes.json().record.shapes[0].pixelPolygon).toHaveLength(4);
    expect(getRes.json().record.pins[0]).toEqual({
      label: "P1",
      kind: "hardpoint",
      pixel: { x: 980, y: 1000 },
    });

    const calRes = await app.inject({ method: "GET", url: "/api/maps/269549672" });
    expect(calRes.statusCode).toBe(200);
    expect(calRes.json().calibration.mode).toBe("tactical");
    expect(calRes.json().calibration.transform.mirrorReplayX).toBe(false);
    expect(calRes.json().calibration.transform.useLocalWarp).toBe(true);
    expect(calRes.json().calibration.transform.zoneOverrides[0].id).toBe("hp-1");

    const guideRes = await app.inject({ method: "GET", url: "/api/maps/arsenal/guide-cloud" });
    expect(guideRes.statusCode).toBe(200);
    expect(guideRes.json().hasTelemetry).toBe(true);
    const p1Anchor = (guideRes.json().anchors as Array<{ label: string; polygon?: unknown[] }>).find(
      (a) => a.label === "P1",
    );
    expect(p1Anchor?.polygon?.length).toBeGreaterThanOrEqual(4);

    // POST /api/maps/:slug/v1-drawn must preserve pins, fittedMatrix, smoothWarpAnchors, and useLocalWarp
    const drawnRes = await app.inject({
      method: "POST",
      url: "/api/maps/arsenal/v1-drawn",
      headers: { "content-type": "image/png" },
      payload: VALID_PNG,
    });
    expect(drawnRes.statusCode).toBe(201);
    expect(drawnRes.json().record.pins).toHaveLength(1);
    expect(drawnRes.json().record.fittedMatrix).toEqual([-0.15, -7.8, 960, -8.0, 0.14, 987]);
    expect(drawnRes.json().record.smoothWarpAnchors).toHaveLength(1);
    expect(drawnRes.json().record.useLocalWarp).toBe(true);
  });

  it("hard-rejects <2m and <6-player lobbies, soft-flags 0-0/non-comp maps, supports flagOverride and bulk-delete", async () => {
    const { app } = await createTestServer();

    // 1. Hard-reject 33s short S&D (screenshot Map #275382338 case)
    const shortBin = buildSyntheticReplayBin({
      mapId: 275382338,
      playlistTag: 200101,
      modeEnum: 1,
      sessionId: 80001n,
      durationSec: 33,
      score: [0, 0],
    });
    const shortRes = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=short.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(shortBin),
    });
    expect(shortRes.statusCode).toBe(422);
    expect(shortRes.json().code).toBe("REPLAY_QUALITY_REJECTED");
    expect(shortRes.json().reasons).toContain("too_short");

    // 2. Hard-reject 1v1 lobby
    const oneVOneBin = buildSyntheticReplayBin({
      mapId: 268763146,
      sessionId: 80002n,
      durationSec: 320,
      humanPlayers: 2,
      score: [0, 0],
    });
    const oneRes = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=1v1.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(oneVOneBin),
    });
    expect(oneRes.statusCode).toBe(422);
    expect(oneRes.json().code).toBe("REPLAY_QUALITY_REJECTED");
    expect(oneRes.json().reasons).toContain("tiny_lobby");

    // 3. Upload 1 clean scrim + 2 soft-flagged junk maps (0-0 draw + non-comp map 268763146)
    const cleanBin = buildSyntheticReplayBin({
      mapId: 269549652,
      sessionId: 80003n,
      durationSec: 600,
      score: [250, 110],
    });
    const cleanRes = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=clean.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(cleanBin),
    });
    expect(cleanRes.statusCode).toBe(201);
    expect(cleanRes.json().summary.qualityFlags).toEqual([]);

    const flaggedBin1 = buildSyntheticReplayBin({
      mapId: 268763146,
      sessionId: 80004n,
      durationSec: 314,
      score: [0, 0],
    });
    const f1Res = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=flagged1.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(flaggedBin1),
    });
    expect(f1Res.statusCode).toBe(201);
    const flaggedId1 = f1Res.json().id as string;
    expect(f1Res.json().summary.qualityFlags).toContain("zero_zero_draw");
    expect(f1Res.json().summary.qualityFlags).toContain("non_comp_map");
    expect(f1Res.json().summary.isFlagged).toBe(true);

    const flaggedBin2 = buildSyntheticReplayBin({
      mapId: 269549652,
      sessionId: 80005n,
      durationSec: 240,
      score: [100, 80],
    });
    const f2Res = await app.inject({
      method: "POST",
      url: "/api/replays/upload?filename=flagged2.bin",
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from(flaggedBin2),
    });
    expect(f2Res.statusCode).toBe(201);
    const flaggedId2 = f2Res.json().id as string;
    expect(f2Res.json().summary.qualityFlags).toContain("unfinished");

    // 4. Default GET /api/replays hides both flagged matches and reports flaggedCount = 2
    const listClean = await app.inject({ method: "GET", url: "/api/replays" });
    expect(listClean.statusCode).toBe(200);
    expect(listClean.json().replays).toHaveLength(1);
    expect(listClean.json().flaggedCount).toBe(2);

    const listOnlyFlagged = await app.inject({ method: "GET", url: "/api/replays?onlyFlagged=true" });
    expect(listOnlyFlagged.json().replays).toHaveLength(2);

    const listAll = await app.inject({ method: "GET", url: "/api/replays?includeFlagged=true" });
    expect(listAll.json().replays).toHaveLength(3);

    // 5. Override flaggedId2 to "keep" -> reappears in default list and drops flaggedCount to 1
    const keepRes = await app.inject({
      method: "PATCH",
      url: `/api/replays/${flaggedId2}`,
      payload: { flagOverride: "keep" },
    });
    expect(keepRes.statusCode).toBe(200);
    expect(keepRes.json().summary.flagOverride).toBe("keep");
    expect(keepRes.json().summary.isFlagged).toBe(false);

    const listAfterKeep = await app.inject({ method: "GET", url: "/api/replays" });
    expect(listAfterKeep.json().replays).toHaveLength(2);
    expect(listAfterKeep.json().flaggedCount).toBe(1);

    // 6. Bulk delete remaining flagged replay
    const bulkRes = await app.inject({
      method: "POST",
      url: "/api/replays/bulk-delete",
      payload: { ids: [flaggedId1] },
    });
    expect(bulkRes.statusCode).toBe(200);
    expect(bulkRes.json().deletedCount).toBe(1);

    const listAfterBulk = await app.inject({ method: "GET", url: "/api/replays?includeFlagged=true" });
    expect(listAfterBulk.json().flaggedCount).toBe(0);
    expect(listAfterBulk.json().replays).toHaveLength(2);
  });
});
