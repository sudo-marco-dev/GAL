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

function buildSyntheticReplayBin(opts: {
  voiceUri?: string;
  mapId?: number;
  sessionId?: bigint;
  modeEnum?: number;
  playlistTag?: number;
  localPlayerId?: bigint;
}): Uint8Array {
  const f1 = protoVarint(1, 5002);
  const voiceBytes = new TextEncoder().encode(opts.voiceUri ?? "udp://sg.voice.gcloudcs.com:8700");
  const f2 = [
    ...protoVarint(7, opts.mapId ?? 269549652),
    ...protoVarint(12, opts.localPlayerId ?? 10001n),
    ...protoVarint(19, opts.sessionId ?? 9988776655n),
    ...protoBytes(23, voiceBytes),
    ...protoVarint(28, opts.modeEnum ?? 3),
    ...protoVarint(30, 1765800000000n),
    ...protoVarint(42, opts.playlistTag ?? 201101),
  ];
  const header = new Uint8Array([...protoBytes(1, f1), ...protoBytes(2, f2)]);
  const out = new Uint8Array(4 + header.byteLength + 8);
  const view = new DataView(out.buffer);
  view.setUint32(0, header.byteLength, true);
  out.set(header, 4);
  view.setUint32(4 + header.byteLength, 0, true);
  view.setFloat32(4 + header.byteLength + 4, 0, true);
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

      // 5. Upload Training sample (271712512)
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
      expect(trainRes.statusCode).toBe(201);
      expect(trainRes.json().summary.mode).toBe("training");

      // 6. Overview excludes training & isBot entities by default
      const overviewDefault = await app.inject({
        method: "GET",
        url: "/api/analytics/overview",
      });
      expect(overviewDefault.statusCode).toBe(200);
      const ov = overviewDefault.json();
      expect(ov.matchCount).toBe(2);
      expect(ov.includeTraining).toBe(false);
      expect(ov.includeBots).toBe(false);
      expect(ov.modeBreakdown.some((m: { mode: string }) => m.mode === "training")).toBe(false);

      // Including training brings matchCount to 3
      const overviewWithTrain = await app.inject({
        method: "GET",
        url: "/api/analytics/overview?includeTraining=true",
      });
      expect(overviewWithTrain.statusCode).toBe(200);
      expect(overviewWithTrain.json().matchCount).toBe(3);

      // Explicit mode=training returns training match even without includeTraining=true
      const overviewModeTrain = await app.inject({
        method: "GET",
        url: "/api/analytics/overview?mode=training",
      });
      expect(overviewModeTrain.statusCode).toBe(200);
      expect(overviewModeTrain.json().matchCount).toBe(1);
      expect(overviewModeTrain.json().includeTraining).toBe(true);
      expect(overviewModeTrain.json().modeBreakdown[0].mode).toBe("training");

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
      expect(bundle.replays.length).toBe(3);

      const { app: app2 } = await createTestServer();
      const importRes = await app2.inject({
        method: "POST",
        url: "/api/replays/import",
        payload: bundle,
      });
      expect(importRes.statusCode).toBe(200);
      expect(importRes.json().imported.replays).toBe(3);
    },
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
      voiceUri: "udp://sg.voice.gcloudcs.com:8700",
      sessionId: 111111n,
    });
    const globalBin = buildSyntheticReplayBin({
      voiceUri: "udp://us.voice.activision.com:8700",
      sessionId: 222222n,
    });

    const listedPackages: string[] = [];
    const mockAdb: AdbRunner = {
      async devices() {
        return [{ serial: "emulator-5554", state: "device", model: "Pixel_8" }];
      },
      async listReplayFiles(packageName) {
        listedPackages.push(packageName);
        if (packageName === "com.garena.game.codm") {
          return [
            "/sdcard/Android/data/com.garena.game.codm/files/RecordFiles/HistoryFiles/garena_1.bin",
          ];
        }
        return [
          "/sdcard/Android/data/com.activision.callofduty.shooter/files/RecordFiles/HistoryFiles/global_1.bin",
        ];
      },
      async pullReplayFile(remotePath) {
        return remotePath.includes("garena") ? garenaBin : globalBin;
      },
    };

    const { app } = await createTestServer({ adbRunner: mockAdb });

    const statusRes = await app.inject({ method: "GET", url: "/api/adb/status" });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().available).toBe(true);
    expect(statusRes.json().defaultPackage).toBe("com.garena.game.codm");
    expect(statusRes.json().devices).toHaveLength(1);

    // Default package sync -> com.garena.game.codm
    const syncDefault = await app.inject({
      method: "POST",
      url: "/api/adb/sync",
      payload: {},
    });
    expect(syncDefault.statusCode).toBe(200);
    expect(syncDefault.json().packageName).toBe("com.garena.game.codm");
    expect(syncDefault.json().imported).toBe(1);
    expect(syncDefault.json().replays[0].region).toBe("garena");

    // Re-syncing deduplicates
    const syncDup = await app.inject({
      method: "POST",
      url: "/api/adb/sync",
      payload: {},
    });
    expect(syncDup.statusCode).toBe(200);
    expect(syncDup.json().imported).toBe(0);
    expect(syncDup.json().duplicates).toBe(1);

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

  it("filters replays and overview stats by roomType (custom vs ranked) and returns v5 replay telemetry", async () => {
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
    expect(upRanked.statusCode).toBe(201);
    expect(upRanked.json().summary.roomType).toBe("ranked");

    const listCustom = await app.inject({ method: "GET", url: "/api/replays?roomType=custom" });
    expect(listCustom.json().replays).toHaveLength(1);
    expect(listCustom.json().replays[0].roomType).toBe("custom");

    const listRanked = await app.inject({ method: "GET", url: "/api/replays?roomType=ranked" });
    expect(listRanked.json().replays).toHaveLength(1);
    expect(listRanked.json().replays[0].roomType).toBe("ranked");

    const ovCustom = await app.inject({ method: "GET", url: "/api/analytics/overview?roomType=custom&includeBots=true" });
    expect(ovCustom.statusCode).toBe(200);
    expect(ovCustom.json().roomCounts).toEqual({ custom: 1, ranked: 1, training: 0 });
    expect(ovCustom.json().matchCount).toBe(1);

    const replayAnalytics = await app.inject({
      method: "GET",
      url: `/api/analytics/replay/${upCustom.json().id}`,
    });
    expect(replayAnalytics.statusCode).toBe(200);
    expect(replayAnalytics.json().mapControl).toBeDefined();
    expect(replayAnalytics.json().rating).toBeDefined();
  });
});
