import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import React from "react";
import type { AffineMatrix } from "@codm/analytics";
import {
  collectUnifiedLandmarks,
  evaluateSteppingAccuracy,
} from "../src/lib/studioAlignment";
import { PointDrawerStudio } from "../src/components/PointDrawerStudio";

describe("studioAlignment", () => {
  it("merges drawn polygons and spawn pins with drawn polygon centroids taking priority", () => {
    const anchors = [
      { label: "P1", kind: "hardpoint" as const, x: 0, z: 0 },
      { label: "P2", kind: "hardpoint" as const, x: -25, z: 34 },
      { label: "ATK Spawn", kind: "spawn" as const, x: -3, z: -80 },
    ];
    const pins = [
      { label: "P1", kind: "hardpoint" as const, pixel: { x: 999, y: 999 } },
      { label: "ATK Spawn", kind: "spawn" as const, pixel: { x: 325, y: 1015 } },
    ];
    const shapes = [
      {
        id: "p1-drawn",
        label: "P1",
        kind: "hardpoint" as const,
        shape: "rect" as const,
        polygon: [],
        pixelPolygon: [
          { x: 940, y: 960 },
          { x: 1060, y: 960 },
          { x: 1060, y: 1140 },
          { x: 940, y: 1140 },
        ],
        pixelCenter: { x: 1000, y: 1050 },
      },
    ];

    const unified = collectUnifiedLandmarks(shapes, pins, anchors);
    expect(unified).toHaveLength(2);
    const p1 = unified.find((l) => l.label === "P1");
    const atk = unified.find((l) => l.label === "ATK Spawn");
    expect(p1?.pixel).toEqual({ x: 1000, y: 1050 });
    expect(atk?.pixel).toEqual({ x: 325, y: 1015 });
  });

  it("evaluates stepping hit/miss accuracy and landmark residuals accurately", () => {
    const matrix: AffineMatrix = [10, 0, 1000, 0, -10, 1000];
    const shapes = [
      {
        id: "p1-s",
        label: "P1",
        kind: "hardpoint" as const,
        shape: "rect" as const,
        polygon: [],
        pixelPolygon: [
          { x: 950, y: 950 },
          { x: 1050, y: 950 },
          { x: 1050, y: 1050 },
          { x: 950, y: 1050 },
        ],
        pixelCenter: { x: 1000, y: 1000 },
      },
    ];

    const report = evaluateSteppingAccuracy({
      matrix,
      warpAnchors: [],
      landmarks: [{ label: "P1", world: { x: 0, z: 0 }, pixel: { x: 1000, y: 1000 } }],
      shapes,
      steppingSamples: {
        P1: {
          inSolo: [
            [0, 0], // inside (1000, 1000)
            [2, 2], // inside (1020, 980)
            [8, 0], // outside (1080, 1000)
          ],
          outEmpty: [
            [12, 0], // outside (good)
            [0, 0], // inside (violation)
          ],
        },
      },
    });

    expect(report.meanAffineErrPx).toBe(0);
    expect(report.hills).toHaveLength(1);
    expect(report.hills[0].inHit).toBe(2);
    expect(report.hills[0].inTotal).toBe(3);
    expect(report.hills[0].missPtsPx).toHaveLength(1);
    expect(report.hills[0].outGood).toBe(1);
    expect(report.hills[0].outTotal).toBe(2);
    expect(report.hills[0].outMissPtsPx).toHaveLength(1);
  });

  it("renders workbench controls: Rebuild .bin Data, Stepping Dots toggle, Sync catalog, and Proof Strip", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ records: {}, record: { slug: "arsenal", shapes: [], pins: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    render(React.createElement(PointDrawerStudio));
    expect(screen.getByTestId("studio-rebuild-clouds")).toBeInTheDocument();
    expect(screen.getByTestId("studio-stepping-dots-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("studio-sync-catalog")).toBeInTheDocument();
    expect(screen.getByTestId("studio-proof-strip")).toBeInTheDocument();
  });
});
