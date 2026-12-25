import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  applyAffine,
  computeAffineFromTwoPoints,
  fitBoundsTransform,
  type AffineMatrix,
  type PixelPoint2D,
  type WorldPoint2D,
} from "@codm/analytics";
import { resolveTacticalMapForReplay } from "@codm/maps";
import type { MatchReplayV1 } from "@codm/replay-parser";
import { Check, Download, RotateCcw, Upload, X } from "lucide-react";
import {
  saveMapCalibration,
  uploadMapImage,
  type MapCalibrationRecord,
} from "../lib/api";
import { adjustAffineMatrix } from "../lib/telemetry";
import { PrismSelect } from "./PrismSelect";

export interface MapCalibratorProps {
  mapId: number | string;
  replay?: MatchReplayV1 | null;
  initialCalibration?: MapCalibrationRecord | null;
  initialImageUrl?: string | null;
  onSaved: (calibration: MapCalibrationRecord, imageUrl: string | null) => void;
  onClose?: () => void;
}

interface LandmarkOption {
  id: string;
  label: string;
  point: WorldPoint2D;
}

export const MapCalibrator: React.FC<MapCalibratorProps> = ({
  mapId,
  replay = null,
  initialCalibration = null,
  initialImageUrl = null,
  onSaved,
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const tacticalMap = useMemo(
    () => (replay ? resolveTacticalMapForReplay(replay) : null),
    [replay],
  );

  const landmarks = useMemo<LandmarkOption[]>(() => {
    const items: LandmarkOption[] = [];
    if (replay?.hills) {
      for (const h of replay.hills) {
        items.push({
          id: `hill-${h.index}`,
          label: `Hill ${h.label} (${h.x.toFixed(1)}, ${h.z.toFixed(1)})`,
          point: { x: h.x, z: h.z },
        });
      }
    }
    if (tacticalMap) {
      for (const obj of tacticalMap.objectives) {
        items.push({
          id: `obj-${obj.id}`,
          label: `${obj.kind}: ${obj.label} (${obj.x.toFixed(1)}, ${obj.z.toFixed(1)})`,
          point: { x: obj.x, z: obj.z },
        });
      }
      for (const c of tacticalMap.callouts) {
        items.push({
          id: `call-${c.id}`,
          label: `Callout: ${c.label} (${c.x.toFixed(1)}, ${c.z.toFixed(1)})`,
          point: { x: c.x, z: c.z },
        });
      }
    }
    const bounds = replay?.meta.bounds ?? tacticalMap?.bounds;
    if (bounds) {
      items.push(
        {
          id: "bounds-nw",
          label: `Bounds NW (${bounds.minX.toFixed(1)}, ${bounds.maxZ.toFixed(1)})`,
          point: { x: bounds.minX, z: bounds.maxZ },
        },
        {
          id: "bounds-se",
          label: `Bounds SE (${bounds.maxX.toFixed(1)}, ${bounds.minZ.toFixed(1)})`,
          point: { x: bounds.maxX, z: bounds.minZ },
        },
      );
    }
    return items;
  }, [replay, tacticalMap]);

  const defaultW1: WorldPoint2D = initialCalibration?.w1 ?? landmarks[0]?.point ?? { x: -30, z: 30 };
  const defaultW2: WorldPoint2D =
    initialCalibration?.w2 ?? landmarks[1]?.point ?? { x: 30, z: -30 };

  const [imageUrl, setImageUrl] = useState<string | null>(initialImageUrl);
  const [imageFilename, setImageFilename] = useState<string | null>(
    initialCalibration?.imageFilename ?? null,
  );
  const [imgDims, setImgDims] = useState<{ w: number; h: number }>({ w: 1000, h: 1000 });
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);

  const [activePick, setActivePick] = useState<"p1" | "p2">("p1");
  const [p1, setP1] = useState<PixelPoint2D>(initialCalibration?.p1 ?? { x: 200, y: 200 });
  const [p2, setP2] = useState<PixelPoint2D>(initialCalibration?.p2 ?? { x: 800, y: 800 });
  const [w1, setW1] = useState<WorldPoint2D>(defaultW1);
  const [w2, setW2] = useState<WorldPoint2D>(defaultW2);
  const [reflectZ, setReflectZ] = useState<boolean>(initialCalibration?.reflectZ ?? true);

  // Fine-tune adjustments
  const [rotationDeg, setRotationDeg] = useState(0);
  const [scalePct, setScalePct] = useState(100);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);

  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!imageUrl) {
      setLoadedImg(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setLoadedImg(img);
      setImgDims({
        w: img.naturalWidth || 1000,
        h: img.naturalHeight || 1000,
      });
    };
    img.onerror = () => {
      if (!cancelled) setLoadedImg(null);
    };
    img.src = imageUrl;
    return () => {
      cancelled = true;
    };
  }, [imageUrl]);

  const computedMatrixResult = useMemo<{
    matrix: AffineMatrix | null;
    error: string | null;
  }>(() => {
    try {
      const base = computeAffineFromTwoPoints(w1, w2, p1, p2, { reflectZ });
      const adjusted = adjustAffineMatrix(base, {
        rotationDeg,
        scaleMul: scalePct / 100,
        offsetX,
        offsetY,
        pivotPx: imgDims.w / 2,
        pivotPy: imgDims.h / 2,
      });
      return { matrix: adjusted, error: null };
    } catch (err) {
      return {
        matrix: null,
        error: err instanceof Error ? err.message : "Invalid calibration points",
      };
    }
  }, [w1, w2, p1, p2, reflectZ, rotationDeg, scalePct, offsetX, offsetY, imgDims]);

  // Draw preview canvas (image + player trails + p1/p2 crosshairs)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cw = canvas.width || 640;
    const ch = canvas.height || 480;
    const scale = Math.min(cw / imgDims.w, ch / imgDims.h);
    const ox = (cw - imgDims.w * scale) / 2;
    const oy = (ch - imgDims.h * scale) / 2;

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#0b0f14";
    ctx.fillRect(0, 0, cw, ch);

    if (loadedImg && loadedImg.complete && loadedImg.naturalWidth > 0) {
      ctx.drawImage(loadedImg, ox, oy, imgDims.w * scale, imgDims.h * scale);
    } else {
      ctx.strokeStyle = "#1f2937";
      ctx.lineWidth = 1;
      for (let gx = 0; gx <= cw; gx += 40) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, ch);
        ctx.stroke();
      }
      for (let gy = 0; gy <= ch; gy += 40) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(cw, gy);
        ctx.stroke();
      }
    }

    // Overlay replay player trails using computed matrix
    const mat = computedMatrixResult.matrix;
    if (mat && replay && replay.ticks.length > 0) {
      const teamByPlayer = new Map(replay.players.map((p) => [p.id, p.team]));
      const step = Math.max(1, Math.floor(replay.ticks.length / 220));
      const ptsByPlayer = new Map<string, Array<{ cx: number; cy: number }>>();

      for (let i = 0; i < replay.ticks.length; i += step) {
        for (const ent of replay.ticks[i].entities) {
          if (!ent.alive) continue;
          const p = applyAffine(mat, ent.x, ent.z);
          const cx = p.x * scale + ox;
          const cy = p.y * scale + oy;
          let list = ptsByPlayer.get(ent.playerId);
          if (!list) {
            list = [];
            ptsByPlayer.set(ent.playerId, list);
          }
          list.push({ cx, cy });
        }
      }

      for (const [pid, pts] of ptsByPlayer) {
        if (pts.length < 2) continue;
        const team = teamByPlayer.get(pid);
        ctx.strokeStyle = team === 1 ? "rgba(245, 158, 11, 0.55)" : "rgba(34, 211, 238, 0.55)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        pts.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.cx, pt.cy);
          else ctx.lineTo(pt.cx, pt.cy);
        });
        ctx.stroke();
      }
    }

    // Draw P1 and P2 markers
    const drawPin = (pt: PixelPoint2D, label: string, color: string) => {
      const cx = pt.x * scale + ox;
      const cy = pt.y * scale + oy;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.moveTo(cx - 12, cy);
      ctx.lineTo(cx + 12, cy);
      ctx.moveTo(cx, cy - 12);
      ctx.lineTo(cx, cy + 12);
      ctx.stroke();

      ctx.fillStyle = "#0b0f14";
      ctx.fillRect(cx + 10, cy - 14, 24, 15);
      ctx.fillStyle = color;
      ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(label, cx + 14, cy - 3);
    };

    drawPin(p1, "P1", "#22d3ee");
    drawPin(p2, "P2", "#f59e0b");
  }, [loadedImg, imgDims, computedMatrixResult.matrix, replay, p1, p2]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cw = canvas.width || 640;
    const ch = canvas.height || 480;
    const scaleX = rect.width > 0 ? cw / rect.width : 1;
    const scaleY = rect.height > 0 ? ch / rect.height : 1;
    const cx = (e.clientX - rect.left) * scaleX;
    const cy = (e.clientY - rect.top) * scaleY;

    const fitScale = Math.min(cw / imgDims.w, ch / imgDims.h);
    const ox = (cw - imgDims.w * fitScale) / 2;
    const oy = (ch - imgDims.h * fitScale) / 2;
    const imgPt: PixelPoint2D = {
      x: Math.round(((cx - ox) / fitScale) * 100) / 100,
      y: Math.round(((cy - oy) / fitScale) * 100) / 100,
    };

    if (activePick === "p1") {
      setP1(imgPt);
      setActivePick("p2");
    } else {
      setP2(imgPt);
      setActivePick("p1");
    }
  };

  const handleImageUpload = async (file: File) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setUploading(true);
    try {
      const res = await uploadMapImage(mapId, file);
      setImageFilename(res.imageFilename);
      setImageUrl(`${res.imageUrl}?v=${Date.now()}`);
      setStatusMsg(`Uploaded local map image (${res.imageFilename})`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to upload map image");
    } finally {
      setUploading(false);
    }
  };

  const handleAutoFitFromBounds = () => {
    const bounds = replay?.meta.bounds ?? tacticalMap?.bounds;
    if (!bounds) return;
    const fitted = fitBoundsTransform(bounds, imgDims.w, imgDims.h, Math.round(imgDims.w * 0.06));
    const nw = { x: bounds.minX, z: bounds.maxZ };
    const se = { x: bounds.maxX, z: bounds.minZ };
    const pNw = applyAffine(fitted, nw.x, nw.z);
    const pSe = applyAffine(fitted, se.x, se.z);
    setW1(nw);
    setW2(se);
    setP1({ x: Math.round(pNw.x), y: Math.round(pNw.y) });
    setP2({ x: Math.round(pSe.x), y: Math.round(pSe.y) });
    setReflectZ(true);
    setRotationDeg(0);
    setScalePct(100);
    setOffsetX(0);
    setOffsetY(0);
    setStatusMsg("Auto-fitted P1/P2 from replay world bounds");
  };

  const handleSave = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!computedMatrixResult.matrix) {
      setErrorMsg(computedMatrixResult.error ?? "Cannot compute affine matrix");
      return;
    }
    setSaving(true);
    try {
      const hasAdjustment =
        rotationDeg !== 0 || scalePct !== 100 || offsetX !== 0 || offsetY !== 0;

      const res = await saveMapCalibration(mapId, {
        mode: imageUrl ? "local_image" : "svg",
        ...(hasAdjustment ? { worldToPixel: computedMatrixResult.matrix } : {}),
        reflectZ,
        p1,
        p2,
        w1,
        w2,
        imageFilename,
      });
      setStatusMsg("Calibration saved");
      onSaved(res.calibration, imageUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save calibration");
    } finally {
      setSaving(false);
    }
  };

  const handleExportProfile = () => {
    const payload = {
      mapId: String(mapId),
      reflectZ,
      p1,
      p2,
      w1,
      w2,
      worldToPixel: computedMatrixResult.matrix,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `map-${mapId}-calibration.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportProfile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as Partial<MapCalibrationRecord>;
      if (parsed.p1) setP1(parsed.p1);
      if (parsed.p2) setP2(parsed.p2);
      if (parsed.w1) setW1(parsed.w1);
      if (parsed.w2) setW2(parsed.w2);
      if (typeof parsed.reflectZ === "boolean") setReflectZ(parsed.reflectZ);
      setRotationDeg(0);
      setScalePct(100);
      setOffsetX(0);
      setOffsetY(0);
      setStatusMsg("Imported calibration profile");
    } catch {
      setErrorMsg("Invalid calibration JSON profile");
    }
  };

  return (
    <div className="rounded-lg border border-[#24303f] bg-[#11161d] p-4 space-y-4">
      <div className="flex items-center justify-between border-b border-[#24303f] pb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            2-Point Affine Map Calibrator (Map #{mapId})
          </h3>
          <p className="text-xs text-slate-400">
            Local-only PNG/JPEG/WEBP image alignment using North-up world-to-pixel similarity affine.
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calibrator"
            className="p-1.5 rounded border border-[#24303f] bg-[#171e27] text-slate-300 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Interactive calibration canvas */}
        <div className="lg:col-span-7 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#24303f] bg-[#171e27] text-slate-200 hover:border-cyan-500/60 cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-cyan-400" />
                {uploading ? "Uploading..." : "Upload Local Image"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleImageUpload(f);
                  }}
                />
              </label>
              <button
                type="button"
                onClick={handleAutoFitFromBounds}
                className="px-2.5 py-1.5 rounded border border-[#24303f] bg-[#171e27] text-slate-200 hover:border-cyan-500/60"
              >
                Auto-Fit Bounds
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActivePick("p1")}
                className={`px-2 py-1 rounded border font-mono ${
                  activePick === "p1"
                    ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                    : "bg-[#171e27] border-[#24303f] text-slate-400"
                }`}
              >
                Pick P1
              </button>
              <button
                type="button"
                onClick={() => setActivePick("p2")}
                className={`px-2 py-1 rounded border font-mono ${
                  activePick === "p2"
                    ? "bg-amber-500/20 border-amber-400 text-amber-200"
                    : "bg-[#171e27] border-[#24303f] text-slate-400"
                }`}
              >
                Pick P2
              </button>
            </div>
          </div>

          <div className="rounded border border-[#24303f] bg-[#0b0f14] overflow-hidden">
            <canvas
              ref={canvasRef}
              width={640}
              height={460}
              onClick={handleCanvasClick}
              data-testid="calibrator-canvas"
              className="w-full h-auto block cursor-crosshair"
            />
          </div>
          <p className="text-[11px] text-slate-400">
            Click on the canvas to place <span className="text-cyan-400 font-mono">P1</span> or{" "}
            <span className="text-amber-400 font-mono">P2</span>. Replay player trails preview live alignment.
          </p>
        </div>

        {/* Right: Point pairs, reflectZ, fine-tune, save */}
        <div className="lg:col-span-5 space-y-3 text-xs">
          {/* P1 / W1 */}
          <div className="rounded border border-[#24303f] bg-[#171e27] p-3 space-y-2">
            <div className="font-semibold text-cyan-300 font-mono">Anchor 1 (P1 ↔ W1)</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-slate-400">P1 X (px)</span>
                <input
                  type="number"
                  value={p1.x}
                  onChange={(e) => setP1({ ...p1, x: Number(e.target.value) })}
                  className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">P1 Y (px)</span>
                <input
                  type="number"
                  value={p1.y}
                  onChange={(e) => setP1({ ...p1, y: Number(e.target.value) })}
                  className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 font-mono tabular-nums"
                />
              </label>
            </div>
            {landmarks.length > 0 && (
              <PrismSelect
                aria-label="Select landmark for W1"
                value=""
                onChange={(e) => {
                  const found = landmarks.find((l) => l.id === e.target.value);
                  if (found) setW1(found.point);
                }}
                className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 text-slate-200"
              >
                <option value="">Choose world landmark for W1...</option>
                {landmarks.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </PrismSelect>
            )}
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-slate-400">W1 X (m)</span>
                <input
                  type="number"
                  step="0.1"
                  value={w1.x}
                  onChange={(e) => setW1({ ...w1, x: Number(e.target.value) })}
                  className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">W1 Z (m)</span>
                <input
                  type="number"
                  step="0.1"
                  value={w1.z}
                  onChange={(e) => setW1({ ...w1, z: Number(e.target.value) })}
                  className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 font-mono tabular-nums"
                />
              </label>
            </div>
          </div>

          {/* P2 / W2 */}
          <div className="rounded border border-[#24303f] bg-[#171e27] p-3 space-y-2">
            <div className="font-semibold text-amber-300 font-mono">Anchor 2 (P2 ↔ W2)</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-slate-400">P2 X (px)</span>
                <input
                  type="number"
                  value={p2.x}
                  onChange={(e) => setP2({ ...p2, x: Number(e.target.value) })}
                  className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">P2 Y (px)</span>
                <input
                  type="number"
                  value={p2.y}
                  onChange={(e) => setP2({ ...p2, y: Number(e.target.value) })}
                  className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 font-mono tabular-nums"
                />
              </label>
            </div>
            {landmarks.length > 0 && (
              <PrismSelect
                aria-label="Select landmark for W2"
                value=""
                onChange={(e) => {
                  const found = landmarks.find((l) => l.id === e.target.value);
                  if (found) setW2(found.point);
                }}
                className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 text-slate-200"
              >
                <option value="">Choose world landmark for W2...</option>
                {landmarks.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </PrismSelect>
            )}
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-slate-400">W2 X (m)</span>
                <input
                  type="number"
                  step="0.1"
                  value={w2.x}
                  onChange={(e) => setW2({ ...w2, x: Number(e.target.value) })}
                  className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">W2 Z (m)</span>
                <input
                  type="number"
                  step="0.1"
                  value={w2.z}
                  onChange={(e) => setW2({ ...w2, z: Number(e.target.value) })}
                  className="w-full rounded border border-[#24303f] bg-[#0b0f14] px-2 py-1 font-mono tabular-nums"
                />
              </label>
            </div>
          </div>

          {/* reflectZ + Fine-tune */}
          <div className="rounded border border-[#24303f] bg-[#171e27] p-3 space-y-2.5">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="font-medium text-slate-200">
                Reflect Z (North-up +Z → Top)
              </span>
              <input
                type="checkbox"
                checked={reflectZ}
                onChange={(e) => setReflectZ(e.target.checked)}
              />
            </label>

            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#24303f]">
              <label className="space-y-1">
                <span className="text-slate-400 font-mono">Rot: {rotationDeg}°</span>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={0.5}
                  value={rotationDeg}
                  onChange={(e) => setRotationDeg(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400 font-mono">Scale: {scalePct}%</span>
                <input
                  type="range"
                  min={80}
                  max={120}
                  step={0.5}
                  value={scalePct}
                  onChange={(e) => setScalePct(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400 font-mono">Offset X: {offsetX}px</span>
                <input
                  type="range"
                  min={-60}
                  max={60}
                  step={1}
                  value={offsetX}
                  onChange={(e) => setOffsetX(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400 font-mono">Offset Y: {offsetY}px</span>
                <input
                  type="range"
                  min={-60}
                  max={60}
                  step={1}
                  value={offsetY}
                  onChange={(e) => setOffsetY(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </label>
            </div>
          </div>

          {computedMatrixResult.matrix && (
            <div
              data-testid="calibrator-matrix"
              className="rounded border border-[#24303f] bg-[#0b0f14] px-2.5 py-2 font-mono text-[10px] text-slate-400 tabular-nums"
            >
              M = [{computedMatrixResult.matrix.map((v) => v.toFixed(4)).join(", ")}]
            </div>
          )}

          {(errorMsg || computedMatrixResult.error) && (
            <div className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-rose-300">
              {errorMsg ?? computedMatrixResult.error}
            </div>
          )}
          {statusMsg && (
            <div className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-emerald-300">
              {statusMsg}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleExportProfile}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded border border-[#24303f] bg-[#171e27] text-slate-300 hover:text-white"
              >
                <Download className="w-3.5 h-3.5" />
                Export
              </button>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded border border-[#24303f] bg-[#171e27] text-slate-300 hover:text-white"
              >
                <Upload className="w-3.5 h-3.5" />
                Import
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleImportProfile(f);
                }}
              />
              <button
                type="button"
                onClick={() => {
                  setRotationDeg(0);
                  setScalePct(100);
                  setOffsetX(0);
                  setOffsetY(0);
                }}
                title="Reset fine-tune offsets"
                className="p-1.5 rounded border border-[#24303f] bg-[#171e27] text-slate-300 hover:text-white"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              disabled={saving || !computedMatrixResult.matrix}
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-cyan-500 text-slate-950 font-semibold hover:bg-cyan-400 disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              {saving ? "Saving..." : "Save Calibration"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
