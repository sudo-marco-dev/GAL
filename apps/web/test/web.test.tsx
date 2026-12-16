import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MatchReplayV1 } from "@codm/replay-parser";
import { MapCalibrator } from "../src/components/MapCalibrator";
import { ReplayCanvas } from "../src/components/ReplayCanvas";
import { DevelopmentPage } from "../src/pages/DevelopmentPage";
import { LibraryPage } from "../src/pages/LibraryPage";
import { PlaybookPage } from "../src/pages/PlaybookPage";
import { ReplayPage } from "../src/pages/ReplayPage";
import { StatsPage } from "../src/pages/StatsPage";
import type { MapCalibrationRecord, ReplaySummary } from "../src/lib/api";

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

function mockFetchJson(routes: Record<string, (init?: RequestInit) => unknown>) {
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
    const payload = await handler(init);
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
          found: 1,
          imported: 1,
          duplicates: 0,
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

    fireEvent.click(screen.getByRole("button", { name: "Sync from Android (USB)" }));
    await waitFor(() => {
      expect(adbSyncBody?.packageName).toBe("com.garena.game.codm");
    });

    fireEvent.click(screen.getByRole("button", { name: "Import Local Drive Samples" }));
    await waitFor(() => {
      expect(driveImportCalled).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Watch" }));
    expect(onOpenReplay).toHaveBeenCalledWith("rep-1");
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
          players: [],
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
      expect(screen.getByText("AlphaOne")).toBeInTheDocument();
    });

    // Resolved map name & Auto Focus button visible
    expect(screen.getAllByText("Tunisia").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Auto Focus" }));
    expect(screen.getByText("Auto Focus · Gunfights")).toBeInTheDocument();

    // Clicking a player row pins Following camera on that player
    fireEvent.click(screen.getByText("AlphaOne"));
    expect(screen.getByText("Following AlphaOne")).toBeInTheDocument();

    // Switch to Kills tab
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
  });
});

describe("StatsPage", () => {
  it("renders filters, gunfight table, and heatmap explorer controls", async () => {
    let heatmapCalls = 0;

    mockFetchJson({
      "GET /api/scrims": () => ({ scrims: [] }),
      "GET /api/replays": () => ({ replays: [makeSummary()] }),
      "GET /api/maps": () => ({ maps: [], calibrations: [] }),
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

    await waitFor(() => {
      expect(screen.getByText("AlphaOne")).toBeInTheDocument();
      expect(screen.getByText("66.67%")).toBeInTheDocument();
    });

    // Include Training defaults off
    const includeTrainingCb = screen.getByLabelText("Include Training") as HTMLInputElement;
    expect(includeTrainingCb.checked).toBe(false);

    // Switch heatmap kind to kills
    fireEvent.click(screen.getByRole("button", { name: "kills" }));
    await waitFor(() => {
      expect(heatmapCalls).toBeGreaterThanOrEqual(2);
    });
    expect(screen.getByText("Cluster #1")).toBeInTheDocument();

    // Regression: filtering to a map with 0 matching replays clears heatmap directly without calling API
    const callsBeforeEmptyFilter = heatmapCalls;
    fireEvent.change(screen.getByLabelText("Heatmap map"), { target: { value: "269549589" } });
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
      expect(screen.getByText("CUSTOM ROOM")).toBeInTheDocument();
      expect(screen.getByText("RANKED")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: "Custom Rooms" }));
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringContaining("roomType=custom"), undefined);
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
      expect(screen.getByText(/-0:03/)).toBeInTheDocument();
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
