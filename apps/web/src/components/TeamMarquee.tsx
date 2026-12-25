import React from "react";
import { TeamLogoBadge } from "./TeamLogoBadge";

export interface MarqueeTeamItem {
  name: string;
  clanTag: string | null;
  logoUrl?: string | null;
}

interface TeamMarqueeProps {
  teams: MarqueeTeamItem[];
  loading: boolean;
}

/**
 * Infinite horizontal marquee of registered PRISM team names & clan tags.
 * Duplicates the track cleanly so short team lists still scroll seamlessly.
 * Pauses on hover/focus and switches to wrapped pills under prefers-reduced-motion.
 */
export const TeamMarquee: React.FC<TeamMarqueeProps> = ({ teams, loading }) => {
  if (loading) {
    return (
      <div className="flex items-center gap-2 overflow-hidden py-1" aria-hidden="true">
        {[1, 2, 3, 4].map((idx) => (
          <div
            key={idx}
            className="h-8 w-36 shrink-0 rounded-full border border-white/[0.07] bg-white/[0.04] animate-pulse"
          />
        ))}
      </div>
    );
  }

  if (teams.length === 0) return null;

  // Repeat items enough times so one half always comfortably exceeds mobile/desktop viewport widths.
  const minCopies = Math.max(1, Math.ceil(6 / teams.length));
  const halfTrack: MarqueeTeamItem[] = [];
  for (let i = 0; i < minCopies; i++) {
    halfTrack.push(...teams);
  }
  const durationSec = Math.max(22, halfTrack.length * 5.2);

  const renderPill = (team: MarqueeTeamItem, key: string, duplicate = false) => (
    <span
      key={key}
      aria-hidden={duplicate ? true : undefined}
      className="inline-flex items-center gap-2 shrink-0 rounded-full border border-white/[0.1] bg-raised/90 pl-2 pr-3.5 py-1.5 text-xs text-bone whitespace-nowrap"
    >
      {team.logoUrl ? (
        <TeamLogoBadge name={team.name} clanTag={team.clanTag} logoUrl={team.logoUrl} size="xs" />
      ) : (
        <span className="w-1.5 h-1.5 ml-1.5 rounded-full bg-prism shrink-0" />
      )}
      {team.clanTag && (
        <span className="font-mono text-[10px] font-semibold tracking-wider text-prism">
          {team.clanTag}
        </span>
      )}
      <span className="font-medium text-bone">{team.name}</span>
    </span>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-3">
          Teams active on PRISM
        </span>
        <span className="font-mono text-[10px] text-ink-3 tabular-nums">
          {teams.length} {teams.length === 1 ? "roster" : "rosters"}
        </span>
      </div>
      <div className="prism-marquee-mask relative w-full overflow-hidden rounded-lg border border-white/[0.07] bg-canvas/70 py-2.5">
        <div
          className="prism-marquee-track flex w-max items-center gap-2.5 px-2.5"
          style={{ ["--prism-marquee-duration" as string]: `${durationSec}s` }}
        >
          {halfTrack.map((team, idx) => renderPill(team, `a-${team.name}-${idx}`, false))}
          {halfTrack.map((team, idx) => renderPill(team, `b-${team.name}-${idx}`, true))}
        </div>
      </div>
    </div>
  );
};
