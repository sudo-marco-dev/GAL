import { describe, expect, it } from "vitest";
import {
  clampCamera,
  computeDoubleTapZoom,
  computePinchCamera,
  computeZoomAtPoint,
} from "../src/lib/replayCamera";

describe("replayCamera gesture math", () => {
  it("resets pan to zero when zoom is near 1x", () => {
    expect(clampCamera({ zoom: 1, panX: 120, panY: -80 }, 400, 600)).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
    });
    expect(clampCamera({ zoom: 0.6, panX: 50, panY: 50 }, 400, 600)).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
    });
  });

  it("clamps runaway pan offsets within soft bounds when zoomed", () => {
    const res = clampCamera({ zoom: 3, panX: 9999, panY: -9999 }, 400, 500, 0.18);
    expect(res.zoom).toBe(3);
    expect(res.panX).toBeCloseTo(400 + 72);
    expect(res.panY).toBeCloseTo(-(500 + 90));
  });

  it("anchors world point under focus coordinate when zooming in", () => {
    const stageW = 400;
    const stageH = 400;
    const focus = { x: 300, y: 150 };
    const next = computeZoomAtPoint({ zoom: 1, panX: 0, panY: 0 }, stageW, stageH, 2, focus.x, focus.y);
    expect(next.zoom).toBe(2);
    // Point offset from center (100, -50) stays pinned at (100, -50) after scaling by 2
    expect(next.panX).toBeCloseTo(-100);
    expect(next.panY).toBeCloseTo(50);
  });

  it("handles simultaneous 2-finger pinch zoom and 2-finger pan", () => {
    const res = computePinchCamera(
      { zoom: 1, panX: 0, panY: 0 },
      { x: 150, y: 200 },
      { x: 250, y: 200 },
      { x: 110, y: 230 },
      { x: 310, y: 230 },
      400,
      400,
    );
    expect(res.zoom).toBeCloseTo(2);
    expect(res.panX).toBeCloseTo(10); // midpoint shifted +10px X
    expect(res.panY).toBeCloseTo(30); // midpoint shifted +30px Y
  });

  it("toggles double-tap between 1x and 2.5x", () => {
    const zoomed = computeDoubleTapZoom({ zoom: 1, panX: 0, panY: 0 }, 400, 600, 260, 240);
    expect(zoomed.zoom).toBe(2.5);
    expect(computeDoubleTapZoom(zoomed, 400, 600, 200, 300)).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
    });
  });
});
