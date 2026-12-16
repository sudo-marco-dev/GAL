import React from "react";
import { X } from "lucide-react";

export interface ReplayLegendPopoverProps {
  open: boolean;
  onClose: () => void;
}

export const ReplayLegendPopover: React.FC<ReplayLegendPopoverProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      data-testid="replay-legend-popover"
      className="absolute top-3 right-[112px] z-30 w-80 rounded-lg border border-white/10 bg-[#12161d]/95 p-3.5 shadow-2xl backdrop-blur-md text-xs space-y-3"
    >
      <div className="flex items-center justify-between border-b border-white/10 pb-2">
        <span className="font-semibold text-slate-100">Tactical Legend &amp; Controls</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close legend"
          className="text-slate-400 hover:text-white"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="space-y-1.5 text-[11px] text-slate-300">
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-full bg-teal-400 inline-block shrink-0" />
          <span className="w-3 h-3 rounded-full bg-rose-500 inline-block shrink-0" />
          <span>Us (Teal) vs Opponent (Coral Red) + Aim FOV Cone</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-3.5 h-3.5 rounded-full border border-dashed border-slate-200 inline-block shrink-0" />
          <span>Dashed ring &amp; trail = Estimated smooth glide (between packets)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-white font-bold w-4 text-center">▲<span className="text-sky-400">▼</span></span>
          <span>Upper floor / 2F (▲) vs Lower / underground (▼)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="px-1 rounded bg-amber-400/20 text-amber-300 font-mono text-[10px] font-semibold">
            knife
          </span>
          <span>Diagonal knife icon + tag = Player holding melee / knife out</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-black border border-rose-500 text-white font-bold text-[10px]">
            ✕
          </span>
          <span>Elimination spot (full round S&amp;D, 12s HP; toggle all in Layers)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-teal-400 font-bold w-4 text-center">◆○</span>
          <span>◆ Spawns this rotation · ○ Individual respawn event</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-full border-2 border-[#ff8a00] inline-block shrink-0" />
          <span className="w-3 h-3 rounded-full border-2 border-slate-300 inline-block shrink-0" />
          <span className="w-3 h-3 rounded-full border-2 border-purple-400 inline-block shrink-0" />
          <span>Trophy · Smoke (+ countdown) · Frag/Lethal · Streak · <span className="text-emerald-400">✓</span>/<span className="text-rose-400">✕</span> impact</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-5 border-t-2 border-emerald-400 inline-block" />
          <span className="w-5 border-t-2 border-dashed border-amber-400 inline-block" />
          <span>Support (&lt;12m green) · Stretched (12–28m yellow) · ↝ Rotation line</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-3.5 h-3.5 border border-dashed border-amber-400 inline-block shrink-0" />
          <span>Hardpoint (Teal/Red = held, Yellow = rotating / next hill preview)</span>
        </div>
      </div>

      <div className="border-t border-white/10 pt-2 text-[10px] text-slate-400 font-mono leading-relaxed">
        <div>Space: Play/Pause · ←/→: ±1s · [ / ]: Hills/Rounds · , / .: Kills</div>
        <div>Wheel: Zoom · Drag: Pan · Click player: Highlight/Follow</div>
      </div>
    </div>
  );
};
