export type AffineMatrix = [number, number, number, number, number, number];

export interface WorldPoint2D {
  x: number;
  z: number;
}

export interface PixelPoint2D {
  x: number;
  y: number;
}

export interface Bounds2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface TwoPointAffineOptions {
  reflectZ?: boolean;
}

const MIN_POINT_DISTANCE = 1e-6;
const MIN_DETERMINANT = 1e-12;

/**
 * Computes a 2D similarity-affine matrix `[a, b, tx, c, d, ty]` mapping
 * world `(x, z)` to pixel/SVG `(px, py)`:
 *   px = a * x + b * z + tx
 *   py = c * x + d * z + ty
 *
 * World coordinates are East (+x) / North (+z), while screen coordinates are
 * Right (+px) / Down (+py). With `reflectZ: true` (default), `z` is negated
 * before rotation + uniform scale (`det < 0`) so North-up maps align without
 * mirroring. Set `reflectZ: false` for direct non-reflected orientation (`det > 0`).
 */
export function computeAffineFromTwoPoints(
  w1: WorldPoint2D,
  w2: WorldPoint2D,
  p1: PixelPoint2D,
  p2: PixelPoint2D,
  opts?: TwoPointAffineOptions,
): AffineMatrix {
  const reflectZ = opts?.reflectZ ?? true;
  const dwx = w2.x - w1.x;
  const rawDwz = w2.z - w1.z;
  const dwSq = dwx * dwx + rawDwz * rawDwz;
  if (Math.sqrt(dwSq) < MIN_POINT_DISTANCE) {
    throw new Error("Degenerate world point pair: points are coincident or too close");
  }

  const dpx = p2.x - p1.x;
  const dpy = p2.y - p1.y;
  const dpSq = dpx * dpx + dpy * dpy;
  if (Math.sqrt(dpSq) < MIN_POINT_DISTANCE) {
    throw new Error("Degenerate pixel point pair: points are coincident or too close");
  }

  const dwz = reflectZ ? -rawDwz : rawDwz;
  const u = (dpx * dwx + dpy * dwz) / dwSq;
  const v = (dpy * dwx - dpx * dwz) / dwSq;

  const a = u;
  const b = reflectZ ? v : -v;
  const c = v;
  const d = reflectZ ? -u : u;

  const tx = p1.x - (a * w1.x + b * w1.z);
  const ty = p1.y - (c * w1.x + d * w1.z);

  return [a, b, tx, c, d, ty];
}

export function applyAffine(m: AffineMatrix, x: number, z: number): PixelPoint2D {
  return {
    x: m[0] * x + m[1] * z + m[2],
    y: m[3] * x + m[4] * z + m[5],
  };
}

export function inverseAffine(m: AffineMatrix, px: number, py: number): WorldPoint2D {
  const [a, b, tx, c, d, ty] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < MIN_DETERMINANT) {
    throw new Error("Singular affine matrix cannot be inverted");
  }
  const dx = px - tx;
  const dy = py - ty;
  return {
    x: (d * dx - b * dy) / det,
    z: (-c * dx + a * dy) / det,
  };
}

export function fitBoundsTransform(
  bounds: Bounds2D,
  width: number,
  height: number,
  padding = 0,
): AffineMatrix {
  if (!(width > 0) || !(height > 0)) {
    throw new Error("Target width and height must be positive");
  }
  const availW = Math.max(1, width - 2 * padding);
  const availH = Math.max(1, height - 2 * padding);
  const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
  const spanZ = Math.max(1e-6, bounds.maxZ - bounds.minZ);
  const scale = Math.min(availW / spanX, availH / spanZ);

  const cx = (bounds.minX + bounds.maxX) / 2;
  const cz = (bounds.minZ + bounds.maxZ) / 2;

  const a = scale;
  const b = 0;
  const tx = width / 2 - scale * cx;
  const c = 0;
  const d = -scale;
  const ty = height / 2 + scale * cz;

  return [a, b, tx, c, d, ty];
}
