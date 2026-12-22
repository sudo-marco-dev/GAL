import {
  applyAffine,
  projectWithSmoothWarp,
  type AffineMatrix,
  type LandmarkCorrespondence,
  type PixelPoint2D,
  type SmoothWarpAnchor,
} from "@codm/analytics";
import type { MapGuideAnchor, PointGeometryShape, PointPinRecord } from "./api";

export interface HillSteppingSamples {
  center?: [number, number];
  inSolo: Array<[number, number]>;
  outEmpty: Array<[number, number]>;
}

export interface LandmarkResidual {
  label: string;
  affineErrPx: number;
  warpErrPx: number;
}

export interface HillSteppingReport {
  label: string;
  inHit: number;
  inTotal: number;
  inPct: number | null;
  outGood: number;
  outTotal: number;
  outPct: number | null;
  hitPtsPx: PixelPoint2D[];
  missPtsPx: PixelPoint2D[];
  outMissPtsPx: PixelPoint2D[];
}

export interface AlignmentProofReport {
  landmarks: LandmarkResidual[];
  meanAffineErrPx: number | null;
  meanWarpErrPx: number | null;
  hills: HillSteppingReport[];
  floorCoveragePct: number | null;
  overallStatus: "good" | "warn" | "bad" | "none";
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function pixelCentroid(poly: readonly PixelPoint2D[]): PixelPoint2D {
  if (poly.length === 0) return { x: 1000, y: 1000 };
  const sx = poly.reduce((acc, p) => acc + p.x, 0) / poly.length;
  const sy = poly.reduce((acc, p) => acc + p.y, 0) / poly.length;
  return { x: Math.round(sx * 100) / 100, y: Math.round(sy * 100) / 100 };
}

function pointInPixelPolygon(px: number, py: number, poly: readonly PixelPoint2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const hits = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (hits) inside = !inside;
  }
  return inside;
}

/**
 * Merges drawn objective polygons and spawn/objective pins into a single deduplicated
 * landmark correspondence list. Drawn polygon centroids take priority over raw pins
 * for matching non-spawn objectives so the user's drawn rooms directly drive the fit.
 */
export function collectUnifiedLandmarks(
  shapes: readonly PointGeometryShape[],
  pins: readonly PointPinRecord[],
  anchors: readonly MapGuideAnchor[],
): LandmarkCorrespondence[] {
  if (anchors.length === 0) return [];
  const anchorByLabel = new Map<string, MapGuideAnchor>();
  for (const anc of anchors) {
    anchorByLabel.set(anc.label.trim().toLowerCase(), anc);
  }

  const byKey = new Map<string, LandmarkCorrespondence>();

  // 1. Seed from pins first
  for (const pin of pins) {
    const key = pin.label.trim().toLowerCase();
    const anc = anchorByLabel.get(key);
    if (!anc) continue;
    byKey.set(key, {
      label: anc.label,
      world: { x: anc.x, z: anc.z },
      pixel: { x: pin.pixel.x, y: pin.pixel.y },
    });
  }

  // 2. Override with drawn polygon centroids when available (single source of truth for rooms/sites)
  for (const shape of shapes) {
    const key = shape.label.trim().toLowerCase();
    const anc = anchorByLabel.get(key);
    const pxPoly = shape.pixelPolygon;
    if (!anc || !pxPoly || pxPoly.length < 3) continue;
    byKey.set(key, {
      label: anc.label,
      world: { x: anc.x, z: anc.z },
      pixel: shape.pixelCenter ?? pixelCentroid(pxPoly),
    });
  }

  return Array.from(byKey.values());
}

/**
 * Evaluates how well a projection matrix (+ optional smooth warp anchors) matches:
 * - Drawn landmark residuals (affine vs warp error in px)
 * - Real .bin stepping occupancy (inSolo inside drawn polygon, outEmpty outside drawn polygon)
 * - Walkable cloud floor coverage against an optional 250x250 floor mask
 */
export function evaluateSteppingAccuracy(params: {
  matrix: AffineMatrix;
  warpAnchors: readonly SmoothWarpAnchor[];
  landmarks: readonly LandmarkCorrespondence[];
  shapes: readonly PointGeometryShape[];
  steppingSamples?: Record<string, HillSteppingSamples>;
  walkablePts?: ReadonlyArray<[number, number]>;
  floorMask?: Uint8Array | null;
  maskSize?: number;
}): AlignmentProofReport {
  const {
    matrix,
    warpAnchors,
    landmarks,
    shapes,
    steppingSamples,
    walkablePts = [],
    floorMask = null,
    maskSize = 250,
  } = params;

  const landmarkResiduals: LandmarkResidual[] = landmarks.map((lm) => {
    const pAff = applyAffine(matrix, lm.world.x, lm.world.z);
    const pWarp = projectWithSmoothWarp(matrix, warpAnchors, lm.world.x, lm.world.z);
    return {
      label: lm.label ?? "?",
      affineErrPx: round1(Math.hypot(pAff.x - lm.pixel.x, pAff.y - lm.pixel.y)),
      warpErrPx: round1(Math.hypot(pWarp.x - lm.pixel.x, pWarp.y - lm.pixel.y)),
    };
  });

  const meanAffineErrPx =
    landmarkResiduals.length > 0
      ? round1(landmarkResiduals.reduce((a, r) => a + r.affineErrPx, 0) / landmarkResiduals.length)
      : null;
  const meanWarpErrPx =
    landmarkResiduals.length > 0
      ? round1(landmarkResiduals.reduce((a, r) => a + r.warpErrPx, 0) / landmarkResiduals.length)
      : null;

  const hills: HillSteppingReport[] = [];
  if (steppingSamples) {
    const shapeByLabel = new Map<string, PointGeometryShape>();
    for (const s of shapes) {
      if (s.pixelPolygon && s.pixelPolygon.length >= 3) {
        shapeByLabel.set(s.label.trim().toLowerCase(), s);
      }
    }
    for (const [lbl, sample] of Object.entries(steppingSamples).sort()) {
      const shape = shapeByLabel.get(lbl.trim().toLowerCase());
      if (!shape?.pixelPolygon || shape.pixelPolygon.length < 3) continue;
      const pxPoly = shape.pixelPolygon;
      const hitPtsPx: PixelPoint2D[] = [];
      const missPtsPx: PixelPoint2D[] = [];
      for (const [wx, wz] of sample.inSolo ?? []) {
        const pt = projectWithSmoothWarp(matrix, warpAnchors, wx, wz);
        if (pointInPixelPolygon(pt.x, pt.y, pxPoly)) hitPtsPx.push(pt);
        else missPtsPx.push(pt);
      }
      let outGood = 0;
      const outMissPtsPx: PixelPoint2D[] = [];
      for (const [wx, wz] of sample.outEmpty ?? []) {
        const pt = projectWithSmoothWarp(matrix, warpAnchors, wx, wz);
        if (!pointInPixelPolygon(pt.x, pt.y, pxPoly)) outGood++;
        else outMissPtsPx.push(pt);
      }
      const inTotal = hitPtsPx.length + missPtsPx.length;
      const outTotal = outGood + outMissPtsPx.length;
      hills.push({
        label: lbl,
        inHit: hitPtsPx.length,
        inTotal,
        inPct: inTotal > 0 ? round1((hitPtsPx.length / inTotal) * 100) : null,
        outGood,
        outTotal,
        outPct: outTotal > 0 ? round1((outGood / outTotal) * 100) : null,
        hitPtsPx,
        missPtsPx,
        outMissPtsPx,
      });
    }
  }

  let floorCoveragePct: number | null = null;
  if (floorMask && walkablePts.length > 0) {
    const scale = maskSize / 2000;
    const stride = Math.max(1, Math.floor(walkablePts.length / 400));
    let hits = 0;
    let total = 0;
    for (let i = 0; i < walkablePts.length; i += stride) {
      const pt = projectWithSmoothWarp(matrix, warpAnchors, walkablePts[i][0], walkablePts[i][1]);
      const mx = Math.round(pt.x * scale);
      const my = Math.round(pt.y * scale);
      total++;
      if (mx >= 0 && mx < maskSize && my >= 0 && my < maskSize && floorMask[my * maskSize + mx] === 1) {
        hits++;
      }
    }
    floorCoveragePct = total > 0 ? round1((hits / total) * 100) : null;
  }

  let overallStatus: AlignmentProofReport["overallStatus"] = "none";
  if (hills.length > 0) {
    const avgIn =
      hills.filter((h) => h.inPct !== null).reduce((a, h) => a + (h.inPct ?? 0), 0) /
      Math.max(1, hills.filter((h) => h.inPct !== null).length);
    const outHills = hills.filter((h) => h.outPct !== null);
    const avgOut =
      outHills.length > 0
        ? outHills.reduce((a, h) => a + (h.outPct ?? 0), 0) / outHills.length
        : 100;
    if (avgIn >= 82 && avgOut >= 85) overallStatus = "good";
    else if (avgIn >= 65 && avgOut >= 70) overallStatus = "warn";
    else overallStatus = "bad";
  } else if (meanWarpErrPx !== null) {
    if (meanWarpErrPx <= 3) overallStatus = "good";
    else if (meanWarpErrPx <= 12) overallStatus = "warn";
    else overallStatus = "bad";
  }

  return {
    landmarks: landmarkResiduals,
    meanAffineErrPx,
    meanWarpErrPx,
    hills,
    floorCoveragePct,
    overallStatus,
  };
}
