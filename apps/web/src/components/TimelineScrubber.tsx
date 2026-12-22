import React, { useEffect, useRef, useState } from "react";
import type { ReplayEvent, RoundSegment } from "@codm/replay-parser";
import {
  ChevronLeft,
  ChevronRight,
  Link2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { formatClockMs, formatSignedMatchClockMs } from "../lib/telemetry";

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8] as const;

export interface TimelineScrubberProps {
  durationMs: number;
  timeMs: number;
  liveStartMs?: number;
  showPreMatch?: boolean;
  onTogglePreMatch?: () => void;
  playing: boolean;
  speed: number;
  rounds: RoundSegment[];
  events: ReplayEvent[];
  onTimeChange: (nextMs: number) => void;
  onTogglePlay: () => void;
  onSpeedChange: (speed: number) => void;
  onJumpRoundDelta: (delta: number) => void;
  onJumpKillDelta: (delta: number) => void;
  onShareTimestamp: () => void;
  copiedLink?: boolean;
}

export const TimelineScrubber: React.FC<TimelineScrubberProps> = ({
  durationMs,
  timeMs,
  liveStartMs = 0,
  showPreMatch = false,
  onTogglePreMatch,
  playing,
  speed,
  rounds,
  events,
  onTimeChange,
  onTogglePlay,
  onSpeedChange,
  onJumpRoundDelta,
  onJumpKillDelta,
  onShareTimestamp,
  copiedLink = false,
}) => {
  const trackWrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLCanvasElement | null>(null);
  const bgCacheRef = useRef<ImageData | null>(null);
  const draggingRef = useRef(false);
  const [hoverTimeMs, setHoverTimeMs] = useState<number | null>(null);
  const [trackDims, setTrackDims] = useState<{ w: number; h: number }>({ w: 920, h: 40 });
  const hasPreMatch = liveStartMs > 3500;
  const windowStartMs = !showPreMatch && hasPreMatch ? Math.max(0, liveStartMs - 3000) : 0;

  // Match scrubber backing canvas to actual displayed width at HiDPI (prevents P1-P4 label horizontal stretch)
  useEffect(() => {
    const syncTrackSize = () => {
      const wrap = trackWrapRef.current;
      const w = wrap && wrap.clientWidth > 0 ? Math.floor(wrap.clientWidth) : 920;
      const h = 40;
      setTrackDims((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    syncTrackSize();
    const ro =
      typeof ResizeObserver !== "undefined" && trackWrapRef.current
        ? new ResizeObserver(() => syncTrackSize())
        : null;
    if (ro && trackWrapRef.current) ro.observe(trackWrapRef.current);
    if (typeof window === "undefined") {
      return () => ro?.disconnect();
    }
    window.addEventListener("resize", syncTrackSize);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", syncTrackSize);
    };
  }, []);

  // Effect 1: Render and cache static round blocks & kill density ticks (GSN V.tlImg pattern)
  useEffect(() => {
    const canvas = trackRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const w = trackDims.w;
    const h = trackDims.h;
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const dur = Math.max(1, durationMs - windowStartMs);
    const toX = (ms: number) => ((ms - windowStartMs) / dur) * w;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#08090a";
    ctx.fillRect(0, 0, w, h);

    // Track 1 (top 18px): Phase / Hill / Round blocks
    for (let i = 0; i < rounds.length; i++) {
      const r = rounds[i];
      if (r.endMs < windowStartMs) continue;
      const x0 = Math.max(0, toX(r.startMs));
      const x1 = toX(r.endMs);
      const rw = Math.max(2, x1 - x0);
      const isWinner0 = r.winnerTeam === 0;
      const isWinner1 = r.winnerTeam === 1;

      ctx.fillStyle = isWinner0
        ? "rgba(212, 255, 59, 0.20)"
        : isWinner1
          ? "rgba(239, 68, 68, 0.20)"
          : i % 2 === 0
            ? "#171a1f"
            : "#171a1f";
      ctx.fillRect(x0, 2, rw - 1, 16);

      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, 2, rw - 1, 16);

      if (rw >= 24) {
        ctx.fillStyle = "#cbd5e1";
        ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.fillText(r.label, x0 + rw / 2, 13);
      }
    }

    // Track 2 (y=21..38): Dual-team kill density ticks
    ctx.fillStyle = "#101214";
    ctx.fillRect(0, 21, w, 17);

    for (const ev of events) {
      if (ev.type !== "kill" || ev.tMs < windowStartMs) continue;
      const kx = Math.round(toX(ev.tMs));
      if (ev.team === 0) {
        ctx.fillStyle = "rgba(212, 255, 59, 0.78)";
        ctx.fillRect(kx, 22, 2, 7);
      } else if (ev.team === 1) {
        ctx.fillStyle = "rgba(239, 68, 68, 0.78)";
        ctx.fillRect(kx, 30, 2, 7);
      } else {
        ctx.fillStyle = "rgba(250, 204, 21, 0.7)";
        ctx.fillRect(kx, 26, 2, 6);
      }
    }

    ctx.restore();

    bgCacheRef.current =
      typeof ctx.getImageData === "function" ? ctx.getImageData(0, 0, canvas.width, canvas.height) : null;
  }, [durationMs, windowStartMs, rounds, events, trackDims]);

  // Effect 2: Fast playhead + hover overlay using cached background ImageData
  useEffect(() => {
    const canvas = trackRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const w = trackDims.w;
    const h = trackDims.h;
    const dur = Math.max(1, durationMs - windowStartMs);
    const toX = (ms: number) => ((ms - windowStartMs) / dur) * w;

    if (bgCacheRef.current && typeof ctx.putImageData === "function") {
      ctx.putImageData(bgCacheRef.current, 0, 0);
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Hover marker
    if (hoverTimeMs !== null) {
      const hx = toX(hoverTimeMs);
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, h);
      ctx.stroke();
    }

    // Playhead
    const px = Math.min(w - 1, Math.max(1, toX(timeMs)));
    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.restore();
  }, [durationMs, windowStartMs, timeMs, rounds, events, hoverTimeMs, trackDims]);

  const timeFromPointer = (e: React.PointerEvent<HTMLCanvasElement>): number => {
    const c = trackRef.current!;
    const rect = c.getBoundingClientRect();
    const ratio = rect.width > 0 ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
    const span = Math.max(1, durationMs - windowStartMs);
    return Math.round(Math.min(durationMs, Math.max(windowStartMs, windowStartMs + ratio * span)));
  };

  return (
    <div className="border-t border-white/10 bg-[#101214] px-3 py-2.5 space-y-2">
      {/* Multi-Track Canvas Scrubber */}
      <div ref={trackWrapRef} className="relative">
        <canvas
          ref={trackRef}
          width={920}
          height={40}
          data-testid="timeline-scrubber-canvas"
          onPointerDown={(e) => {
            draggingRef.current = true;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            onTimeChange(timeFromPointer(e));
          }}
          onPointerMove={(e) => {
            const t = timeFromPointer(e);
            setHoverTimeMs(t);
            if (draggingRef.current) {
              onTimeChange(t);
            }
          }}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture?.(e.pointerId);
            }
            draggingRef.current = false;
          }}
          onPointerCancel={(e) => {
            if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              e.currentTarget.releasePointerCapture?.(e.pointerId);
            }
            draggingRef.current = false;
            setHoverTimeMs(null);
          }}
          onPointerLeave={() => {
            setHoverTimeMs(null);
            draggingRef.current = false;
          }}
          className="w-full h-10 rounded border border-white/10 block cursor-pointer select-none"
        />
        {hoverTimeMs !== null && (
          <div className="pointer-events-none absolute -top-6 right-1 rounded bg-[#08090a]/95 border border-white/10 px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-slate-200">
            {hasPreMatch && !showPreMatch ? formatSignedMatchClockMs(hoverTimeMs, liveStartMs) : formatClockMs(hoverTimeMs)}
          </div>
        )}
      </div>

      {/* Transport & Speed Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={playing ? "Pause" : "Play"}
            title="Play / Pause (Space)"
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[6px] bg-bone text-canvas font-semibold hover:bg-white active:scale-[0.98] transition-[background-color,transform]"
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {playing ? "Pause" : "Play"}
          </button>

          <button
            type="button"
            onClick={() => onTimeChange(windowStartMs)}
            aria-label="Jump to start"
            title="Start (Home)"
            className="p-1.5 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onTimeChange(Math.max(0, timeMs - 1000))}
            aria-label="Step back 1s"
            title="Step Back 1s (←)"
            className="p-1.5 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onTimeChange(Math.min(durationMs, timeMs + 1000))}
            aria-label="Step forward 1s"
            title="Step Forward 1s (→)"
            className="p-1.5 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onTimeChange(durationMs)}
            aria-label="Jump to end"
            title="End"
            className="p-1.5 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>

          <div className="flex items-center gap-1 ml-1">
            <button
              type="button"
              onClick={() => onJumpRoundDelta(-1)}
              aria-label="Previous round"
              title="Previous Hill / Round ([)"
              className="px-2 py-1 rounded border border-white/10 bg-[#08090a] font-mono text-[11px] text-slate-300 hover:text-white"
            >
              « P
            </button>
            <button
              type="button"
              onClick={() => onJumpRoundDelta(1)}
              aria-label="Next round"
              title="Next Hill / Round (])"
              className="px-2 py-1 rounded border border-white/10 bg-[#08090a] font-mono text-[11px] text-slate-300 hover:text-white"
            >
              P »
            </button>
            <button
              type="button"
              onClick={() => onJumpKillDelta(-1)}
              title="Previous Kill (,)"
              className="px-1.5 py-1 rounded border border-white/10 bg-[#08090a] font-mono text-[11px] text-slate-300 hover:text-white"
            >
              , Kill
            </button>
            <button
              type="button"
              onClick={() => onJumpKillDelta(1)}
              title="Next Kill (.)"
              className="px-1.5 py-1 rounded border border-white/10 bg-[#08090a] font-mono text-[11px] text-slate-300 hover:text-white"
            >
              Kill .
            </button>
          </div>

          <span className="ml-2 font-mono tabular-nums text-slate-200">
            {hasPreMatch && !showPreMatch
              ? formatSignedMatchClockMs(timeMs, liveStartMs)
              : formatClockMs(timeMs)}{" "}
            <span className="text-slate-500">
              / {hasPreMatch && !showPreMatch
                ? formatClockMs(Math.max(0, durationMs - liveStartMs))
                : formatClockMs(durationMs)}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {hasPreMatch && onTogglePreMatch && (
            <button
              type="button"
              onClick={onTogglePreMatch}
              className={`px-2 py-1 rounded border text-[11px] transition-colors ${
                showPreMatch
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                  : "border-white/10 bg-[#08090a] text-slate-400 hover:text-slate-200"
              }`}
              title="Toggle pre-match setup countdown before -0:03"
            >
              Pre-Match
            </button>
          )}
          <button
            type="button"
            onClick={onShareTimestamp}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
            title="Copy deep-link at current time"
          >
            <Link2 className="w-3.5 h-3.5 text-prism" />
            {copiedLink ? "Copied ?t=" : "Share"}
          </button>

          <div className="flex items-center gap-0.5 rounded border border-white/10 bg-[#08090a] p-0.5">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onSpeedChange(s)}
                className={`px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums transition-colors ${
                  speed === s
                    ? "bg-prism/15 text-prism font-semibold"
                    : "text-ink-2 hover:text-bone"
                }`}
              >
                {s}×
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
