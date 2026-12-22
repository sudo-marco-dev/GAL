import React from "react";

export const STAT_HELP: Record<string, string> = {
  matches: "Total competitive maps recorded with this player",
  rating: "Overall impact score across kills, damage, survival, trades, and objective play (1.00 = lobby average)",
  kda: "Eliminations / Deaths / Assists summed across selected matches",
  kd: "Kills divided by deaths (1.00 = even)",
  adr: "Average damage dealt per map",
  hs: "Bullets landed on head as a percentage of all shots hit",
  hill: "Total minutes spent physically inside the active Hardpoint zone",
  ctrl: "Average share of lanes/zones controlled by the player's team",
  trades: "Deaths immediately avenged by killing the enemy who eliminated a teammate",
  untraded: "Isolated deaths with no nearby teammate to trade within 3 seconds (lower is better)",
  throws: "Total lethals, tacticals, and utility pieces thrown",
  pressure: "Share of utility throws that hit, blocked, or forced enemies off an angle/zone",
  wasted: "Utility throws with zero contact or map pressure",
};

export interface StatTooltipProps {
  label: string;
  tip: string;
  className?: string;
}

export const StatTooltip: React.FC<StatTooltipProps> = ({ label, tip, className = "" }) => (
  <span
    title={tip}
    tabIndex={0}
    aria-label={`${label}: ${tip}`}
    className={`group relative inline-flex items-center cursor-help border-b border-dotted border-white/25 hover:border-prism/60 transition-colors ${className}`}
  >
    {label}
    <span
      role="tooltip"
      className="pointer-events-none opacity-0 translate-y-1 scale-[0.97] group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100 group-focus-visible:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:scale-100 transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-50 w-52 rounded-[6px] border border-white/15 bg-raised px-2.5 py-1.5 text-[11px] font-sans font-normal normal-case leading-snug text-bone shadow-2xl text-left whitespace-normal"
    >
      {tip}
    </span>
  </span>
);
