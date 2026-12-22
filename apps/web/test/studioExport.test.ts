import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { buildPointStudioSvg } from "../src/lib/studioExport";
import { PointDrawerStudio } from "../src/components/PointDrawerStudio";

describe("studioExport", () => {
  it("builds a self-contained 2000x2000 SVG with polygons, pins, and JSON metadata", () => {
    const svg = buildPointStudioSvg({
      slug: "hacienda",
      displayName: "Hacienda",
      bgStyle: "tactical",
      shapes: [
        {
          id: "p1-test",
          label: "P1",
          kind: "hardpoint",
          shape: "rect",
          polygon: [
            { x: -10, z: -8 },
            { x: 10, z: -8 },
            { x: 10, z: 8 },
            { x: -10, z: 8 },
          ],
          pixelPolygon: [
            { x: 946, y: 969 },
            { x: 1066, y: 969 },
            { x: 1066, y: 1141 },
            { x: 946, y: 1141 },
          ],
          center: { x: 0, z: 0 },
          pixelCenter: { x: 1006, y: 1055 },
        },
      ],
      pins: [
        { label: "ATK Spawn", kind: "spawn", pixel: { x: 325.49, y: 1015.18 } },
        { label: "DEF Spawn", kind: "spawn", pixel: { x: 1704.64, y: 1123.55 } },
      ],
      fittedMatrix: [0.2, 8.63, 1017, 8.48, 0.1, 1052],
      smoothWarpAnchors: [{ wx: 0, wz: 0, weightX: 1.5, weightY: -2.0, sigmaM: 28 }],
      useLocalWarp: true,
      colorByLabel: new Map([
        ["P1", "#facc15"],
        ["ATK Spawn", "#14b8a6"],
        ["DEF Spawn", "#f97316"],
      ]),
      bgImageDataUrl: "data:image/png;base64,AAAA",
    });

    expect(svg).toContain('viewBox="0 0 2000 2000"');
    expect(svg).toContain('data-slug="hacienda"');
    expect(svg).toContain('data-label="P1"');
    expect(svg).toContain('data-pin-label="ATK Spawn"');
    expect(svg).toContain('data-pin-label="DEF Spawn"');
    expect(svg).toContain('<metadata id="codm-point-geometry">');
    expect(svg).toContain("smoothWarpAnchors");
    expect(svg).toContain('href="data:image/png;base64,AAAA"');
  });
});

describe("PointDrawerStudio viewport pinning & export controls", () => {
  it("defaults to viewport-pinned mode, toggles pin lock, blocks wheel scroll, and exposes PNG/SVG export", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ records: {}, record: { slug: "arsenal", shapes: [], pins: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    const { container } = render(React.createElement(PointDrawerStudio));
    const studio = screen.getByTestId("point-drawer-studio");
    expect(studio.getAttribute("data-pinned")).toBe("true");

    const pinBtn = screen.getByTestId("studio-pin-toggle");
    expect(pinBtn.textContent).toContain("Map Pinned");
    fireEvent.click(pinBtn);
    expect(studio.getAttribute("data-pinned")).toBe("false");
    fireEvent.click(pinBtn);
    expect(studio.getAttribute("data-pinned")).toBe("true");

    expect(screen.getByTestId("studio-export-png")).toBeInTheDocument();
    expect(screen.getByTestId("studio-export-svg")).toBeInTheDocument();

    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    const wheelEv = new WheelEvent("wheel", { deltaY: -120, cancelable: true, bubbles: true });
    const notCanceled = canvas!.dispatchEvent(wheelEv);
    expect(notCanceled).toBe(false);
    expect(wheelEv.defaultPrevented).toBe(true);
  });
});
