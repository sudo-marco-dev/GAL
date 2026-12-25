import React, { useRef } from "react";
import type { TacticalMapMeta } from "@codm/maps";
import { Check, FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, Upload, X } from "lucide-react";
import { PrismSelect } from "./PrismSelect";

export interface MapAlignOverlayProps {
  open: boolean;
  maps: TacticalMapMeta[];
  activePresetSlug: string;
  imageStyle: "v1" | "v2" | "tactical" | "ingame" | "blueprint" | "custom";
  hasV1Map?: boolean;
  hasV2Map?: boolean;
  hasTacticalMap: boolean;
  hasIngameMap: boolean;
  opacity: number;
  contrast: number;
  mirrorX: boolean;
  mirrorY?: boolean;
  mirrorReplayX: boolean;
  flipReplayY?: boolean;
  editZonesMode: boolean;
  selectedZoneLabel: string | null;
  saving?: boolean;
  onSelectPreset: (slug: string) => void;
  onSelectStyle: (style: "v1" | "v2" | "tactical" | "ingame" | "blueprint") => void;
  onUploadFile: (file: File) => void;
  onRotate: (deg: number) => void;
  onScale: (mul: number) => void;
  onToggleMirror: () => void;
  onToggleMirrorY?: () => void;
  onToggleMirrorReplay: () => void;
  onToggleFlipReplayY?: () => void;
  onToggleEditZones: () => void;
  onResizeSelectedZone: (deltaM: number) => void;
  onOpacityChange: (v: number) => void;
  onContrastChange: (v: number) => void;
  onReset: () => void;
  onSave: () => void;
  onClose: () => void;
}

export const MapAlignOverlay: React.FC<MapAlignOverlayProps> = ({
  open,
  maps,
  activePresetSlug,
  imageStyle,
  hasV1Map = false,
  hasV2Map = false,
  hasTacticalMap,
  hasIngameMap,
  opacity,
  contrast,
  mirrorX,
  mirrorY = false,
  mirrorReplayX,
  flipReplayY = false,
  editZonesMode,
  selectedZoneLabel,
  saving = false,
  onSelectPreset,
  onSelectStyle,
  onUploadFile,
  onRotate,
  onScale,
  onToggleMirror,
  onToggleMirrorY,
  onToggleMirrorReplay,
  onToggleFlipReplayY,
  onToggleEditZones,
  onResizeSelectedZone,
  onOpacityChange,
  onContrastChange,
  onReset,
  onSave,
  onClose,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  if (!open) return null;

  return (
    <div
      data-testid="map-align-overlay"
      className="absolute bottom-14 left-1/2 -translate-x-1/2 z-30 w-[min(95%,690px)] rounded-lg border border-rose-500/40 bg-[#101214]/95 p-3 shadow-2xl backdrop-blur-md space-y-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-rose-300">Line up the image</span>
          <span className="text-slate-400 text-[11px]">
            {editZonesMode
              ? "Drag any P1–P4 hill box to nudge its world anchor"
              : "Drag map = move · Shift + wheel = scale"}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onRotate(-1)}
            title="Rotate -1°"
            className="inline-flex items-center gap-0.5 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-white/25"
          >
            <RotateCcw className="w-3 h-3" />
            1°
          </button>
          <button
            type="button"
            onClick={() => onRotate(1)}
            title="Rotate +1°"
            className="inline-flex items-center gap-0.5 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-white/25"
          >
            <RotateCw className="w-3 h-3" />
            1°
          </button>
          <button
            type="button"
            onClick={() => onRotate(90)}
            className="px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-white/25"
          >
            90°
          </button>
          <button
            type="button"
            onClick={onToggleMirror}
            title="Mirror the background map image horizontally"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
              mirrorX
                ? "border-prism/60 bg-prism/15 text-prism-soft"
                : "border-white/10 bg-[#08090a] text-slate-200"
            }`}
          >
            <FlipHorizontal2 className="w-3 h-3" />
            Mirror Map
          </button>
          {onToggleMirrorY && (
            <button
              type="button"
              onClick={onToggleMirrorY}
              title="Flip the background map image vertically"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
                mirrorY
                  ? "border-prism/60 bg-prism/15 text-prism-soft"
                  : "border-white/10 bg-[#08090a] text-slate-200"
              }`}
            >
              <FlipVertical2 className="w-3 h-3" />
              Flip Map
            </button>
          )}
          <button
            type="button"
            onClick={onToggleMirrorReplay}
            title="Mirror the replay overlay (players, zones, trails, kills) horizontally"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
              mirrorReplayX
                ? "border-prism/60 bg-prism/15 text-prism-soft"
                : "border-white/10 bg-[#08090a] text-slate-200"
            }`}
          >
            <FlipHorizontal2 className="w-3 h-3" />
            Mirror Replay
          </button>
          {onToggleFlipReplayY && (
            <button
              type="button"
              onClick={onToggleFlipReplayY}
              title="Flip the replay overlay vertically"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
                flipReplayY
                  ? "border-prism/60 bg-prism/15 text-prism-soft"
                  : "border-white/10 bg-[#08090a] text-slate-200"
              }`}
            >
              <FlipVertical2 className="w-3 h-3" />
              Flip Replay
            </button>
          )}
          <button
            type="button"
            onClick={() => onScale(0.96)}
            aria-label="Shrink alignment map"
            className="px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 font-mono"
          >
            −
          </button>
          <button
            type="button"
            onClick={() => onScale(1.04)}
            aria-label="Enlarge alignment map"
            className="px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 font-mono"
          >
            +
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <PrismSelect
            aria-label="Assign map blueprint preset"
            value={activePresetSlug}
            onChange={(e) => onSelectPreset(e.target.value)}
            className="rounded border border-white/10 bg-[#08090a] px-2 py-1 text-slate-200"
          >
            {maps.map((m) => (
              <option key={m.slug} value={m.slug}>
                {m.displayName}
              </option>
            ))}
          </PrismSelect>

          <div className="flex rounded border border-white/10 bg-[#08090a] p-0.5 text-[11px]">
            {hasV2Map && (
              <button
                type="button"
                onClick={() => onSelectStyle("v2")}
                className={`px-2 py-0.5 rounded ${
                  imageStyle === "v2"
                    ? "bg-prism/20 text-prism-soft font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                1:1 v2
              </button>
            )}
            {hasV1Map && (
              <button
                type="button"
                onClick={() => onSelectStyle("v1")}
                className={`px-2 py-0.5 rounded ${
                  imageStyle === "v1"
                    ? "bg-prism/20 text-prism-soft font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                1:1 v1
              </button>
            )}
            {hasTacticalMap && (
              <button
                type="button"
                onClick={() => onSelectStyle("tactical")}
                className={`px-2 py-0.5 rounded ${
                  imageStyle === "tactical"
                    ? "bg-prism/20 text-prism-soft font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Gamecoach
              </button>
            )}
            {hasIngameMap && (
              <button
                type="button"
                onClick={() => onSelectStyle("ingame")}
                className={`px-2 py-0.5 rounded ${
                  imageStyle === "ingame"
                    ? "bg-prism/20 text-prism-soft font-medium"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                In-Game
              </button>
            )}
            <button
              type="button"
              onClick={() => onSelectStyle("blueprint")}
              className={`px-2 py-0.5 rounded ${
                imageStyle === "blueprint"
                  ? "bg-prism/20 text-prism-soft font-medium"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Blueprint
            </button>
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onUploadFile(f);
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-prism/50"
          >
            <Upload className="w-3 h-3 text-prism" />
            Custom
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleEditZones}
            className={`px-2 py-1 rounded border font-medium ${
              editZonesMode
                ? "border-amber-400/70 bg-amber-400/15 text-amber-300"
                : "border-white/10 bg-[#08090a] text-slate-200 hover:border-white/25"
            }`}
          >
            Adjust P1–P4 Zones
          </button>
          {editZonesMode && selectedZoneLabel && (
            <div className="flex items-center gap-1 font-mono text-[11px] text-amber-300">
              <span>{selectedZoneLabel}</span>
              <button
                type="button"
                aria-label="Shrink selected zone"
                onClick={() => onResizeSelectedZone(-1)}
                className="px-1.5 py-0.5 rounded border border-white/10 bg-[#08090a] text-slate-200"
              >
                −
              </button>
              <button
                type="button"
                aria-label="Enlarge selected zone"
                onClick={() => onResizeSelectedZone(1)}
                className="px-1.5 py-0.5 rounded border border-white/10 bg-[#08090a] text-slate-200"
              >
                +
              </button>
            </div>
          )}
          <label className="flex items-center gap-1 text-slate-300">
            <span>Opacity</span>
            <input
              type="range"
              aria-label="Map image opacity"
              min={0.15}
              max={1}
              step={0.05}
              value={opacity}
              onChange={(e) => onOpacityChange(Number(e.target.value))}
              className="w-16 accent-rose-400"
            />
          </label>
          <label className="flex items-center gap-1 text-slate-300">
            <span>Contrast</span>
            <input
              type="range"
              aria-label="Map image contrast"
              min={0.6}
              max={1.8}
              step={0.05}
              value={contrast}
              onChange={(e) => onContrastChange(Number(e.target.value))}
              className="w-16 accent-prism"
            />
          </label>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-0.5">
        <button
          type="button"
          onClick={onReset}
          className="px-2.5 py-1 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
        >
          Reset
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={onSave}
          className="inline-flex items-center gap-1 px-3 py-1 rounded bg-rose-500 text-white font-medium hover:bg-rose-400 disabled:opacity-50"
        >
          <Check className="w-3.5 h-3.5" />
          {saving ? "Saving..." : "Save Alignment"}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:text-white"
        >
          <X className="w-3.5 h-3.5" />
          Done
        </button>
      </div>
    </div>
  );
};
