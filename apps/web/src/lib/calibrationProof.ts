export interface VodProofLandmark {
  minimap: { u: number; v: number };
  tactical: { x: number; y: number };
}

export interface VodProofStats {
  inliers: number;
  rms_px: number;
  median_px: number;
  max_px: number;
  px_per_m: number;
  rms_m: number;
  median_m: number;
  determinant_sign: number;
}

export interface VodCalibrationProof {
  schemaVersion: number;
  slug: string;
  mapId: string;
  mode: string;
  generatedAt: string;
  team0Color: string;
  team1Color: string;
  worldToMinimap: [number, number, number, number, number, number];
  minimapToTactical: [number, number, number, number, number, number];
  worldToTactical: [number, number, number, number, number, number];
  minimapPng: string;
  minimapBbox: [number, number, number, number];
  tacticalBbox: [number, number, number, number];
  tacticalSize: [number, number];
  bestOrientation: { rot_deg: number; flip_x: boolean; ncc: number };
  confidence: "high" | "needs_4pt_review";
  stats: VodProofStats;
  fallbackLandmarks: VodProofLandmark[];
  zoneOverrides: Array<{
    id: string;
    label: string;
    x: number;
    z: number;
    widthM: number;
    depthM: number;
    shape?: "circle" | "rect" | "polygon";
    polygon?: Array<{ x: number; z: number }>;
    pixelPolygon?: Array<{ x: number; y: number }>;
    source?: string;
  }>;
}

export async function fetchVodCalibrationProof(mapId: string): Promise<VodCalibrationProof | null> {
  const res = await fetch(`/api/maps/${encodeURIComponent(mapId)}/proof`);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Failed to fetch VOD proof (${res.status})`);
  }
  const data = (await res.json()) as { proof?: VodCalibrationProof };
  return data.proof ?? null;
}

/**
 * Solve exact 6-parameter affine transform [a, b, tx, c, d, ty] from
 * minimap (u, v) -> tactical (x, y) using ordinary least squares on >=3 pairs.
 */
export function fitAffineFromLandmarks(
  pairs: VodProofLandmark[],
): [number, number, number, number, number, number] | null {
  if (pairs.length < 3) return null;
  let suu = 0, suv = 0, svv = 0, su = 0, sv = 0;
  let sxu = 0, sxv = 0, sx = 0, syu = 0, syv = 0, sy = 0;
  const n = pairs.length;
  for (const p of pairs) {
    const u = p.minimap.u;
    const v = p.minimap.v;
    const x = p.tactical.x;
    const y = p.tactical.y;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    su += u;
    sv += v;
    sxu += x * u;
    sxv += x * v;
    sx += x;
    syu += y * u;
    syv += y * v;
    sy += y;
  }

  const solve3 = (rhs: [number, number, number]): [number, number, number] | null => {
    const m = [
      [suu, suv, su, rhs[0]],
      [suv, svv, sv, rhs[1]],
      [su, sv, n, rhs[2]],
    ];
    for (let col = 0; col < 3; col++) {
      let piv = col;
      for (let r = col + 1; r < 3; r++) {
        if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
      }
      if (Math.abs(m[piv][col]) < 1e-10) return null;
      [m[col], m[piv]] = [m[piv], m[col]];
      const div = m[col][col];
      for (let j = col; j < 4; j++) m[col][j] /= div;
      for (let r = 0; r < 3; r++) {
        if (r === col) continue;
        const f = m[r][col];
        for (let j = col; j < 4; j++) m[r][j] -= f * m[col][j];
      }
    }
    return [m[0][3], m[1][3], m[2][3]];
  };

  const rx = solve3([sxu, sxv, sx]);
  const ry = solve3([syu, syv, sy]);
  if (!rx || !ry) return null;
  return [rx[0], rx[1], rx[2], ry[0], ry[1], ry[2]];
}

export function composeAffine2D(
  B: [number, number, number, number, number, number],
  A: [number, number, number, number, number, number],
): [number, number, number, number, number, number] {
  return [
    B[0] * A[0] + B[1] * A[3],
    B[0] * A[1] + B[1] * A[4],
    B[0] * A[2] + B[1] * A[5] + B[2],
    B[3] * A[0] + B[4] * A[3],
    B[3] * A[1] + B[4] * A[4],
    B[3] * A[2] + B[4] * A[5] + B[5],
  ];
}
