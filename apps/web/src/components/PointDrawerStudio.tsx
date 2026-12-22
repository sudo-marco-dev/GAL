import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyAffine,
  computeAffineFromTwoPoints,
  fitAffineFromLandmarks,
  inverseAffine,
  inverseSmoothWarp,
  projectWithSmoothWarp,
  type AffineMatrix,
  type LandmarkCorrespondence,
  type PixelPoint2D,
  type SmoothWarpAnchor,
  type WorldPoint2D,
} from "@codm/analytics";
import {
  COMPETITIVE_2026_MAP_SLUGS,
  listTacticalMaps,
  type TacticalMapMeta,
} from "@codm/maps";
import {
  Check,
  Circle,
  Crosshair,
  Download,
  FileCode,
  FlipHorizontal2,
  FlipVertical2,
  Hexagon,
  Image as ImageIcon,
  Lock,
  MapPin,
  Minus,
  MousePointer2,
  Move,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Unlock,
} from "lucide-react";
import {
  buildPointStudioSvg,
  encodeImageToDataUrl,
  renderPointStudioPngBlob,
} from "../lib/studioExport";
import {
  collectUnifiedLandmarks,
  evaluateSteppingAccuracy,
} from "../lib/studioAlignment";
import {
  fetchVodCalibrationProof,
  type VodCalibrationProof,
} from "../lib/calibrationProof";
import { invalidateMapDetailCache } from "../lib/clientCache";
import {
  fetchMapDetail,
  fetchMapGuideCloud,
  fetchMapPointGeometry,
  fetchPointGeometries,
  rebuildMapGuideClouds,
  saveMapPointGeometry,
  type MapGuideAnchor,
  type MapGuideCloud,
  type MapPointGeometryRecord,
  type PointGeometryShape,
  type PointPinRecord,
} from "../lib/api";
import { adjustAffineMatrix, screenDeltaToBaseOffset } from "../lib/telemetry";

type DrawTool = "pin_align" | "polygon" | "circle" | "rect" | "edit" | "align_bin";

interface SlotSpec {
  id: string;
  label: string;
  kind: PointGeometryShape["kind"];
  color: string;
}

const POINT_SLOTS: SlotSpec[] = [
  { id: "p1", label: "P1", kind: "hardpoint", color: "#facc15" },
  { id: "p2", label: "P2", kind: "hardpoint", color: "#fbbf24" },
  { id: "p3", label: "P3", kind: "hardpoint", color: "#f59e0b" },
  { id: "p4", label: "P4", kind: "hardpoint", color: "#eab308" },
  { id: "p5", label: "P5", kind: "hardpoint", color: "#fde047" },
  { id: "site-a", label: "Site A", kind: "bomb_site", color: "#fb7185" },
  { id: "site-b", label: "Site B", kind: "bomb_site", color: "#f43f5e" },
  { id: "zone-a", label: "Zone A", kind: "control_zone", color: "#38bdf8" },
  { id: "zone-b", label: "Zone B", kind: "control_zone", color: "#0ea5e9" },
  { id: "atk-spawn", label: "ATK Spawn", kind: "spawn", color: "#14b8a6" },
  { id: "def-spawn", label: "DEF Spawn", kind: "spawn", color: "#f97316" },
];

const COLOR_BY_LABEL = new Map<string, string>(POINT_SLOTS.map((s) => [s.label, s.color]));
const SLOT_BY_LABEL = new Map<string, SlotSpec>(POINT_SLOTS.map((s) => [s.label.toLowerCase(), s]));
const SLOT_ORDER = new Map<string, number>(POINT_SLOTS.map((s, idx) => [s.label.toLowerCase(), idx]));

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function buildCirclePixelPoly(cx: number, cy: number, radiusPx: number, segments = 24): PixelPoint2D[] {
  const pts: PixelPoint2D[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({
      x: round2(cx + Math.cos(a) * radiusPx),
      y: round2(cy + Math.sin(a) * radiusPx),
    });
  }
  return pts;
}

function buildRectPixelPoly(p0: PixelPoint2D, p1: PixelPoint2D): PixelPoint2D[] {
  const x0 = round2(Math.min(p0.x, p1.x));
  const x1 = round2(Math.max(p0.x, p1.x));
  const y0 = round2(Math.min(p0.y, p1.y));
  const y1 = round2(Math.max(p0.y, p1.y));
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function pixelCentroid(poly: PixelPoint2D[]): PixelPoint2D {
  if (!poly.length) return { x: 1000, y: 1000 };
  const sx = poly.reduce((a, p) => a + p.x, 0) / poly.length;
  const sy = poly.reduce((a, p) => a + p.y, 0) / poly.length;
  return { x: round2(sx), y: round2(sy) };
}

function worldCentroid(poly: WorldPoint2D[]): WorldPoint2D {
  if (!poly.length) return { x: 0, z: 0 };
  const sx = poly.reduce((a, p) => a + p.x, 0) / poly.length;
  const sz = poly.reduce((a, p) => a + p.z, 0) / poly.length;
  return { x: round2(sx), z: round2(sz) };
}

function mirrorFlipMatrix(m: AffineMatrix, mirrorX: boolean, flipY: boolean, pivot = 1000): AffineMatrix {
  let out: AffineMatrix = [...m];
  if (mirrorX) {
    out = [-out[0], -out[1], 2 * pivot - out[2], out[3], out[4], out[5]];
  }
  if (flipY) {
    out = [out[0], out[1], out[2], -out[3], -out[4], 2 * pivot - out[5]];
  }
  return out;
}

function syncShapeWorldFromPixels(
  shape: PointGeometryShape,
  matrix: AffineMatrix,
  warpAnchors?: readonly SmoothWarpAnchor[],
): PointGeometryShape {
  const pxPoly = shape.pixelPolygon;
  if (!pxPoly || pxPoly.length < 3) return shape;
  const worldPoly = pxPoly.map((p) => {
    const w =
      warpAnchors && warpAnchors.length > 0
        ? inverseSmoothWarp(matrix, warpAnchors, p.x, p.y)
        : inverseAffine(matrix, p.x, p.y);
    return { x: round2(w.x), z: round2(w.z) };
  });
  return {
    ...shape,
    polygon: worldPoly,
    center: worldCentroid(worldPoly),
    pixelCenter: pixelCentroid(pxPoly),
  };
}

/** Rasterizes bgImg onto a lightweight 250x250 floor mask so 2-pin fit auto-detects mirror/flip orientation cleanly. */
function buildImageFloorMask(img: HTMLImageElement, size = 250): Uint8Array | null {
  if (typeof document === "undefined" || !img.complete || img.naturalWidth <= 0) return null;
  try {
    const cvs = document.createElement("canvas");
    cvs.width = size;
    cvs.height = size;
    const ctx = cvs.getContext("2d", { willReadFrequently: true });
    if (!ctx || typeof ctx.getImageData !== "function") return null;
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    const mask = new Uint8Array(size * size);
    for (let i = 0; i < size * size; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const a = data[i * 4 + 3];
      if (a < 40) continue;
      const isStageBg = Math.abs(r - 11) <= 10 && Math.abs(g - 13) <= 10 && Math.abs(b - 17) <= 10;
      const lum = (r + g + b) / 3;
      mask[i] = !isStageBg && lum < 175 ? 1 : 0;
    }
    return mask;
  } catch {
    return null;
  }
}

function scoreMatrixOnFloorMask(
  matrix: AffineMatrix,
  pts: Array<[number, number]>,
  mask: Uint8Array | null,
  maskSize = 250,
): number {
  if (!mask || pts.length === 0) return 0;
  const scale = maskSize / 2000;
  const stride = Math.max(1, Math.floor(pts.length / 180));
  let hits = 0;
  let total = 0;
  for (let i = 0; i < pts.length; i += stride) {
    const p = applyAffine(matrix, pts[i][0], pts[i][1]);
    const mx = Math.round(p.x * scale);
    const my = Math.round(p.y * scale);
    total++;
    if (mx >= 0 && mx < maskSize && my >= 0 && my < maskSize && mask[my * maskSize + mx] === 1) {
      hits++;
    }
  }
  return total > 0 ? hits / total : 0;
}

export const PointDrawerStudio: React.FC = () => {
  const poolMaps = useMemo<TacticalMapMeta[]>(() => {
    const all = listTacticalMaps();
    const bySlug = new Map(all.map((m) => [m.slug, m]));
    return COMPETITIVE_2026_MAP_SLUGS.map((slug) => bySlug.get(slug)).filter(
      (m): m is TacticalMapMeta => Boolean(m),
    );
  }, []);

  const [selectedSlug, setSelectedSlug] = useState<string>("arsenal");
  const activeMap = useMemo(
    () => poolMaps.find((m) => m.slug === selectedSlug) ?? poolMaps[0],
    [poolMaps, selectedSlug],
  );

  const [allRecords, setAllRecords] = useState<Record<string, MapPointGeometryRecord>>({});
  const [pins, setPins] = useState<PointPinRecord[]>([]);
  const [pinUndoStack, setPinUndoStack] = useState<PointPinRecord[][]>([]);
  const [shapes, setShapes] = useState<PointGeometryShape[]>([]);
  const shapesRef = useRef(shapes);
  shapesRef.current = shapes;
  const [undoStack, setUndoStack] = useState<PointGeometryShape[][]>([]);
  const [redoStack, setRedoStack] = useState<PointGeometryShape[][]>([]);
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);

  const [activeSlot, setActiveSlot] = useState<SlotSpec>(POINT_SLOTS[0]);
  const [tool, setTool] = useState<DrawTool>("pin_align");
  const [autoAdvancePins, setAutoAdvancePins] = useState<boolean>(true);
  const [showBinGuide, setShowBinGuide] = useState<boolean>(true);
  const [showSteppingDots, setShowSteppingDots] = useState<boolean>(false);
  const [vodProof, setVodProof] = useState<VodCalibrationProof | null>(null);
  const [showVodProof, setShowVodProof] = useState<boolean>(false);
  const [vodProofOpacity, setVodProofOpacity] = useState<number>(0.45);
  const [vodProofImg, setVodProofImg] = useState<HTMLImageElement | null>(null);
  const [autoFitUnified, setAutoFitUnified] = useState<boolean>(true);
  const [syncCatalog, setSyncCatalog] = useState<boolean>(false);
  const [rebuildingClouds, setRebuildingClouds] = useState<boolean>(false);
  const [useLocalWarp, setUseLocalWarp] = useState<boolean>(true);
  const [pinToScreen, setPinToScreen] = useState<boolean>(true);
  const [bgStyle, setBgStyle] = useState<"tactical" | "v1">("tactical");

  // Dual View / Map Canvas controls
  const [viewRotateSteps, setViewRotateSteps] = useState<number>(0);
  const [mapMirrorX, setMapMirrorX] = useState<boolean>(false);
  const [mapMirrorY, setMapMirrorY] = useState<boolean>(false);
  const [mapOpacity, setMapOpacity] = useState<number>(0.94);
  const [mapContrast, setMapContrast] = useState<number>(1.08);

  // Dual .bin Overlay controls
  const [binMirrorX, setBinMirrorX] = useState<boolean>(false);
  const [binMirrorY, setBinMirrorY] = useState<boolean>(false);

  const [guideCloud, setGuideCloud] = useState<MapGuideCloud | null>(null);
  const [bgImg, setBgImg] = useState<HTMLImageElement | null>(null);
  const floorMaskRef = useRef<Uint8Array | null>(null);

  const [savedMatrix, setSavedMatrix] = useState<AffineMatrix | null>(null);
  const [previewMatrix, setPreviewMatrix] = useState<AffineMatrix | null>(null);
  const [previewWarpAnchors, setPreviewWarpAnchors] = useState<SmoothWarpAnchor[]>([]);
  const [fitSummary, setFitSummary] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [draftPixelPoly, setDraftPixelPoly] = useState<PixelPoint2D[]>([]);
  const [cursorPx, setCursorPx] = useState<PixelPoint2D | null>(null);

  const [camera, setCamera] = useState<{ zoom: number; panX: number; panY: number }>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });

  const studioRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<
    | { kind: "none" }
    | { kind: "pan"; startX: number; startY: number; basePanX: number; basePanY: number }
    | { kind: "bin_drag"; lastX: number; lastY: number }
    | { kind: "pin_drag"; label: string }
    | { kind: "vertex"; shapeId: string; vertexIdx: number }
    | { kind: "circle" | "rect"; originPx: PixelPoint2D }
  >({ kind: "none" });

  const catalogTacticalMatrix: AffineMatrix = useMemo(
    () =>
      activeMap?.tacticalMapMatrix ??
      activeMap?.blueprintMatrix ?? [
        (activeMap?.worldToSvgMatrix[0] ?? 10) * 2,
        (activeMap?.worldToSvgMatrix[1] ?? 0) * 2,
        (activeMap?.worldToSvgMatrix[2] ?? 500) * 2,
        (activeMap?.worldToSvgMatrix[3] ?? 0) * 2,
        (activeMap?.worldToSvgMatrix[4] ?? -10) * 2,
        (activeMap?.worldToSvgMatrix[5] ?? 500) * 2,
      ],
    [activeMap],
  );

  const rawBinBaseMatrix: AffineMatrix = useMemo(() => {
    if (bgStyle === "v1" && activeMap?.v1MapMatrix) {
      return activeMap.v1MapMatrix;
    }
    return previewMatrix ?? savedMatrix ?? catalogTacticalMatrix;
  }, [bgStyle, activeMap, previewMatrix, savedMatrix, catalogTacticalMatrix]);

  const effectiveBinMatrix: AffineMatrix = useMemo(
    () => mirrorFlipMatrix(rawBinBaseMatrix, binMirrorX, binMirrorY, 1000),
    [rawBinBaseMatrix, binMirrorX, binMirrorY],
  );

  const activeWarpAnchors = useMemo<SmoothWarpAnchor[]>(
    () => (bgStyle === "tactical" && useLocalWarp && !binMirrorX && !binMirrorY ? previewWarpAnchors : []),
    [bgStyle, useLocalWarp, binMirrorX, binMirrorY, previewWarpAnchors],
  );

  const sortedAnchors = useMemo<MapGuideAnchor[]>(() => {
    const arr = [...(guideCloud?.anchors ?? [])];
    arr.sort((a, b) => {
      const oa = SLOT_ORDER.get(a.label.toLowerCase()) ?? 99;
      const ob = SLOT_ORDER.get(b.label.toLowerCase()) ?? 99;
      return oa - ob;
    });
    return arr;
  }, [guideCloud]);

  const binAnchorPolygons = useMemo(
    () => sortedAnchors.filter((a) => Array.isArray(a.polygon) && a.polygon.length >= 4),
    [sortedAnchors],
  );

  // Pick next unpinned .bin anchor slot automatically
  const findNextUnpinnedSlot = useCallback(
    (currentPins: PointPinRecord[], justPlacedLabel?: string): SlotSpec | null => {
      const placed = new Set(currentPins.map((p) => p.label.toLowerCase()));
      for (const anc of sortedAnchors) {
        const key = anc.label.toLowerCase();
        if (key === justPlacedLabel?.toLowerCase() || placed.has(key)) continue;
        const slot = SLOT_BY_LABEL.get(key);
        if (slot) return slot;
      }
      return null;
    },
    [sortedAnchors],
  );

  // Real-time reactive fit from unified pins + drawn polygons (1, 2, or 3+ landmarks)
  const applyDynamicFitFromPairs = useCallback(
    (pairs: LandmarkCorrespondence[], baseFallback?: AffineMatrix) => {
      if (pairs.length === 0) {
        setPreviewMatrix(savedMatrix);
        setPreviewWarpAnchors([]);
        setFitSummary(null);
        return;
      }

      const refMat = baseFallback ?? savedMatrix ?? catalogTacticalMatrix;

      if (pairs.length === 2) {
        const simTrue = computeAffineFromTwoPoints(
          pairs[0].world,
          pairs[1].world,
          pairs[0].pixel,
          pairs[1].pixel,
          { reflectZ: true },
        );
        const simFalse = computeAffineFromTwoPoints(
          pairs[0].world,
          pairs[1].world,
          pairs[0].pixel,
          pairs[1].pixel,
          { reflectZ: false },
        );
        const pts = guideCloud?.pts ?? [];
        const mask = floorMaskRef.current;
        let chosen = simTrue;
        if (mask && pts.length > 0) {
          const sT = scoreMatrixOnFloorMask(simTrue, pts, mask);
          const sF = scoreMatrixOnFloorMask(simFalse, pts, mask);
          chosen = sF > sT + 0.04 ? simFalse : simTrue;
        } else {
          const refDet = refMat[0] * refMat[4] - refMat[1] * refMat[3];
          chosen = refDet > 0 ? simFalse : simTrue;
        }
        setBinMirrorX(false);
        setBinMirrorY(false);
        setPreviewMatrix(chosen);
        setPreviewWarpAnchors([]);
        setFitSummary("Live 2-Landmark Similarity (add 3rd landmark for 6-DOF affine + warp)");
        return;
      }

      const fit = fitAffineFromLandmarks(pairs, refMat);
      setBinMirrorX(false);
      setBinMirrorY(false);
      setPreviewMatrix(fit.matrix);
      setPreviewWarpAnchors(fit.warpAnchors);
      const label =
        fit.method === "least_squares_affine"
          ? `Live ${pairs.length}-Landmark 6-DOF Affine (err ${fit.meanErrorPx}px${
              useLocalWarp && fit.warpAnchors.length >= 2 ? " → ~0px w/ Warp" : ""
            })`
          : `Live 1-Landmark Anchor (${pairs[0].label} locked · add 2nd landmark to scale & rotate)`;
      setFitSummary(label);
    },
    [guideCloud, savedMatrix, catalogTacticalMatrix, useLocalWarp],
  );

  const applyDynamicPinFit = useCallback(
    (nextPins: PointPinRecord[], baseFallback?: AffineMatrix) => {
      const anchors = guideCloud?.anchors ?? [];
      if (!anchors.length) return;
      const unified = collectUnifiedLandmarks(shapesRef.current, nextPins, anchors);
      applyDynamicFitFromPairs(unified, baseFallback);
    },
    [guideCloud, applyDynamicFitFromPairs],
  );

  const commitShapes = useCallback((updater: (prev: PointGeometryShape[]) => PointGeometryShape[]) => {
    const prev = shapesRef.current;
    const next = updater(prev);
    setUndoStack((u) => [...u.slice(-39), prev]);
    setRedoStack([]);
    setShapes(next);
  }, []);

  const handleUndo = useCallback(() => {
    if (tool === "pin_align" && pinUndoStack.length > 0) {
      const prevPins = pinUndoStack[pinUndoStack.length - 1];
      setPinUndoStack((u) => u.slice(0, -1));
      setPins(prevPins);
      applyDynamicPinFit(prevPins);
      const nextSlot = findNextUnpinnedSlot(prevPins);
      if (nextSlot) setActiveSlot(nextSlot);
      return;
    }
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    const curr = shapesRef.current;
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r.slice(-39), curr]);
    setShapes(prev);
  }, [tool, pinUndoStack, undoStack, applyDynamicPinFit, findNextUnpinnedSlot]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    const curr = shapesRef.current;
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u.slice(-39), curr]);
    setShapes(next);
  }, [redoStack]);

  useEffect(() => {
    const ac = new AbortController();
    fetchPointGeometries({ signal: ac.signal })
      .then((res) => setAllRecords(res.records))
      .catch(() => {});
    return () => ac.abort();
  }, []);

  useEffect(() => {
    if (!activeMap) return;
    const ac = new AbortController();
    setDraftPixelPoly([]);
    setUndoStack([]);
    setRedoStack([]);
    setPinUndoStack([]);
    setSelectedShapeId(null);
    setCamera({ zoom: 1, panX: 0, panY: 0 });
    setViewRotateSteps(0);
    setMapMirrorX(false);
    setMapMirrorY(false);
    setBinMirrorX(false);
    setBinMirrorY(false);
    setStatusBanner(null);
    setFitSummary(null);

    const baseMat = activeMap.tacticalMapMatrix ?? catalogTacticalMatrix;

    Promise.all([
      fetchMapPointGeometry(activeMap.slug, { signal: ac.signal }).catch(() => null),
      fetchMapDetail(activeMap.mapId, { signal: ac.signal }).catch(() => null),
      fetchMapGuideCloud(activeMap.slug, { signal: ac.signal }).catch(() => null),
      fetchVodCalibrationProof(String(activeMap.mapId)).catch(() => null),
    ]).then(([ptRes, mapDet, cloud, proof]) => {
      if (ac.signal.aborted) return;
      setGuideCloud(cloud);
      setVodProof(proof);
      setShowVodProof(false);
      if (proof?.minimapPng) {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          if (!ac.signal.aborted) setVodProofImg(img);
        };
        img.src = proof.minimapPng;
      } else {
        setVodProofImg(null);
      }

      const cal = mapDet?.calibration;
      const dbMat = cal?.mode === "tactical" && !cal.transform?.mirrorReplayX ? cal.worldToPixel : null;
      const rec = ptRes?.record;
      const initMat = rec?.fittedMatrix ?? dbMat ?? null;

      setSavedMatrix(initMat);
      setPreviewMatrix(initMat);
      setPreviewWarpAnchors(rec?.smoothWarpAnchors ?? cal?.transform?.smoothWarpAnchors ?? []);
      setUseLocalWarp(rec?.useLocalWarp ?? cal?.transform?.useLocalWarp ?? true);
      if (cal?.transform) {
        setMapMirrorX(Boolean(cal.transform.mirrorX));
        setMapMirrorY(Boolean(cal.transform.mirrorY));
      }

      const loadedPins = rec?.pins ?? [];
      setPins(loadedPins);

      const matForDecode = initMat ?? baseMat;
      const normalizedShapes = (rec?.shapes ?? []).map((s) => {
        if (s.pixelPolygon && s.pixelPolygon.length >= 3) {
          return { ...s, pixelCenter: s.pixelCenter ?? pixelCentroid(s.pixelPolygon) };
        }
        const pxPoly = s.polygon.map((w) => {
          const p = applyAffine(matForDecode, w.x, w.z);
          return { x: round2(p.x), y: round2(p.y) };
        });
        return {
          ...s,
          pixelPolygon: pxPoly,
          pixelCenter: pixelCentroid(pxPoly),
        };
      });
      setShapes(normalizedShapes);

      // Select first available anchor slot cleanly for this map (e.g. Site A for S&D, P1 for HP)
      const anchors = cloud?.anchors ?? [];
      if (anchors.length > 0) {
        const sorted = [...anchors].sort(
          (a, b) => (SLOT_ORDER.get(a.label.toLowerCase()) ?? 99) - (SLOT_ORDER.get(b.label.toLowerCase()) ?? 99),
        );
        const placed = new Set(loadedPins.map((p) => p.label.toLowerCase()));
        const firstUnpinned = sorted.find((a) => !placed.has(a.label.toLowerCase())) ?? sorted[0];
        const slot = SLOT_BY_LABEL.get(firstUnpinned.label.toLowerCase());
        if (slot) setActiveSlot(slot);
      }
    });

    return () => ac.abort();
  }, [activeMap, catalogTacticalMatrix]);

  useEffect(() => {
    if (!activeMap) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setBgImg(img);
      floorMaskRef.current = buildImageFloorMask(img, 250);
    };
    const primaryUrl =
      bgStyle === "v1"
        ? (activeMap.v1MapUrl ?? `/maps/v1/${activeMap.slug}.png`)
        : (activeMap.tacticalMapUrl ?? `/maps/tactical/${activeMap.slug}.png`);
    const fallbacks = [
      primaryUrl,
      `/maps/v1/${activeMap.slug}.png`,
      `/maps/${activeMap.slug}.png`,
    ].filter((u, idx, arr) => arr.indexOf(u) === idx);
    let attempt = 0;
    img.onerror = () => {
      if (cancelled) return;
      attempt += 1;
      if (attempt < fallbacks.length) {
        img.src = fallbacks[attempt];
        return;
      }
      setBgImg(null);
      floorMaskRef.current = null;
    };
    img.src = fallbacks[0];
    return () => {
      cancelled = true;
    };
  }, [activeMap, bgStyle]);

  const getCanvasViewportTransform = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return { scale: 1, offsetX: 0, offsetY: 0, cssW: 800, cssH: 800 };
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(200, rect.width);
    const cssH = Math.max(200, rect.height);
    const baseFit = Math.min(cssW / 2000, cssH / 2000);
    const scale = baseFit * camera.zoom;
    const offsetX = cssW / 2 + camera.panX;
    const offsetY = cssH / 2 + camera.panY;
    return { scale, offsetX, offsetY, cssW, cssH };
  }, [camera]);

  const baseToScreen = useCallback(
    (bx: number, by: number): { sx: number; sy: number } => {
      const { scale, offsetX, offsetY } = getCanvasViewportTransform();
      let dx = bx - 1000;
      let dy = by - 1000;
      if (mapMirrorX) dx = -dx;
      if (mapMirrorY) dy = -dy;
      const rad = (((viewRotateSteps % 4) + 4) % 4) * (Math.PI / 2);
      const cos = Math.round(Math.cos(rad));
      const sin = Math.round(Math.sin(rad));
      const rx = dx * cos - dy * sin;
      const ry = dx * sin + dy * cos;
      return { sx: offsetX + rx * scale, sy: offsetY + ry * scale };
    },
    [getCanvasViewportTransform, mapMirrorX, mapMirrorY, viewRotateSteps],
  );

  const pointerToBasePixel = useCallback(
    (clientX: number, clientY: number): PixelPoint2D | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const { scale, offsetX, offsetY } = getCanvasViewportTransform();
      const rx = (sx - offsetX) / scale;
      const ry = (sy - offsetY) / scale;
      const rad = (((viewRotateSteps % 4) + 4) % 4) * (Math.PI / 2);
      const cos = Math.round(Math.cos(rad));
      const sin = Math.round(Math.sin(rad));
      let dx = rx * cos + ry * sin;
      let dy = -rx * sin + ry * cos;
      if (mapMirrorX) dx = -dx;
      if (mapMirrorY) dy = -dy;
      return { x: round2(1000 + dx), y: round2(1000 + dy) };
    },
    [getCanvasViewportTransform, mapMirrorX, mapMirrorY, viewRotateSteps],
  );

  const projectWorldToBasePixel = useCallback(
    (wx: number, wz: number): PixelPoint2D =>
      projectWithSmoothWarp(effectiveBinMatrix, activeWarpAnchors, wx, wz),
    [effectiveBinMatrix, activeWarpAnchors],
  );

  const nudgeBinOverlay = useCallback(
    (opts: { rotationDeg?: number; scaleMul?: number; offsetX?: number; offsetY?: number }) => {
      setPreviewWarpAnchors([]);
      setFitSummary(null);
      setPreviewMatrix((prev) =>
        adjustAffineMatrix(prev ?? savedMatrix ?? catalogTacticalMatrix, {
          ...opts,
          rotationDeg: opts.rotationDeg
            ? opts.rotationDeg * (binMirrorX ? -1 : 1) * (binMirrorY ? -1 : 1)
            : undefined,
          pivotPx: 1000,
          pivotPy: 1000,
        }),
      );
    },
    [savedMatrix, catalogTacticalMatrix, binMirrorX, binMirrorY],
  );

  const materializeSnappedBinPolygons = useCallback((): PointGeometryShape[] => {
    const out: PointGeometryShape[] = [];
    for (const anc of binAnchorPolygons) {
      const worldPts = (anc.polygon ?? []).map(([x, z]) => ({ x, z }));
      if (worldPts.length < 3) continue;
      const pxPoly = worldPts.map((w) => {
        const p = projectWorldToBasePixel(w.x, w.z);
        return { x: round2(p.x), y: round2(p.y) };
      });
      const slot = SLOT_BY_LABEL.get(anc.label.toLowerCase());
      const id = `${slot?.id ?? anc.label.toLowerCase().replace(/\s+/g, "-")}-${Date.now().toString(36)}-${out.length}`;
      out.push({
        id,
        label: slot?.label ?? anc.label,
        kind: slot?.kind ?? anc.kind,
        shape: "polygon",
        polygon: worldPts,
        pixelPolygon: pxPoly,
        center: worldCentroid(worldPts),
        pixelCenter: pixelCentroid(pxPoly),
      });
    }
    return out;
  }, [binAnchorPolygons, projectWorldToBasePixel]);

  const handleImportBinPolygons = useCallback(() => {
    const imported = materializeSnappedBinPolygons();
    if (imported.length === 0) {
      setStatusBanner("No .bin-generated polygons found for this map yet.");
      return;
    }
    const importedLabels = new Set(imported.map((s) => s.label.toLowerCase()));
    commitShapes((prev) => [
      ...prev.filter((s) => !importedLabels.has(s.label.toLowerCase())),
      ...imported,
    ]);
    setSelectedShapeId(imported[0].id);
    setTool("edit");
    setStatusBanner(
      `Imported ${imported.length} snapped .bin polygon(s) into Edit Vertices mode. Drag any corner to fine-tune onto Gamecoach walls!`,
    );
  }, [materializeSnappedBinPolygons, commitShapes]);

  const unifiedLandmarks = useMemo<LandmarkCorrespondence[]>(
    () => collectUnifiedLandmarks(shapes, pins, guideCloud?.anchors ?? []),
    [shapes, pins, guideCloud],
  );

  const matchedShapePairs = unifiedLandmarks;

  const proofReport = useMemo(
    () =>
      evaluateSteppingAccuracy({
        matrix: effectiveBinMatrix,
        warpAnchors: activeWarpAnchors,
        landmarks: unifiedLandmarks,
        shapes,
        steppingSamples: guideCloud?.steppingSamples,
        walkablePts: guideCloud?.pts,
        floorMask: floorMaskRef.current,
        maskSize: 250,
      }),
    [effectiveBinMatrix, activeWarpAnchors, unifiedLandmarks, shapes, guideCloud, bgImg],
  );

  const handleRebuildBinData = useCallback(async () => {
    if (!activeMap) return;
    setRebuildingClouds(true);
    setStatusBanner("Rebuilding .bin guide clouds & stepping verification samples from SQLite...");
    try {
      const res = await rebuildMapGuideClouds();
      if (!res.ok) {
        setStatusBanner(res.error ?? "Failed to rebuild .bin clouds.");
        return;
      }
      const cloud = await fetchMapGuideCloud(activeMap.slug).catch(() => null);
      if (cloud) setGuideCloud(cloud);
      setStatusBanner(
        res.skipped
          ? "Rebuild skipped in test environment."
          : `Rebuilt .bin data (${res.mapsUpdated} maps in ${(res.durationMs / 1000).toFixed(1)}s). Proof metrics refreshed.`,
      );
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to rebuild .bin data");
    } finally {
      setRebuildingClouds(false);
    }
  }, [activeMap]);

  const handleSnapBinToShapes = useCallback(() => {
    if (unifiedLandmarks.length === 0) {
      setStatusBanner(
        "Place pins in Pin Align mode OR draw/import polygons first so there is a .bin anchor to snap to.",
      );
      return;
    }
    const fit = fitAffineFromLandmarks(unifiedLandmarks, effectiveBinMatrix);
    setBinMirrorX(false);
    setBinMirrorY(false);
    setPreviewMatrix(fit.matrix);
    setPreviewWarpAnchors(fit.warpAnchors);
    const warpToApply = useLocalWarp ? fit.warpAnchors : [];
    setShapes((prev) => prev.map((s) => syncShapeWorldFromPixels(s, fit.matrix, warpToApply)));
    setStatusBanner(
      `Snapped .bin trails, spawns, and hills onto your ${unifiedLandmarks.length} landmark(s) (${fit.meanErrorPx}px avg affine residual).`,
    );
  }, [unifiedLandmarks, effectiveBinMatrix, useLocalWarp]);

  const handleResetAlignment = useCallback(() => {
    if (pins.length > 0) setPinUndoStack((u) => [...u.slice(-19), pins]);
    setPins([]);
    setPreviewMatrix(null);
    setBinMirrorX(false);
    setBinMirrorY(false);
    setPreviewWarpAnchors([]);
    setFitSummary(null);
    setShapes((prev) => prev.map((s) => syncShapeWorldFromPixels(s, catalogTacticalMatrix, [])));
    const first = sortedAnchors[0];
    if (first) {
      const slot = SLOT_BY_LABEL.get(first.label.toLowerCase());
      if (slot) setActiveSlot(slot);
    }
    setStatusBanner("Cleared pins & reset .bin overlay alignment back to default.");
  }, [pins, catalogTacticalMatrix, sortedAnchors]);

  // Canvas render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(320, wrap.clientWidth);
    const cssH = Math.max(420, wrap.clientHeight);
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0b0d11";
    ctx.fillRect(0, 0, cssW, cssH);

    const { scale, offsetX, offsetY } = getCanvasViewportTransform();

    if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
      ctx.save();
      ctx.globalAlpha = mapOpacity;
      ctx.filter = `contrast(${mapContrast})`;
      ctx.translate(offsetX, offsetY);
      ctx.rotate((((viewRotateSteps % 4) + 4) % 4) * (Math.PI / 2));
      ctx.scale(mapMirrorX ? -scale : scale, mapMirrorY ? -scale : scale);
      ctx.drawImage(bgImg, -1000, -1000, 2000, 2000);
      ctx.restore();
    }

    if (showVodProof && vodProof && vodProofImg) {
      const m = vodProof.minimapToTactical;
      const [bx0, by0, bx1, by1] = vodProof.minimapBbox;
      ctx.save();
      ctx.globalAlpha = vodProofOpacity;
      ctx.translate(offsetX, offsetY);
      ctx.rotate((((viewRotateSteps % 4) + 4) % 4) * (Math.PI / 2));
      ctx.scale(mapMirrorX ? -scale : scale, mapMirrorY ? -scale : scale);
      ctx.translate(-1000, -1000);
      ctx.transform(m[0], m[3], m[1], m[4], m[2], m[5]);
      ctx.drawImage(vodProofImg, bx0, by0, bx1 - bx0, by1 - by0, bx0, by0, bx1 - bx0, by1 - by0);
      ctx.restore();
    }

    const toScr = (bx: number, by: number) => baseToScreen(bx, by);

    // 1. Live .bin Telemetry Guide (walkable dots + .bin-extracted polygons + R1 spawns + plants)
    if (showBinGuide && guideCloud?.hasTelemetry) {
      ctx.save();
      ctx.fillStyle = "rgba(45, 212, 191, 0.27)";
      for (const [wx, wz] of guideCloud.pts) {
        const bp = projectWorldToBasePixel(wx, wz);
        const s = toScr(bp.x, bp.y);
        ctx.fillRect(s.sx - 1.3, s.sy - 1.3, 2.6, 2.6);
      }
      for (const pl of guideCloud.plants) {
        const bp = projectWorldToBasePixel(pl.x, pl.z);
        const s = toScr(bp.x, bp.y);
        ctx.fillStyle = "rgba(244, 63, 94, 0.85)";
        ctx.fillRect(s.sx - 3, s.sy - 3, 6, 6);
      }

      const pxPerM = Math.hypot(effectiveBinMatrix[0], effectiveBinMatrix[3]) * scale;
      for (const anc of guideCloud.anchors ?? []) {
        const bp = projectWorldToBasePixel(anc.x, anc.z);
        const s = toScr(bp.x, bp.y);
        const isCurrentTarget =
          tool === "pin_align" && anc.label.toLowerCase() === activeSlot.label.toLowerCase();

        if (anc.kind === "spawn") {
          const isAtk = anc.label.toLowerCase().includes("atk");
          ctx.fillStyle = isAtk ? "rgba(20, 184, 166, 0.92)" : "rgba(249, 115, 22, 0.92)";
          ctx.strokeStyle = isCurrentTarget ? "#ffffff" : "#0b0d11";
          ctx.lineWidth = isCurrentTarget ? 2.5 : 1.5;
          ctx.beginPath();
          ctx.arc(s.sx, s.sy, isCurrentTarget ? 7.5 : 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = isAtk ? "#5eead4" : "#fdba74";
          ctx.font = "bold 11px ui-monospace, SFMono-Regular, monospace";
          ctx.textAlign = "center";
          ctx.fillText(anc.label, s.sx, s.sy - 10);
        } else {
          const isBomb = anc.kind === "bomb_site";
          const col = isCurrentTarget
            ? "#ffffff"
            : isBomb
              ? "rgba(251, 113, 133, 0.92)"
              : "rgba(250, 204, 21, 0.92)";
          ctx.strokeStyle = col;
          ctx.fillStyle = isCurrentTarget
            ? "rgba(255, 255, 255, 0.16)"
            : isBomb
              ? "rgba(251, 113, 133, 0.14)"
              : "rgba(250, 204, 21, 0.14)";
          ctx.lineWidth = isCurrentTarget ? 2.4 : 1.8;
          ctx.setLineDash(isCurrentTarget ? [] : [5, 4]);
          if (anc.polygon && anc.polygon.length >= 3) {
            ctx.beginPath();
            anc.polygon.forEach(([wx, wz], idx) => {
              const p = projectWorldToBasePixel(wx, wz);
              const pt = toScr(p.x, p.y);
              if (idx === 0) ctx.moveTo(pt.sx, pt.sy);
              else ctx.lineTo(pt.sx, pt.sy);
            });
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          } else {
            const r = Math.max(12, 5.5 * pxPerM);
            ctx.beginPath();
            ctx.arc(s.sx, s.sy, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
          ctx.setLineDash([]);
          ctx.fillStyle = "rgba(11, 13, 17, 0.88)";
          ctx.fillRect(s.sx - 18, s.sy - 8, 36, 16);
          ctx.fillStyle = col;
          ctx.font = "bold 11px ui-monospace, SFMono-Regular, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(anc.label, s.sx, s.sy);
        }
      }
      ctx.restore();
    }

    // 2. Saved/editable point polygons (locked to Gamecoach base pixel coords!)
    for (const s of shapes) {
      const pxPoly = s.pixelPolygon ?? [];
      if (pxPoly.length < 3) continue;
      const col = COLOR_BY_LABEL.get(s.label) ?? "#38bdf8";
      const isSelected = s.id === selectedShapeId;
      ctx.save();
      ctx.beginPath();
      pxPoly.forEach((pt, idx) => {
        const sc = toScr(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(sc.sx, sc.sy);
        else ctx.lineTo(sc.sx, sc.sy);
      });
      ctx.closePath();
      ctx.fillStyle = `${col}38`;
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.4 : 1.7;
      ctx.strokeStyle = isSelected ? "#ffffff" : col;
      ctx.stroke();

      for (const pt of pxPoly) {
        const sc = toScr(pt.x, pt.y);
        ctx.fillStyle = isSelected ? "#ffffff" : col;
        ctx.strokeStyle = "#0b0d11";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(sc.sx, sc.sy, isSelected ? 4.2 : 3.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      const ctr = pixelCentroid(pxPoly);
      const cp = toScr(ctr.x, ctr.y);
      ctx.font = "700 11px ui-monospace, SFMono-Regular, monospace";
      const tw = ctx.measureText(s.label).width;
      const pw = tw + 12;
      ctx.fillStyle = "rgba(11, 13, 17, 0.92)";
      ctx.fillRect(cp.sx - pw / 2, cp.sy - 9, pw, 18);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.1;
      ctx.strokeRect(cp.sx - pw / 2, cp.sy - 9, pw, 18);
      ctx.fillStyle = col;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(s.label, cp.sx, cp.sy + 0.5);
      ctx.restore();
    }

    // 3. Dynamic Alignment Pins (draggable target anchors!)
    for (const pin of pins) {
      const col = COLOR_BY_LABEL.get(pin.label) ?? "#facc15";
      const sc = toScr(pin.pixel.x, pin.pixel.y);
      ctx.save();
      // Connecting dashed tether to raw .bin position? Since snap is live, pin & anchor coincide; draw crisp pin badge!
      ctx.beginPath();
      ctx.arc(sc.sx, sc.sy, 11, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(11, 13, 17, 0.88)";
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = col;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(sc.sx, sc.sy, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();

      ctx.font = "700 10px ui-monospace, SFMono-Regular, monospace";
      const tw = ctx.measureText(pin.label).width;
      ctx.fillStyle = col;
      ctx.fillRect(sc.sx - tw / 2 - 5, sc.sy - 25, tw + 10, 14);
      ctx.fillStyle = "#0b0d11";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(pin.label, sc.sx, sc.sy - 18);
      ctx.restore();
    }

    // 3b. Stepping Verification Dots (green = soloIn hit, red = soloIn miss, amber X = emptyOut inside)
    if (showSteppingDots && proofReport.hills.length > 0) {
      ctx.save();
      for (const h of proofReport.hills) {
        ctx.fillStyle = "rgba(16, 185, 129, 0.78)";
        for (const pt of h.hitPtsPx) {
          const sc = toScr(pt.x, pt.y);
          ctx.beginPath();
          ctx.arc(sc.sx, sc.sy, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = "rgba(244, 63, 94, 0.92)";
        for (const pt of h.missPtsPx) {
          const sc = toScr(pt.x, pt.y);
          ctx.beginPath();
          ctx.arc(sc.sx, sc.sy, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = "rgba(251, 191, 36, 0.95)";
        ctx.lineWidth = 1.6;
        for (const pt of h.outMissPtsPx) {
          const sc = toScr(pt.x, pt.y);
          ctx.beginPath();
          ctx.moveTo(sc.sx - 3.5, sc.sy - 3.5);
          ctx.lineTo(sc.sx + 3.5, sc.sy + 3.5);
          ctx.moveTo(sc.sx + 3.5, sc.sy - 3.5);
          ctx.lineTo(sc.sx - 3.5, sc.sy + 3.5);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 4. Active draft polygon / circle / rect preview
    if (draftPixelPoly.length > 0) {
      ctx.save();
      ctx.strokeStyle = activeSlot.color;
      ctx.fillStyle = `${activeSlot.color}30`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      draftPixelPoly.forEach((pt, idx) => {
        const sc = toScr(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(sc.sx, sc.sy);
        else ctx.lineTo(sc.sx, sc.sy);
      });
      if (tool === "polygon" && cursorPx) {
        const cs = toScr(cursorPx.x, cursorPx.y);
        ctx.lineTo(cs.sx, cs.sy);
      } else if (tool !== "polygon") {
        ctx.closePath();
        ctx.fill();
      }
      ctx.stroke();

      for (let i = 0; i < draftPixelPoly.length; i++) {
        const sc = toScr(draftPixelPoly[i].x, draftPixelPoly[i].y);
        ctx.fillStyle = i === 0 ? "#ffffff" : activeSlot.color;
        ctx.beginPath();
        ctx.arc(sc.sx, sc.sy, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.restore();
  }, [
    bgImg,
    mapOpacity,
    mapContrast,
    viewRotateSteps,
    mapMirrorX,
    mapMirrorY,
    showBinGuide,
    showSteppingDots,
    showVodProof,
    vodProof,
    vodProofImg,
    vodProofOpacity,
    proofReport,
    guideCloud,
    shapes,
    pins,
    selectedShapeId,
    draftPixelPoly,
    cursorPx,
    tool,
    activeSlot,
    effectiveBinMatrix,
    getCanvasViewportTransform,
    baseToScreen,
    projectWorldToBasePixel,
  ]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      setCamera((c) => ({ ...c }));
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  const finishPolygonDraft = useCallback(() => {
    if (draftPixelPoly.length < 3) {
      setDraftPixelPoly([]);
      return;
    }
    const newId = `${activeSlot.id}-${Date.now().toString(36)}`;
    const draftShape = syncShapeWorldFromPixels(
      {
        id: newId,
        label: activeSlot.label,
        kind: activeSlot.kind,
        shape: "polygon",
        polygon: [],
        pixelPolygon: draftPixelPoly,
      },
      effectiveBinMatrix,
      activeWarpAnchors,
    );
    const nextShapes = [...shapesRef.current.filter((s) => s.label !== activeSlot.label), draftShape];
    commitShapes(() => nextShapes);
    if (autoFitUnified && guideCloud?.anchors?.length) {
      applyDynamicFitFromPairs(collectUnifiedLandmarks(nextShapes, pins, guideCloud.anchors));
    }
    setSelectedShapeId(newId);
    setDraftPixelPoly([]);
  }, [
    draftPixelPoly,
    activeSlot,
    effectiveBinMatrix,
    activeWarpAnchors,
    commitShapes,
    autoFitUnified,
    guideCloud,
    pins,
    applyDynamicFitFromPairs,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pxPt = pointerToBasePixel(e.clientX, e.clientY);
    if (!pxPt) return;

    // Right-click near a pin in Pin Align deletes that pin cleanly; otherwise pans
    if (e.button === 2 && tool === "pin_align") {
      const hitPin = pins.find((pin) => {
        const sc = baseToScreen(pin.pixel.x, pin.pixel.y);
        const rect = e.currentTarget.getBoundingClientRect();
        return Math.hypot(e.clientX - rect.left - sc.sx, e.clientY - rect.top - sc.sy) <= 18;
      });
      if (hitPin) {
        setPinUndoStack((u) => [...u.slice(-19), pins]);
        const nextPins = pins.filter((p) => p.label !== hitPin.label);
        setPins(nextPins);
        applyDynamicPinFit(nextPins);
        const removedSlot = SLOT_BY_LABEL.get(hitPin.label.toLowerCase());
        if (removedSlot) setActiveSlot(removedSlot);
        return;
      }
    }

    if (e.button === 1 || e.button === 2 || e.shiftKey) {
      dragRef.current = {
        kind: "pan",
        startX: e.clientX,
        startY: e.clientY,
        basePanX: camera.panX,
        basePanY: camera.panY,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === "pin_align") {
      // If clicking near an already-placed pin, grab & drag it live!
      const rect = e.currentTarget.getBoundingClientRect();
      const hitPin = pins.find((pin) => {
        const sc = baseToScreen(pin.pixel.x, pin.pixel.y);
        return Math.hypot(e.clientX - rect.left - sc.sx, e.clientY - rect.top - sc.sy) <= 16;
      });
      if (hitPin) {
        setPinUndoStack((u) => [...u.slice(-19), pins]);
        const slot = SLOT_BY_LABEL.get(hitPin.label.toLowerCase());
        if (slot) setActiveSlot(slot);
        dragRef.current = { kind: "pin_drag", label: hitPin.label };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      // Place (or move) activeSlot's pin and immediately fit + auto-advance!
      setPinUndoStack((u) => [...u.slice(-19), pins]);
      const nextPins: PointPinRecord[] = [
        ...pins.filter((p) => p.label !== activeSlot.label),
        { label: activeSlot.label, kind: activeSlot.kind, pixel: pxPt },
      ];
      setPins(nextPins);
      applyDynamicPinFit(nextPins);
      dragRef.current = { kind: "pin_drag", label: activeSlot.label };
      e.currentTarget.setPointerCapture(e.pointerId);
      if (autoAdvancePins) {
        const nextSlot = findNextUnpinnedSlot(nextPins, activeSlot.label);
        if (nextSlot) setActiveSlot(nextSlot);
      }
      return;
    }

    if (tool === "align_bin") {
      dragRef.current = { kind: "bin_drag", lastX: e.clientX, lastY: e.clientY };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === "polygon" && draftPixelPoly.length >= 3) {
      const s0 = draftPixelPoly[0];
      if (Math.hypot(pxPt.x - s0.x, pxPt.y - s0.y) <= 24 / camera.zoom) {
        finishPolygonDraft();
        return;
      }
    }

    if (tool === "edit") {
      const thresh = 24 / camera.zoom;
      for (const s of shapes) {
        const pxPoly = s.pixelPolygon ?? [];
        for (let i = 0; i < pxPoly.length; i++) {
          if (Math.hypot(pxPt.x - pxPoly[i].x, pxPt.y - pxPoly[i].y) <= thresh) {
            setSelectedShapeId(s.id);
            dragRef.current = { kind: "vertex", shapeId: s.id, vertexIdx: i };
            e.currentTarget.setPointerCapture(e.pointerId);
            return;
          }
        }
      }
      dragRef.current = {
        kind: "pan",
        startX: e.clientX,
        startY: e.clientY,
        basePanX: camera.panX,
        basePanY: camera.panY,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (tool === "polygon") {
      setDraftPixelPoly((prev) => [...prev, pxPt]);
      return;
    }

    if (tool === "circle" || tool === "rect") {
      dragRef.current = { kind: tool, originPx: pxPt };
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pxPt = pointerToBasePixel(e.clientX, e.clientY);
    if (pxPt) setCursorPx(pxPt);

    const d = dragRef.current;
    if (d.kind === "pin_drag" && pxPt) {
      const nextPins = pins.map((p) => (p.label === d.label ? { ...p, pixel: pxPt } : p));
      setPins(nextPins);
      applyDynamicPinFit(nextPins);
      return;
    }
    if (d.kind === "pan") {
      setCamera((prev) => ({
        ...prev,
        panX: d.basePanX + (e.clientX - d.startX),
        panY: d.basePanY + (e.clientY - d.startY),
      }));
      return;
    }
    if (d.kind === "bin_drag") {
      const dxScreen = e.clientX - d.lastX;
      const dyScreen = e.clientY - d.lastY;
      d.lastX = e.clientX;
      d.lastY = e.clientY;
      const { scale } = getCanvasViewportTransform();
      const baseOff = screenDeltaToBaseOffset(
        dxScreen,
        dyScreen,
        scale,
        viewRotateSteps,
        mapMirrorX,
        mapMirrorY,
      );
      const offsetX = binMirrorX ? -baseOff.offsetX : baseOff.offsetX;
      const offsetY = binMirrorY ? -baseOff.offsetY : baseOff.offsetY;
      nudgeBinOverlay({ offsetX, offsetY });
      return;
    }
    if (d.kind === "vertex" && pxPt) {
      setShapes((prev) =>
        prev.map((s) => {
          if (s.id !== d.shapeId || !s.pixelPolygon) return s;
          const nextPx = s.pixelPolygon.map((pt, idx) => (idx === d.vertexIdx ? pxPt : pt));
          return syncShapeWorldFromPixels(
            { ...s, pixelPolygon: nextPx },
            effectiveBinMatrix,
            activeWarpAnchors,
          );
        }),
      );
      return;
    }
    if (d.kind === "circle" && pxPt) {
      const rPx = Math.max(12, Math.hypot(pxPt.x - d.originPx.x, pxPt.y - d.originPx.y));
      setDraftPixelPoly(buildCirclePixelPoly(d.originPx.x, d.originPx.y, rPx));
    } else if (d.kind === "rect" && pxPt) {
      setDraftPixelPoly(buildRectPixelPoly(d.originPx, pxPt));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (d.kind === "circle" || d.kind === "rect") {
      const pxPt = pointerToBasePixel(e.clientX, e.clientY);
      if (pxPt) {
        const pxPoly =
          d.kind === "circle"
            ? buildCirclePixelPoly(
                d.originPx.x,
                d.originPx.y,
                Math.max(14, Math.hypot(pxPt.x - d.originPx.x, pxPt.y - d.originPx.y)),
              )
            : buildRectPixelPoly(d.originPx, pxPt);
        const id = `${activeSlot.id}-${Date.now().toString(36)}`;
        const pxPerM = Math.max(1, Math.hypot(effectiveBinMatrix[0], effectiveBinMatrix[3]));
        const nextShape = syncShapeWorldFromPixels(
          {
            id,
            label: activeSlot.label,
            kind: activeSlot.kind,
            shape: d.kind,
            polygon: [],
            pixelPolygon: pxPoly,
            ...(d.kind === "circle"
              ? { radiusM: round2(Math.max(14, Math.hypot(pxPt.x - d.originPx.x, pxPt.y - d.originPx.y)) / pxPerM) }
              : {
                  widthM: round2(Math.abs(pxPt.x - d.originPx.x) / pxPerM),
                  depthM: round2(Math.abs(pxPt.y - d.originPx.y) / pxPerM),
                }),
          },
          effectiveBinMatrix,
          activeWarpAnchors,
        );
        const nextShapes = [...shapesRef.current.filter((s) => s.label !== activeSlot.label), nextShape];
        commitShapes(() => nextShapes);
        if (autoFitUnified && guideCloud?.anchors?.length) {
          applyDynamicFitFromPairs(collectUnifiedLandmarks(nextShapes, pins, guideCloud.anchors));
        }
        setSelectedShapeId(id);
      }
      setDraftPixelPoly([]);
    } else if (d.kind === "vertex" && autoFitUnified && guideCloud?.anchors?.length) {
      applyDynamicFitFromPairs(collectUnifiedLandmarks(shapesRef.current, pins, guideCloud.anchors));
    }
    dragRef.current = { kind: "none" };
  };

  const handleSaveAndApply = async () => {
    if (!activeMap) return;
    setSaving(true);
    setStatusBanner(null);
    try {
      const matToSave = effectiveBinMatrix;
      // If user placed pins and didn't draw manual shapes yet, auto-materialize snapped .bin hill/site polygons!
      const rawShapes = shapes.length > 0 ? shapes : materializeSnappedBinPolygons();
      const warpForSave = useLocalWarp ? activeWarpAnchors : [];
      const syncedShapes = rawShapes.map((s) =>
        syncShapeWorldFromPixels(s, matToSave, warpForSave),
      );
      const res = await saveMapPointGeometry(activeMap.slug, syncedShapes, {
        pins,
        fittedMatrix: matToSave,
        smoothWarpAnchors: warpForSave,
        useLocalWarp,
        applyToReplays: true,
        syncCatalog,
      });
      invalidateMapDetailCache(activeMap.mapId);
      for (const altId of activeMap.alternateMapIds ?? []) {
        invalidateMapDetailCache(altId);
      }
      setBinMirrorX(false);
      setBinMirrorY(false);
      setSavedMatrix(matToSave);
      setPreviewMatrix(matToSave);
      setShapes(syncedShapes);
      setAllRecords((prev) => ({ ...prev, [activeMap.slug]: res.record }));
      const cacheNote = res.clearedAnalyticsCache ? ` · cleared ${res.clearedAnalyticsCache} analytics cache row(s)` : "";
      const catalogNote = res.catalogSynced ? " · synced catalog.json" : "";
      setStatusBanner(
        `Saved ${pins.length} pin(s) & ${syncedShapes.length} polygon(s) · updated ${res.updatedCalibrations ?? 1} replay calibration(s)${cacheNote}${catalogNote} for ${activeMap.displayName}.`,
      );
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to save point geometry");
    } finally {
      setSaving(false);
    }
  };

  // Non-passive native wheel listener so zooming/scaling never scrolls the outer page
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        nudgeBinOverlay({ scaleMul: e.deltaY < 0 ? 1.02 : 0.98 });
        return;
      }
      const factor = e.deltaY < 0 ? 1.14 : 0.88;
      setCamera((c) => ({ ...c, zoom: Math.max(0.5, Math.min(8, round2(c.zoom * factor))) }));
    };
    canvas.addEventListener("wheel", onWheelNative, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheelNative);
  }, [nudgeBinOverlay]);

  // When Pinned to Screen, block stray wheel scrolling outside the scrollable map sidebar
  useEffect(() => {
    const studioEl = studioRef.current;
    if (!studioEl || !pinToScreen) return;
    const onStudioWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest("[data-studio-map-list='true']")) {
        return;
      }
      e.preventDefault();
    };
    studioEl.addEventListener("wheel", onStudioWheel, { passive: false });
    return () => studioEl.removeEventListener("wheel", onStudioWheel);
  }, [pinToScreen]);

  const buildExportGuidePolygons = useCallback(() => {
    if (!showBinGuide || !guideCloud?.hasTelemetry) return [];
    const out: Array<{ label: string; kind: string; pixelPolygon: PixelPoint2D[] }> = [];
    for (const anc of guideCloud.anchors ?? []) {
      if (!anc.polygon || anc.polygon.length < 3) continue;
      out.push({
        label: anc.label,
        kind: anc.kind,
        pixelPolygon: anc.polygon.map(([wx, wz]) => projectWorldToBasePixel(wx, wz)),
      });
    }
    return out;
  }, [showBinGuide, guideCloud, projectWorldToBasePixel]);

  const triggerDownload = useCallback((blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, []);

  const handleExportPng = useCallback(async () => {
    if (!activeMap) return;
    const activeShapes = shapes.length > 0 ? shapes : materializeSnappedBinPolygons();
    const syncedShapes = activeShapes.map((s) =>
      syncShapeWorldFromPixels(s, effectiveBinMatrix, activeWarpAnchors),
    );
    const binPointsPx =
      showBinGuide && guideCloud?.hasTelemetry
        ? guideCloud.pts.map(([wx, wz]) => projectWorldToBasePixel(wx, wz))
        : [];
    const blob = await renderPointStudioPngBlob({
      slug: activeMap.slug,
      displayName: activeMap.displayName,
      bgStyle,
      bgImg,
      shapes: syncedShapes,
      pins,
      fittedMatrix: effectiveBinMatrix,
      smoothWarpAnchors: activeWarpAnchors,
      useLocalWarp,
      colorByLabel: COLOR_BY_LABEL,
      viewRotateSteps,
      mapMirrorX,
      mapMirrorY,
      mapOpacity,
      mapContrast,
      binPointsPx,
      binGuidePolygons: buildExportGuidePolygons(),
    });
    if (!blob) {
      setStatusBanner("Could not render PNG export.");
      return;
    }
    triggerDownload(blob, `${activeMap.slug}-points.png`);
    setStatusBanner(`Exported ${activeMap.slug}-points.png (2000x2000 composite).`);
  }, [
    activeMap,
    shapes,
    materializeSnappedBinPolygons,
    effectiveBinMatrix,
    activeWarpAnchors,
    showBinGuide,
    showSteppingDots,
    proofReport,
    guideCloud,
    projectWorldToBasePixel,
    bgStyle,
    bgImg,
    pins,
    useLocalWarp,
    viewRotateSteps,
    mapMirrorX,
    mapMirrorY,
    mapOpacity,
    mapContrast,
    buildExportGuidePolygons,
    triggerDownload,
  ]);

  const handleExportSvg = useCallback(() => {
    if (!activeMap) return;
    const activeShapes = shapes.length > 0 ? shapes : materializeSnappedBinPolygons();
    const syncedShapes = activeShapes.map((s) =>
      syncShapeWorldFromPixels(s, effectiveBinMatrix, activeWarpAnchors),
    );
    const svgText = buildPointStudioSvg({
      slug: activeMap.slug,
      displayName: activeMap.displayName,
      bgStyle,
      shapes: syncedShapes,
      pins,
      fittedMatrix: effectiveBinMatrix,
      smoothWarpAnchors: activeWarpAnchors,
      useLocalWarp,
      colorByLabel: COLOR_BY_LABEL,
      viewRotateSteps,
      mapMirrorX,
      mapMirrorY,
      mapOpacity,
      bgImageDataUrl: encodeImageToDataUrl(bgImg),
      binGuidePolygons: buildExportGuidePolygons(),
    });
    const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
    triggerDownload(blob, `${activeMap.slug}-points.svg`);
    setStatusBanner(`Exported ${activeMap.slug}-points.svg (vector polygons + JSON coordinate metadata).`);
  }, [
    activeMap,
    shapes,
    materializeSnappedBinPolygons,
    effectiveBinMatrix,
    activeWarpAnchors,
    bgStyle,
    pins,
    useLocalWarp,
    viewRotateSteps,
    mapMirrorX,
    mapMirrorY,
    mapOpacity,
    bgImg,
    buildExportGuidePolygons,
    triggerDownload,
  ]);

  const cursorWorldPreview = useMemo(() => {
    if (!cursorPx) return null;
    try {
      return inverseAffine(effectiveBinMatrix, cursorPx.x, cursorPx.y);
    } catch {
      return null;
    }
  }, [effectiveBinMatrix, cursorPx]);

  const pinPromptText = useMemo(() => {
    if (tool !== "pin_align") {
      if (tool === "align_bin") return "Align .bin mode: Drag anywhere to move .bin overlay · Shift + wheel to scale .bin";
      if (tool === "edit") return "Edit Vertices: Drag vertex handles to fine-tune rooms · Drag empty area to pan";
      return "Draw mode: Click vertices (double-click or click start dot to close) · Shift + drag to pan";
    }
    const nextUnpinned = findNextUnpinnedSlot(pins);
    if (pins.length === 0) {
      return `Click where ${activeSlot.label} sits on Gamecoach to snap the .bin overlay`;
    }
    if (pins.length === 1) {
      return `1 pin placed · Click where ${nextUnpinned?.label ?? activeSlot.label} sits to auto-scale, rotate & check flip`;
    }
    if (pins.length === 2) {
      return `2 pins locked · Click where ${nextUnpinned?.label ?? activeSlot.label} sits for full 6-DOF auto-flip/skew + warp (or drag pins)`;
    }
    return `${pins.length} pins locked live · Drag any pin to warp overlay, click ${
      nextUnpinned ? nextUnpinned.label : "Import .bin Polygons"
    }, or Save & Update Replays`;
  }, [tool, pins, activeSlot.label, findNextUnpinnedSlot]);

  return (
    <div
      ref={studioRef}
      data-testid="point-drawer-studio"
      data-pinned={pinToScreen ? "true" : "false"}
      className={
        pinToScreen
          ? "h-full flex flex-col gap-2.5 overflow-hidden overscroll-none"
          : "h-full overflow-y-auto space-y-3 pr-1"
      }
    >
      <div className="shrink-0 sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-white/10 bg-[#12161d]/95 backdrop-blur-md px-4 py-2.5">
        <div>
          <h1 className="text-base font-semibold text-white">
            Point &amp; Site Locator Studio (Dynamic Pin Align)
          </h1>
          <p className="text-xs text-slate-400">
            Click where P1, P2, P3... sit on Gamecoach — the .bin overlay &amp; hill polygons react live (slide, scale, rotate, flip &amp; warp).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPinToScreen((p) => !p)}
            data-testid="studio-pin-toggle"
            title={
              pinToScreen
                ? "Map & toolbars are pinned to viewport so wheel zoom cannot scroll the page"
                : "Unlock studio to scroll like a sheet"
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-medium ${
              pinToScreen
                ? "border-sky-500/60 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                : "border-white/15 bg-[#0b0d11] text-slate-300 hover:text-white"
            }`}
          >
            {pinToScreen ? <Lock className="w-3.5 h-3.5 text-sky-300" /> : <Unlock className="w-3.5 h-3.5" />}
            {pinToScreen ? "Map Pinned" : "Pin Map"}
          </button>
          <button
            type="button"
            onClick={handleExportPng}
            data-testid="studio-export-png"
            title="Export 2000x2000 PNG with drawn polygons, spawn pins & labels"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/15 bg-[#0b0d11] hover:border-teal-500/50 text-xs font-medium text-slate-200"
          >
            <ImageIcon className="w-3.5 h-3.5 text-teal-300" />
            Export PNG
          </button>
          <button
            type="button"
            onClick={handleExportSvg}
            data-testid="studio-export-svg"
            title="Export 2000x2000 SVG with vector polygons, pins & JSON coordinate metadata"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/15 bg-[#0b0d11] hover:border-amber-400/60 text-xs font-medium text-slate-200"
          >
            <FileCode className="w-3.5 h-3.5 text-amber-300" />
            Export SVG
          </button>
          <button
            type="button"
            onClick={handleRebuildBinData}
            disabled={rebuildingClouds}
            data-testid="studio-rebuild-clouds"
            title="Re-extract fresh .bin guide clouds & stepping verification samples from SQLite"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/15 bg-[#0b0d11] hover:border-teal-500/50 disabled:opacity-50 text-xs font-medium text-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-teal-300 ${rebuildingClouds ? "animate-spin" : ""}`} />
            {rebuildingClouds ? "Rebuilding..." : "Rebuild .bin Data"}
          </button>
          {vodProof && (
            <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/10 text-[11px] text-cyan-100">
              <button
                type="button"
                onClick={() => setShowVodProof((v) => !v)}
                data-testid="studio-toggle-vod-proof"
                className="font-semibold hover:text-white"
                title={`Toggle clean in-game minimap overlay (${vodProof.stats.median_m.toFixed(2)}m median error, ${vodProof.stats.inliers} inliers, rot ${vodProof.bestOrientation.rot_deg}°)`}
              >
                {showVodProof ? "Hide VOD Minimap" : "VOD Proof"}
              </button>
              <span className="text-cyan-300/80 font-mono">
                {vodProof.stats.median_m.toFixed(2)}m · {vodProof.bestOrientation.rot_deg}°
              </span>
              {showVodProof && (
                <input
                  type="range"
                  min={0.15}
                  max={0.9}
                  step={0.05}
                  value={vodProofOpacity}
                  onChange={(e) => setVodProofOpacity(Number(e.target.value))}
                  className="w-14 accent-cyan-400"
                  title="Minimap overlay opacity"
                />
              )}
              <button
                type="button"
                onClick={() => {
                  setPreviewMatrix(vodProof.worldToTactical);
                  setSavedMatrix(vodProof.worldToTactical);
                  setBinMirrorX(false);
                  setBinMirrorY(false);
                  setUseLocalWarp(false);
                  setPreviewWarpAnchors([]);
                  setStatusBanner(
                    `Loaded VOD minimap transform (${vodProof.stats.median_m.toFixed(2)}m med, rot ${vodProof.bestOrientation.rot_deg}°). Click Save to persist.`,
                  );
                }}
                className="px-1.5 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-100 font-medium"
                title="Load the solved VOD world-to-tactical matrix into preview"
              >
                Apply
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={handleImportBinPolygons}
            disabled={binAnchorPolygons.length === 0}
            title="Convert snapped .bin hill polygons into editable vertex handles"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-teal-500/50 bg-teal-500/15 hover:bg-teal-500/25 disabled:opacity-40 text-xs font-semibold text-teal-200"
          >
            <Download className="w-3.5 h-3.5 text-teal-300" />
            Import .bin Polygons ({binAnchorPolygons.length})
          </button>
          {matchedShapePairs.length > 0 && (
            <button
              type="button"
              onClick={handleSnapBinToShapes}
              title="Re-fit .bin overlay from manually drawn polygons"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-amber-400/60 bg-amber-500/15 hover:bg-amber-500/25 text-xs font-semibold text-amber-200"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              Refit to Shapes ({matchedShapePairs.length})
            </button>
          )}
          <button
            type="button"
            onClick={handleResetAlignment}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/15 bg-[#0b0d11] text-xs text-slate-300 hover:text-white"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Clear Pins / Reset
          </button>
          <label
            className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded border border-white/10 bg-[#0b0d11] text-[11px] text-slate-300 cursor-pointer"
            title="Also update packages/codm-maps/src/catalog.json objectives and tacticalMapMatrix on Save"
          >
            <input
              type="checkbox"
              checked={syncCatalog}
              onChange={(e) => setSyncCatalog(e.target.checked)}
              data-testid="studio-sync-catalog"
              className="accent-teal-400"
            />
            <span>Sync catalog</span>
          </label>
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveAndApply}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-teal-600 hover:bg-teal-500 text-xs font-semibold text-white"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? "Saving..." : "Save & Update Replays"}
          </button>
        </div>
      </div>

      {statusBanner && (
        <div className="shrink-0 rounded border border-teal-500/40 bg-teal-500/10 px-3 py-1.5 text-xs text-teal-200 flex items-center justify-between">
          <span>{statusBanner}</span>
          <button type="button" onClick={() => setStatusBanner(null)} className="text-teal-400 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      <div
        className={
          pinToScreen
            ? "flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[225px_1fr] gap-2.5 overflow-hidden"
            : "grid grid-cols-1 lg:grid-cols-[225px_1fr] gap-3"
        }
      >
        <aside
          data-studio-map-list="true"
          className={`rounded-lg border border-white/10 bg-[#12161d] p-2.5 space-y-1.5 ${
            pinToScreen ? "h-full overflow-y-auto overscroll-contain" : "h-fit"
          }`}
        >
          <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            2026 Pool ({poolMaps.length} Maps)
          </div>
          {poolMaps.map((m) => {
            const rec = allRecords[m.slug];
            const count = rec?.shapes?.length ?? 0;
            const pinCnt = rec?.pins?.length ?? 0;
            const active = m.slug === selectedSlug;
            return (
              <button
                key={m.slug}
                type="button"
                onClick={() => setSelectedSlug(m.slug)}
                className={`w-full flex items-center justify-between px-2.5 py-2 rounded text-left text-xs border transition-colors ${
                  active
                    ? "border-teal-500/60 bg-teal-500/15 text-white"
                    : "border-transparent hover:bg-white/5 text-slate-300"
                }`}
              >
                <div>
                  <div className="font-medium leading-tight">{m.displayName}</div>
                  <div className="text-[10px] text-slate-500 uppercase mt-0.5">
                    {m.modeHint ?? "scrim"}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {(rec?.fittedMatrix || pinCnt > 0) && (
                    <span className="text-[10px] px-1 rounded bg-amber-500/20 text-amber-300">
                      {pinCnt > 0 ? `${pinCnt}p` : "SNAP"}
                    </span>
                  )}
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                      count > 0
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-white/5 text-slate-500"
                    }`}
                  >
                    {count}
                  </span>
                </div>
              </button>
            );
          })}
        </aside>

        <div
          className={`rounded-lg border border-white/10 bg-[#12161d] flex flex-col overflow-hidden ${
            pinToScreen ? "h-full min-h-0" : ""
          }`}
        >
          {/* Row 1: Objective Slots & Interactive Modes */}
          <div className="shrink-0 sticky top-0 z-10 border-b border-white/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-[#0f131a]">
            <div className="flex flex-wrap items-center gap-1">
              {POINT_SLOTS.map((slot) => {
                const isPinned = pins.some((p) => p.label.toLowerCase() === slot.label.toLowerCase());
                const isShapeUsed = shapes.some((s) => s.label === slot.label);
                const hasAnchor = (guideCloud?.anchors ?? []).some(
                  (a) => a.label.toLowerCase() === slot.label.toLowerCase(),
                );
                const active = activeSlot.id === slot.id;
                return (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() => {
                      setActiveSlot(slot);
                      if (tool === "edit" || tool === "align_bin") setTool("pin_align");
                    }}
                    title={hasAnchor ? `${slot.label} has .bin anchor` : slot.label}
                    className={`px-2 py-1 rounded text-[11px] font-semibold border flex items-center gap-1 ${
                      active
                        ? "border-white/75 bg-white/15 text-white shadow-sm"
                        : isPinned
                          ? "border-teal-500/40 bg-teal-500/10 text-teal-200"
                          : "border-white/10 bg-[#0b0d11] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: slot.color }} />
                    {slot.label}
                    {hasAnchor && <Crosshair className="w-2.5 h-2.5 text-teal-400" />}
                    {(isPinned || isShapeUsed) && <Check className="w-2.5 h-2.5 text-emerald-400" />}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ["pin_align", "Pin Align", MapPin],
                  ["polygon", "Polygon", Hexagon],
                  ["circle", "Circle", Circle],
                  ["rect", "Rect", Square],
                  ["edit", "Edit Vertices", MousePointer2],
                  ["align_bin", "Drag .bin", Move],
                ] as const
              ).map(([tId, lbl, Icon]) => (
                <button
                  key={tId}
                  type="button"
                  onClick={() => {
                    setTool(tId);
                    if (tId !== "polygon") setDraftPixelPoly([]);
                  }}
                  title={lbl}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] ${
                    tool === tId
                      ? tId === "pin_align"
                        ? "border-amber-400/80 bg-amber-500/20 text-amber-200 font-semibold"
                        : tId === "align_bin"
                          ? "border-rose-500/70 bg-rose-500/20 text-rose-200 font-medium"
                          : "border-teal-500/70 bg-teal-500/20 text-teal-200 font-medium"
                      : "border-white/10 bg-[#0b0d11] text-slate-300 hover:text-white"
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  {lbl}
                </button>
              ))}

              {tool === "polygon" && draftPixelPoly.length >= 3 && (
                <button
                  type="button"
                  onClick={finishPolygonDraft}
                  className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold"
                >
                  Close Shape ({draftPixelPoly.length})
                </button>
              )}

              <button
                type="button"
                onClick={handleUndo}
                disabled={tool === "pin_align" ? pinUndoStack.length === 0 : undoStack.length === 0}
                title="Undo"
                className="p-1.5 rounded border border-white/10 bg-[#0b0d11] text-slate-300 disabled:opacity-35"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={redoStack.length === 0}
                title="Redo"
                className="p-1.5 rounded border border-white/10 bg-[#0b0d11] text-slate-300 disabled:opacity-35"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              {selectedShapeId && (
                <button
                  type="button"
                  onClick={() => {
                    commitShapes((prev) => prev.filter((s) => s.id !== selectedShapeId));
                    setSelectedShapeId(null);
                  }}
                  title="Delete Selected Shape"
                  className="p-1.5 rounded border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Row 2: Full Dual Alignment Bar */}
          <div className="shrink-0 border-b border-white/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] bg-[#12161d] text-slate-300">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded border border-white/10 bg-[#0b0d11] p-0.5">
                <button
                  type="button"
                  onClick={() => setBgStyle("tactical")}
                  className={`px-2 py-0.5 rounded ${
                    bgStyle === "tactical"
                      ? "bg-teal-500/20 text-teal-300 font-medium"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Gamecoach
                </button>
                <button
                  type="button"
                  onClick={() => setBgStyle("v1")}
                  className={`px-2 py-0.5 rounded ${
                    bgStyle === "v1"
                      ? "bg-teal-500/20 text-teal-300 font-medium"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Clean 1:1 (v1)
                </button>
              </div>

              <div className="flex items-center gap-1 border-l border-white/10 pl-2">
                <span className="text-slate-500">Map:</span>
                <button
                  type="button"
                  onClick={() => setViewRotateSteps((r) => (r + 1) % 4)}
                  className="px-1.5 py-0.5 rounded border border-white/10 bg-[#0b0d11] hover:border-white/25"
                  title="Rotate view 90°"
                >
                  90° ({viewRotateSteps * 90}°)
                </button>
                <button
                  type="button"
                  onClick={() => setMapMirrorX((m) => !m)}
                  title="Mirror map image horizontally"
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border ${
                    mapMirrorX ? "border-teal-500/60 bg-teal-500/15 text-teal-300" : "border-white/10 bg-[#0b0d11]"
                  }`}
                >
                  <FlipHorizontal2 className="w-3 h-3" />
                  H
                </button>
                <button
                  type="button"
                  onClick={() => setMapMirrorY((m) => !m)}
                  title="Flip map image vertically"
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border ${
                    mapMirrorY ? "border-teal-500/60 bg-teal-500/15 text-teal-300" : "border-white/10 bg-[#0b0d11]"
                  }`}
                >
                  <FlipVertical2 className="w-3 h-3" />
                  V
                </button>
              </div>

              <div className="flex items-center gap-1 border-l border-white/10 pl-2">
                <span className="text-rose-300/90 font-medium">.bin:</span>
                <button
                  type="button"
                  onClick={() => nudgeBinOverlay({ rotationDeg: -1 })}
                  title="Rotate .bin overlay -1°"
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-white/10 bg-[#0b0d11] hover:border-white/25"
                >
                  <RotateCcw className="w-3 h-3" />
                  1°
                </button>
                <button
                  type="button"
                  onClick={() => nudgeBinOverlay({ rotationDeg: 1 })}
                  title="Rotate .bin overlay +1°"
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-white/10 bg-[#0b0d11] hover:border-white/25"
                >
                  <RotateCw className="w-3 h-3" />
                  1°
                </button>
                <button
                  type="button"
                  onClick={() => nudgeBinOverlay({ rotationDeg: 90 })}
                  title="Rotate .bin overlay 90°"
                  className="px-1.5 py-0.5 rounded border border-white/10 bg-[#0b0d11] hover:border-white/25"
                >
                  90°
                </button>
                <button
                  type="button"
                  onClick={() => setBinMirrorX((m) => !m)}
                  title="Mirror .bin overlay horizontally"
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border ${
                    binMirrorX ? "border-rose-500/60 bg-rose-500/15 text-rose-300" : "border-white/10 bg-[#0b0d11]"
                  }`}
                >
                  <FlipHorizontal2 className="w-3 h-3" />
                  H
                </button>
                <button
                  type="button"
                  onClick={() => setBinMirrorY((m) => !m)}
                  title="Flip .bin overlay vertically"
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border ${
                    binMirrorY ? "border-rose-500/60 bg-rose-500/15 text-rose-300" : "border-white/10 bg-[#0b0d11]"
                  }`}
                >
                  <FlipVertical2 className="w-3 h-3" />
                  V
                </button>
                <button
                  type="button"
                  onClick={() => nudgeBinOverlay({ scaleMul: 0.96 })}
                  aria-label="Shrink .bin overlay"
                  title="Shrink .bin overlay"
                  className="px-1.5 py-0.5 rounded border border-white/10 bg-[#0b0d11] font-mono"
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={() => nudgeBinOverlay({ scaleMul: 1.04 })}
                  aria-label="Enlarge .bin overlay"
                  title="Enlarge .bin overlay"
                  className="px-1.5 py-0.5 rounded border border-white/10 bg-[#0b0d11] font-mono"
                >
                  +
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoAdvancePins}
                  onChange={(e) => setAutoAdvancePins(e.target.checked)}
                  className="accent-amber-400"
                />
                <span>Auto-Next Pin</span>
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showBinGuide}
                  onChange={(e) => setShowBinGuide(e.target.checked)}
                  className="accent-teal-400"
                />
                <span>.bin Guide</span>
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer" title="Overlay green=hit, red=miss solo stepping samples and amber X empty-hill violations">
                <input
                  type="checkbox"
                  checked={showSteppingDots}
                  onChange={(e) => setShowSteppingDots(e.target.checked)}
                  data-testid="studio-stepping-dots-toggle"
                  className="accent-emerald-400"
                />
                <span>Stepping Dots</span>
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer" title="Auto-fit 6-DOF affine + warp whenever polygons or pins change">
                <input
                  type="checkbox"
                  checked={autoFitUnified}
                  onChange={(e) => setAutoFitUnified(e.target.checked)}
                  className="accent-amber-400"
                />
                <span>Auto-Fit</span>
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useLocalWarp}
                  onChange={(e) => {
                    setUseLocalWarp(e.target.checked);
                  }}
                  className="accent-amber-400"
                />
                <span>Local Warp</span>
              </label>
              <label className="inline-flex items-center gap-1 text-slate-400">
                <span>Op</span>
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.05}
                  value={mapOpacity}
                  onChange={(e) => setMapOpacity(Number(e.target.value))}
                  className="w-12 accent-teal-400"
                />
              </label>
              <label className="inline-flex items-center gap-1 text-slate-400">
                <span>Ctr</span>
                <input
                  type="range"
                  min={0.6}
                  max={1.8}
                  step={0.05}
                  value={mapContrast}
                  onChange={(e) => setMapContrast(Number(e.target.value))}
                  className="w-12 accent-teal-400"
                />
              </label>
            </div>
          </div>

          {/* Live Dynamic Prompt Bar */}
          <div className="shrink-0 border-b border-white/10 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] bg-[#0e1218] font-mono">
            <span className={tool === "pin_align" ? "text-amber-300 font-semibold" : "text-slate-300"}>
              {pinPromptText}
            </span>
            <span className="text-slate-400">
              {fitSummary
                ? fitSummary
                : cursorWorldPreview
                  ? `px (${cursorPx?.x.toFixed(0)}, ${cursorPx?.y.toFixed(0)}) · world (${cursorWorldPreview.x.toFixed(1)}m, ${cursorWorldPreview.z.toFixed(1)}m)`
                  : ""}
            </span>
          </div>

          <div
            ref={wrapRef}
            className={`relative w-full bg-[#0b0d11] select-none overflow-hidden overscroll-none touch-none ${
              pinToScreen ? "flex-1 min-h-[360px]" : "h-[680px]"
            }`}
          >
            <canvas
              ref={canvasRef}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={(e) => {
                if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                  e.currentTarget.releasePointerCapture?.(e.pointerId);
                }
                dragRef.current = { kind: "none" };
              }}
              onDoubleClick={() => {
                if (tool === "polygon" && draftPixelPoly.length >= 3) finishPolygonDraft();
              }}
              className={`w-full h-full block ${
                tool === "align_bin"
                  ? "cursor-move"
                  : tool === "edit"
                    ? "cursor-grab"
                    : "cursor-crosshair"
              }`}
            />

            <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded border border-white/10 bg-[#12161d]/90 px-2 py-1 text-[11px] font-mono text-slate-300 backdrop-blur-md">
              <button
                type="button"
                aria-label="Zoom out canvas"
                onClick={() => setCamera((c) => ({ ...c, zoom: Math.max(0.5, round2(c.zoom * 0.85)) }))}
                className="p-0.5 hover:text-white"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <span className="w-11 text-center">{camera.zoom.toFixed(1)}x</span>
              <button
                type="button"
                aria-label="Zoom in canvas"
                onClick={() => setCamera((c) => ({ ...c, zoom: Math.min(8, round2(c.zoom * 1.18)) }))}
                className="p-0.5 hover:text-white"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setCamera({ zoom: 1, panX: 0, panY: 0 })}
                title="Reset View Zoom & Pan"
                className="p-0.5 ml-1 border-l border-white/10 pl-1.5 hover:text-white"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          {/* Compact Docked Proof Strip */}
          <div
            data-testid="studio-proof-strip"
            className="shrink-0 border-t border-white/10 bg-[#0e1218] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-1.5 py-0.5 rounded font-semibold uppercase text-[10px] ${
                  proofReport.overallStatus === "good"
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : proofReport.overallStatus === "warn"
                      ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                      : proofReport.overallStatus === "bad"
                        ? "bg-rose-500/20 text-rose-300 border border-rose-500/40"
                        : "bg-white/5 text-slate-400 border border-white/10"
                }`}
              >
                {proofReport.overallStatus === "good"
                  ? "ALIGNED"
                  : proofReport.overallStatus === "warn"
                    ? "CHECK"
                    : proofReport.overallStatus === "bad"
                      ? "DRIFT"
                      : "NO PROOF"}
              </span>
              {proofReport.floorCoveragePct !== null && (
                <span className="text-slate-300">
                  Floor <strong className="text-teal-300">{proofReport.floorCoveragePct.toFixed(1)}%</strong>
                </span>
              )}
              {proofReport.meanAffineErrPx !== null && (
                <span className="text-slate-400">
                  Err <span className="text-slate-200">{proofReport.meanAffineErrPx.toFixed(1)}px</span>
                  {useLocalWarp && proofReport.meanWarpErrPx !== null && (
                    <>
                      {" "}→ <span className="text-emerald-300">{proofReport.meanWarpErrPx.toFixed(1)}px</span>
                    </>
                  )}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {proofReport.hills.map((h) => {
                const res = proofReport.landmarks.find(
                  (l) => l.label.toLowerCase() === h.label.toLowerCase(),
                );
                const good = (h.inPct ?? 0) >= 82 && (h.outPct ?? 100) >= 85;
                const warn = !good && (h.inPct ?? 0) >= 65;
                return (
                  <button
                    key={h.label}
                    type="button"
                    onClick={() => {
                      const slot = SLOT_BY_LABEL.get(h.label.toLowerCase());
                      if (slot) setActiveSlot(slot);
                    }}
                    title={`Click to select ${h.label} · soloIn ${h.inHit}/${h.inTotal}, emptyOut ${h.outGood}/${h.outTotal}`}
                    className={`px-2 py-0.5 rounded border text-[10px] transition-colors ${
                      good
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                        : warn
                          ? "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                          : "border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20"
                    }`}
                  >
                    <strong>{h.label}</strong>{" "}
                    {h.inPct !== null ? `${h.inPct.toFixed(0)}% in` : "–"}
                    {h.outPct !== null ? ` / ${h.outPct.toFixed(0)}% out` : ""}
                    {res ? ` · ${(useLocalWarp ? res.warpErrPx : res.affineErrPx).toFixed(1)}px` : ""}
                  </button>
                );
              })}
              {proofReport.hills.length === 0 && (
                <span className="text-slate-500">
                  Draw P1–P4 polygons or click Rebuild .bin Data for live stepping proof
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
