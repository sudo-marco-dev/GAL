import React from "react";
import { X } from "lucide-react";

export interface ReplayLegendPopoverProps {
  open: boolean;
  onClose: () => void;
}

const SectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="text-[10px] font-mono font-semibold uppercase tracking-wider text-teal-300 border-b border-white/10 pb-1 mb-1.5">
    {children}
  </div>
);

export const ReplayLegendPopover: React.FC<ReplayLegendPopoverProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      data-testid="replay-legend-popover"
      className="absolute top-3 right-[112px] z-30 w-[min(720px,calc(100%-132px))] max-h-[calc(100%-24px)] overflow-y-auto rounded-xl border border-white/15 bg-[#11161f]/95 p-3 shadow-2xl backdrop-blur-md text-xs space-y-2"
    >
      <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
        <div>
          <span className="font-semibold text-slate-100 text-sm">
            Tactical Field Guide &amp; Replay Legend
          </span>
          <span className="ml-2 text-[10px] font-mono text-slate-400">
            Every symbol, dashed line, ring &amp; HUD badge
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close legend"
          className="p-1 rounded text-slate-400 hover:text-white hover:bg-white/5"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px] text-slate-300 leading-snug">
        {/* 1. Players, Rings & Movement Stances */}
        <div className="space-y-1.5">
          <SectionTitle>1. Players, Rings &amp; Stances</SectionTitle>
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1 shrink-0 w-9 justify-center">
              <span className="w-2.5 h-2.5 rounded-full bg-teal-400 inline-block" />
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block" />
            </span>
            <span>Team A / Us (Teal) vs Opponent (Coral Red) + Aim FOV cone</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1 shrink-0 w-9 justify-center">
              <span className="w-3 h-3 rounded-full border-2 border-yellow-400 inline-block" />
              <span className="w-3 h-3 rounded-full border-2 border-sky-400 inline-block" />
            </span>
            <span>Yellow ring = Camera Follow · Sky blue ring = Selected card</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="w-3.5 h-3.5 rounded-full border border-dashed border-white inline-block" />
            </span>
            <span>Dashed white ring &amp; trail = Estimated smooth glide between packets</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0 font-mono font-bold text-white">
              ▲<span className="text-sky-400">▼</span>
            </span>
            <span>Elevation: Upper floor / 2F (▲) vs Underground / lower (▼)</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0 font-mono text-sky-200 text-[10px]">
              &lt;&lt;
            </span>
            <span>Double rear chevrons = Slide · White arc = Jump · Amber arc = Mantle</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="w-4 h-2 rounded-full bg-teal-400 inline-block border border-slate-900" />
            </span>
            <span>Elongated capsule dot = Prone · Dotted ring = Crouched</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="px-1 rounded bg-red-500 text-white font-mono text-[9px] font-bold">
                B
              </span>
            </span>
            <span>Red B badge on shoulder = S&amp;D Bomb Carrier</span>
          </div>
        </div>

        {/* 2. Combat, Lines & Spacing */}
        <div className="space-y-1.5">
          <SectionTitle>2. Combat, Sight &amp; Dashed Lines</SectionTitle>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="w-6 border-t-2 border-teal-400 inline-block" />
            </span>
            <span>Solid thin beam = Live gun tracer (<span className="text-yellow-300">Gold beam + ✦ = Headshot</span>)</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="w-6 border-t-2 border-dashed border-rose-400 inline-block" />
            </span>
            <span>Team-colored dashed line = Kill line-of-sight vector (killer → victim)</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-black border border-rose-500 text-white font-bold text-[10px]">
                ✕
              </span>
            </span>
            <span>✕ Spot = Elimination location (stays 12s in HP, full round in S&amp;D)</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="px-1 rounded bg-amber-400/20 text-amber-300 font-mono text-[9px] font-semibold">
                knife
              </span>
            </span>
            <span>Diagonal knife + amber tag = Player currently running with melee</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0 gap-1">
              <span className="w-3 border-t-2 border-emerald-400 inline-block" />
              <span className="w-3 border-t-2 border-dashed border-amber-400 inline-block" />
            </span>
            <span>Team Spacing: Solid green (&lt;12m tradeable) · Dashed yellow (12–28m)</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0 font-mono text-cyan-300">
              - -↝
            </span>
            <span>Dashed cyan/red wavy line = Hardpoint rotation path (+ timing)</span>
          </div>
        </div>

        {/* 3. Spawns & Objectives */}
        <div className="space-y-1.5">
          <SectionTitle>3. Spawns &amp; Objectives</SectionTitle>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0 text-teal-400 font-bold">
              ◆ ○
            </span>
            <span>◆ Rotation spawn cluster · ○ Exact 0x07 respawn event + ripple</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="w-4 h-3 border border-teal-400 bg-teal-400/25 inline-block" />
            </span>
            <span>Shaded polygon = Active Hardpoint held by Teal / Red · Solid amber ring on player = On hill</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0">
              <span className="w-4 h-3 border border-dashed border-amber-400 inline-block" />
            </span>
            <span>Dashed yellow zone = Rotating / Next hill preview (last 12s) · Dark dashed P1–P4 = Inactive</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-9 shrink-0 font-mono text-[10px] text-amber-300 font-bold">
              A / B
            </span>
            <span>S&amp;D Bomb Sites (pulsing red when planted) &amp; Control Capture Zones</span>
          </div>
        </div>

        {/* 4. Utility, Operator Skills & Scorestreaks */}
        <div className="space-y-1.5">
          <SectionTitle>4. Utility &amp; Broadcast HUD Badges</SectionTitle>
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1 w-9 shrink-0 justify-center">
              <span className="w-2.5 h-2.5 rounded-full border-2 border-[#ff8a00] inline-block" />
              <span className="w-2.5 h-2.5 rounded-full border-2 border-slate-300 inline-block" />
              <span className="w-2.5 h-2.5 rounded-full border-2 border-purple-400 inline-block" />
            </span>
            <span>Orange = Frag/Lethal · Gray = Smoke (+ timer) · Purple/Cyan = Trophy · <span className="text-emerald-400">✓</span>/<span className="text-rose-400">✕</span> impact</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-12 shrink-0 gap-0.5 font-mono text-[8px]">
              <span className="px-1 py-0.5 rounded border border-emerald-400/70 bg-emerald-500/20 text-emerald-200">100%</span>
              <span className="px-1 py-0.5 rounded border border-amber-400 bg-amber-400/25 text-amber-200">OS!</span>
            </span>
            <span>Operator Skill charge % → Green (100% Ready) → Amber pulsing (OS! Active)</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-12 shrink-0 gap-0.5 font-mono text-[8px]">
              <span className="px-1 rounded border border-teal-400 bg-teal-500/20 text-teal-200">R</span>
              <span className="px-1 rounded border border-amber-400 bg-amber-400/25 text-amber-200">A</span>
              <span className="px-1 rounded border border-white/10 text-slate-500 opacity-60">U</span>
            </span>
            <span>Scorestreak icons: Dark = locked · Teal = ready · Amber = active · Dim = used</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center justify-center w-12 shrink-0 font-mono text-[9px] text-slate-200">
              COMBO
            </span>
            <span>Selected card: In-life killstreak (COMBO), Hill time (TIME Xs) &amp; Live Ammo</span>
          </div>
        </div>
      </div>

      <div className="border-t border-white/10 pt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 font-mono">
        <span>Space: Play/Pause · ←/→: ±1s · [ / ]: Hills/Rounds · , / .: Kills · Esc: Exit Fullscreen</span>
        <span>Wheel: Zoom to Cursor · Drag: Pan · Click Dot: Select &amp; Follow · Ctrl+Z/Y: Undo/Redo Draw</span>
      </div>
    </div>
  );
};
