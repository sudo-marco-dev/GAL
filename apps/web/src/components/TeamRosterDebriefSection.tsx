import React, { useState } from "react";
import type {
  DebriefFeedbackItem,
  DebriefTeamBrief,
  RosterPlayerDebriefCard,
} from "@codm/analytics";
import {
  AlertTriangle,
  ArrowLeftRight,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Flame,
  Play,
  Shield,
  Target,
  Users,
} from "lucide-react";

function formatHillMmSs(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function formatOffsetSec(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  const sign = sec > 0 ? "+" : "";
  return `${sign}${sec.toFixed(1)}s`;
}

export interface TeamSideSwitcherProps {
  focusSide: "us" | "opponent";
  focusTeamLabel: string;
  opponentTeamLabel: string;
  onChangeSide: (side: "us" | "opponent") => void;
}

export const TeamSideSwitcher: React.FC<TeamSideSwitcherProps> = ({
  focusSide,
  focusTeamLabel,
  opponentTeamLabel,
  onChangeSide,
}) => {
  const usLabel = focusSide === "us" ? focusTeamLabel : opponentTeamLabel;
  const oppLabel = focusSide === "us" ? opponentTeamLabel : focusTeamLabel;

  return (
    <div className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#0b0d11] p-1 text-[11px] no-print">
      <button
        type="button"
        onClick={() => onChangeSide("us")}
        className={`px-2.5 py-1 rounded transition-colors ${
          focusSide === "us"
            ? "bg-teal-500/20 border border-teal-500/50 text-teal-200 font-semibold"
            : "text-slate-400 hover:text-slate-200"
        }`}
      >
        Our Team ({usLabel})
      </button>
      <button
        type="button"
        onClick={() => onChangeSide("opponent")}
        className={`px-2.5 py-1 rounded transition-colors ${
          focusSide === "opponent"
            ? "bg-rose-500/20 border border-rose-500/50 text-rose-200 font-semibold"
            : "text-slate-400 hover:text-slate-200"
        }`}
      >
        Opponent ({oppLabel})
      </button>
      <button
        type="button"
        onClick={() => onChangeSide(focusSide === "us" ? "opponent" : "us")}
        className="inline-flex items-center gap-1 px-2 py-1 rounded text-slate-400 hover:text-slate-100 hover:bg-white/[0.05]"
        title="Flip active team perspective"
      >
        <ArrowLeftRight className="w-3 h-3" />
        Flip
      </button>
    </div>
  );
};

export interface TeamBriefOverviewPanelProps {
  teamBrief: DebriefTeamBrief;
}

export const TeamBriefOverviewPanel: React.FC<TeamBriefOverviewPanelProps> = ({ teamBrief }) => {
  return (
    <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-4 print-section">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] pb-3">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-wide text-teal-400">
            Whole-Team Coaching Summary · {teamBrief.focusTeamLabel} vs {teamBrief.opponentTeamLabel}
          </div>
          <h2 className="text-sm font-semibold text-slate-100 mt-0.5">{teamBrief.verdictTitle}</h2>
          {teamBrief.verdictDetail && (
            <p className="text-xs text-slate-400 mt-1">{teamBrief.verdictDetail}</p>
          )}
        </div>
      </div>

      {/* 4 Comparison Pillars: Gunfights/Spacing · Rotations · Utility · Map/Objectives */}
      <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
        <div className="rounded border border-white/[0.08] bg-[#0b0d11] p-3 space-y-1.5 print-card">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase text-slate-400">
            <span className="flex items-center gap-1.5 text-slate-200">
              <Target className="w-3.5 h-3.5 text-teal-400" />
              Teamfight &amp; Spacing
            </span>
            <span className="text-teal-300 font-semibold">{teamBrief.teamKd.toFixed(2)} K/D</span>
          </div>
          <div className="text-[11px] font-mono text-slate-300 tabular-nums space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-400">Opp K/D · Avg DMG</span>
              <span>{teamBrief.oppKd.toFixed(2)} · {Math.round(teamBrief.teamAdr)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Trades (Traded%)</span>
              <span className="text-emerald-300">{teamBrief.teamTrades} ({teamBrief.deathsTradedPct}%)</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Isolated · Sprint</span>
              <span className={teamBrief.untradedIsolatedPct >= 45 ? "text-rose-300" : "text-slate-200"}>
                {teamBrief.untradedIsolatedPct}% · {teamBrief.caughtSprintingPct}%
              </span>
            </div>
          </div>
        </div>

        <div className="rounded border border-white/[0.08] bg-[#0b0d11] p-3 space-y-1.5 print-card">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase text-slate-400">
            <span className="flex items-center gap-1.5 text-slate-200">
              <Compass className="w-3.5 h-3.5 text-amber-400" />
              Rotations vs Opp
            </span>
            <span
              className={`font-semibold ${
                (teamBrief.rotFasterPct ?? 50) >= 55
                  ? "text-teal-300"
                  : (teamBrief.rotLatePct ?? 0) >= 30
                    ? "text-rose-300"
                    : "text-amber-300"
              }`}
            >
              {teamBrief.hasHardpoint && teamBrief.rotFasterPct !== null
                ? `${teamBrief.rotFasterPct}% faster`
                : "N/A"}
            </span>
          </div>
          {teamBrief.hasHardpoint && teamBrief.rotTotal > 0 ? (
            <div className="text-[11px] font-mono text-slate-300 tabular-nums space-y-0.5">
              <div className="flex justify-between">
                <span className="text-slate-400">1st Arrival (Us/Opp)</span>
                <span>
                  {formatOffsetSec(teamBrief.teamAvg1stArrivalSec)} / {formatOffsetSec(teamBrief.oppAvg1stArrivalSec)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">3rd Arrival (Us/Opp)</span>
                <span>
                  {formatOffsetSec(teamBrief.teamAvg3rdArrivalSec)} / {formatOffsetSec(teamBrief.oppAvg3rdArrivalSec)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Late · Died Transit</span>
                <span className={(teamBrief.rotLatePct ?? 0) >= 30 ? "text-amber-300" : "text-slate-200"}>
                  {teamBrief.rotLatePct ?? 0}% · {teamBrief.rotDiedPct ?? 0}%
                </span>
              </div>
            </div>
          ) : (
            <div className="text-[11px] text-slate-500">Applies to Hardpoint transitions after P1.</div>
          )}
        </div>

        <div className="rounded border border-white/[0.08] bg-[#0b0d11] p-3 space-y-1.5 print-card">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase text-slate-400">
            <span className="flex items-center gap-1.5 text-slate-200">
              <Flame className="w-3.5 h-3.5 text-orange-400" />
              Utility Discipline
            </span>
            <span
              className={`font-semibold ${
                teamBrief.utilityPressurePct >= 52
                  ? "text-teal-300"
                  : teamBrief.utilityVoidPct >= 42
                    ? "text-rose-300"
                    : "text-amber-300"
              }`}
            >
              {teamBrief.utilityPressurePct}% eff
            </span>
          </div>
          <div className="text-[11px] font-mono text-slate-300 tabular-nums space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-400">Throws / Map (Opp)</span>
              <span>{teamBrief.utilityThrowsPerMap} ({teamBrief.oppUtilityThrowsPerMap})</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Void % (Opp Void)</span>
              <span className={teamBrief.utilityVoidPct >= 42 ? "text-rose-300" : "text-slate-200"}>
                {teamBrief.utilityVoidPct}% ({teamBrief.oppUtilityVoidPct}%)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Trophies · Op Kills</span>
              <span>
                {teamBrief.trophyIntercepts} stops · {teamBrief.operatorKills} OP ({teamBrief.operatorWasted} wst)
              </span>
            </div>
          </div>
        </div>

        <div className="rounded border border-white/[0.08] bg-[#0b0d11] p-3 space-y-1.5 print-card">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase text-slate-400">
            <span className="flex items-center gap-1.5 text-slate-200">
              <Shield className="w-3.5 h-3.5 text-sky-400" />
              Map &amp; Mode Control
            </span>
            <span className="text-sky-300 font-semibold">
              {teamBrief.mapControlPct !== null ? `${teamBrief.mapControlPct}% ctrl` : "—"}
            </span>
          </div>
          <div className="text-[11px] font-mono text-slate-300 tabular-nums space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-400">Footprint (Us vs Opp)</span>
              <span>
                {teamBrief.mapControlPct ?? "—"}% vs {teamBrief.oppMapControlPct ?? "—"}%
              </span>
            </div>
            {teamBrief.spawnFavorPct !== null && (
              <div className="flex justify-between">
                <span className="text-slate-400">HP Spawn Favor</span>
                <span className={teamBrief.spawnFavorPct >= 50 ? "text-teal-300" : "text-amber-300"}>
                  {teamBrief.spawnFavorPct}%
                </span>
              </div>
            )}
            {(teamBrief.firstBloodsFor > 0 || teamBrief.firstBloodsAgainst > 0) && (
              <div className="flex justify-between">
                <span className="text-slate-400">S&amp;D First Bloods</span>
                <span>
                  {teamBrief.firstBloodsFor}-{teamBrief.firstBloodsAgainst} ({teamBrief.firstBloodSharePct ?? 0}%)
                </span>
              </div>
            )}
            {teamBrief.livesUsedFor !== null && (
              <div className="flex justify-between">
                <span className="text-slate-400">Control Lives (Us/Opp)</span>
                <span>
                  {teamBrief.livesUsedFor} / {teamBrief.livesUsedAgainst ?? "—"}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Explicit Verdicts for Rotations & Utility when informative */}
      {(teamBrief.rotationVerdict || teamBrief.utilityVerdict) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 print:grid-cols-2 gap-2.5 text-xs">
          {teamBrief.rotationVerdict && (
            <div className="rounded border border-white/[0.06] bg-[#0b0d11]/80 px-3 py-2 text-slate-300">
              <span className="font-mono text-[10px] uppercase text-amber-300 mr-2">Rotations</span>
              {teamBrief.rotationVerdict}
            </div>
          )}
          {teamBrief.utilityVerdict && (
            <div className="rounded border border-white/[0.06] bg-[#0b0d11]/80 px-3 py-2 text-slate-300">
              <span className="font-mono text-[10px] uppercase text-orange-300 mr-2">Utility</span>
              {teamBrief.utilityVerdict}
            </div>
          )}
        </div>
      )}

      {/* Standout MVP vs Needs-Focus Watchlist */}
      {(teamBrief.standoutPlayer || teamBrief.needsImprovementPlayer) && (
        <div className="grid grid-cols-1 md:grid-cols-2 print:grid-cols-2 gap-3 text-xs">
          {teamBrief.standoutPlayer && (
            <div className="rounded border border-teal-500/35 bg-teal-500/[0.08] p-3 space-y-1 print-card">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase text-teal-300 font-semibold">
                  <Award className="w-3.5 h-3.5" />
                  Standout Performer · {teamBrief.standoutPlayer.roleTag}
                </span>
                <span className="font-mono text-[11px] font-bold text-teal-200">
                  {teamBrief.standoutPlayer.metric}
                </span>
              </div>
              <div className="font-semibold text-slate-100">{teamBrief.standoutPlayer.headline}</div>
              <div className="text-[11px] text-slate-300">{teamBrief.standoutPlayer.detail}</div>
            </div>
          )}

          {teamBrief.needsImprovementPlayer && (
            <div className="rounded border border-amber-500/35 bg-amber-500/[0.08] p-3 space-y-1 print-card">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase text-amber-300 font-semibold">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Focus Watchlist · {teamBrief.needsImprovementPlayer.roleTag}
                </span>
                <span className="font-mono text-[11px] font-bold text-amber-200">
                  {teamBrief.needsImprovementPlayer.metric}
                </span>
              </div>
              <div className="font-semibold text-slate-100">{teamBrief.needsImprovementPlayer.headline}</div>
              <div className="text-[11px] text-slate-300">{teamBrief.needsImprovementPlayer.detail}</div>
            </div>
          )}
        </div>
      )}

      {/* Team Strengths vs Leaks */}
      {(teamBrief.teamStrengths.length > 0 || teamBrief.teamLeaks.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 print:grid-cols-2 gap-3 text-xs">
          <div className="rounded border border-teal-500/20 bg-[#0b0d11] p-3 space-y-1.5 print-card">
            <div className="text-[11px] font-mono uppercase text-teal-300 flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Team Strengths ({teamBrief.teamStrengths.length})
            </div>
            {teamBrief.teamStrengths.length === 0 ? (
              <div className="text-slate-500 text-[11px]">No clear team-wide edge flagged in this sample.</div>
            ) : (
              teamBrief.teamStrengths.map((s, idx) => (
                <div key={idx} className="text-[11px]">
                  <span className="font-semibold text-slate-100">{s.title}:</span>{" "}
                  <span className="text-slate-400">{s.detail}</span>
                </div>
              ))
            )}
          </div>
          <div className="rounded border border-rose-500/20 bg-[#0b0d11] p-3 space-y-1.5 print-card">
            <div className="text-[11px] font-mono uppercase text-rose-300 flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" />
              Team Leaks to Fix ({teamBrief.teamLeaks.length})
            </div>
            {teamBrief.teamLeaks.length === 0 ? (
              <div className="text-slate-500 text-[11px]">No major team structural leak flagged.</div>
            ) : (
              teamBrief.teamLeaks.map((l, idx) => (
                <div key={idx} className="text-[11px]">
                  <span className="font-semibold text-slate-100">{l.title}:</span>{" "}
                  <span className="text-slate-400">{l.detail}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export interface RosterDebriefGridProps {
  cards: RosterPlayerDebriefCard[];
  focusedPlayerId?: string | null;
  onWatchClip?: (replayId: string, tMs: number) => void;
  teamLabel?: string;
}

const FeedbackRow: React.FC<{
  item: DebriefFeedbackItem;
  tone: "pro" | "con";
  onWatchClip?: (replayId: string, tMs: number) => void;
}> = ({ item, tone, onWatchClip }) => {
  return (
    <div
      className={`rounded border px-2.5 py-1.5 text-[11px] ${
        tone === "pro"
          ? "border-teal-500/20 bg-teal-500/[0.04]"
          : "border-amber-500/25 bg-amber-500/[0.04]"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className={`font-medium ${tone === "pro" ? "text-teal-200" : "text-amber-200"}`}>
            {tone === "pro" ? "+" : "!"} {item.title}
          </div>
          <div className="text-slate-400 mt-0.5 leading-snug">{item.detail}</div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {item.metric && (
            <span className="px-1.5 py-0.5 rounded bg-black/40 font-mono text-[10px] text-slate-300">
              {item.metric}
            </span>
          )}
          {item.clip && onWatchClip && (
            <button
              type="button"
              onClick={() => onWatchClip(item.clip!.replayId, item.clip!.tMs)}
              className="no-print inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-teal-500/20 border border-teal-500/40 text-teal-200 hover:bg-teal-500/30 font-mono text-[10px]"
              title={`Jump to ${item.clip.mapName} ${item.clip.timeLabel}`}
            >
              <Play className="w-2.5 h-2.5 fill-current" />
              {item.clip.timeLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export const RosterDebriefGrid: React.FC<RosterDebriefGridProps> = ({
  cards,
  focusedPlayerId,
  onWatchClip,
  teamLabel,
}) => {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  if (cards.length === 0) return null;

  return (
    <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-3 print-section">
      <div className="flex flex-wrap items-center justify-between gap-2 [break-after:avoid]">
        <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
          <Users className="w-4 h-4 text-teal-400" />
          Full Roster Individual Debriefs — Pros, Cons, What Worked &amp; Focus Next
          {teamLabel ? ` (${teamLabel} · ${cards.length})` : ` (${cards.length})`}
        </h2>
        <span className="text-[11px] text-slate-400">
          Every teammate evaluated side-by-side without switching POV
        </span>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 print:grid-cols-2 gap-3.5">
        {cards.map((pc) => {
          const isExpanded = Boolean(expandedIds[pc.playerId]);
          const isHighlighted = focusedPlayerId === pc.playerId;

          return (
            <div
              key={pc.playerId}
              className={`rounded-lg border p-3.5 space-y-3 print-card ${
                isHighlighted
                  ? "border-teal-400/60 bg-[#0d141a]"
                  : pc.isStandout
                    ? "border-teal-500/35 bg-[#0b0d11]"
                    : pc.needsFocus
                      ? "border-amber-500/35 bg-[#0b0d11]"
                      : "border-white/[0.08] bg-[#0b0d11]"
              }`}
            >
              {/* Card Header */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-slate-100">{pc.ign}</span>
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] text-[10px] font-mono text-slate-300">
                      {pc.roleTag}
                    </span>
                    {pc.isStandout && (
                      <span className="px-1.5 py-0.5 rounded bg-teal-500/20 border border-teal-500/40 text-[10px] font-mono font-semibold text-teal-200">
                        STANDOUT
                      </span>
                    )}
                    {pc.needsFocus && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-[10px] font-mono font-semibold text-amber-200">
                        FOCUS TARGET
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {pc.maps} map{pc.maps > 1 ? "s" : ""}
                    {pc.topWeapon ? ` · ${pc.topWeapon}` : ""}
                    {pc.hillTimeSec > 0 ? ` · Hill ${formatHillMmSs(pc.hillTimeSec)}/map` : ""}
                    {pc.avgTtkMs !== null ? ` · ${Math.round(pc.avgTtkMs)}ms TTK` : ""}
                  </div>
                </div>

                <div className="text-right font-mono tabular-nums shrink-0">
                  <div
                    className={`text-base font-bold ${
                      pc.rating >= 1.12
                        ? "text-teal-300"
                        : pc.rating < 0.9
                          ? "text-rose-300"
                          : "text-slate-100"
                    }`}
                  >
                    {pc.rating.toFixed(2)} <span className="text-[10px] font-normal text-slate-400">MR</span>
                  </div>
                  <div className="text-[11px] text-slate-300">
                    {pc.kills}/{pc.deaths}/{pc.assists}{" "}
                    <span className={pc.kd >= 1 ? "text-teal-300" : "text-amber-300"}>
                      ({pc.kd.toFixed(2)})
                    </span>
                  </div>
                </div>
              </div>

              {/* Telemetry Strip */}
              <div className="grid grid-cols-3 sm:grid-cols-6 print:grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums">
                <div className="rounded bg-[#12161d] px-2 py-1 border border-white/[0.05]">
                  <div className="text-slate-500">DMG/MAP</div>
                  <div className="text-slate-200 font-semibold">{pc.dmgPerMap}</div>
                </div>
                <div className="rounded bg-[#12161d] px-2 py-1 border border-white/[0.05]">
                  <div className="text-slate-500">TRADES</div>
                  <div className="text-emerald-300 font-semibold">
                    {pc.trades} ({pc.deathsTradedPct ?? 0}%)
                  </div>
                </div>
                <div className="rounded bg-[#12161d] px-2 py-1 border border-white/[0.05]">
                  <div className="text-slate-500">ISOLATED</div>
                  <div className={pc.untradedIsolatedPct >= 45 ? "text-rose-300 font-semibold" : "text-slate-200 font-semibold"}>
                    {pc.untradedIsolatedPct}%
                  </div>
                </div>
                <div className="rounded bg-[#12161d] px-2 py-1 border border-white/[0.05]">
                  <div className="text-slate-500">UTIL EFF</div>
                  <div className="text-slate-200 font-semibold">
                    {pc.utilityPressurePct !== null ? `${pc.utilityPressurePct}%` : "—"} ({pc.utilityThrows})
                  </div>
                </div>
                <div className="rounded bg-[#12161d] px-2 py-1 border border-white/[0.05]">
                  <div className="text-slate-500">{pc.rotTotal > 0 ? "ROT LATE" : "FB / FD"}</div>
                  <div className="text-slate-200 font-semibold">
                    {pc.rotTotal > 0 ? `${pc.rotLatePct ?? 0}%` : `${pc.firstBloods} / ${pc.firstDeaths}`}
                  </div>
                </div>
                <div className="rounded bg-[#12161d] px-2 py-1 border border-white/[0.05]">
                  <div className="text-slate-500">SPRINT / NG</div>
                  <div className="text-slate-200 font-semibold">
                    {pc.caughtSprintingPct}% / {pc.noGunDeaths}
                  </div>
                </div>
              </div>

              {/* Distance Duels + Movement */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    &lt;10m:{" "}
                    <span className="text-slate-200">
                      {pc.duels.closePct !== null ? `${pc.duels.closePct}%` : "—"}
                    </span>
                  </span>
                  <span>
                    10–25m:{" "}
                    <span className="text-slate-200">
                      {pc.duels.midPct !== null ? `${pc.duels.midPct}%` : "—"}
                    </span>
                  </span>
                  <span>
                    &gt;25m:{" "}
                    <span className="text-slate-200">
                      {pc.duels.longPct !== null ? `${pc.duels.longPct}%` : "—"}
                    </span>
                  </span>
                </div>
                <div>
                  {pc.slides} slides · {pc.jumps} jumps
                </div>
              </div>

              {/* Pros & What Worked vs Cons & Focus Next */}
              <div className="grid grid-cols-1 sm:grid-cols-2 print:grid-cols-1 gap-2.5">
                <div className="space-y-1.5">
                  <div className="text-[10px] font-mono uppercase text-teal-400 font-semibold">
                    Pros &amp; What Worked
                  </div>
                  {(isExpanded ? pc.pros : pc.pros.slice(0, 2)).map((item, idx) => (
                    <FeedbackRow key={idx} item={item} tone="pro" onWatchClip={onWatchClip} />
                  ))}
                </div>

                <div className="space-y-1.5">
                  <div className="text-[10px] font-mono uppercase text-amber-400 font-semibold">
                    Cons &amp; Focus Next
                  </div>
                  {(isExpanded ? pc.focusNext : pc.cons.slice(0, 2)).map((item, idx) => (
                    <FeedbackRow key={idx} item={item} tone="con" onWatchClip={onWatchClip} />
                  ))}
                </div>
              </div>

              {(pc.pros.length > 2 || pc.cons.length > 2 || pc.focusNext.length > 2) && (
                <button
                  type="button"
                  onClick={() =>
                    setExpandedIds((prev) => ({ ...prev, [pc.playerId]: !prev[pc.playerId] }))
                  }
                  className="no-print inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-teal-300"
                >
                  {isExpanded ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" />
                      Show concise summary
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      Show all Pros, Cons &amp; Focus Next drills ({pc.pros.length}P / {pc.cons.length}C / {pc.focusNext.length}F)
                    </>
                  )}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
