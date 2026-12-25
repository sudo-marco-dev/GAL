import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyAffine, inverseAffine, type AffineMatrix } from "@codm/analytics";
import { listTacticalMaps } from "@codm/maps";
import {
  BookmarkPlus,
  Eraser,
  Map as MapIcon,
  MapPin,
  Minus,
  MoveUpRight,
  Pencil,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  InlineErrorBanner,
  isAbortError,
  SkeletonBlock,
  UpdatingBadge,
  useGlobalLoadingIndicator,
} from "../components/LoadingUI";
import {
  createCallout,
  deleteCallout,
  deleteStrat,
  fetchCallouts,
  fetchMaps,
  fetchStrats,
  saveStrat,
  updateCallout,
  updateStrat,
  type AnnotationGeometry,
  type CalloutRecord,
  type CatalogMapEntry,
  type StratRecord,
} from "../lib/api";
import { loadMapImageWithFallback } from "../lib/mapAssets";
import { isCoarsePointer } from "../lib/pwa";
import { PrismSelect } from "../components/PrismSelect";
import { usePrismDialog } from "../components/PrismDialog";

const COLORS = ["#d4ff3b", "#ef4444", "#eab308", "#38bdf8"] as const;

export const PlaybookPage: React.FC = () => {
  const { confirm } = usePrismDialog();
  const staticMaps = useMemo(() => listTacticalMaps(), []);
  const [maps, setMaps] = useState<CatalogMapEntry[]>([]);
  const [selectedMapId, setSelectedMapId] = useState<string>(
    String(staticMaps[0]?.mapId ?? "268500997"),
  );
  const [modeFilter, setModeFilter] = useState<"hardpoint" | "snd" | "control" | "general">("snd");

  const [strats, setStrats] = useState<StratRecord[]>([]);
  const [callouts, setCallouts] = useState<CalloutRecord[]>([]);
  const [activeStratId, setActiveStratId] = useState<string | undefined>(undefined);

  const [title, setTitle] = useState("New Tactical Play");
  const [side, setSide] = useState("ATK");
  const [tagsText, setTagsText] = useState("default, execute");
  const [notes, setNotes] = useState("");
  const [strokes, setStrokes] = useState<AnnotationGeometry[]>([]);
  const [undoStack, setUndoStack] = useState<AnnotationGeometry[][]>([]);
  const [redoStack, setRedoStack] = useState<AnnotationGeometry[][]>([]);

  const [tool, setTool] = useState<"arrow" | "stroke" | "eraser" | "callout">("arrow");
  const [drawColor, setDrawColor] = useState<string>(COLORS[0]);
  const [calloutInput, setCalloutInput] = useState("");
  const [banner, setBanner] = useState<string | null>(null);
  const [loadingMaps, setLoadingMaps] = useState(true);
  const [loadingMapData, setLoadingMapData] = useState(true);
  const [hasLoadedMapData, setHasLoadedMapData] = useState(false);
  const [savingStrat, setSavingStrat] = useState(false);
  const [editingStrat, setEditingStrat] = useState<StratRecord | null>(null);
  const [stratEditDraft, setStratEditDraft] = useState({
    title: "",
    mode: "snd" as "hardpoint" | "snd" | "control" | "general",
    side: "",
    notes: "",
  });
  const [editingCallout, setEditingCallout] = useState<CalloutRecord | null>(null);
  const [calloutEditDraft, setCalloutEditDraft] = useState({ name: "", color: "#d4ff3b" });
  const [savingEdit, setSavingEdit] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const mapDataAbortRef = useRef<AbortController | null>(null);

  useGlobalLoadingIndicator("playbook-fetch", loadingMaps || loadingMapData);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [bgImg, setBgImg] = useState<HTMLImageElement | null>(null);
  const [bgDims, setBgDims] = useState<{ w: number; h: number }>({ w: 2000, h: 2000 });
  const [camera, setCamera] = useState<{ zoom: number; panX: number; panY: number }>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const [draftPts, setDraftPts] = useState<Array<{ x: number; y: number }>>([]);
  const drawingRef = useRef<"none" | "draw" | "erase" | "pan">("none");
  const panStartRef = useRef<{ x: number; y: number; basePanX: number; basePanY: number }>({
    x: 0,
    y: 0,
    basePanX: 0,
    basePanY: 0,
  });
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    baseZoom: number;
    basePanX: number;
    basePanY: number;
    baseDist: number;
    baseMidX: number;
    baseMidY: number;
  } | null>(null);
  const coarsePointer = isCoarsePointer();

  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;

  const commitStrokes = useCallback((updater: (prev: AnnotationGeometry[]) => AnnotationGeometry[]) => {
    const prev = strokesRef.current;
    const next = updater(prev);
    setUndoStack((u) => [...u.slice(-39), prev]);
    setRedoStack([]);
    setStrokes(next);
  }, []);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    const curr = strokesRef.current;
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, curr]);
    setStrokes(previous);
  }, [undoStack]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    const curr = strokesRef.current;
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, curr]);
    setStrokes(next);
  }, [redoStack]);

  const loadMapsAndPlaybook = useCallback(async (signal?: AbortSignal) => {
    setLoadingMaps(true);
    try {
      const mRes = await fetchMaps({ signal }).catch((err) => {
        if (isAbortError(err)) throw err;
        return {
          maps: staticMaps.map((m) => ({
            ...m,
            svgUrl: `/api/maps/${m.mapId}/svg`,
            userImageUrl: null,
            calibration: null,
          })),
          calibrations: [],
        };
      });
      if (!signal?.aborted) setMaps(mRes.maps);
    } catch (err) {
      if (isAbortError(err)) return;
    } finally {
      if (!signal?.aborted) setLoadingMaps(false);
    }
  }, [staticMaps]);

  useEffect(() => {
    const controller = new AbortController();
    loadMapsAndPlaybook(controller.signal);
    return () => controller.abort();
  }, [loadMapsAndPlaybook]);

  const loadMapData = useCallback(async () => {
    mapDataAbortRef.current?.abort();
    const controller = new AbortController();
    mapDataAbortRef.current = controller;

    setLoadingMapData(true);
    setLoadError(null);
    try {
      const [sRes, cRes] = await Promise.all([
        fetchStrats({ mapId: selectedMapId, signal: controller.signal }),
        fetchCallouts(selectedMapId, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      setStrats(sRes.strats);
      setCallouts(cRes.callouts);
      setHasLoadedMapData(true);
    } catch (err) {
      if (isAbortError(err)) return;
      setLoadError(err instanceof Error ? err.message : "Failed to load strats & callouts");
      setHasLoadedMapData(true);
    } finally {
      if (mapDataAbortRef.current === controller) {
        setLoadingMapData(false);
      }
    }
  }, [selectedMapId]);

  useEffect(() => {
    loadMapData();
    return () => mapDataAbortRef.current?.abort();
  }, [loadMapData]);

  const activeMap = useMemo(() => {
    const idNum = Number(selectedMapId);
    return maps.find((m) => m.mapId === idNum) ?? staticMaps.find((m) => m.mapId === idNum);
  }, [maps, staticMaps, selectedMapId]);

  useEffect(() => {
    let cancelled = false;
    let blobUrl: string | null = null;
    const cat = activeMap as CatalogMapEntry | undefined;

    if (cat?.calibration?.mode === "local_image" && cat.userImageUrl) {
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        setBgImg(img);
        setBgDims({ w: img.naturalWidth || 2000, h: img.naturalHeight || 2000 });
      };
      img.onerror = () => !cancelled && setBgImg(null);
      img.src = cat.userImageUrl;
      return () => {
        cancelled = true;
      };
    }

    const preferredPngUrl = activeMap?.tacticalMapUrl ?? activeMap?.ingameMapUrl ?? activeMap?.blueprintUrl;
    if (preferredPngUrl) {
      loadMapImageWithFallback(preferredPngUrl, {
        isCancelled: () => cancelled,
        onLoad: (img) => {
          setBgImg(img);
          setBgDims({ w: img.naturalWidth || 2000, h: img.naturalHeight || 2000 });
        },
        onError: () => {
          setBgImg(null);
          setBgDims({ w: 2000, h: 2000 });
        },
      });
      return () => {
        cancelled = true;
      };
    }

    const svg = activeMap?.svg;
    if (!svg || typeof URL.createObjectURL !== "function") {
      setBgImg(null);
      return;
    }
    const blob = new Blob([svg], { type: "image/svg+xml" });
    blobUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setBgImg(img);
      setBgDims({ w: activeMap?.width || img.naturalWidth || 1000, h: activeMap?.height || img.naturalHeight || 1000 });
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
    img.onerror = () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      if (!cancelled) setBgImg(null);
    };
    img.src = blobUrl;
    return () => {
      cancelled = true;
    };
  }, [activeMap, selectedMapId]);

  const matrix = useMemo<AffineMatrix>(() => {
    const cat = activeMap as CatalogMapEntry | undefined;
    if (cat?.calibration?.mode === "local_image") return cat.calibration.worldToPixel;
    if (
      cat?.calibration &&
      (cat.calibration.mode === "blueprint" ||
        cat.calibration.mode === "tactical" ||
        cat.calibration.mode === "ingame")
    ) {
      return cat.calibration.worldToPixel;
    }
    if (activeMap?.tacticalMapUrl && activeMap.tacticalMapMatrix) {
      return activeMap.tacticalMapMatrix;
    }
    if (activeMap?.blueprintUrl || activeMap?.ingameMapUrl) {
      const m = activeMap.blueprintMatrix ?? activeMap.worldToSvgMatrix;
      return activeMap.blueprintMatrix
        ? m
        : [m[0] * 2, m[1] * 2, m[2] * 2, m[3] * 2, m[4] * 2, m[5] * 2];
    }
    return activeMap?.worldToSvgMatrix ?? [5, 0, 500, 0, -5, 500];
  }, [activeMap]);

  const getTransform = useCallback(
    (cw: number, ch: number) => {
      const baseScale = Math.min(cw / Math.max(1, bgDims.w), ch / Math.max(1, bgDims.h));
      const scale = baseScale * camera.zoom;
      return {
        scale,
        ox: (cw - bgDims.w * baseScale) / 2 + camera.panX,
        oy: (ch - bgDims.h * baseScale) / 2 + camera.panY,
      };
    },
    [bgDims, camera],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const cw = canvas.width;
    const ch = canvas.height;
    const { scale, ox, oy } = getTransform(cw, ch);

    const toCanvas = (wx: number, wz: number) => {
      const p = applyAffine(matrix, wx, wz);
      return { cx: p.x * scale + ox, cy: p.y * scale + oy };
    };

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#08090a";
    ctx.fillRect(0, 0, cw, ch);

    if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
      ctx.save();
      ctx.globalAlpha = 0.92;
      ctx.drawImage(bgImg, ox, oy, bgDims.w * scale, bgDims.h * scale);
      ctx.restore();
    }

    // Callout pins (user custom + built-in static callouts)
    for (const co of activeMap?.callouts ?? []) {
      const p = toCanvas(co.x, co.z);
      ctx.fillStyle = "rgba(11, 13, 17, 0.82)";
      ctx.font = "600 10px ui-sans-serif, system-ui, sans-serif";
      const tw = ctx.measureText(co.label).width + 8;
      ctx.fillRect(p.cx - tw / 2, p.cy - 8, tw, 14);
      ctx.fillStyle = "#94a3b8";
      ctx.textAlign = "center";
      ctx.fillText(co.label, p.cx, p.cy + 2);
    }

    for (const co of callouts) {
      const p = toCanvas(co.x, co.z);
      ctx.fillStyle = co.color ?? "#d4ff3b";
      ctx.beginPath();
      ctx.arc(p.cx, p.cy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = "700 11px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "#08090a";
      const w = ctx.measureText(co.name).width + 10;
      ctx.fillRect(p.cx - w / 2, p.cy - 22, w, 15);
      ctx.fillStyle = co.color ?? "#d4ff3b";
      ctx.fillText(co.name, p.cx, p.cy - 11);
    }

    // Saved/Active strokes
    for (const g of strokes) {
      ctx.strokeStyle = ("color" in g && g.color ? g.color : null) ?? "#d4ff3b";
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      if ((g.type === "arrow" || g.type === "line") && g.from && g.to) {
        const f = toCanvas(g.from.x, g.from.z);
        const t = toCanvas(g.to.x, g.to.z);
        ctx.beginPath();
        ctx.moveTo(f.cx, f.cy);
        ctx.lineTo(t.cx, t.cy);
        ctx.stroke();
        const ang = Math.atan2(t.cy - f.cy, t.cx - f.cx);
        ctx.beginPath();
        ctx.moveTo(t.cx, t.cy);
        ctx.lineTo(t.cx - 10 * Math.cos(ang - Math.PI / 6), t.cy - 10 * Math.sin(ang - Math.PI / 6));
        ctx.moveTo(t.cx, t.cy);
        ctx.lineTo(t.cx - 10 * Math.cos(ang + Math.PI / 6), t.cy - 10 * Math.sin(ang + Math.PI / 6));
        ctx.stroke();
      } else if ((g.type === "stroke" || g.type === "polyline") && g.points && g.points.length > 0) {
        ctx.beginPath();
        g.points.forEach((pt, idx) => {
          const c = toCanvas(pt.x, pt.z);
          if (idx === 0) ctx.moveTo(c.cx, c.cy);
          else ctx.lineTo(c.cx, c.cy);
        });
        ctx.stroke();
      }
    }

    if (draftPts.length > 0) {
      ctx.strokeStyle = drawColor;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      if (tool === "arrow" && draftPts.length >= 2) {
        ctx.moveTo(draftPts[0].x, draftPts[0].y);
        ctx.lineTo(draftPts[draftPts.length - 1].x, draftPts[draftPts.length - 1].y);
      } else {
        draftPts.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
      }
      ctx.stroke();
    }
  }, [bgImg, bgDims, matrix, activeMap, callouts, strokes, draftPts, drawColor, tool, getTransform]);

  const canvasToWorld = (cx: number, cy: number) => {
    const canvas = canvasRef.current!;
    const { scale, ox, oy } = getTransform(canvas.width || 720, canvas.height || 560);
    return inverseAffine(matrix, (cx - ox) / scale, (cy - oy) / scale);
  };

  const getPt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * c.width) / (r.width || 1),
      y: ((e.clientY - r.top) * c.height) / (r.height || 1),
    };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = ((e.clientX - rect.left) * canvas.width) / (rect.width || 1);
      const py = ((e.clientY - rect.top) * canvas.height) / (rect.height || 1);
      const factor = e.deltaY < 0 ? 1.14 : 0.88;
      setCamera((prev) => {
        const nextZoom = Math.max(1, Math.min(5, prev.zoom * factor));
        if (Math.abs(nextZoom - prev.zoom) < 0.001) return prev;
        const baseScale = Math.min(canvas.width / Math.max(1, bgDims.w), canvas.height / Math.max(1, bgDims.h));
        const baseOx = (canvas.width - bgDims.w * baseScale) / 2;
        const baseOy = (canvas.height - bgDims.h * baseScale) / 2;
        const mapX = (px - (baseOx + prev.panX)) / (baseScale * prev.zoom);
        const mapY = (py - (baseOy + prev.panY)) / (baseScale * prev.zoom);
        return {
          zoom: nextZoom,
          panX: nextZoom === 1 ? 0 : px - baseOx - mapX * baseScale * nextZoom,
          panY: nextZoom === 1 ? 0 : py - baseOy - mapY * baseScale * nextZoom,
        };
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [bgDims]);

  const eraseStrokeNear = useCallback(
    (cx: number, cy: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { scale, ox, oy } = getTransform(canvas.width || 720, canvas.height || 560);
      const toC = (wx: number, wz: number) => {
        const p = applyAffine(matrix, wx, wz);
        return { x: p.x * scale + ox, y: p.y * scale + oy };
      };
      const thresholdSq = 18 * 18;
      commitStrokes((prev) =>
        prev.filter((g) => {
          const pts: Array<{ x: number; y: number }> = [];
          if ((g.type === "arrow" || g.type === "line") && g.from && g.to) {
            const f = toC(g.from.x, g.from.z);
            const t = toC(g.to.x, g.to.z);
            pts.push(f, t, { x: (f.x + t.x) / 2, y: (f.y + t.y) / 2 });
          } else if ((g.type === "stroke" || g.type === "polyline" || g.type === "polygon") && g.points) {
            for (const pt of g.points) pts.push(toC(pt.x, pt.z));
          }
          return !pts.some((p) => (p.x - cx) ** 2 + (p.y - cy) ** 2 <= thresholdSq);
        }),
      );
    },
    [commitStrokes, getTransform, matrix],
  );

  const handlePointerDown = async (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointersRef.current.size === 2) {
      const pts = [...activePointersRef.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchRef.current = {
        baseZoom: camera.zoom,
        basePanX: camera.panX,
        basePanY: camera.panY,
        baseDist: Math.max(12, dist),
        baseMidX: (pts[0].x + pts[1].x) / 2,
        baseMidY: (pts[0].y + pts[1].y) / 2,
      };
      drawingRef.current = "pan";
      setDraftPts([]);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      return;
    }
    const pt = getPt(e);
    if (e.button === 1 || e.button === 2 || e.shiftKey) {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      drawingRef.current = "pan";
      panStartRef.current = { x: e.clientX, y: e.clientY, basePanX: camera.panX, basePanY: camera.panY };
      return;
    }
    if (tool === "callout") {
      const name = calloutInput.trim();
      if (!name) {
        setBanner("Enter a callout name first before tapping the map.");
        return;
      }
      try {
        const w = canvasToWorld(pt.x, pt.y);
        await createCallout({ mapId: selectedMapId, name, x: w.x, z: w.z, color: drawColor });
        setCalloutInput("");
        setBanner(`Pinned callout "${name}".`);
        await loadMapData();
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "Failed to save callout");
      }
      return;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (tool === "eraser") {
      drawingRef.current = "erase";
      eraseStrokeNear(pt.x, pt.y);
      return;
    }
    drawingRef.current = "draw";
    setDraftPts([pt]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinchRef.current && activePointersRef.current.size >= 2) {
      const pts = [...activePointersRef.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const p = pinchRef.current;
      const nextZoom = Math.min(5, Math.max(1, +(p.baseZoom * (dist / p.baseDist)).toFixed(2)));
      setCamera({
        zoom: nextZoom,
        panX: nextZoom <= 1 ? 0 : p.basePanX + (midX - p.baseMidX),
        panY: nextZoom <= 1 ? 0 : p.basePanY + (midY - p.baseMidY),
      });
      return;
    }
    if (drawingRef.current === "none") return;
    if (drawingRef.current === "pan") {
      const dx = e.clientX - panStartRef.current.x;
      const dy = e.clientY - panStartRef.current.y;
      setCamera((prev) => ({
        ...prev,
        panX: panStartRef.current.basePanX + dx,
        panY: panStartRef.current.basePanY + dy,
      }));
      return;
    }
    const pt = getPt(e);
    if (drawingRef.current === "erase") {
      eraseStrokeNear(pt.x, pt.y);
      return;
    }
    setDraftPts((prev) => (tool === "arrow" ? [prev[0], pt] : [...prev, pt]));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
    if (pinchRef.current && activePointersRef.current.size < 2) {
      pinchRef.current = null;
      drawingRef.current = "none";
      setDraftPts([]);
      return;
    }
    if (drawingRef.current !== "draw") {
      drawingRef.current = "none";
      return;
    }
    drawingRef.current = "none";
    if (draftPts.length >= 2) {
      if (tool === "arrow") {
        const from = canvasToWorld(draftPts[0].x, draftPts[0].y);
        const to = canvasToWorld(draftPts[draftPts.length - 1].x, draftPts[draftPts.length - 1].y);
        commitStrokes((prev) => [...prev, { type: "arrow", from, to, color: drawColor }]);
      } else {
        commitStrokes((prev) => [
          ...prev,
          { type: "stroke", points: draftPts.map((p) => canvasToWorld(p.x, p.y)), color: drawColor },
        ]);
      }
    }
    setDraftPts([]);
  };

  const handleSaveStrat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSavingStrat(true);
    try {
      const tags = tagsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await saveStrat({
        id: activeStratId,
        mapId: selectedMapId,
        mode: modeFilter,
        title: title.trim(),
        side: side.trim() || null,
        tags,
        strokes,
        notes: notes.trim() || null,
      });
      setActiveStratId(res.strat.id);
      setBanner(`Saved strat "${res.strat.title}".`);
      await loadMapData();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to save playbook strat");
    } finally {
      setSavingStrat(false);
    }
  };

  const loadStrat = (s: StratRecord) => {
    setActiveStratId(s.id);
    setTitle(s.title);
    setModeFilter((s.mode as typeof modeFilter) || "snd");
    setSide(s.side ?? "");
    setTagsText(s.tags.join(", "));
    setNotes(s.notes ?? "");
    setStrokes(s.strokes);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#101214] px-4 py-3">
        <div>
          <h1 className="text-base font-semibold text-slate-100 flex items-center gap-2">
            <MapIcon className="w-4 h-4 text-prism" />
            Playbook &amp; Callouts
          </h1>
          <p className="text-xs text-slate-400">
            Draw team setups, default breaks, and custom map callouts over crisp architectural blueprints.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {loadingMapData && hasLoadedMapData && <UpdatingBadge label="Loading map data..." />}
          <PrismSelect
            aria-label="Playbook map"
            value={selectedMapId}
            onChange={(e) => {
              setSelectedMapId(e.target.value);
              setCamera({ zoom: 1, panX: 0, panY: 0 });
            }}
            className="rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
          >
            {staticMaps.map((m) => (
              <option key={m.mapId} value={String(m.mapId)}>
                {m.displayName}
              </option>
            ))}
          </PrismSelect>

          <button
            type="button"
            onClick={() => {
              setActiveStratId(undefined);
              setTitle("New Tactical Play");
              setUndoStack([]);
              setRedoStack([]);
              setStrokes([]);
              setNotes("");
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-white/[0.08] bg-[#171a1f] text-slate-200 hover:border-prism/60"
          >
            <Plus className="w-3.5 h-3.5 text-prism" />
            New Strat
          </button>
        </div>
      </div>

      {banner && (
        <div className="rounded border border-prism/40 bg-prism/10 px-3 py-2 text-xs text-prism-hi flex justify-between">
          <span>{banner}</span>
          <button type="button" onClick={() => setBanner(null)} className="text-slate-400 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-8 rounded-lg border border-white/[0.08] bg-[#101214] overflow-hidden relative">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#171a1f] px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTool("arrow")}
                className={`inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1 rounded border ${
                  tool === "arrow" ? "bg-prism/20 border-prism/60 text-prism-soft" : "bg-[#101214] border-white/[0.08] text-slate-300"
                }`}
              >
                <MoveUpRight className="w-3.5 h-3.5" />
                Arrow
              </button>
              <button
                type="button"
                onClick={() => setTool("stroke")}
                className={`inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1 rounded border ${
                  tool === "stroke" ? "bg-prism/20 border-prism/60 text-prism-soft" : "bg-[#101214] border-white/[0.08] text-slate-300"
                }`}
              >
                <Pencil className="w-3.5 h-3.5" />
                Freehand
              </button>
              <button
                type="button"
                aria-label="Eraser tool"
                onClick={() => setTool("eraser")}
                className={`inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1 rounded border ${
                  tool === "eraser" ? "bg-rose-500/20 border-rose-500/60 text-rose-300" : "bg-[#101214] border-white/[0.08] text-slate-300"
                }`}
              >
                <Eraser className="w-3.5 h-3.5" />
                Erase
              </button>
              <button
                type="button"
                onClick={() => setTool("callout")}
                className={`inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1 rounded border ${
                  tool === "callout" ? "bg-amber-500/20 border-amber-500/60 text-amber-200" : "bg-[#101214] border-white/[0.08] text-slate-300"
                }`}
              >
                <MapPin className="w-3.5 h-3.5" />
                Add Callout
              </button>
              {tool === "callout" && (
                <input
                  type="text"
                  placeholder="Callout name (e.g. Tin, P2 Anchor)"
                  value={calloutInput}
                  onChange={(e) => setCalloutInput(e.target.value)}
                  className="rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200 w-full sm:w-44"
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Color ${c}`}
                  onClick={() => setDrawColor(c)}
                  className={`w-7 h-7 md:w-5 md:h-5 rounded-full border-2 ${drawColor === c ? "border-white scale-110" : "border-transparent opacity-75"}`}
                  style={{ backgroundColor: c }}
                />
              ))}
              <button
                type="button"
                aria-label="Undo stroke"
                disabled={undoStack.length === 0}
                onClick={handleUndo}
                className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1 rounded border border-white/[0.08] bg-[#101214] text-slate-300 hover:text-white disabled:opacity-40"
              >
                <Undo2 className="w-3.5 h-3.5" />
                Undo
              </button>
              <button
                type="button"
                aria-label="Redo stroke"
                disabled={redoStack.length === 0}
                onClick={handleRedo}
                className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] px-2 py-1 rounded border border-white/[0.08] bg-[#101214] text-slate-300 hover:text-white disabled:opacity-40"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (strokes.length > 0) commitStrokes(() => []);
                }}
                className="min-h-[36px] px-2.5 py-1 rounded border border-white/[0.08] bg-[#101214] text-slate-300 hover:text-rose-300"
              >
                Clear Canvas
              </button>
            </div>
          </div>

          <canvas
            ref={canvasRef}
            width={760}
            height={580}
            data-testid="playbook-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={(e) => {
              activePointersRef.current.delete(e.pointerId);
              pinchRef.current = null;
              if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                e.currentTarget.releasePointerCapture?.(e.pointerId);
              }
              drawingRef.current = "none";
              setDraftPts([]);
            }}
            onPointerLeave={(e) => {
              activePointersRef.current.delete(e.pointerId);
              if (drawingRef.current === "pan" || drawingRef.current === "erase") {
                drawingRef.current = "none";
              }
            }}
            className="w-full h-auto block cursor-crosshair touch-none overscroll-none select-none"
          />

          <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-white/[0.08] bg-[#08090a] text-[11px] text-slate-400">
            <span className="truncate">
              {coarsePointer
                ? "Pinch to zoom · Two-finger drag to pan"
                : "Wheel to zoom · Shift+Drag to pan"}
            </span>
            <div className="flex items-center gap-1 font-mono tabular-nums shrink-0">
              <button
                type="button"
                aria-label="Zoom out playbook"
                onClick={() => setCamera((c) => ({ ...c, zoom: Math.max(1, +(c.zoom - 0.35).toFixed(2)), panX: c.zoom - 0.35 <= 1 ? 0 : c.panX, panY: c.zoom - 0.35 <= 1 ? 0 : c.panY }))}
                className="min-w-[32px] min-h-[32px] inline-flex items-center justify-center rounded hover:bg-white/[0.06] text-slate-300"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <span className="px-1.5 text-slate-300">{camera.zoom.toFixed(1)}×</span>
              <button
                type="button"
                aria-label="Zoom in playbook"
                onClick={() => setCamera((c) => ({ ...c, zoom: Math.min(5, +(c.zoom + 0.35).toFixed(2)) }))}
                className="min-w-[32px] min-h-[32px] inline-flex items-center justify-center rounded hover:bg-white/[0.06] text-slate-300"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              {camera.zoom > 1 && (
                <button
                  type="button"
                  onClick={() => setCamera({ zoom: 1, panX: 0, panY: 0 })}
                  className="inline-flex items-center gap-1 min-h-[32px] px-2 rounded border border-white/[0.08] text-slate-300 hover:text-white"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="lg:col-span-4 space-y-4">
          <form onSubmit={handleSaveStrat} className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 text-xs">
            <div className="font-semibold text-slate-100 flex items-center gap-1.5">
              <BookmarkPlus className="w-4 h-4 text-prism" />
              Save Strat Play
            </div>
            <input
              type="text"
              placeholder="Strat title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
            />
            <div className="grid grid-cols-2 gap-2">
              <PrismSelect
                value={modeFilter}
                onChange={(e) => setModeFilter(e.target.value as typeof modeFilter)}
                className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
              >
                <option value="snd">S&amp;D</option>
                <option value="hardpoint">Hardpoint</option>
                <option value="control">Control</option>
                <option value="general">General</option>
              </PrismSelect>
              <input
                type="text"
                placeholder="Side / Phase (ATK, P2)"
                value={side}
                onChange={(e) => setSide(e.target.value)}
                className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
              />
            </div>
            <input
              type="text"
              placeholder="Tags (comma-separated)"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
            />
            <textarea
              rows={3}
              placeholder="Execution steps, smokes, trophy timing..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] p-2 text-slate-200"
            />
            <button
              type="submit"
              disabled={savingStrat || !title.trim()}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded bg-prism text-slate-950 font-semibold hover:bg-prism disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {savingStrat ? "Saving Strat..." : `Save Strat (${strokes.length} strokes)`}
            </button>
          </form>

          {loadError && (
            <InlineErrorBanner
              message={loadError}
              onRetry={loadMapData}
              onDismiss={() => setLoadError(null)}
            />
          )}

          <div className={`rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2 text-xs transition-opacity ${hasLoadedMapData && loadingMapData ? "opacity-60" : ""}`}>
            <div className="font-semibold text-slate-200">Saved Strats ({strats.length})</div>
            {!hasLoadedMapData && loadingMapData ? (
              <div className="space-y-2">
                <SkeletonBlock className="h-10 w-full" />
                <SkeletonBlock className="h-10 w-full" />
              </div>
            ) : strats.length === 0 ? (
              <div className="text-slate-500">No saved strats for this map yet.</div>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {strats.map((s) => (
                  <div
                    key={s.id}
                    className={`flex items-center justify-between rounded border px-2.5 py-1.5 ${
                      activeStratId === s.id
                        ? "border-prism/60 bg-prism/10"
                        : "border-white/[0.08] bg-[#171a1f]"
                    }`}
                  >
                    <button type="button" onClick={() => loadStrat(s)} className="text-left min-w-0 flex-1">
                      <div className="font-medium text-slate-100 truncate">{s.title}</div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-400">
                        {(s.mode ?? "general").toUpperCase()} {s.side ? `· ${s.side}` : ""} ·{" "}
                        {(s.strokes ?? []).length} strokes
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 ml-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingStrat(s);
                          setStratEditDraft({
                            title: s.title,
                            mode: (s.mode ?? "general") as "hardpoint" | "snd" | "control" | "general",
                            side: s.side ?? "",
                            notes: s.notes ?? "",
                          });
                        }}
                        aria-label={`Edit strat ${s.title}`}
                        title="Edit strat details"
                        className="text-slate-500 hover:text-prism-soft"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await confirm({
                            title: "Delete strat",
                            message: `Delete strat "${s.title}"?`,
                            confirmLabel: "Delete",
                            tone: "danger",
                          });
                          if (!ok) return;
                          await deleteStrat(s.id);
                          if (activeStratId === s.id) setActiveStratId(undefined);
                          await loadMapData();
                        }}
                        aria-label={`Delete strat ${s.title}`}
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={`rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2 text-xs transition-opacity ${hasLoadedMapData && loadingMapData ? "opacity-60" : ""}`}>
            <div className="font-semibold text-slate-200">Custom Callouts ({callouts.length})</div>
            {!hasLoadedMapData && loadingMapData ? (
              <div className="flex gap-2">
                <SkeletonBlock className="h-7 w-20" />
                <SkeletonBlock className="h-7 w-24" />
              </div>
            ) : callouts.length === 0 ? (
              <div className="text-slate-500">Select Add Callout above and click the map to pin one.</div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {callouts.map((c) => (
                  <span
                    key={c.id}
                    className="inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-[#171a1f] px-2 py-1 text-slate-200"
                  >
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: c.color ?? "#d4ff3b" }} />
                    {c.name}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCallout(c);
                        setCalloutEditDraft({ name: c.name, color: c.color ?? "#d4ff3b" });
                      }}
                      aria-label={`Edit callout ${c.name}`}
                      title="Edit callout"
                      className="text-slate-500 hover:text-prism-soft"
                    >
                      <Pencil className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await confirm({
                          title: "Delete callout",
                          message: `Delete callout "${c.name}"?`,
                          confirmLabel: "Delete",
                          tone: "danger",
                        });
                        if (!ok) return;
                        await deleteCallout(c.id);
                        await loadMapData();
                      }}
                      aria-label={`Delete callout ${c.name}`}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {editingStrat && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingEdit) setEditingStrat(null);
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!stratEditDraft.title.trim()) return;
              setSavingEdit(true);
              try {
                await updateStrat(editingStrat.id, {
                  title: stratEditDraft.title.trim(),
                  mode: stratEditDraft.mode,
                  side: stratEditDraft.side.trim() || null,
                  notes: stratEditDraft.notes.trim() || null,
                });
                if (activeStratId === editingStrat.id) {
                  setTitle(stratEditDraft.title.trim());
                  setSide(stratEditDraft.side.trim());
                  setNotes(stratEditDraft.notes.trim());
                }
                setEditingStrat(null);
                await loadMapData();
              } catch (err) {
                setLoadError(err instanceof Error ? err.message : "Failed to update strat");
              } finally {
                setSavingEdit(false);
              }
            }}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[14px] md:rounded-xl border-t border-x md:border border-white/10 bg-[#101214] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:pb-5 space-y-4 shadow-2xl text-xs"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#f4f5f7]">Edit playbook strat</h2>
              <button type="button" onClick={() => setEditingStrat(null)} className="text-[#6c7382] hover:text-[#f4f5f7]">
                ×
              </button>
            </div>
            <div className="space-y-2.5">
              <label className="block space-y-1">
                <span className="text-[#a0a6b2]">Title</span>
                <input
                  type="text"
                  required
                  value={stratEditDraft.title}
                  onChange={(e) => setStratEditDraft((d) => ({ ...d, title: e.target.value }))}
                  className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                />
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-[#a0a6b2]">Mode</span>
                  <PrismSelect
                    value={stratEditDraft.mode}
                    onChange={(e) =>
                      setStratEditDraft((d) => ({
                        ...d,
                        mode: e.target.value as "hardpoint" | "snd" | "control" | "general",
                      }))
                    }
                    className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                  >
                    <option value="snd">S&amp;D</option>
                    <option value="hardpoint">Hardpoint</option>
                    <option value="control">Control</option>
                    <option value="general">General</option>
                  </PrismSelect>
                </label>
                <label className="block space-y-1">
                  <span className="text-[#a0a6b2]">Side</span>
                  <input
                    type="text"
                    value={stratEditDraft.side}
                    onChange={(e) => setStratEditDraft((d) => ({ ...d, side: e.target.value }))}
                    placeholder="ATK / DEF"
                    className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[#a0a6b2]">Notes</span>
                <textarea
                  rows={3}
                  value={stratEditDraft.notes}
                  onChange={(e) => setStratEditDraft((d) => ({ ...d, notes: e.target.value }))}
                  className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingStrat(null)}
                className="px-3 py-1.5 rounded border border-white/10 text-[#a0a6b2]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit || !stratEditDraft.title.trim()}
                className="px-3.5 py-1.5 rounded bg-[#f4f5f7] text-[#08090a] font-semibold disabled:opacity-50"
              >
                {savingEdit ? "Saving..." : "Save changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {editingCallout && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingEdit) setEditingCallout(null);
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!calloutEditDraft.name.trim()) return;
              setSavingEdit(true);
              try {
                await updateCallout(editingCallout.id, {
                  name: calloutEditDraft.name.trim(),
                  color: calloutEditDraft.color,
                });
                setEditingCallout(null);
                await loadMapData();
              } catch (err) {
                setLoadError(err instanceof Error ? err.message : "Failed to update callout");
              } finally {
                setSavingEdit(false);
              }
            }}
            className="w-full max-w-sm rounded-xl border border-white/10 bg-[#101214] p-5 space-y-4 shadow-2xl text-xs"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#f4f5f7]">Edit callout</h2>
              <button type="button" onClick={() => setEditingCallout(null)} className="text-[#6c7382] hover:text-[#f4f5f7]">
                ×
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-[#a0a6b2]">Label</span>
              <input
                type="text"
                required
                value={calloutEditDraft.name}
                onChange={(e) => setCalloutEditDraft((d) => ({ ...d, name: e.target.value }))}
                className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
              />
            </label>
            <div className="space-y-1">
              <span className="text-[#a0a6b2]">Color</span>
              <div className="flex gap-2">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCalloutEditDraft((d) => ({ ...d, color: c }))}
                    className={`w-6 h-6 rounded-full border-2 ${
                      calloutEditDraft.color === c ? "border-[#f4f5f7]" : "border-transparent"
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={`Set color ${c}`}
                  />
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingCallout(null)}
                className="px-3 py-1.5 rounded border border-white/10 text-[#a0a6b2]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit || !calloutEditDraft.name.trim()}
                className="px-3.5 py-1.5 rounded bg-[#f4f5f7] text-[#08090a] font-semibold disabled:opacity-50"
              >
                {savingEdit ? "Saving..." : "Save"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
