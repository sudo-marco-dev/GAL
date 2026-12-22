export interface ReplayCameraState {
  zoom: number;
  panX: number;
  panY: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export const MIN_REPLAY_ZOOM = 1;
export const MAX_REPLAY_ZOOM = 6;

/**
 * Clamp camera zoom into [1, 6] and softly clamp pan offsets so the map
 * stays reachable near corners without ever drifting completely off-screen.
 */
export function clampCamera(
  cam: ReplayCameraState,
  stageW: number,
  stageH: number,
  overscrollFactor = 0.18,
): ReplayCameraState {
  const safeW = Math.max(1, stageW);
  const safeH = Math.max(1, stageH);
  const zoom = Math.min(MAX_REPLAY_ZOOM, Math.max(MIN_REPLAY_ZOOM, cam.zoom));
  if (zoom <= 1.01) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  const maxPanX = (safeW * (zoom - 1)) / 2 + safeW * overscrollFactor;
  const maxPanY = (safeH * (zoom - 1)) / 2 + safeH * overscrollFactor;
  return {
    zoom,
    panX: Math.max(-maxPanX, Math.min(maxPanX, cam.panX)),
    panY: Math.max(-maxPanY, Math.min(maxPanY, cam.panY)),
  };
}

/**
 * Zoom to `nextZoom` while anchoring the world pixel under `(focusX, focusY)`
 * inside the stage coordinate space (0..stageW, 0..stageH).
 */
export function computeZoomAtPoint(
  cam: ReplayCameraState,
  stageW: number,
  stageH: number,
  nextZoom: number,
  focusX: number,
  focusY: number,
): ReplayCameraState {
  const clampedZoom = Math.min(MAX_REPLAY_ZOOM, Math.max(MIN_REPLAY_ZOOM, nextZoom));
  if (clampedZoom <= 1.01) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  const cx = stageW / 2;
  const cy = stageH / 2;
  const ratio = clampedZoom / Math.max(0.01, cam.zoom);
  const fx = focusX - cx;
  const fy = focusY - cy;
  const panX = fx - (fx - cam.panX) * ratio;
  const panY = fy - (fy - cam.panY) * ratio;
  return clampCamera({ zoom: clampedZoom, panX, panY }, stageW, stageH);
}

/**
 * Compute simultaneous 2-finger pinch-to-zoom + 2-finger pan camera state
 * from the gesture baseline (`baseCam`, `baseP1`, `baseP2`) and live touches.
 */
export function computePinchCamera(
  baseCam: ReplayCameraState,
  baseP1: Point2D,
  baseP2: Point2D,
  curP1: Point2D,
  curP2: Point2D,
  stageW: number,
  stageH: number,
): ReplayCameraState {
  const baseDist = Math.max(8, Math.hypot(baseP2.x - baseP1.x, baseP2.y - baseP1.y));
  const curDist = Math.max(8, Math.hypot(curP2.x - curP1.x, curP2.y - curP1.y));
  const baseMidX = (baseP1.x + baseP2.x) / 2;
  const baseMidY = (baseP1.y + baseP2.y) / 2;
  const curMidX = (curP1.x + curP2.x) / 2;
  const curMidY = (curP1.y + curP2.y) / 2;

  const targetZoom = baseCam.zoom * (curDist / baseDist);
  const zoomed = computeZoomAtPoint(baseCam, stageW, stageH, targetZoom, baseMidX, baseMidY);
  if (zoomed.zoom <= 1.01) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  return clampCamera(
    {
      zoom: zoomed.zoom,
      panX: zoomed.panX + (curMidX - baseMidX),
      panY: zoomed.panY + (curMidY - baseMidY),
    },
    stageW,
    stageH,
  );
}

/** Toggle 1x <-> targetZoom centered cleanly on the double-tapped stage coordinate. */
export function computeDoubleTapZoom(
  cam: ReplayCameraState,
  stageW: number,
  stageH: number,
  tapX: number,
  tapY: number,
  targetZoom = 2.5,
): ReplayCameraState {
  if (cam.zoom > 1.2) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  return computeZoomAtPoint(cam, stageW, stageH, targetZoom, tapX, tapY);
}
