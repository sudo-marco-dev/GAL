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

export interface LandmarkCorrespondence {
  label?: string;
  world: WorldPoint2D;
  pixel: PixelPoint2D;
}

export interface SmoothWarpAnchor {
  wx: number;
  wz: number;
  weightX: number;
  weightY: number;
  sigmaM: number;
}

export interface LandmarkFitResult {
  matrix: AffineMatrix;
  method: "least_squares_affine" | "two_point_similarity" | "translation_shift";
  meanErrorPx: number;
  maxErrorPx: number;
  warpAnchors: SmoothWarpAnchor[];
}

function solveLinearSystem(mat: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const a = mat.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) {
        pivot = row;
      }
    }
    if (Math.abs(a[pivot][col]) < 1e-10) return null;
    if (pivot !== col) {
      [a[col], a[pivot]] = [a[pivot], a[col]];
    }
    const div = a[col][col];
    for (let j = col; j <= n; j++) a[col][j] /= div;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let j = col; j <= n; j++) {
        a[row][j] -= factor * a[col][j];
      }
    }
  }
  return a.map((row) => row[n]);
}

function pickBestReflectZ(
  pts: LandmarkCorrespondence[],
  fallbackMatrix?: AffineMatrix,
): boolean {
  if (fallbackMatrix) {
    const det = fallbackMatrix[0] * fallbackMatrix[4] - fallbackMatrix[1] * fallbackMatrix[3];
    if (Math.abs(det) > MIN_DETERMINANT) {
      return det < 0;
    }
  }
  return pts.length >= 0 ? true : true;
}

/**
 * Computes regularized Gaussian RBF residual warp weights over an affine base matrix.
 * Smoothly vanishes far outside landmarks (no quadratic explosion) while snapping
 * landmark anchors directly onto drawn Gamecoach positions.
 */
export function computeSmoothWarpAnchors(
  baseMatrix: AffineMatrix,
  correspondences: LandmarkCorrespondence[],
  sigmaM = 28,
): SmoothWarpAnchor[] {
  const n = correspondences.length;
  if (n < 2) return [];

  const inv2Sig2 = 1 / (2 * sigmaM * sigmaM);
  const resX: number[] = [];
  const resY: number[] = [];
  const phi: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  for (let i = 0; i < n; i++) {
    const wi = correspondences[i].world;
    const pi = correspondences[i].pixel;
    const pred = applyAffine(baseMatrix, wi.x, wi.z);
    resX.push(pi.x - pred.x);
    resY.push(pi.y - pred.y);
    for (let j = 0; j < n; j++) {
      const wj = correspondences[j].world;
      const d2 = (wi.x - wj.x) ** 2 + (wi.z - wj.z) ** 2;
      phi[i][j] = Math.exp(-d2 * inv2Sig2) + (i === j ? 0.015 : 0);
    }
  }

  const wX = solveLinearSystem(phi, resX);
  const wY = solveLinearSystem(phi, resY);
  if (!wX || !wY) return [];

  return correspondences.map((c, i) => ({
    wx: c.world.x,
    wz: c.world.z,
    weightX: Math.round(wX[i] * 10000) / 10000,
    weightY: Math.round(wY[i] * 10000) / 10000,
    sigmaM,
  }));
}

/**
 * Projects a world `(x, z)` coordinate using a base affine matrix plus optional
 * smooth Gaussian RBF residual anchors. When `anchors` is empty, equals `applyAffine`.
 */
export function projectWithSmoothWarp(
  matrix: AffineMatrix,
  anchors: readonly SmoothWarpAnchor[] | null | undefined,
  wx: number,
  wz: number,
): PixelPoint2D {
  const base = applyAffine(matrix, wx, wz);
  if (!anchors || anchors.length === 0) return base;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < anchors.length; i++) {
    const anc = anchors[i];
    const sig = anc.sigmaM > 1 ? anc.sigmaM : 28;
    const d2 = (wx - anc.wx) ** 2 + (wz - anc.wz) ** 2;
    const k = Math.exp(-d2 / (2 * sig * sig));
    dx += anc.weightX * k;
    dy += anc.weightY * k;
  }
  return { x: base.x + dx, y: base.y + dy };
}

/**
 * Inverts `projectWithSmoothWarp` back into world `(x, z)` coordinates using
 * damped fixed-point residual refinement around `inverseAffine`.
 */
export function inverseSmoothWarp(
  matrix: AffineMatrix,
  anchors: readonly SmoothWarpAnchor[] | null | undefined,
  px: number,
  py: number,
): WorldPoint2D {
  let w = inverseAffine(matrix, px, py);
  if (!anchors || anchors.length === 0) return w;
  for (let iter = 0; iter < 10; iter++) {
    const projected = projectWithSmoothWarp(matrix, anchors, w.x, w.z);
    const errPx = px - projected.x;
    const errPy = py - projected.y;
    if (errPx * errPx + errPy * errPy < 1e-6) break;
    const lin = applyAffine(matrix, w.x, w.z);
    const next = inverseAffine(matrix, lin.x + errPx, lin.y + errPy);
    w = {
      x: w.x + 0.85 * (next.x - w.x),
      z: w.z + 0.85 * (next.z - w.z),
    };
  }
  return w;
}

/**
 * Fits a 2D projection from landmark pairs (`N >= 3`: full least-squares affine,
 * `N === 2` or nearly collinear: 2-point similarity, `N === 1`: translation shift)
 * plus smooth Gaussian RBF residual anchors.
 */
export function fitAffineFromLandmarks(
  correspondences: LandmarkCorrespondence[],
  fallbackMatrix?: AffineMatrix,
): LandmarkFitResult {
  if (correspondences.length === 0) {
    throw new Error("At least 1 landmark pair is required to fit projection");
  }

  let matrix: AffineMatrix | null = null;
  let method: LandmarkFitResult["method"] = "translation_shift";

  if (correspondences.length >= 3) {
    const ata: number[][] = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    const atbx = [0, 0, 0];
    const atby = [0, 0, 0];
    for (const c of correspondences) {
      const row = [c.world.x, c.world.z, 1];
      for (let i = 0; i < 3; i++) {
        atbx[i] += row[i] * c.pixel.x;
        atby[i] += row[i] * c.pixel.y;
        for (let j = 0; j < 3; j++) {
          ata[i][j] += row[i] * row[j];
        }
      }
    }
    const solX = solveLinearSystem(ata, atbx);
    const solY = solveLinearSystem(ata, atby);
    if (solX && solY) {
      const cand: AffineMatrix = [solX[0], solX[1], solX[2], solY[0], solY[1], solY[2]];
      const sx = Math.hypot(cand[0], cand[3]);
      const sy = Math.hypot(cand[1], cand[4]);
      const det = cand[0] * cand[4] - cand[1] * cand[3];
      const ratio = sy > 1e-6 ? sx / sy : 999;
      if (Math.abs(det) > 1e-3 && ratio >= 0.55 && ratio <= 1.85) {
        matrix = cand.map((v) => Math.round(v * 1_000_000) / 1_000_000) as AffineMatrix;
        method = "least_squares_affine";
      }
    }
  }

  if (!matrix && correspondences.length >= 2) {
    // Pick furthest pair for strongest baseline stability
    let bestI = 0;
    let bestJ = 1;
    let bestDist = -1;
    for (let i = 0; i < correspondences.length; i++) {
      for (let j = i + 1; j < correspondences.length; j++) {
        const d = Math.hypot(
          correspondences[j].world.x - correspondences[i].world.x,
          correspondences[j].world.z - correspondences[i].world.z,
        );
        if (d > bestDist) {
          bestDist = d;
          bestI = i;
          bestJ = j;
        }
      }
    }
    const reflectZ = pickBestReflectZ(correspondences, fallbackMatrix);
    matrix = computeAffineFromTwoPoints(
      correspondences[bestI].world,
      correspondences[bestJ].world,
      correspondences[bestI].pixel,
      correspondences[bestJ].pixel,
      { reflectZ },
    );
    method = "two_point_similarity";
  }

  if (!matrix) {
    const base: AffineMatrix = fallbackMatrix ?? [12, 0, 1000, 0, -12, 1000];
    const c0 = correspondences[0];
    const pred = applyAffine(base, c0.world.x, c0.world.z);
    matrix = [
      base[0],
      base[1],
      base[2] + (c0.pixel.x - pred.x),
      base[3],
      base[4],
      base[5] + (c0.pixel.y - pred.y),
    ];
    method = "translation_shift";
  }

  let sumErr = 0;
  let maxErr = 0;
  for (const c of correspondences) {
    const pred = applyAffine(matrix, c.world.x, c.world.z);
    const err = Math.hypot(c.pixel.x - pred.x, c.pixel.y - pred.y);
    sumErr += err;
    if (err > maxErr) maxErr = err;
  }

  const warpAnchors = computeSmoothWarpAnchors(matrix, correspondences);
  return {
    matrix,
    method,
    meanErrorPx: Math.round((sumErr / correspondences.length) * 100) / 100,
    maxErrorPx: Math.round(maxErr * 100) / 100,
    warpAnchors,
  };
}
