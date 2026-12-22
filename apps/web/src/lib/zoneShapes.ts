import type { AffineMatrix } from "@codm/analytics";

export interface ZonePoint2D {
  x: number;
  z: number;
}

export interface ZoneShapeSpec {
  id?: string;
  label?: string;
  x: number;
  z: number;
  radiusM?: number;
  widthM?: number;
  depthM?: number;
  shape?: "circle" | "rect" | "polygon";
  polygon?: ZonePoint2D[];
}

export function canonicalHillZoneId(hill: { index: number; label: string }): string {
  const m = hill.label.trim().match(/^P(\d+)$/i);
  return m ? `hp-${m[1]}` : `hp-${hill.index + 1}`;
}

/**
 * Matches a Hardpoint hill (`index` is 0-based in replay.hills) to its ZoneOverride
 * (which uses 1-based `hp-1..hp-5` IDs from Point & Site Studio, or legacy `hp-0..`).
 * Always matches by label first so `hp-1` (P1) can never hijack `index: 1` (P2).
 */
export function resolveHillZoneOverride<T extends { id: string; label: string }>(
  hill: { index: number; label: string },
  overrides: readonly T[],
): T | undefined {
  const lblKey = hill.label.trim().toUpperCase();
  const byLabel = overrides.find((z) => z.label.trim().toUpperCase() === lblKey);
  if (byLabel) return byLabel;
  const canonicalId = canonicalHillZoneId(hill);
  const byCanonicalId = overrides.find((z) => z.id === canonicalId);
  if (byCanonicalId) return byCanonicalId;
  const legacy = overrides.find((z) => z.id === `hp-${hill.index}`);
  if (legacy && legacy.label.trim().toUpperCase() === lblKey) return legacy;
  return undefined;
}

/** Standard even-odd ray-casting point-in-polygon check in world XZ coordinates. */
export function pointInPolygon(x: number, z: number, polygon: readonly ZonePoint2D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const zi = polygon[i].z;
    const xj = polygon[j].x;
    const zj = polygon[j].z;
    const intersects = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Accurate containment check supporting circle, room polygon, and rect shapes. */
export function pointInZoneShape(x: number, z: number, zone: ZoneShapeSpec): boolean {
  if (zone.shape === "circle") {
    const r = zone.radiusM ?? Math.max(zone.widthM ?? 11, zone.depthM ?? 11) / 2;
    return Math.hypot(x - zone.x, z - zone.z) <= r;
  }
  if (zone.polygon && zone.polygon.length >= 3) {
    return pointInPolygon(x, z, zone.polygon);
  }
  if (zone.widthM && zone.depthM && zone.shape === "rect") {
    return (
      Math.abs(x - zone.x) <= zone.widthM / 2 &&
      Math.abs(z - zone.z) <= zone.depthM / 2
    );
  }
  const r = zone.radiusM ?? 5.5;
  return Math.hypot(x - zone.x, z - zone.z) <= r;
}

export function invertAffineMatrix(m: AffineMatrix): AffineMatrix | null {
  const [a, b, tx, c, d, ty] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-10) return null;
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  return [ia, ib, -(ia * tx + ib * ty), ic, id, -(ic * tx + id * ty)];
}

function perpDist(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function rdpOpen(
  pts: Array<{ x: number; y: number }>,
  eps: number,
): Array<{ x: number; y: number }> {
  if (pts.length <= 2) return pts;
  let maxD = -1;
  let idx = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDist(pts[i], first, last);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > eps) {
    const left = rdpOpen(pts.slice(0, idx + 1), eps);
    const right = rdpOpen(pts.slice(idx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/** Ramer–Douglas–Peucker closed-loop polygon simplifier. */
export function simplifyClosedPolygon(
  pts: Array<{ x: number; y: number }>,
  eps: number,
): Array<{ x: number; y: number }> {
  if (pts.length <= 4) return pts;
  let bestI = 0;
  let bestJ = Math.floor(pts.length / 2);
  let maxDist = -1;
  for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 24))) {
    for (let j = i + 1; j < pts.length; j += Math.max(1, Math.floor(pts.length / 24))) {
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      if (d > maxDist) {
        maxDist = d;
        bestI = i;
        bestJ = j;
      }
    }
  }
  const arc1 = rdpOpen(pts.slice(bestI, bestJ + 1), eps);
  const arc2 = rdpOpen([...pts.slice(bestJ), ...pts.slice(0, bestI + 1)], eps);
  return [...arc1.slice(0, -1), ...arc2.slice(0, -1)];
}

/**
 * Flood-fills walkable cells around seedGrid and traces its wall-hugging outer boundary.
 * Works purely on binary walkability grids so it is fast, deterministic, and unit-testable.
 */
export function extractWallAwareZonePolygon(
  walkable: Uint8Array,
  gridW: number,
  gridH: number,
  seedGx: number,
  seedGy: number,
  maxRadiusCells: number,
  cellSizePx: number,
  invMatrix: AffineMatrix,
): ZonePoint2D[] | null {
  const sx = Math.round(seedGx);
  const sy = Math.round(seedGy);
  if (sx < 1 || sx >= gridW - 1 || sy < 1 || sy >= gridH - 1) return null;

  let startX = sx;
  let startY = sy;
  if (!walkable[startY * gridW + startX]) {
    let found = false;
    for (let r = 1; r <= 4 && !found; r++) {
      for (let dy = -r; dy <= r && !found; dy++) {
        for (let dx = -r; dx <= r && !found; dx++) {
          const nx = sx + dx;
          const ny = sy + dy;
          if (nx >= 1 && nx < gridW - 1 && ny >= 1 && ny < gridH - 1 && walkable[ny * gridW + nx]) {
            startX = nx;
            startY = ny;
            found = true;
          }
        }
      }
    }
    if (!found) return null;
  }

  const filled = new Uint8Array(gridW * gridH);
  const queueX = new Int16Array(gridW * gridH);
  const queueY = new Int16Array(gridW * gridH);
  let head = 0;
  let tail = 0;

  filled[startY * gridW + startX] = 1;
  queueX[tail] = startX;
  queueY[tail] = startY;
  tail++;

  const maxR2 = maxRadiusCells * maxRadiusCells;
  let filledCount = 0;
  const maxCells = Math.ceil(Math.PI * maxR2 * 1.15);

  while (head < tail && filledCount < maxCells) {
    const cx = queueX[head];
    const cy = queueY[head];
    head++;
    filledCount++;

    const nbrs = [
      [cx + 1, cy],
      [cx - 1, cy],
      [cx, cy + 1],
      [cx, cy - 1],
    ];
    for (const [nx, ny] of nbrs) {
      if (nx <= 0 || nx >= gridW - 1 || ny <= 0 || ny >= gridH - 1) continue;
      const idx = ny * gridW + nx;
      if (filled[idx] || !walkable[idx]) continue;
      const dx = nx - startX;
      const dy = ny - startY;
      if (dx * dx + dy * dy > maxR2) continue;
      filled[idx] = 1;
      queueX[tail] = nx;
      queueY[tail] = ny;
      tail++;
    }
  }

  if (filledCount < 12) return null;

  const closed = new Uint8Array(filled);
  for (let y = 1; y < gridH - 1; y++) {
    for (let x = 1; x < gridW - 1; x++) {
      const idx = y * gridW + x;
      if (filled[idx]) continue;
      const n =
        filled[(y - 1) * gridW + x] +
        filled[(y + 1) * gridW + x] +
        filled[y * gridW + (x - 1)] +
        filled[y * gridW + (x + 1)];
      if (n >= 3) closed[idx] = 1;
    }
  }

  const edgeMap = new Map<string, Array<{ x: number; y: number }>>();
  const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
    const k = `${x1},${y1}`;
    let list = edgeMap.get(k);
    if (!list) {
      list = [];
      edgeMap.set(k, list);
    }
    list.push({ x: x2, y: y2 });
  };

  for (let y = 1; y < gridH - 1; y++) {
    for (let x = 1; x < gridW - 1; x++) {
      if (!closed[y * gridW + x]) continue;
      if (!closed[(y - 1) * gridW + x]) addEdge(x, y, x + 1, y);
      if (!closed[y * gridW + (x + 1)]) addEdge(x + 1, y, x + 1, y + 1);
      if (!closed[(y + 1) * gridW + x]) addEdge(x + 1, y + 1, x, y + 1);
      if (!closed[y * gridW + (x - 1)]) addEdge(x, y + 1, x, y);
    }
  }

  if (edgeMap.size < 4) return null;

  let bestLoop: Array<{ x: number; y: number }> = [];
  const used = new Set<string>();
  for (const [startKey, nexts] of edgeMap) {
    if (nexts.length === 0) continue;
    const [sx0, sy0] = startKey.split(",").map(Number);
    for (const firstNext of nexts) {
      const ek0 = `${startKey}->${firstNext.x},${firstNext.y}`;
      if (used.has(ek0)) continue;
      used.add(ek0);

      const loop: Array<{ x: number; y: number }> = [{ x: sx0, y: sy0 }];
      let cx = firstNext.x;
      let cy = firstNext.y;
      let steps = 0;
      while ((cx !== sx0 || cy !== sy0) && steps < 4000) {
        steps++;
        loop.push({ x: cx, y: cy });
        const ck = `${cx},${cy}`;
        const candidates = edgeMap.get(ck);
        if (!candidates) break;
        const nextPt = candidates.find((p) => !used.has(`${ck}->${p.x},${p.y}`));
        if (!nextPt) break;
        used.add(`${ck}->${nextPt.x},${nextPt.y}`);
        cx = nextPt.x;
        cy = nextPt.y;
      }
      if (loop.length > bestLoop.length) bestLoop = loop;
    }
  }

  if (bestLoop.length < 6) return null;

  const simplified = simplifyClosedPolygon(bestLoop, 1.05);
  if (simplified.length < 3) return null;

  return simplified.map((pt) => {
    const px = pt.x * cellSizePx;
    const py = pt.y * cellSizePx;
    const [ia, ib, itx, ic, id, ity] = invMatrix;
    return {
      x: Math.round((ia * px + ib * py + itx) * 100) / 100,
      z: Math.round((ic * px + id * py + ity) * 100) / 100,
    };
  });
}

/** Smooth octagonal zone fallback so non-box zones look architectural even without image wall masks. */
export function buildChamferedZonePolygon(
  cx: number,
  cz: number,
  halfW: number,
  halfD: number,
): ZonePoint2D[] {
  const kx = halfW * 0.52;
  const kz = halfD * 0.52;
  return [
    { x: cx - kx, z: cz + halfD },
    { x: cx + kx, z: cz + halfD },
    { x: cx + halfW, z: cz + kz },
    { x: cx + halfW, z: cz - kz },
    { x: cx + kx, z: cz - halfD },
    { x: cx - kx, z: cz - halfD },
    { x: cx - halfW, z: cz - kz },
    { x: cx - halfW, z: cz + kz },
  ];
}

/**
 * Extracts a wall-hugging zone polygon from a loaded Gamecoach / In-Game / Blueprint map image.
 */
export function extractZonePolygonFromImage(
  img: HTMLImageElement,
  worldToPixel: AffineMatrix,
  zone: { x: number; z: number; radiusM?: number },
  style: "v1" | "v2" | "tactical" | "ingame" | "blueprint" | "svg" | "schematic" | "local_image",
): ZonePoint2D[] | null {
  if (typeof document === "undefined") return null;
  const natW = img.naturalWidth || 2000;
  const natH = img.naturalHeight || 2000;
  if (natW <= 0 || natH <= 0) return null;

  const gridSize = 250;
  const cellPx = natW / gridSize;
  const inv = invertAffineMatrix(worldToPixel);
  if (!inv) return null;

  try {
    const canvas = document.createElement("canvas");
    canvas.width = gridSize;
    canvas.height = gridSize;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx || typeof ctx.getImageData !== "function") return null;
    ctx.drawImage(img, 0, 0, gridSize, gridSize);
    const data = ctx.getImageData(0, 0, gridSize, gridSize).data;

    const walkable = new Uint8Array(gridSize * gridSize);
    for (let i = 0; i < gridSize * gridSize; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const a = data[i * 4 + 3];
      if (a < 40) continue;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const avg = (r + g + b) / 3;
      if (style === "tactical" || style === "v1" || style === "v2") {
        walkable[i] = mx > 26 && mn < 168 ? 1 : 0;
      } else if (style === "blueprint") {
        walkable[i] = mx > 20 && avg < 118 ? 1 : 0;
      } else if (style === "ingame") {
        walkable[i] = mx > 24 && mn < 185 ? 1 : 0;
      } else {
        walkable[i] = mx > 22 && avg < 175 ? 1 : 0;
      }
    }

    const px = worldToPixel[0] * zone.x + worldToPixel[1] * zone.z + worldToPixel[2];
    const py = worldToPixel[3] * zone.x + worldToPixel[4] * zone.z + worldToPixel[5];
    const pxPerM = Math.hypot(worldToPixel[0], worldToPixel[3]);
    const radiusCells = Math.max(
      4,
      Math.min(28, ((zone.radiusM ?? 5.8) * 1.35 * pxPerM) / cellPx),
    );

    return extractWallAwareZonePolygon(
      walkable,
      gridSize,
      gridSize,
      px / cellPx,
      py / cellPx,
      radiusCells,
      cellPx,
      inv,
    );
  } catch {
    return null;
  }
}
