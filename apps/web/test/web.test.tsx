import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchReplayV1 } from "@codm/replay-parser";
import { MapCalibrator } from "../src/components/MapCalibrator";
import { ReplayCanvas } from "../src/components/ReplayCanvas";
import { DebriefPage } from "../src/pages/DebriefPage";
import { DevelopmentPage } from "../src/pages/DevelopmentPage";
import { LibraryPage } from "../src/pages/LibraryPage";
import { PlaybookPage } from "../src/pages/PlaybookPage";
import { ReplayPage } from "../src/pages/ReplayPage";
import { StatsPage } from "../src/pages/StatsPage";
import type { MapCalibrationRecord, ReplaySummary } from "../src/lib/api";
import { invalidateClientCache } from "../src/lib/clientCache";

beforeEach(() => {
  invalidateClientCache("all");
});

function makeFixtureReplay(): MatchReplayV1 {
  return {
    schemaVersion: 1,
    parserPlugin: "garena-v1",
    meta: {
      replayHash: "hash-abc",
      matchSessionId: "sess-1",
      region: "garena",
      recordedAt: 1730000000000,
      mapId: 268500997,
      mapName: "Map 268500997 (S&D)",
      mode: "hardpoint",
      durationMs: 90000,
      finalScore: [150, 120],
      povPlayerIds: ["p1"],
      formatVersion: 1,
      bounds: { minX: -45, maxX: 56, minZ: -72, maxZ: 48 },
    },
    players: [
      {
        id: "p1",
        entityId: 1,
        ign: "AlphaOne",
        team: 0,
        slot: 0,
        isPov: true,
        isBot: false,
        weaponLoadouts: [101],
        stats: { kills: 18, deaths: 10, assists: 5, score: 2400, damage: 2150, objectiveTicks: 42 },
      },
      {
        id: "p2",
        entityId: 2,
        ign: "BravoTwo",
        team: 1,
        slot: 1,
        isPov: false,
        isBot: false,
        weaponLoadouts: [102],
        stats: { kills: 12, deaths: 14, assists: 3, score: 1750, damage: 1620, objectiveTicks: 20 },
      },
    ],
    ticks: [
      {
        tMs: 0,
        entities: [
          { playerId: "p1", x: -10, y: 0, z: 10, yawDeg: 45, hp: 100, alive: true },
          { playerId: "p2", x: 15, y: 0, z: -20, yawDeg: 225, hp: 100, alive: true },
        ],
      },
      {
        tMs: 15000,
        entities: [
          { playerId: "p1", x: 0, y: 0, z: 0, yawDeg: 90, hp: 100, alive: true },
          { playerId: "p2", x: 4, y: 0, z: -2, yawDeg: 270, hp: 65, alive: true },
        ],
      },
      {
        tMs: 45000,
        entities: [
          { playerId: "p1", x: 12, y: 0, z: -12, yawDeg: 180, hp: 100, alive: true },
          { playerId: "p2", x: 18, y: 0, z: -14, yawDeg: 0, hp: 0, alive: false },
        ],
      },
    ],
    events: [
      {
        tMs: 15000,
        type: "kill",
        actorId: "p1",
        targetId: "p2",
        weaponId: 101,
        x: 4,
        z: -2,
        team: 0,
      },
    ],
    rounds: [
      {
        index: 1,
        label: "P1",
        startMs: 0,
        endMs: 40000,
        hillIndex: 0,
        hillCentroid: { x: 0, z: 0 },
      },
      {
        index: 2,
        label: "P2",
        startMs: 40000,
        endMs: 90000,
        hillIndex: 1,
        hillCentroid: { x: 15, z: -15 },
      },
    ],
    hills: [
      { index: 0, label: "P1", x: 0, z: 0, radiusM: 5.5 },
      { index: 1, label: "P2", x: 15, z: -15, radiusM: 5.5 },
    ],
  };
}

function makeSummary(overrides: Partial<ReplaySummary> = {}): ReplaySummary {
  return {
    id: "rep-1",
    sha256: "sha-1",
    filename: "garena_hp_match.bin",
    region: "garena",
    packageName: "com.garena.game.codm",
    matchSessionId: "sess-1",
    recordedAt: 1730000000000,
    mapId: 268500997,
    mapName: "Map 268500997 (S&D)",
    mode: "hardpoint",
    durationMs: 90000,
    finalScore: [150, 120],
    scrimId: null,
    notes: "Review P2 anchor",
    povPlayerIds: ["p1"],
    players: [
      {
        id: "p1",
        ign: "AlphaOne",
        team: 0,
        isBot: false,
        isSpectator: false,
        isPov: true,
        kills: 18,
        deaths: 10,
        assists: 5,
        score: 2400,
        damage: 2150,
      },
    ],
    roundsCount: 2,
    killsCount: 1,
    createdAt: 1730000001000,
    ...overrides,
  };
}

function mockFetchJson(routes: Record<string, (init?: RequestInit, url?: string) => unknown>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const pathOnly = url.split("?")[0];
    const method = (init?.method ?? "GET").toUpperCase();
    const key = `${method} ${pathOnly}`;
    const handler = routes[key] ?? routes[pathOnly];
    if (!handler) {
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    const payload = await handler(init, url);
    if (payload instanceof Response) {
      return payload;
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
}

describe("ReplayCanvas", () => {
  it("renders blueprint PNG default, Map layers, zoom, Legend, scrubber jumps, alignment overlay, and telestrator drawing", () => {
    const replay = makeFixtureReplay();
    const onTimeChange = vi.fn();
    const onCreateAnnotation = vi.fn();
    const cal: MapCalibrationRecord = {
      mapId: "268500997",
      mode: "local_image",
      worldToPixel: [7.5, 0, 460, 0, -7.5, 420],
      reflectZ: true,
      p1: { x: 200, y: 200 },
      p2: { x: 800, y: 800 },
      w1: { x: -30, z: 30 },
      w2: { x: 30, z: -30 },
      imageFilename: "268500997.png",
      notes: null,
      updatedAt: 1000,
    };

    const { rerender } = render(
      <ReplayCanvas
        replay={replay}
        timeMs={15000}
        onTimeChange={onTimeChange}
        onCreateAnnotation={onCreateAnnotation}
      />,
    );

    const canvas = screen.getByTestId("replay-canvas");
    expect(canvas).toHaveAttribute("data-layer-mode", "tactical");
    expect(canvas).toHaveAttribute("data-zoom", "1.00");

    // Next round (P2) jump via scrubber transport
    fireEvent.click(screen.getByRole("button", { name: "Next round" }));
    expect(onTimeChange).toHaveBeenCalledWith(40000);

    // Step forward 1s
    fireEvent.click(screen.getByRole("button", { name: "Step forward 1s" }));
    expect(onTimeChange).toHaveBeenCalledWith(16000);

    // Zoom in and reset
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(Number(canvas.getAttribute("data-zoom"))).toBeGreaterThan(1);
    fireEvent.click(screen.getByRole("button", { name: "Reset zoom" }));
    expect(canvas).toHaveAttribute("data-zoom", "1.00");

    // Toggle Legend popover
    fireEvent.click(screen.getByRole("button", { name: "Legend" }));
    expect(screen.getByText(/Estimated smooth glide/i)).toBeInTheDocument();

    // Open Map menu -> switch to Vector and Schematic, then open Line up overlay
    fireEvent.click(screen.getByRole("button", { name: "Map" }));
    fireEvent.click(screen.getByRole("button", { name: "Vector" }));
    expect(screen.getByTestId("replay-canvas")).toHaveAttribute("data-layer-mode", "svg");

    fireEvent.click(screen.getByRole("button", { name: "Schematic" }));
    expect(screen.getByTestId("replay-canvas")).toHaveAttribute("data-layer-mode", "schematic");

    fireEvent.click(screen.getByRole("button", { name: /Line up \/ Assign Map Image/i }));
    expect(screen.getByText(/Line up the image/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Adjust P1–P4 Zones" })).toBeInTheDocument();

    // Verify Takeoff defaults to Gamecoach tactical floorplan mode ("tactical") and renders utility badges cleanly
    const takeoffReplay: MatchReplayV1 = {
      ...replay,
      meta: { ...replay.meta, mapId: 269549592, mapName: "Takeoff" },
      utilityProjectiles: [
        {
          objectId: 9,
          itemId: 40207005,
          kind: "trophy",
          team: 0,
          spawnMs: 10000,
          spawnPos: { x: 0, y: 0, z: 0 },
          landMs: 10500,
          landPos: { x: 2, y: 0, z: 2 },
        },
        {
          objectId: 10,
          itemId: 40201001,
          kind: "smoke",
          team: 1,
          spawnMs: 11000,
          spawnPos: { x: 5, y: 0, z: 5 },
          landMs: 12000,
          landPos: { x: -2, y: 0, z: -2 },
        },
      ],
    };
    rerender(
      <ReplayCanvas
        replay={takeoffReplay}
        utilityEvents={[{ objectId: 9, impact: "Direct" }, { objectId: 10, impact: "Wasted" }]}
        timeMs={15000}
        onTimeChange={onTimeChange}
        onCreateAnnotation={onCreateAnnotation}
      />,
    );
    expect(screen.getByTestId("replay-canvas")).toHaveAttribute("data-layer-mode", "tactical");

    // Re-render with local calibrated image
    rerender(
      <ReplayCanvas
        replay={replay}
        calibration={cal}
        userImageUrl="/api/maps/268500997/image"
        timeMs={15000}
        onTimeChange={onTimeChange}
        onCreateAnnotation={onCreateAnnotation}
      />,
    );
    expect(screen.getByTestId("replay-canvas")).toHaveAttribute("data-layer-mode", "local_image");

    // Open Draw toolbar -> Telestrator arrow draw + Undo enabled
    fireEvent.click(screen.getByRole("button", { name: "Draw" }));
    fireEvent.click(screen.getByRole("button", { name: "Arrow draw tool" }));
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { clientX: 250, clientY: 220 });
    fireEvent.pointerUp(canvas);
    expect(onCreateAnnotation).toHaveBeenCalledTimes(1);
    expect(onCreateAnnotation.mock.calls[0][0].kind).toBe("arrow");
    expect(onCreateAnnotation.mock.calls[0][0].geometry.type).toBe("arrow");

    const undoBtn = screen.getByRole("button", { name: "Undo stroke" }) as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(false);
    fireEvent.click(undoBtn);
    const redoBtn = screen.getByRole("button", { name: "Redo stroke" }) as HTMLButtonElement;
    expect(redoBtn.disabled).toBe(false);
  });
});

describe("MapCalibrator", () => {
  it("defaults reflectZ to true, computes 2-point affine matrix, and saves via PUT /api/maps/:mapId/calibration", async () => {
    const replay = makeFixtureReplay();
    const onSaved = vi.fn();
    let capturedBody: Record<string, unknown> | null = null;

    mockFetchJson({
      "PUT /api/maps/268500997/calibration": (init) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return {
          calibration: {
            mapId: "268500997",
            mode: "svg",
            worldToPixel: [10, 0, 500, 0, -10, 500],
            reflectZ: true,
            p1: { x: 200, y: 200 },
            p2: { x: 800, y: 800 },
            w1: { x: -30, z: 30 },
            w2: { x: 30, z: -30 },
            imageFilename: null,
            notes: null,
            updatedAt: Date.now(),
          },
        };
      },
    });

    render(<MapCalibrator mapId={268500997} replay={replay} onSaved={onSaved} />);

    const reflectCheckbox = screen.getByRole("checkbox");
    expect(reflectCheckbox).toBeChecked();
    expect(screen.getByTestId("calibrator-matrix").textContent).toContain("M = [");

    fireEvent.click(screen.getByRole("button", { name: /Save Calibration/i }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.reflectZ).toBe(true);
  });
});

describe("LibraryPage", () => {
  it("defaults ADB package to Garena com.garena.game.codm, shows Drive bin folder, and lists replays", async () => {
    let adbSyncBody: Record<string, unknown> | null = null;
    let driveImportCalled = false;

    mockFetchJson({
      "GET /api/replays": () => ({ replays: [makeSummary()] }),
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/adb/status": () => ({
        available: true,
        devices: [{ serial: "pixel-9", state: "device" }],
        defaultPackage: "com.garena.game.codm",
        supportedPackages: ["com.garena.game.codm", "com.activision.callofduty.shooter"],
        replaySubdir: "files/RecordFiles/HistoryFiles",
      }),
      "GET /api/drive/status": () => ({
        folderId: "1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq",
        folderUrl: "https://drive.google.com/drive/folders/1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq",
        localSamplesDir: "samples/raw_replays",
        exists: true,
        availableFiles: [{ filename: "sample1.bin", sizeBytes: 12000 }],
      }),
      "POST /api/adb/sync": (init) => {
        adbSyncBody = JSON.parse(String(init?.body ?? "{}"));
        return {
          packageName: "com.garena.game.codm",
          serial: null,
          remoteDir: "/sdcard/Android/data/com.garena.game.codm/files/RecordFiles/HistoryFiles",
          readOnly: true,
          customOnly: true,
          found: 3,
          imported: 1,
          duplicates: 0,
          skippedRanked: 1,
          skippedTraining: 1,
          skippedOther: 0,
          skippedNonCustom: 2,
          errors: [],
          replays: [makeSummary()],
        };
      },
      "POST /api/drive/import-local": () => {
        driveImportCalled = true;
        return {
          folderId: "1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq",
          folderUrl: "https://drive.google.com/drive/folders/1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq",
          dir: "samples/raw_replays",
          found: 1,
          imported: 1,
          duplicates: 0,
          errors: [],
          replays: [makeSummary()],
        };
      },
    });

    const onOpenReplay = vi.fn();
    render(<LibraryPage onOpenReplay={onOpenReplay} />);

    await waitFor(() => {
      expect(screen.getByText("Tunisia")).toBeInTheDocument();
      expect(screen.getByTitle("garena_hp_match.bin")).toBeInTheDocument();
    });

    // Open collapsible Import Replays drawer
    fireEvent.click(screen.getByRole("button", { name: /Import Replays/i }));

    const pkgSelect = screen.getByLabelText("CODM Android package") as HTMLSelectElement;
    expect(pkgSelect.value).toBe("com.garena.game.codm");

    expect(screen.getByText("1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Pull Custom Scrims (Read-Only)" }));
    await waitFor(() => {
      expect(adbSyncBody?.packageName).toBe("com.garena.game.codm");
      expect(adbSyncBody?.customOnly).toBe(true);
      expect(screen.getByText(/skipped 2 ranked\/practice/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Import Local Drive Samples" }));
    await waitFor(() => {
      expect(driveImportCalled).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Watch" }));
    expect(onOpenReplay).toHaveBeenCalledWith("rep-1");
  });

  it("bulk-imports .bin files, local folder paths, and custom Drive folder URLs", async () => {
    let bulkUploadCount = 0;
    let localDirPayload: Record<string, unknown> | null = null;
    let driveSyncPayload: Record<string, unknown> | null = null;

    mockFetchJson({
      "GET /api/replays": () => ({ replays: [makeSummary()] }),
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/adb/status": () => ({
        available: false,
        devices: [],
        defaultPackage: "com.garena.game.codm",
        supportedPackages: ["com.garena.game.codm", "com.activision.callofduty.shooter"],
        replaySubdir: "files/RecordFiles/HistoryFiles",
      }),
      "GET /api/drive/status": () => ({
        folderId: "1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq",
        folderUrl: "https://drive.google.com/drive/folders/1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq",
        localSamplesDir: "samples/raw_replays",
        exists: true,
        availableFiles: [],
      }),
      "POST /api/replays/upload-bulk": (init) => {
        const form = init?.body as FormData;
        const uploadedFiles = form.getAll("file");
        bulkUploadCount += uploadedFiles.length;
        return {
          total: uploadedFiles.length,
          imported: uploadedFiles.length,
          duplicates: 0,
          errors: [],
          replays: [makeSummary()],
        };
      },
      "POST /api/drive/import-local": (init) => {
        localDirPayload = JSON.parse(String(init?.body ?? "{}"));
        return {
          folderId: "1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq",
          folderUrl: "https://drive.google.com/drive/folders/1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq",
          dir: String(localDirPayload?.dir ?? ""),
          found: 3,
          imported: 3,
          duplicates: 0,
          errors: [],
          replays: [makeSummary()],
        };
      },
      "POST /api/drive/sync": (init) => {
        driveSyncPayload = JSON.parse(String(init?.body ?? "{}"));
        return {
          folderId: "14h4fPpunVfEkcAUzM64PxpbjUsHZRizs",
          folderUrl: "https://drive.google.com/drive/folders/14h4fPpunVfEkcAUzM64PxpbjUsHZRizs",
          dir: "",
          found: 8,
          imported: 8,
          duplicates: 0,
          errors: [],
          replays: [makeSummary()],
        };
      },
    });

    const { container } = render(<LibraryPage onOpenReplay={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Import Replays/i }));

    // 1. Multi-file bulk upload
    const fileInput = container.querySelector('input[type="file"]:not([webkitdirectory])') as HTMLInputElement;
    const f1 = new File([new Uint8Array([1, 2, 3])], "a.bin", { type: "application/octet-stream" });
    const f2 = new File([new Uint8Array([4, 5, 6])], "b.bin", { type: "application/octet-stream" });
    fireEvent.change(fileInput, { target: { files: [f1, f2] } });
    await waitFor(() => {
      expect(bulkUploadCount).toBe(2);
    });

    // Re-open drawer after bulk upload auto-closed it
    fireEvent.click(screen.getByRole("button", { name: /Import Replays/i }));

    // 2. Local folder path bulk import
    const dirInput = screen.getByLabelText("Local folder path for bulk .bin import");
    fireEvent.change(dirInput, { target: { value: "C:\\scrims\\dec16" } });
    fireEvent.click(screen.getByRole("button", { name: "Bulk Import" }));
    await waitFor(() => {
      expect(localDirPayload?.dir).toBe("C:\\scrims\\dec16");
      expect(localDirPayload?.recursive).toBe(true);
    });

    // 3. Custom Drive folder URL sync
    const driveInput = screen.getByLabelText("Google Drive folder URL or ID");
    fireEvent.change(driveInput, {
      target: { value: "https://drive.google.com/drive/folders/14h4fPpunVfEkcAUzM64PxpbjUsHZRizs" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sync Live Drive" }));
    await waitFor(() => {
      expect(driveSyncPayload?.folderId).toBe("https://drive.google.com/drive/folders/14h4fPpunVfEkcAUzM64PxpbjUsHZRizs");
    });
  });
});

describe("ReplayPage", () => {
  it("renders 5-tab inspector (Players, Kills, Zones, Stuff, Notes) and Match Analysis & Debrief view", async () => {
    const replay = makeFixtureReplay();
    const summary = makeSummary();

    mockFetchJson({
      "GET /api/replays/rep-1": () => ({
        replay,
        metaRow: {
          id: "rep-1",
          sha256: "sha-1",
          filename: summary.filename,
          rawPath: "data/replays/sha-1.bin",
          region: "garena",
          packageName: "com.garena.game.codm",
          matchSessionId: "sess-1",
          recordedAt: summary.recordedAt,
          mapId: 268500997,
          mapName: summary.mapName,
          mode: "hardpoint",
          durationMs: 90000,
          scoreTeam0: 150,
          scoreTeam1: 120,
          scrimId: null,
          notes: "Review P2 anchor",
          createdAt: summary.createdAt,
        },
        summary,
        povs: [],
      }),
      "GET /api/analytics/replay/rep-1": () => ({
        id: "rep-1",
        mode: "hardpoint",
        gunfights: {
          includeBots: false,
          players: [
            {
              playerId: "p1",
              ign: "AlphaOne",
              team: 0,
              isBot: false,
              kills: 18,
              deaths: 10,
              kd: 1.8,
              assists: 5,
              damage: 2150,
              adr: 1433.3,
              trades: 4,
              tradedDeaths: 2,
              untradedIsolatedDeaths: 3,
              spawnKills: 1,
              noGunDeaths: 0,
              distanceBuckets: { "<10m": 6, "10-25m": 9, ">25m": 3 },
            },
          ],
          teams: [],
        },
        modeAnalytics: null,
        hardpoint: {
          mode: "hardpoint",
          hills: replay.hills,
          rotations: [
            {
              rotationIndex: 1,
              cycle: 1,
              label: "P1",
              hillIndex: 0,
              startMs: 0,
              unlockMs: 0,
              endMs: 40000,
              hillCentroid: { x: 0, z: 0 },
              radiusM: 5.5,
              edgeRadiusM: 8,
              pointsScored: [24, 10],
              hillTimeMs: [24000, 10000],
              contestedMs: 4000,
              spawnsHeldTeam: 0,
              arrivals: [
                {
                  team: 0,
                  firstPlayerOffsetMs: -2500,
                  thirdPlayerOffsetMs: 1200,
                  arrivedPlayerIds: ["p1"],
                  arrivedCount: 1,
                },
                {
                  team: 1,
                  firstPlayerOffsetMs: 2000,
                  thirdPlayerOffsetMs: null,
                  arrivedPlayerIds: ["p2"],
                  arrivedCount: 1,
                },
              ],
              lateRotations: [],
              lateRotationReasons: {},
              zonePresenceMs: { onHill: [24000, 10000], edge: [0, 0], outside: [0, 0] },
            },
          ],
          totalHillTimeMs: [24000, 10000],
          totalContestedMs: 4000,
          totalPointsScored: [24, 10],
          avgFirstArrivalMs: [-2500, 2000],
          avgThirdArrivalMs: [1200, null],
        },
        coaching: {
          includeBots: false,
          players: [
            {
              playerId: "p1",
              ign: "AlphaOne",
              team: 0,
              isBot: false,
              isPov: true,
              primaryWeaponName: "Switchblade X9",
              primaryCategory: "SMG",
              archetype: "Entry / Aggressor",
              avgDeathPreAimErrorDeg: 58,
              avgKillPreAimErrorDeg: 14,
              blindSideDeaths: 1,
              offAngleCornerDeaths: 2,
              preAimCleanKills: 4,
              preAimCleanKillPct: 67,
              bulletsFired: 80,
              shotsHit: 22,
              accuracyPct: 27.5,
              bulletsPerKill: 13.3,
              firstShotWins: 4,
              firstShotLosses: 1,
              shotSecondLosses: 2,
              firstShotWinPct: 80,
              whiffBursts: 1,
              slides: 24,
              slidesPerKill: 4,
              slideDeaths: 2,
              overSlideDeaths: 2,
              lowMagDeaths: 0,
              unreadyDeaths: 2,
              unreadyDeathsPct: 40,
              closeDuelWinPct: 40,
              midDuelWinPct: 60,
              longDuelWinPct: 50,
              closeDuelsTotal: 5,
              midDuelsTotal: 5,
              longDuelsTotal: 2,
              roleRangeMismatchCount: 2,
              roleRangeMismatchPct: 16.7,
              trades: 2,
              tradedDeaths: 2,
              untradedIsolatedDeaths: 1,
              missedTrades: 1,
              missedTradesFacingAway: 1,
              avgCombatSpacingM: 11.4,
              medianPingMs: 38,
              maxPingMs: 49,
              pingSpikeDeaths: 0,
              leaks: [
                {
                  id: "pre_aim_corner",
                  category: "pre_aim",
                  severity: "critical",
                  title: "Not Pre-Aiming Corners / Looking Away on Contact",
                  metricLabel: "3/5 deaths (60%) facing >45° off enemy · avg 58° off",
                  targetBenchmark: "< 25% off-angle deaths · < 25° avg pre-aim error",
                  detail: "2 deaths were 45°–90° off-angle (uncleared corner) and 1 was >90° blind-sided.",
                  clipTimesMs: [12000],
                },
              ],
              drills: [
                {
                  id: "corner-preaim",
                  title: "Corner-Clearing & Crosshair Placement Drill",
                  focusArea: "Pre-Aiming",
                  prescription: "Slice corners at head height before peeking.",
                  reason: "60% of deaths occurred facing >45° away.",
                },
              ],
            },
          ],
          teams: [
            {
              team: 0,
              avgDeathPreAimErrorDeg: 58,
              avgKillPreAimErrorDeg: 14,
              blindSideDeaths: 1,
              offAngleCornerDeaths: 2,
              overSlideDeaths: 2,
              unreadyDeathsPct: 40,
              missedTrades: 1,
              avgCombatSpacingM: 11.4,
              topTeamLeaks: [],
            },
            {
              team: 1,
              avgDeathPreAimErrorDeg: null,
              avgKillPreAimErrorDeg: null,
              blindSideDeaths: 0,
              offAngleCornerDeaths: 0,
              overSlideDeaths: 0,
              unreadyDeathsPct: 0,
              missedTrades: 0,
              avgCombatSpacingM: null,
              topTeamLeaks: [],
            },
          ],
        },
      }),
      "GET /api/analytics/debrief/rep-1": () => ({
        id: "rep-1",
        debrief: {
          replayHash: "hash-abc",
          mapId: 268500997,
          mapName: "Map 268500997 (S&D)",
          mode: "hardpoint",
          durationMs: 90000,
          focusTeam: 0,
          focusScore: 150,
          opponentScore: 120,
          teamWon: true,
          headline: "Win 150-120 on Raid (Hardpoint)",
          whatWorked: [{ title: "Strong P1 control", detail: "Held +14s early", tMs: 5000 }],
          toFix: [{ title: "Late P2 3rd man", detail: "+6s arrival", tMs: 40000 }],
          nextSessionGoal: "Cut 3rd-player rotation under +2.5s.",
          biggestSwing: null,
          keyMoments: [
            {
              tMs: 12000,
              timeLabel: "0:12",
              kind: "multikill",
              team: 0,
              title: "AlphaOne 3x Kill Spree",
              detail: "Secured opening break.",
            },
          ],
          topRatedPlayer: null,
          ratingSummary: {
            mode: "hardpoint",
            includeBots: false,
            lobbyMeanRating: 1.0,
            weights: { gunfight: 0.34, survival: 0.16, trades: 0.15, objective: 0.25, utility: 0.1 },
            formulaDescription: "Open formula",
            players: [
              {
                rank: 1,
                playerId: "p1",
                ign: "AlphaOne",
                team: 0,
                isBot: false,
                rating: 1.24,
                rawImpact: 1.4,
                effectiveKills: 17,
                spawnKillsExcluded: 1,
                deaths: 10,
                adjustedKd: 1.7,
                components: { gunfight: 1.2, survival: 1.1, trades: 1.0, objective: 1.2, utility: 1.1 },
              },
            ],
          },
          quickFacts: {},
        },
      }),
      "GET /api/analytics/utility/rep-1": () => ({
        id: "rep-1",
        utility: {
          includeBots: false,
          totalProjectiles: 1,
          events: [
            {
              objectId: 9,
              itemId: 40101001,
              itemName: "Frag Grenade",
              kind: "lethal",
              ownerId: "p1",
              ownerIgn: "AlphaOne",
              team: 0,
              spawnMs: 12000,
              spawnPos: { x: 0, y: 0, z: 0 },
              endPos: { x: 5, y: 0, z: 5 },
              impact: "Direct",
              impactReason: "1 elimination in utility window",
              killsWithinWindow: 1,
              nearbyEnemiesCount: 1,
            },
          ],
          players: [
            {
              playerId: "p1",
              ign: "AlphaOne",
              team: 0,
              isBot: false,
              throwsTotal: 1,
              lethals: 1,
              smokes: 0,
              tacticals: 0,
              trophies: 0,
              operators: 0,
              scorestreaks: 1,
              lethalTacticalTotal: 1,
              operatorActivations: 2,
              operatorKills: 3,
              operatorNames: ["Purifier"],
              scorestreakKills: 1,
              scorestreakNames: ["UAV"],
              propScore: 475,
              direct: 1,
              pressure: 0,
              intercepted: 0,
              wasted: 0,
              utilityKills: 1,
              trophyDeployments: 0,
              trophyIntercepts: 0,
              pressurePct: 100,
            },
          ],
          teams: [
            { team: 0, throwsTotal: 1, lethals: 1, smokes: 0, tacticals: 0, trophies: 0, operators: 0, scorestreaks: 0, direct: 1, pressure: 0, intercepted: 0, wasted: 0, utilityKills: 1, trophyIntercepts: 0, pressurePct: 100 },
            { team: 1, throwsTotal: 0, lethals: 0, smokes: 0, tacticals: 0, trophies: 0, operators: 0, scorestreaks: 0, direct: 0, pressure: 0, intercepted: 0, wasted: 0, utilityKills: 0, trophyIntercepts: 0, pressurePct: 0 },
          ],
          loadoutMeta: { primaryWeapons: [], lethals: [], tacticals: [], perks: [], playerPresets: [] },
        },
      }),
      "GET /api/annotations/rep-1": () => ({ replayId: "rep-1", annotations: [] }),
      "GET /api/replays": () => ({ replays: [summary] }),
      "GET /api/maps/268500997": () => ({ map: null, calibration: null, userImageUrl: null }),
    });

    render(<ReplayPage replayId="rep-1" initialTimeMs={5000} />);

    await waitFor(() => {
      expect(screen.getByTestId("broadcast-player-card-p1")).toBeInTheDocument();
    });

    // Resolved map name & Auto Focus button visible
    expect(screen.getAllByText("Tunisia").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Auto Focus" }));
    expect(screen.getByText("Auto Focus · Gunfights")).toBeInTheDocument();

    // Clicking a player in BroadcastTopBar updates Selected Card, and Follow pins camera
    fireEvent.click(screen.getByTestId("broadcast-player-card-p1"));
    fireEvent.click(screen.getByTestId("selected-player-follow-btn"));
    expect(screen.getByText("Following AlphaOne")).toBeInTheDocument();

    // Open collapsible Inspector Drawer and verify tabs
    fireEvent.click(screen.getByTestId("toggle-inspector-drawer"));
    fireEvent.click(screen.getByRole("button", { name: "Kills" }));
    expect(screen.getByText(/Kill Feed/i)).toBeInTheDocument();

    // Switch to Zones tab
    fireEvent.click(screen.getByRole("button", { name: "Zones" }));
    expect(screen.getByText(/P1 \(Cycle 1\)/i)).toBeInTheDocument();

    // Switch to Stuff tab
    fireEvent.click(screen.getByRole("button", { name: "Stuff" }));
    expect(screen.getByText(/Frag Grenade/i)).toBeInTheDocument();

    // Switch to Notes tab
    fireEvent.click(screen.getByRole("button", { name: "Notes" }));
    expect(screen.getByDisplayValue("Review P2 anchor")).toBeInTheDocument();

    // Switch to Match Analysis & Debrief view
    fireEvent.click(screen.getByRole("button", { name: /Match Analysis & Debrief/i }));
    expect(screen.getByText(/Win 150-120 on Raid/i)).toBeInTheDocument();
    expect(screen.getByText("1.24")).toBeInTheDocument();
    expect(screen.getByText(/Post-Game Prop, Utility & Operator Usage/i)).toBeInTheDocument();
    expect(screen.getByText("Purifier")).toBeInTheDocument();
    expect(screen.getByText("475")).toBeInTheDocument();
    expect(screen.getByTestId("coaching-insights-panel")).toBeInTheDocument();
    expect(screen.getByText(/Not Pre-Aiming Corners \/ Looking Away on Contact/i)).toBeInTheDocument();
    expect(screen.getByText(/Corner-Clearing & Crosshair Placement Drill/i)).toBeInTheDocument();
  });
});

describe("StatsPage", () => {
  it("renders filters, gunfight table, and heatmap explorer controls", async () => {
    let heatmapCalls = 0;

    mockFetchJson({
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/replays": () => ({ replays: [makeSummary()] }),
      "GET /api/maps": () => ({ maps: [], calibrations: [] }),
      "GET /api/analytics/my-stats": () => ({ roomType: "custom", profile: null }),
      "GET /api/analytics/overview": () => ({
        matchCount: 3,
        wins: 2,
        losses: 1,
        draws: 0,
        winRate: 66.67,
        includeTraining: false,
        includeBots: false,
        modeBreakdown: [{ mode: "hardpoint", matches: 3, wins: 2, winRate: 66.67 }],
        mapBreakdown: [
          { mapId: 268500997, mapName: "Map 268500997 (S&D)", matches: 3, wins: 2, winRate: 66.67 },
        ],
        players: [
          {
            playerId: "p1",
            ign: "AlphaOne",
            matches: 3,
            wins: 2,
            kills: 54,
            deaths: 30,
            assists: 12,
            kd: 1.8,
            damage: 6450,
            adr: 1430.5,
            trades: 11,
            tradedDeaths: 6,
            untradedIsolatedDeaths: 7,
            spawnKills: 4,
            noGunDeaths: 2,
            objectiveTicks: 120,
          },
        ],
      }),
      "POST /api/analytics/heatmap": () => {
        heatmapCalls++;
        return {
          kind: "kills",
          totalPoints: 12,
          clusteredPoints: 10,
          noisePoints: 2,
          clusters: [
            {
              id: 1,
              cx: 4,
              cz: -2,
              count: 6,
              sharePct: 60,
              totalSharePct: 50,
              points: [],
              killerVectors: [
                { fromX: -10, fromZ: 10, toX: 4, toZ: -2, tMs: 15000, killerId: "p1", victimId: "p2" },
              ],
            },
          ],
        };
      },
    });

    render(<StatsPage />);

    // Default Team Overview renders Player Gunfight Telemetry + Win Rate right away
    await waitFor(() => {
      expect(screen.getByText("AlphaOne")).toBeInTheDocument();
      expect(screen.getByText("66.67%")).toBeInTheDocument();
      expect(screen.getByText(/Player Gunfight Telemetry/i)).toBeInTheDocument();
    });

    // Switch to Team Heatmaps sub-tab for Heatmap Explorer
    fireEvent.click(screen.getByRole("button", { name: "Team Heatmaps" }));
    await waitFor(() => {
      expect(heatmapCalls).toBeGreaterThanOrEqual(1);
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Update Heatmap" })).not.toBeDisabled();
    });

    // Switch heatmap kind to kills and confirm with Update Heatmap
    fireEvent.click(screen.getByRole("button", { name: "kills" }));
    fireEvent.click(screen.getByRole("button", { name: "Update Heatmap" }));
    await waitFor(() => {
      expect(heatmapCalls).toBeGreaterThanOrEqual(2);
    });
    expect(screen.getByText("Cluster #1")).toBeInTheDocument();

    // Regression: filtering to a map with 0 matching replays clears heatmap directly without calling API
    const callsBeforeEmptyFilter = heatmapCalls;
    fireEvent.change(screen.getByLabelText("Heatmap map"), { target: { value: "269549589" } });
    fireEvent.click(screen.getByRole("button", { name: "Update Heatmap" }));
    await waitFor(() => {
      expect(screen.queryByText("Cluster #1")).not.toBeInTheDocument();
    });
    expect(heatmapCalls).toBe(callsBeforeEmptyFilter);

    // Switch to HP Spawns sub-tab
    fireEvent.click(screen.getByRole("button", { name: "HP Spawns" }));
    await waitFor(() => {
      expect(screen.getByText("Hardpoint Spawn Probability Map")).toBeInTheDocument();
    });
  });
});

describe("PlaybookPage & DevelopmentPage (v3)", () => {
  it("creates strats, personal objectives, and daily mental check-ins", async () => {
    let stratsList: Array<Record<string, unknown>> = [];
    let objectivesList: Array<Record<string, unknown>> = [];
    let mentalLogs: Array<Record<string, unknown>> = [];

    mockFetchJson({
      "GET /api/maps": () => ({ maps: [], calibrations: [] }),
      "GET /api/strats": () => ({ strats: stratsList }),
      "POST /api/strats": (init) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const created = { id: "st-1", ...body, updatedAt: Date.now() };
        stratsList = [created];
        return { strat: created };
      },
      "GET /api/callouts": () => ({ callouts: [] }),
      "GET /api/objectives": () => ({ objectives: objectivesList }),
      "POST /api/objectives": (init) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const created = {
          id: "obj-1",
          ...body,
          notes: null,
          active: true,
          createdAt: Date.now(),
          points: [{ replayId: "r1", mapName: "Raid", mode: "hardpoint", recordedAt: 1000, value: 24, met: true }],
          metCount: 1,
          evaluatedMaps: 1,
          currentAvg: 24,
        };
        objectivesList = [created];
        return { objective: created };
      },
      "GET /api/mental": () => ({
        logs: mentalLogs,
        rolling7d: mentalLogs.length
          ? { daysLogged: mentalLogs.length, avgEnergy: 8, avgSleep: 8, avgStress: 3, avgMood: 8, avgReadiness: 8 }
          : null,
        correlationR: null,
        correlationSeries: [],
      }),
      "POST /api/mental": (init) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const log = { id: "m-1", ...body, createdAt: Date.now() };
        mentalLogs = [log];
        return { log };
      },
    });

    const pb = render(<PlaybookPage />);
    fireEvent.change(screen.getByPlaceholderText("Strat title"), {
      target: { value: "P2 Split Setup" },
    });
    fireEvent.submit(screen.getByRole("button", { name: /Save Strat/i }).closest("form")!);
    await waitFor(() => {
      expect(screen.getByText("P2 Split Setup")).toBeInTheDocument();
    });
    pb.unmount();

    render(<DevelopmentPage />);
    fireEvent.change(screen.getByPlaceholderText(/Objective title/i), {
      target: { value: "Stay tradeable" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Goal" }));
    await waitFor(() => {
      expect(screen.getByText("Stay tradeable")).toBeInTheDocument();
      expect(screen.getByText(/1\/1 hit/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Log Daily Check-in" }));
    await waitFor(() => {
      expect(screen.getByText(/Saved Mental Check-in/i)).toBeInTheDocument();
    });
  });
});

describe("v5 GSN Parity UI (Room Type, -0:03 Trim, Map Control, Spawn Relay & Control HUD)", () => {
  it("renders Custom Room / Ranked badges & filter in LibraryPage and Map Control / Spawn Relay / Zone Win Rate", async () => {
    mockFetchJson({
      "GET /api/replays": (init) => {
        void init;
        return {
          replays: [
            makeSummary({ id: "r-custom", mapName: "Takeoff", roomType: "custom", filename: "c.bin" }),
            makeSummary({ id: "r-ranked", mapName: "Summit", roomType: "ranked", filename: "rk.bin" }),
          ],
        };
      },
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/adb/status": () => ({ available: false, devices: [], defaultPackage: "com.garena.game.codm", supportedPackages: ["com.garena.game.codm"], replaySubdir: "" }),
      "GET /api/drive/status": () => ({ folderId: "1rdQ", folderUrl: "", localSamplesDir: "", exists: false, availableFiles: [] }),
    });

    const lib = render(<LibraryPage onOpenReplay={() => {}} />);
    await waitFor(() => {
      expect(screen.getAllByText("CUSTOM ROOM").length).toBeGreaterThan(0);
      expect(screen.getByText("Custom Competitive Scrims")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Ranked" })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Show Training/i)).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Hardpoint" }));
    expect(screen.getByText("Pending changes")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Apply Filters" }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining("roomType=custom"),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
    lib.unmount();

    const hpReplay = makeFixtureReplay();
    hpReplay.meta.liveStartMs = 24000;
    hpReplay.meta.roomType = "custom";
    mockFetchJson({
      "GET /api/replays": () => ({ replays: [] }),
      "GET /api/replays/rep-v5": () => ({
        replay: hpReplay,
        metaRow: { ...makeSummary(), rawPath: "", scoreTeam0: 150, scoreTeam1: 120 },
        summary: makeSummary({ roomType: "custom", liveStartMs: 24000 }),
        povs: [],
      }),
      "GET /api/maps/268500997": () => ({ map: null, calibration: null, userImageUrl: null }),
      "GET /api/annotations/rep-v5": () => ({ replayId: "rep-v5", annotations: [] }),
      "GET /api/analytics/replay/rep-v5": () => ({
        id: "rep-v5",
        mode: "hardpoint",
        roomType: "custom",
        gunfights: {
          includeBots: false,
          players: [],
          teams: [
            { team: 0, kills: 18, deaths: 10, kd: 1.8, assists: 5, damage: 2150, weaponDamage: 2100, shotsHit: 95, headshots: 14, headshotPct: 14.7, weakEscapes: 4, trades: 5, tradedDeaths: 3, untradedIsolatedDeaths: 2, spawnKills: 1, noGunDeaths: 0, whyYouDied: { alone: 2, caughtSprinting: 3, mateNearDidntTrade: 4, onObjective: 1, noGun: 0 }, distanceBuckets: { "<10m": 5, "10-25m": 8, ">25m": 5 } },
            { team: 1, kills: 12, deaths: 14, kd: 0.86, assists: 3, damage: 1620, weaponDamage: 1500, shotsHit: 60, headshots: 6, headshotPct: 10, weakEscapes: 2, trades: 2, tradedDeaths: 2, untradedIsolatedDeaths: 5, spawnKills: 0, noGunDeaths: 1, whyYouDied: { alone: 5, caughtSprinting: 1, mateNearDidntTrade: 4, onObjective: 2, noGun: 1 }, distanceBuckets: { "<10m": 4, "10-25m": 5, ">25m": 3 } },
          ],
          matrix5v5: [],
        },
        mapControl: {
          hasAxis: true,
          t0Ms: 24000,
          focusTeam: 0,
          teamSharePct: [58.5, 41.5],
          majorityHoldMs: [40000, 20000],
          majorityHoldPct: [66.7, 33.3],
          thirds: [
            { zone: "our", label: "Team 1 Side", team0AvgAlive: 2.1, team1AvgAlive: 0.4, team0ControlPct: 80, team1ControlPct: 20 },
            { zone: "mid", label: "Mid Map", team0AvgAlive: 1.6, team1AvgAlive: 1.4, team0ControlPct: 55, team1ControlPct: 45 },
            { zone: "their", label: "Team 2 Side", team0AvgAlive: 0.8, team1AvgAlive: 2.1, team0ControlPct: 25, team1ControlPct: 75 },
          ],
          timeline: [],
          rotationVerdicts: [],
          axis: { team0Spawn: { x: 0, z: -40 }, team1Spawn: { x: 0, z: 40 } },
        },
        spawnRelay: {
          hasSplit: true,
          centroidSeparationM: 78,
          sideA: { x: 0, z: -40, count: 10 },
          sideB: { x: 0, z: 40, count: 8 },
          flips: [],
          teamFlipCounts: [1, 2],
          teamHeldFlipCounts: [1, 1],
          teamOpenFlipCounts: [0, 1],
          spawnsFavorPct: [62, 38],
        },
      }),
      "GET /api/analytics/debrief/rep-v5": () => ({
        id: "rep-v5",
        debrief: {
          replayHash: "hash-abc",
          mapId: 268500997,
          mapName: "Tunisia",
          mode: "hardpoint",
          durationMs: 90000,
          focusTeam: 0,
          focusScore: 150,
          opponentScore: 120,
          teamWon: true,
          headline: "Win 150-120 on Tunisia (Hardpoint)",
          whatWorked: [],
          toFix: [],
          nextSessionGoal: "Hold P2",
          biggestSwing: null,
          keyMoments: [],
          topRatedPlayer: null,
          ratingSummary: { mode: "hardpoint", includeBots: false, lobbyMeanRating: 1, weights: { gunfight: 0.3, survival: 0.2, trades: 0.15, objective: 0.25, utility: 0.1 }, formulaDescription: "GSN", players: [] },
          quickFacts: {},
        },
      }),
      "GET /api/analytics/utility/rep-v5": () => ({ id: "rep-v5", utility: { includeBots: false, totalProjectiles: 0, events: [], players: [], teams: [], loadoutMeta: { primaryWeapons: [], lethals: [], tacticals: [], perks: [], playerPresets: [] } } }),
    });

    const rp = render(<ReplayPage replayId="rep-v5" />);
    await waitFor(() => {
      expect(screen.getByText(/Us 58.5%/i)).toBeInTheDocument();
      expect(screen.getAllByText(/-0:03/).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getByRole("button", { name: /Map Control/i }));
    expect(screen.getByText("Team 1 Side")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Match Analysis & Debrief/i }));
    await waitFor(() => {
      expect(screen.getByText("Spawn Relay BETA")).toBeInTheDocument();
      expect(screen.getByText(/Why You Died & Shot Precision/i)).toBeInTheDocument();
    });
    rp.unmount();
  });
});

describe("System Loading UX (Skeletons, Stage Checklist & Progress Modals)", () => {
  it("shows skeletons instead of empty state during initial LibraryPage load and shows cancellable OperationProgressModal during bulk upload", async () => {
    let resolveReplays!: (v: unknown) => void;
    let resolveBulk!: (v: unknown) => void;
    const pendingReplays = new Promise((res) => {
      resolveReplays = res;
    });
    const pendingBulk = new Promise((res) => {
      resolveBulk = res;
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.startsWith("/api/replays")) {
        const body = await pendingReplays;
        return new Response(JSON.stringify(body), { status: 200 });
      }
      if (method === "GET" && url.startsWith("/api/scrims")) {
        return new Response(JSON.stringify({ scrims: [] }), { status: 200 });
      }
      if (method === "GET" && url.startsWith("/api/adb/status")) {
        return new Response(JSON.stringify({ available: false, devices: [], defaultPackage: "com.garena.game.codm", supportedPackages: ["com.garena.game.codm"], replaySubdir: "" }), { status: 200 });
      }
      if (method === "GET" && url.startsWith("/api/drive/status")) {
        return new Response(JSON.stringify({ folderId: "1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq", folderUrl: "", localSamplesDir: "", exists: false, availableFiles: [] }), { status: 200 });
      }
      if (method === "POST" && url.startsWith("/api/replays/upload-bulk")) {
        const body = await new Promise((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          pendingBulk.then(resolve, reject);
        });
        return new Response(JSON.stringify(body), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as unknown as typeof fetch;

    const { container } = render(<LibraryPage onOpenReplay={vi.fn()} />);

    // Initial load must NOT flash false empty-state message while pending
    expect(screen.queryByText(/No replays loaded yet/i)).not.toBeInTheDocument();

    resolveReplays({ replays: [makeSummary()] });
    await waitFor(() => {
      expect(screen.getByText("Tunisia")).toBeInTheDocument();
    });

    // Trigger bulk upload and verify OperationProgressModal + Cancel button
    fireEvent.click(screen.getByRole("button", { name: /Import Replays/i }));
    const fileInput = container.querySelector('input[type="file"]:not([webkitdirectory])') as HTMLInputElement;
    const f1 = new File([new Uint8Array([1, 2, 3])], "match.bin", { type: "application/octet-stream" });
    fireEvent.change(fileInput, { target: { files: [f1] } });

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByText("Bulk Importing .bin Replays")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByText(/Bulk \.bin import cancelled/i)).toBeInTheDocument();
    });
    void resolveBulk;
  });

  it("renders ReplayPage 3-stage checklist skeleton while loading and StatsPage error retry banner on failure", async () => {
    let resolveDetail!: (v: unknown) => void;
    const pendingDetail = new Promise((res) => {
      resolveDetail = res;
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/replays/rep-stage") {
        const body = await pendingDetail;
        return new Response(JSON.stringify(body), { status: 200 });
      }
      if (url.startsWith("/api/maps/")) {
        return new Response(JSON.stringify({ map: null, calibration: null, userImageUrl: null }), { status: 200 });
      }
      if (url.startsWith("/api/annotations/")) {
        return new Response(JSON.stringify({ replayId: "rep-stage", annotations: [] }), { status: 200 });
      }
      if (url.startsWith("/api/replays?")) {
        return new Response(JSON.stringify({ replays: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "Not mocked" }), { status: 404 });
    }) as unknown as typeof fetch;

    const rp = render(<ReplayPage replayId="rep-stage" />);
    expect(screen.getByText("Loading Replay Telemetry")).toBeInTheDocument();
    expect(screen.getByText("Decoding replay telemetry")).toBeInTheDocument();
    expect(screen.getByText("Loading map geometry & calibration")).toBeInTheDocument();
    expect(screen.getByText("Computing gunfights, spawns & debrief")).toBeInTheDocument();

    const replay = makeFixtureReplay();
    resolveDetail({
      replay,
      metaRow: { ...makeSummary(), rawPath: "", scoreTeam0: 150, scoreTeam1: 120 },
      summary: makeSummary(),
      povs: [],
    });

    await waitFor(() => {
      expect(screen.getByTestId("replay-canvas")).toBeInTheDocument();
    });
    rp.unmount();

    // StatsPage error + Retry recovery
    let overviewCalls = 0;
    mockFetchJson({
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/replays": () => ({ replays: [] }),
      "GET /api/maps": () => ({ maps: [], calibrations: [] }),
      "GET /api/analytics/my-stats": () => ({ roomType: "custom", profile: null }),
      "POST /api/analytics/heatmap": () => ({ kind: "deaths", totalPoints: 0, clusteredPoints: 0, noisePoints: 0, clusters: [] }),
      "GET /api/analytics/overview": () => {
        overviewCalls++;
        if (overviewCalls === 1) {
          throw new Error("Overview timeout");
        }
        return {
          matchCount: 4,
          wins: 3,
          losses: 1,
          draws: 0,
          winRate: 75,
          includeTraining: false,
          includeBots: false,
          modeBreakdown: [],
          mapBreakdown: [],
          players: [],
        };
      },
    });

    render(<StatsPage />);
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Overview timeout");
    });
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    await waitFor(() => {
      expect(screen.getByText("75%")).toBeInTheDocument();
    });
  });

  it("blocks automatic reloads on StatsPage Multi-Match Filters until Apply Filters is clicked and hydrates from clientCache", async () => {
    const overviewUrls: string[] = [];
    mockFetchJson({
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/replays": () => ({ replays: [] }),
      "GET /api/maps": () => ({ maps: [], calibrations: [] }),
      "GET /api/teams": () => ({ teams: ["MainRoster", "Academy"] }),
      "GET /api/analytics/my-stats": () => ({ roomType: "custom", profile: null }),
      "POST /api/analytics/heatmap": () => ({
        kind: "deaths",
        totalPoints: 0,
        clusteredPoints: 0,
        noisePoints: 0,
        clusters: [],
      }),
      "GET /api/analytics/overview": (_init, url) => {
        overviewUrls.push(String(url ?? ""));
        return {
          matchCount: 6,
          wins: 5,
          losses: 1,
          draws: 0,
          winRate: 83.3,
          includeTraining: false,
          includeBots: false,
          modeBreakdown: [],
          mapBreakdown: [],
          players: [],
        };
      },
    });

    const first = render(<StatsPage />);
    await waitFor(() => {
      expect(screen.getByText("83.3%")).toBeInTheDocument();
    });
    const initialCalls = overviewUrls.length;

    // Select multiple draft filters; no fetch should trigger yet
    fireEvent.change(screen.getByLabelText("Filter by mode"), { target: { value: "hardpoint" } });
    fireEvent.change(screen.getByLabelText("Filter by team"), { target: { value: "MainRoster" } });
    expect(screen.getByText("Pending changes")).toBeInTheDocument();
    expect(overviewUrls.length).toBe(initialCalls);

    // Confirm with Apply Filters
    fireEvent.click(screen.getByRole("button", { name: "Apply Filters" }));
    await waitFor(() => {
      expect(overviewUrls.length).toBe(initialCalls + 1);
    });
    const lastUrl = overviewUrls[overviewUrls.length - 1];
    expect(lastUrl).toContain("roomType=custom");
    expect(lastUrl).toContain("mode=hardpoint");
    expect(lastUrl).toContain("teamTag=MainRoster");
    first.unmount();

    // Re-mounting hydrates immediately from clientCache without flashing empty state
    render(<StatsPage />);
    expect(screen.getByText("83.3%")).toBeInTheDocument();
  });

  it("orients LibraryPage WIN/LOSS badge by focusTeam and supports direct match switching in ReplayPage", async () => {
    const sumLoss = {
      ...makeSummary(),
      id: "r-loss",
      mapId: 269549687,
      mapName: "Combine",
      finalScore: [250, 84] as [number, number],
      focusTeam: 1 as const,
      focusSource: "player" as const,
    };
    const sumWin = {
      ...makeSummary(),
      id: "r-win",
      mapId: 268501014,
      mapName: "Raid",
      finalScore: [9, 6] as [number, number],
      focusTeam: 0 as const,
      focusSource: "player" as const,
    };

    mockFetchJson({
      "GET /api/replays/r-loss/analytics": () => ({
        id: "r-loss",
        mode: "hardpoint",
        gunfights: { players: [], kills: [], deaths: [] },
        rating: { players: [] },
        mapControl: { hasAxis: false, teamSharePct: [50, 50], majorityHoldMs: [0, 0], thirds: [] },
        utility: { events: [], teams: { 0: { throws: 0, direct: 0, pressure: 0, pressurePct: 0 }, 1: { throws: 0, direct: 0, pressure: 0, pressurePct: 0 } } },
        modeAnalytics: null,
      }),
      "GET /api/replays/r-loss/debrief": () => ({ id: "r-loss", debrief: null }),
      "GET /api/replays/r-loss/utility": () => ({ id: "r-loss", utility: null }),
      "GET /api/replays/r-loss/annotations": () => ({ replayId: "r-loss", annotations: [] }),
      "GET /api/replays/r-loss": () => ({
        replay: {
          ...makeFixtureReplay(),
          meta: { ...makeFixtureReplay().meta, mapId: 269549687, mapName: "Combine", finalScore: [250, 84] },
        },
        metaRow: { id: "r-loss", mapId: 269549687, mapName: "Combine", notes: null },
        summary: sumLoss,
        povs: [],
      }),
      "GET /api/maps/269549687": () => ({ map: null, calibration: null, userImageUrl: null }),
      "GET /api/replays": () => ({ replays: [sumLoss, sumWin] }),
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/teams": () => ({ teams: [], rosters: [], perspective: { playerId: "p1", rosterId: null } }),
    });

    const lib = render(<LibraryPage onOpenReplay={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText(/LOSS 84–250/)).toBeInTheDocument();
      expect(screen.getByText(/WIN 9–6/)).toBeInTheDocument();
    });
    lib.unmount();

    const onSelectReplay = vi.fn();
    render(<ReplayPage replayId="r-loss" onSelectReplay={onSelectReplay} />);
    const switcher = await screen.findByLabelText("Switch match");
    expect(switcher).toBeInTheDocument();
    fireEvent.change(switcher, { target: { value: "r-win" } });
    expect(onSelectReplay).toHaveBeenCalledWith("r-win");
  });

  it("defaults ReplayCanvas to 0.75x speed, renders Audio & v6 Layer controls, and renders Bin Forensics tab without external avatar requests", async () => {
    window.localStorage.removeItem("codm_replay_speed_v1");
    const baseReplay = makeFixtureReplay();
    const forensicReplay: MatchReplayV1 = {
      ...baseReplay,
      players: [
        {
          ...baseReplay.players[0],
          profile: {
            accountBind: "garena",
            deviceModel: "ROG Phone 8",
            osVersion: "Android 14",
            gpu: "Adreno 750",
            mpRankPoints: 9900,
            clan: "AE",
            minPingMs: 18,
          },
          movement: {
            slides: 19,
            jumps: 11,
            crouches: 4,
            prones: 2,
            mantles: 1,
            distanceM: 410,
            maxSpeedMs: 10.6,
          },
        },
        baseReplay.players[1],
      ],
      forensics: {
        headerBytes: 420,
        chunkCount: 12,
        totalSubpackets: 240,
        serverToken: "sgp-prod-01",
        opcodeCounts: { "0x07": 22, "0xc1": 180, "0x06": 45 },
        nativeSpawnCount: 22,
        damageHitCount: 45,
        equipmentUpdateCount: 14,
      },
    };
    const summary = makeSummary();

    mockFetchJson({
      "GET /api/replays/rep-f1": () => ({
        replay: forensicReplay,
        metaRow: {
          id: "rep-f1",
          sha256: "sha-f1",
          filename: summary.filename,
          rawPath: "data/replays/sha-f1.bin",
          crepPath: "data/parsed/rep-f1.crep",
          region: "garena",
          packageName: "com.garena.game.codm",
          matchSessionId: "sess-1",
          recordedAt: summary.recordedAt,
          mapId: 268500997,
          mapName: summary.mapName,
          mode: "hardpoint",
          durationMs: 90000,
          scoreTeam0: 150,
          scoreTeam1: 120,
          scrimId: null,
          notes: null,
          createdAt: summary.createdAt,
        },
        summary,
        povs: [],
      }),
      "GET /api/analytics/replay/rep-f1": () => ({
        id: "rep-f1",
        mode: "hardpoint",
        gunfights: {
          players: [
            {
              playerId: "p1",
              ign: "AlphaOne",
              team: 0,
              isBot: false,
              kills: 18,
              deaths: 10,
              kd: 1.8,
              assists: 5,
              damage: 2150,
              weaponDamage: 2000,
              shotsHit: 85,
              headshots: 18,
              headshotPct: 21.2,
              headshotKillPct: 22,
              avgBulletsToKill: 3.4,
              avgTtkMs: 260,
              slides: 19,
              jumps: 11,
              prones: 2,
              crouches: 4,
              mantles: 1,
              distanceM: 410,
              weakEscapes: 2,
              adr: 1433,
              trades: 4,
              tradedDeaths: 2,
              untradedIsolatedDeaths: 3,
              spawnKills: 1,
              noGunDeaths: 0,
            },
          ],
          gunfightLogs: [],
          teams: [],
        },
        hardpoint: null,
      }),
      "GET /api/analytics/debrief/rep-f1": () => ({ id: "rep-f1", debrief: null }),
      "GET /api/analytics/utility/rep-f1": () => ({ id: "rep-f1", utility: null }),
      "GET /api/replays/rep-f1/annotations": () => ({ replayId: "rep-f1", annotations: [] }),
      "GET /api/maps/268500997": () => ({ map: null, calibration: null, userImageUrl: null }),
      "GET /api/replays": () => ({ replays: [summary] }),
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/teams": () => ({ teams: [], rosters: [], perspective: null }),
    });

    const { container } = render(<ReplayPage replayId="rep-f1" />);
    const speedBtn = await screen.findByRole("button", { name: "0.75×" });
    expect(speedBtn.className).toContain("text-rose-300");

    // Check Replay Audio control & Layer toggles
    fireEvent.click(screen.getByRole("button", { name: "Replay Audio" }));
    expect(screen.getByText("Replay Foley Audio")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    expect(screen.getByText("Spawn Pop Ripples")).toBeInTheDocument();
    expect(screen.getByText("Live Stance & Ammo Pills")).toBeInTheDocument();

    // Open Inspector Drawer -> Bin Forensics tab and ensure offline hardware intel renders without external image fetches
    fireEvent.click(screen.getByTestId("toggle-inspector-drawer"));
    fireEvent.click(screen.getByRole("button", { name: /^Bin$/i }));
    const binTab = await screen.findByTestId("bin-forensics-tab");
    expect(binTab).toBeInTheDocument();
    expect(screen.getAllByText(/ROG Phone 8/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/sgp-prod-01/)).toBeInTheDocument();
    const externalImgs = Array.from(container.querySelectorAll("img")).filter((img) =>
      /^https?:\/\//i.test(img.getAttribute("src") ?? ""),
    );
    expect(externalImgs).toHaveLength(0);
  });

  it("renders Team 1 as Us (teal) across Broadcast HUD, Inspector, and Match Analysis when focusTeam === 1", async () => {
    const replay = makeFixtureReplay();
    replay.meta.replayHash = "hash-t1-us";
    replay.meta.povPlayerIds = ["p2"];
    replay.meta.finalScore = [120, 250];
    replay.players = [
      { ...replay.players[0], id: "p1", ign: "OppLeader", team: 0, slot: 0, isPov: false },
      { ...replay.players[1], id: "p2", ign: "OurFocusStar", team: 1, slot: 0, isPov: true },
    ];
    const summary: ReplaySummary = {
      id: "rep-t1",
      sha256: "sha-t1",
      filename: "t1.bin",
      region: "garena",
      packageName: "com.garena.game.codm",
      matchSessionId: "sess-t1",
      recordedAt: 1730000000000,
      mapId: 268500997,
      mapName: "Takeoff",
      mode: "hardpoint",
      roomType: "custom",
      durationMs: 90000,
      finalScore: [120, 250],
      focusTeam: 1,
      players: [
        { id: "p1", ign: "OppLeader", team: 0, stats: replay.players[0].stats, isPov: false },
        { id: "p2", ign: "OurFocusStar", team: 1, stats: replay.players[1].stats, isPov: true },
      ],
      scrimId: null,
      notes: null,
      povCount: 1,
      createdAt: 1730000000000,
    };

    mockFetchJson({
      "GET /api/replays/rep-t1": () => ({
        replay,
        metaRow: {
          id: "rep-t1",
          sha256: "sha-t1",
          filename: summary.filename,
          rawPath: "data/replays/sha-t1.bin",
          crepPath: "data/parsed/rep-t1.crep",
          region: "garena",
          packageName: "com.garena.game.codm",
          matchSessionId: "sess-t1",
          recordedAt: summary.recordedAt,
          mapId: 268500997,
          mapName: "Takeoff",
          mode: "hardpoint",
          durationMs: 90000,
          scoreTeam0: 120,
          scoreTeam1: 250,
          scrimId: null,
          notes: null,
          createdAt: summary.createdAt,
        },
        summary,
        povs: [],
      }),
      "GET /api/analytics/replay/rep-t1": () => ({
        id: "rep-t1",
        mode: "hardpoint",
        gunfights: {
          players: [
            { playerId: "p1", ign: "OppLeader", team: 0, isBot: false, kills: 10, deaths: 15, kd: 0.67, assists: 1, damage: 1200, weaponDamage: 1200, shotsHit: 40, headshots: 4, headshotPct: 10, headshotKillPct: 10, avgBulletsToKill: 4, avgTtkMs: 300, slides: 5, jumps: 2, prones: 0, crouches: 1, mantles: 0, distanceM: 200, weakEscapes: 1, adr: 800, trades: 1, tradedDeaths: 1, untradedIsolatedDeaths: 4, spawnKills: 0, noGunDeaths: 0 },
            { playerId: "p2", ign: "OurFocusStar", team: 1, isBot: false, kills: 20, deaths: 10, kd: 2.0, assists: 4, damage: 2400, weaponDamage: 2400, shotsHit: 90, headshots: 18, headshotPct: 20, headshotKillPct: 20, avgBulletsToKill: 3, avgTtkMs: 220, slides: 12, jumps: 6, prones: 0, crouches: 2, mantles: 1, distanceM: 350, weakEscapes: 3, adr: 1600, trades: 3, tradedDeaths: 2, untradedIsolatedDeaths: 1, spawnKills: 0, noGunDeaths: 0 },
          ],
          gunfightLogs: [],
          teams: [
            { team: 0, kills: 10, deaths: 15, kd: 0.67, assists: 1, damage: 1200, weaponDamage: 1200, shotsHit: 40, headshots: 4, headshotPct: 10, weakEscapes: 1, trades: 1, tradedDeaths: 1, untradedIsolatedDeaths: 4, spawnKills: 0, noGunDeaths: 0, whyYouDied: { alone: 3, caughtSprinting: 1, mateNearDidntTrade: 0, onObjective: 2 } },
            { team: 1, kills: 20, deaths: 10, kd: 2.0, assists: 4, damage: 2400, weaponDamage: 2400, shotsHit: 90, headshots: 18, headshotPct: 20, weakEscapes: 3, trades: 3, tradedDeaths: 2, untradedIsolatedDeaths: 1, spawnKills: 0, noGunDeaths: 0, whyYouDied: { alone: 1, caughtSprinting: 0, mateNearDidntTrade: 1, onObjective: 4 } },
          ],
        },
        hardpoint: {
          totalHillTimeMs: [25_000, 95_000],
          totalContestedMs: 12_000,
          rotations: [],
        },
      }),
      "GET /api/analytics/debrief/rep-t1": () => ({
        id: "rep-t1",
        debrief: {
          focusTeam: 1,
          headline: "Team 2 win",
          whatWorked: ["Strong hill hold"],
          toFix: ["Tighten setups"],
          nextSessionGoal: "Hold P2 spawns",
          keyMoments: [],
          ratingSummary: {
            mode: "hardpoint",
            includeBots: false,
            lobbyMeanRating: 1,
            weights: { gunfight: 0.3, survival: 0.2, trades: 0.15, objective: 0.25, utility: 0.1 },
            formulaDescription: "test",
            players: [
              { rank: 1, playerId: "p2", ign: "OurFocusStar", team: 1, isBot: false, rating: 1.35, rawImpact: 1.5, effectiveKills: 20, spawnKillsExcluded: 0, deaths: 10, adjustedKd: 2.0, components: { gunfight: 1.2, survival: 1.1, trades: 1.0, objective: 1.3, utility: 1.0 }, factors: { kills: 1.3, dmg: 1.3, surv: 1.2, assists: 1.2, trades: 1.2, obj: 1.3, open: 1, util: 1, rot: 1 } },
              { rank: 2, playerId: "p1", ign: "OppLeader", team: 0, isBot: false, rating: 0.65, rawImpact: 0.7, effectiveKills: 10, spawnKillsExcluded: 0, deaths: 15, adjustedKd: 0.67, components: { gunfight: 0.7, survival: 0.8, trades: 0.8, objective: 0.7, utility: 0.8 }, factors: { kills: 0.7, dmg: 0.7, surv: 0.8, assists: 0.8, trades: 0.8, obj: 0.7, open: 1, util: 1, rot: 1 } },
            ],
          },
        },
      }),
      "GET /api/analytics/utility/rep-t1": () => ({
        id: "rep-t1",
        utility: {
          teams: [
            { team: 0, direct: 1, pressure: 1, wasted: 2, trophyIntercepts: 0, pressurePct: 50, throwsTotal: 4 },
            { team: 1, direct: 3, pressure: 2, wasted: 1, trophyIntercepts: 1, pressurePct: 83, throwsTotal: 7 },
          ],
          players: [],
          events: [
            { tMs: 5000, actorId: "p2", actorIgn: "OurFocusStar", team: 1, objectId: 10, itemName: "Frag", kind: "lethal", impact: "Direct" },
            { tMs: 6000, actorId: "p1", actorIgn: "OppLeader", team: 0, objectId: 11, itemName: "Smoke", kind: "tactical", impact: "Pressure" },
          ],
        },
      }),
      "GET /api/replays/rep-t1/annotations": () => ({ replayId: "rep-t1", annotations: [] }),
      "GET /api/maps/268500997": () => ({ map: null, calibration: null, userImageUrl: null }),
      "GET /api/replays": () => ({ replays: [summary] }),
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/teams": () => ({ teams: [], rosters: [], perspective: null }),
    });

    render(<ReplayPage replayId="rep-t1" />);
    const selectedCard = await screen.findByTestId("selected-player-broadcast-card");
    // SelectedPlayerCard must show OurFocusStar (team 1 = Us) in prism lime, NOT rose!
    expect(selectedCard.textContent).toContain("OurFocusStar");
    expect(selectedCard.innerHTML).toContain("bg-prism");

    // Inspector Kills tab: OurFocusStar prism lime, OppLeader rose
    fireEvent.click(screen.getByTestId("toggle-inspector-drawer"));
    const drawer = screen.getByTestId("replay-inspector-drawer");
    fireEvent.click(within(drawer).getByRole("button", { name: /^Kills$/i }));
    const killsBtn = await within(drawer).findByRole("button", { name: /OurFocusStar/i });
    const killerSpan = Array.from(killsBtn.querySelectorAll("span")).find((s) => s.textContent === "OurFocusStar");
    expect(killerSpan?.className).toContain("text-prism");

    // Inspector Stuff tab "Us" filter selects Team 1 (Frag by OurFocusStar)
    fireEvent.click(within(drawer).getByRole("button", { name: /^Stuff$/i }));
    fireEvent.click(await within(drawer).findByRole("button", { name: /^Us$/i }));
    expect(within(drawer).getByText(/Frag/)).toBeInTheDocument();
    expect(within(drawer).queryByText(/Smoke/)).not.toBeInTheDocument();

    // Match Analysis: "Us (Team 2)" rendered in prism lime, Leaderboard OurFocusStar in prism lime
    fireEvent.click(screen.getByRole("button", { name: /Match Analysis & Debrief/i }));
    const usHeader = await screen.findByText("Us (Team 2)");
    expect(usHeader.className).toContain("text-prism");
  });

  it("settles StatsPage loading bar on Player Profile and avoids double-fetching my-stats on mount", async () => {
    let myStatsCalls = 0;
    const summary = makeSummary();
    mockFetchJson({
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/replays": () => ({ replays: [summary] }),
      "GET /api/maps": () => ({ maps: [], calibrations: [] }),
      "GET /api/teams": () => ({ teams: [], rosters: [], perspective: { playerId: null, rosterId: null } }),
      "GET /api/analytics/overview": () => ({
        matchCount: 1,
        wins: 1,
        losses: 0,
        draws: 0,
        winRate: 100,
        avgKd: 1.8,
        avgRating: 1.2,
        includeTraining: false,
        includeBots: false,
        roomCounts: { custom: 1, ranked: 0, training: 0, all: 1 },
        modeBreakdown: [],
        mapBreakdown: [],
        zoneBreakdown: [],
        players: [],
      }),
      "GET /api/analytics/my-stats": () => {
        myStatsCalls += 1;
        return {
          profile: {
            focusPlayerId: "p1",
            focusIgn: "AlphaOne",
            availablePlayers: [{ playerId: "p1", ign: "AlphaOne", matches: 1, povMatches: 1, wins: 1 }],
            totals: {
              maps: 1, wins: 1, losses: 0, draws: 0, winRatePct: 100, kills: 18, deaths: 10, kd: 1.8, assists: 5,
              rating: 1.2, ratingFactors: { kills: 1.1, dmg: 1.1, surv: 1.0, assists: 1.0, trades: 1.0, obj: 1.0, open: 1.0, util: 1.0, rot: 1.0 },
              killsPerMap: 18, teamKillSharePct: 30, trades: 3, tradesPerMap: 3, shotsHit: 60, shotsHitPerMap: 60,
              headshots: 12, headshotPct: 20, damage: 2150, weaponDamage: 2000, dmgPerMap: 2150, dmgPerHpMap: 2150,
              dmgPerKill: 119, shareOfTeamDamagePct: 28, avgAliveSecPerLife: 24,
            },
            teamRanks: {},
            standouts: { ready: false, minMaps: 5, strengths: [], toWorkOn: [], note: "" },
            youVsLobbies: { mapsCompared: 1, biggestGap: null, ahead: null, rows: [] },
            hardpointFunnel: null,
            roundModesFunnel: null,
            mapSeries: [],
            byMode: [],
            byMap: [],
            weaponsAndEquipment: {
              categoryBars: [],
              perWeaponTable: [],
              lethalSummary: { throwsPerMap: 0, directPct: 0, pressurePct: 0, voidPct: 0, kills: 0 },
              tacticalSummary: { throwsPerMap: 0, directPct: 0, pressurePct: 0, voidPct: 0, stops: 0 },
              utilityItemTable: [],
              trophyStopsTotal: 0,
            },
            skillsAndStreaks: {
              skillUsesPerMap: 0,
              skillActivations: 0,
              killsPerSkillUse: 0,
              skillKills: 0,
              usefulSkillPct: 0,
              streaksPerMap: 0,
              streakActivations: 0,
              streakKills: 0,
              noGunDeathPct: 0,
              noGunCount: 0,
              noGunBreakdown: [],
            },
            fights: {
              shareOfTeamDamagePct: 28,
              dmgPerHpMap: 2150,
              dmgPerKill: 119,
              caughtSprintingPct: 0,
              lobbySprintPct: 0,
              diedAlonePct: 0,
              lobbyIsoPct: 0,
              duels: {
                "<10m": { wins: 0, losses: 0 },
                "10-25m": { wins: 0, losses: 0 },
                ">25m": { wins: 0, losses: 0 },
              },
            },
            progression: {
              metricKey: "match_rating",
              label: "Match Rating",
              unit: "",
              comparator: "gte",
              kind: "none",
              objectiveTitle: null,
              targetValue: null,
              beforeAvg: null,
              afterAvg: null,
              beforeCount: 0,
              afterCount: 0,
              confidence: "first_lead",
              points: [],
            },
            formOverTime: { ready: false, sessions: [], mentalSplits: [] },
            spotMap: null,
          },
        };
      },
    });

    render(<StatsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Player Profile" }));
    expect(await screen.findByRole("heading", { name: /My Stats · AlphaOne/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByLabelText(/Loading analytics/i)).not.toBeInTheDocument();
    });
    expect(myStatsCalls).toBe(1);
  });

  it("renders DebriefPage whole-team summary, per-player Pros/Cons without POV switching, and flips team perspective", async () => {
    const requestedSides: string[] = [];
    const onOpenReplay = vi.fn();

    mockFetchJson({
      "GET /api/analytics/debrief/sessions": () => ({
        sessions: [
          {
            sessionKey: "date:2026-12-16:custom",
            label: "2026-12-16 · Scrim Block",
            date: "2026-12-16",
            scrimId: null,
            roomType: "custom",
            opponent: "BRV",
            mapCount: 2,
            wins: 2,
            losses: 0,
            draws: 0,
            modes: ["hardpoint"],
            replayIds: ["r1", "r2"],
            latestAt: 1765800000000,
          },
        ],
      }),
      "GET /api/analytics/debrief/session": (_init, url) => {
        const u = String(url ?? "");
        const isOpp = u.includes("focusSide=opponent");
        requestedSides.push(isOpp ? "opponent" : "us");
        return {
          sessionKey: "date:2026-12-16:custom",
          session: {
            sessionKey: "date:2026-12-16:custom",
            label: "2026-12-16 · Scrim Block",
            date: "2026-12-16",
            scrimId: null,
            roomType: "custom",
            opponent: "BRV",
            mapCount: 2,
            latestAt: 1765800000000,
          },
          reviews: [],
          debrief: {
            mapsCount: 2,
            wins: isOpp ? 0 : 2,
            losses: isOpp ? 2 : 0,
            draws: 0,
            focusTeam: isOpp ? 1 : 0,
            focusTeamLabel: isOpp ? "BRV" : "AE",
            opponentTeamLabel: isOpp ? "AE" : "BRV",
            focusPlayerId: null,
            focusIgn: isOpp ? "BRV" : "AE",
            availablePlayers: [
              { playerId: "p1", ign: isOpp ? "BRV Lead" : "AE Star", maps: 2, isPov: true },
              { playerId: "p2", ign: isOpp ? "BRV Anchor" : "AE Leaky", maps: 2, isPov: false },
            ],
            kpis: {
              rating: 1.15,
              ratingDelta: null,
              ratingFactors: { kills: 1.1, dmg: 1.1, surv: 1.0, assists: 1.0, trades: 1.1, obj: 1.1, open: 1.0, util: 1.0, rot: 1.15 },
              kills: 80,
              deaths: 60,
              kd: 1.33,
              kdDelta: null,
              dmgPerMap: 3100,
              sndAdr: null,
              hillTimeSecPerMap: 68,
              hillTimeDeltaSec: null,
              deathsTradedPct: 48,
              avgAliveSecPerLife: 21,
              hasHp: true,
              hasSnd: false,
            },
            verdict: {
              summaryLine: "Strong rotation & trade discipline.",
              bestFactor: { key: "rot", label: "Rotation cuts", value: 1.15 },
              weakestFactor: { key: "util", label: "Utility", value: 0.92 },
              comparedMaps: 0,
            },
            teamBrief: {
              focusTeam: isOpp ? 1 : 0,
              focusTeamLabel: isOpp ? "BRV" : "AE",
              opponentTeamLabel: isOpp ? "AE" : "BRV",
              verdictTitle: isOpp ? "BRV trailed 0–2 vs AE" : "AE 2–0 over BRV (1.33 Team K/D)",
              verdictDetail: "Rotated faster on 70% of hills.",
              teamKd: 1.33,
              oppKd: 0.75,
              teamAdr: 3100,
              oppAdr: 2200,
              teamTrades: 28,
              deathsTradedPct: 48,
              untradedIsolatedPct: 26,
              noGunDeaths: 2,
              caughtSprintingPct: 18,
              hasHardpoint: true,
              rotTotal: 8,
              rotFasterPct: 70,
              rotLatePct: 12,
              rotDiedPct: 10,
              teamAvg1stArrivalSec: -1.5,
              oppAvg1stArrivalSec: 2.3,
              teamAvg3rdArrivalSec: 1.8,
              oppAvg3rdArrivalSec: 4.9,
              rotationVerdict: "Rotated faster than BRV on 70% of hills.",
              utilityThrowsPerMap: 11.5,
              oppUtilityThrowsPerMap: 14.0,
              utilityPressurePct: 58,
              utilityVoidPct: 25,
              oppUtilityVoidPct: 44,
              trophyIntercepts: 6,
              interceptedByEnemyTrophy: 2,
              operatorUses: 4,
              operatorKills: 6,
              operatorWasted: 0,
              utilityVerdict: "Purposeful utility (11.5/map · 58% pressure/hit · 6 Trophy denials).",
              mapControlPct: 57,
              oppMapControlPct: 43,
              spawnFavorPct: 62,
              firstBloodWinPct: null,
              firstBloodSharePct: null,
              firstBloodsFor: 0,
              firstBloodsAgainst: 0,
              livesUsedFor: null,
              livesUsedAgainst: null,
              standoutPlayer: {
                playerId: "p1",
                ign: isOpp ? "BRV Lead" : "AE Star",
                roleTag: "Slayer",
                headline: `${isOpp ? "BRV Lead" : "AE Star"} led team (1.38 Rating)`,
                detail: "1.65 K/D across 2 map(s).",
                rating: 1.38,
                metric: "1.38 MR · 1.65 K/D",
              },
              needsImprovementPlayer: {
                playerId: "p2",
                ign: isOpp ? "BRV Anchor" : "AE Leaky",
                roleTag: "Hill Anchor",
                headline: `${isOpp ? "BRV Anchor" : "AE Leaky"}: High isolated deaths (52%)`,
                detail: "Play within 12m trade range.",
                rating: 0.82,
                metric: "52% alone",
              },
              teamStrengths: [{ title: "Faster hill rotations", detail: "Beat opponent on 70% of transitions." }],
              teamLeaks: [{ title: "Use slightly more break utility", detail: "11.5/map vs 14.0/map." }],
            },
            whatWorked: [{ title: "Crisp rotations", detail: "70% faster 1st arrival.", metric: "70%" }],
            focusNext: [{ title: "More break utility", detail: "Open hills with nades.", metricText: "11.5/map", clips: [] }],
            whyYouDied: { totalDeaths: 60, rows: [], tradedPct: 48, killedMostlyBy: [] },
            yourFights: { duels: [], killCategories: [], topWeapon: { name: "BAL-27", kills: 40 } },
            hillPositioning: null,
            mapByMap: [],
            playerCards: [
              {
                playerId: "p1",
                ign: isOpp ? "BRV Lead" : "AE Star",
                team: isOpp ? 1 : 0,
                maps: 2,
                roleTag: "Slayer",
                isStandout: true,
                needsFocus: false,
                rating: 1.38,
                kills: 45,
                deaths: 27,
                assists: 10,
                kd: 1.67,
                adr: 3500,
                dmgPerMap: 3500,
                hillTimeSec: 52,
                mapControlPct: 58,
                trades: 16,
                deathsTradedPct: 55,
                untradedIsolatedPct: 22,
                firstBloods: 0,
                firstDeaths: 0,
                rotTotal: 8,
                rotLatePct: 12,
                rotDiedPct: 0,
                avgRotArrivalSec: -1.2,
                utilityThrows: 12,
                utilityPressurePct: 65,
                utilityVoidPct: 20,
                trophyStops: 3,
                operatorKills: 4,
                operatorWasted: 0,
                noGunDeaths: 0,
                caughtSprintingPct: 14,
                slides: 40,
                jumps: 20,
                avgTtkMs: 220,
                topWeapon: "BAL-27",
                duels: { closePct: 68, midPct: 62, longPct: 55 },
                pros: [{ title: "High overall impact (1.38 Rating)", detail: "1.67 K/D across 2 maps.", metric: "1.38 MR" }],
                cons: [{ title: "Watch Utility output", detail: "Keep nades rolling.", metric: "12 throws" }],
                whatWorked: [{ title: "High overall impact (1.38 Rating)", detail: "1.67 K/D across 2 maps.", metric: "1.38 MR" }],
                focusNext: [{ title: "Watch Utility output", detail: "Keep nades rolling.", metric: "12 throws" }],
                goodNotes: ["High overall impact"],
                fixNotes: ["Watch Utility output"],
              },
              {
                playerId: "p2",
                ign: isOpp ? "BRV Anchor" : "AE Leaky",
                team: isOpp ? 1 : 0,
                maps: 2,
                roleTag: "Hill Anchor",
                isStandout: false,
                needsFocus: true,
                rating: 0.82,
                kills: 20,
                deaths: 31,
                assists: 8,
                kd: 0.65,
                adr: 2200,
                dmgPerMap: 2200,
                hillTimeSec: 84,
                mapControlPct: 56,
                trades: 8,
                deathsTradedPct: 32,
                untradedIsolatedPct: 52,
                firstBloods: 0,
                firstDeaths: 0,
                rotTotal: 8,
                rotLatePct: 38,
                rotDiedPct: 25,
                avgRotArrivalSec: 3.4,
                utilityThrows: 10,
                utilityPressurePct: 50,
                utilityVoidPct: 45,
                trophyStops: 3,
                operatorKills: 2,
                operatorWasted: 1,
                noGunDeaths: 2,
                caughtSprintingPct: 35,
                slides: 24,
                jumps: 12,
                avgTtkMs: 280,
                topWeapon: "Switchblade X9",
                duels: { closePct: 36, midPct: 48, longPct: 40 },
                pros: [{ title: "Anchored active Hardpoint hills", detail: "1:24/map on hill.", metric: "1:24/map" }],
                cons: [
                  {
                    title: "High isolated untraded deaths (52%)",
                    detail: "16 deaths away from trade support.",
                    metric: "52% alone",
                    clip: { replayId: "r1", mapName: "Takeoff", tMs: 42000, timeLabel: "0:42" },
                  },
                ],
                whatWorked: [{ title: "Anchored active Hardpoint hills", detail: "1:24/map on hill.", metric: "1:24/map" }],
                focusNext: [
                  {
                    title: "Tighten bait-and-switch pairing",
                    detail: "Play within 12–15m of buddy.",
                    metric: "52% -> <=35%",
                    clip: { replayId: "r1", mapName: "Takeoff", tMs: 42000, timeLabel: "0:42" },
                  },
                ],
                goodNotes: ["Anchored active hills"],
                fixNotes: ["High isolated untraded deaths (52%)"],
              },
            ],
          },
        };
      },
    });

    const { container } = render(<DebriefPage onOpenReplay={onOpenReplay} />);
    await waitFor(() => {
      const screenView = within(container.querySelector(".print-screen-view") as HTMLElement);
      expect(screenView.getByText(/AE 2–0 over BRV/i)).toBeInTheDocument();
      expect(screenView.getByText("AE Star")).toBeInTheDocument();
      expect(screenView.getByText("AE Leaky")).toBeInTheDocument();
      expect(screenView.getByText(/High isolated untraded deaths \(52%\)/i)).toBeInTheDocument();
      expect(screenView.getByText(/Rotated faster than BRV on 70% of hills/i)).toBeInTheDocument();
    });

    // Clicking clip jump button on an individual player card jumps straight to replay timestamp
    const screenView = within(container.querySelector(".print-screen-view") as HTMLElement);
    fireEvent.click(screenView.getByRole("button", { name: "0:42" }));
    expect(onOpenReplay).toHaveBeenCalledWith("r1", 42000);

    // Flip perspective to Opponent squad cleanly
    fireEvent.click(screenView.getByRole("button", { name: /Flip/i }));
    await waitFor(() => {
      expect(requestedSides).toContain("opponent");
      const sv = within(container.querySelector(".print-screen-view") as HTMLElement);
      expect(sv.getByText(/BRV trailed 0–2 vs AE/i)).toBeInTheDocument();
      expect(sv.getByText("BRV Lead")).toBeInTheDocument();
    });

    // Dedicated dark PDF & PNG server export + 501 browser-print fallback
    const originalFetch = globalThis.fetch;
    const exportRequests: Array<{ preset: string; kind: string; format: string }> = [];
    let simulateUnavailable = false;
    const prevCreateUrl = URL.createObjectURL;
    const prevRevokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:mock-dark-export");
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("/api/analytics/debrief/png-chunks")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { preset?: string; kind?: string };
        exportRequests.push({ preset: parsed.preset ?? "", kind: parsed.kind ?? "", format: "png-chunks" });
        return new Response(
          JSON.stringify({
            total: 2,
            chunks: [
              {
                index: 1,
                total: 2,
                title: "Part 1 · Team Executive Summary",
                filename: "AE-vs-BRV-1Page-Part1of2.png",
                width: 1588,
                height: 840,
                mimeType: "image/png",
                base64: "iVBORw0KGgo=",
              },
              {
                index: 2,
                total: 2,
                title: "Part 2 · Roster Players 1–2",
                filename: "AE-vs-BRV-1Page-Part2of2.png",
                width: 1588,
                height: 1120,
                mimeType: "image/png",
                base64: "iVBORw0KGgo=",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("/api/analytics/debrief/pdf") || url.startsWith("/api/analytics/debrief/png")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          preset?: string;
          kind?: string;
          format?: string;
        };
        const fmt = parsed.format ?? (url.includes("/png") ? "png" : "pdf");
        exportRequests.push({ preset: parsed.preset ?? "", kind: parsed.kind ?? "", format: fmt });
        if (simulateUnavailable) {
          return new Response(
            JSON.stringify({ code: "PDF_BROWSER_NOT_FOUND", error: "Headless Chrome not installed" }),
            { status: 501, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(fmt === "png" ? "PNG" : "%PDF-1.4 mock-dark-esports-pdf", {
          status: 200,
          headers: {
            "Content-Type": fmt === "png" ? "image/png" : "application/pdf",
            "Content-Disposition": `attachment; filename="AE-vs-BRV-${parsed.preset === "one_page" ? "1Page" : "Full"}.${fmt}"`,
          },
        });
      }
      return originalFetch(input, init);
    });

    try {
      // Primary path: direct vector dark PDF + Messenger chunked PNG modal
      fireEvent.click(screenView.getByRole("button", { name: /1-Page PDF/i }));
      await waitFor(() => {
        expect(exportRequests).toContainEqual({ preset: "one_page", kind: "session", format: "pdf" });
        expect(clickSpy).toHaveBeenCalledTimes(1);
      });
      fireEvent.click(screenView.getByRole("button", { name: /1-Page PNG/i }));
      await waitFor(() => {
        expect(exportRequests).toContainEqual({ preset: "one_page", kind: "session", format: "png-chunks" });
        expect(screen.getByText(/Messenger HD PNG Chunks \(2 parts\)/i)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Download All \(2 PNGs\)/i })).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole("button", { name: /Close PNG chunks/i }));
      expect(printSpy).not.toHaveBeenCalled();

      // Fallback path when HTTP 501 PDF_BROWSER_NOT_FOUND occurs -> dark window.print() sheet
      simulateUnavailable = true;
      fireEvent.click(screenView.getByRole("button", { name: /Full PDF/i }));
      await waitFor(() => {
        expect(printSpy).toHaveBeenCalledTimes(1);
      });
      const reportFull = within(container.querySelector(".print-report-sheet") as HTMLElement);
      expect(reportFull.getByText(/COMPREHENSIVE SCRIM & MATCH DEBRIEF/i)).toBeInTheDocument();
      expect(reportFull.getAllByText(/Cons & Focus Next Drills/i).length).toBeGreaterThan(0);

      fireEvent.click(screenView.getByRole("button", { name: /1-Page PDF/i }));
      await waitFor(() => {
        expect(printSpy).toHaveBeenCalledTimes(2);
      });
      const report1Page = within(container.querySelector(".print-report-sheet") as HTMLElement);
      expect(report1Page.getByText(/1-PAGE EXECUTIVE SCRIM SHEET/i)).toBeInTheDocument();
      expect(report1Page.getByText("SLAYER")).toBeInTheDocument();
    } finally {
      clickSpy.mockRestore();
      printSpy.mockRestore();
      URL.createObjectURL = prevCreateUrl;
      URL.revokeObjectURL = prevRevokeUrl;
    }
  });
});
