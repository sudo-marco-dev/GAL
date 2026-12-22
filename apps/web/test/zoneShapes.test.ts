import { describe, expect, it } from "vitest";
import type { AffineMatrix } from "@codm/analytics";
import {
  buildChamferedZonePolygon,
  canonicalHillZoneId,
  extractWallAwareZonePolygon,
  invertAffineMatrix,
  pointInPolygon,
  pointInZoneShape,
  resolveHillZoneOverride,
} from "../src/lib/zoneShapes";

describe("zoneShapes reactive geometry", () => {
  it("evaluates concave L-corridor and circular zones accurately", () => {
    // Concave L-shape covering x in [0..10], z in [0..4] + x in [0..4], z in [0..10]
    const lPoly = [
      { x: 0, z: 0 },
      { x: 10, z: 0 },
      { x: 10, z: 4 },
      { x: 4, z: 4 },
      { x: 4, z: 10 },
      { x: 0, z: 10 },
    ];
    expect(pointInPolygon(2, 8, lPoly)).toBe(true);
    expect(pointInPolygon(8, 2, lPoly)).toBe(true);
    // Notch exterior corner (8, 8) is OUTSIDE concave L-corridor even though inside bbox!
    expect(pointInPolygon(8, 8, lPoly)).toBe(false);

    const p1Circle = { shape: "circle" as const, x: -14.66, z: -45.25, radiusM: 8.8 };
    expect(pointInZoneShape(-14.66, -45.25, p1Circle)).toBe(true);
    expect(pointInZoneShape(-14.66 + 7.5, -45.25, p1Circle)).toBe(true);
    expect(pointInZoneShape(-14.66 + 9.5, -45.25, p1Circle)).toBe(false);

    const p2L = { shape: "polygon" as const, polygon: lPoly, x: 2, z: 2 };
    expect(pointInZoneShape(2, 8, p2L)).toBe(true);
    expect(pointInZoneShape(8, 8, p2L)).toBe(false);
  });

  it("flood-fills wall-bounded room interiors and simplifies outer boundary contours", () => {
    const W = 40;
    const H = 40;
    const grid = new Uint8Array(W * H);
    // Carve an L-shaped room walled at boundaries (0 = wall/void, 1 = walkable floor)
    for (let y = 10; y <= 24; y++) {
      for (let x = 8; x <= 28; x++) {
        // Block upper-right quadrant (x > 18 && y < 18) to create an L-corridor
        if (x > 18 && y < 18) continue;
        grid[y * W + x] = 1;
      }
    }

    const worldToPixel: AffineMatrix = [10, 0, 0, 0, -10, 400];
    const inv = invertAffineMatrix(worldToPixel)!;
    expect(inv).not.toBeNull();

    const poly = extractWallAwareZonePolygon(grid, W, H, 12, 20, 14, 1, inv);
    expect(poly).not.toBeNull();
    expect(poly!.length).toBeGreaterThanOrEqual(4);
    expect(poly!.length).toBeLessThan(20);

    // Center inside the L-corridor (gx=12.5, gy=20.5 -> world x=1.25, z=37.95) is inside
    expect(pointInPolygon(1.25, 37.95, poly!)).toBe(true);
    // Blocked upper-right wall pocket (gx=24.5, gy=12.5 -> world x=2.45, z=38.75) must remain OUTSIDE!
    expect(pointInPolygon(2.45, 38.75, poly!)).toBe(false);
  });

  it("builds chamfered octagonal fallback zones with 8 vertices", () => {
    const oct = buildChamferedZonePolygon(0, 0, 5, 5);
    expect(oct).toHaveLength(8);
    expect(pointInPolygon(0, 0, oct)).toBe(true);
    expect(pointInPolygon(4.8, 4.8, oct)).toBe(false);
  });

  it("matches 0-based replay.hills to 1-based Point Studio hp-1..hp-4 zoneOverrides without shifting or stacking", () => {
    const hills = [
      { index: 0, label: "P1" },
      { index: 1, label: "P2" },
      { index: 2, label: "P3" },
      { index: 3, label: "P4" },
    ];
    const overrides = [
      { id: "hp-1", label: "P1", x: 0, z: 0 },
      { id: "hp-2", label: "P2", x: -25, z: 34 },
      { id: "hp-3", label: "P3", x: 29, z: -24 },
      { id: "hp-4", label: "P4", x: -30, z: 0 },
    ];

    expect(canonicalHillZoneId(hills[0])).toBe("hp-1");
    expect(resolveHillZoneOverride(hills[0], overrides)?.id).toBe("hp-1");
    expect(resolveHillZoneOverride(hills[1], overrides)?.id).toBe("hp-2");
    expect(resolveHillZoneOverride(hills[2], overrides)?.id).toBe("hp-3");
    expect(resolveHillZoneOverride(hills[3], overrides)?.id).toBe("hp-4");
  });
});
