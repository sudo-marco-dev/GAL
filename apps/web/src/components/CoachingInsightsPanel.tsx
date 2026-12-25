import React, { useEffect, useState } from "react";
import type { CoachingAnalysis, CoachingSeverity, PlayerCoachingProfile } from "@codm/analytics";
import type { TeamId } from "@codm/replay-parser";
import { Crosshair, Play, Target, Users } from "lucide-react";

interface CoachingInsightsPanelProps {
  coaching: CoachingAnalysis;
  usTeam: TeamId;
  onWatchAtTime: (tMs: number) => void;
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtPct(v: number | null): string {
  return v === null ? "—" : `${v.toFixed(0)}%`;
}

function fmtDeg(v: number | null): string {
  return v === null ? "—" : `${v.toFixed(0)}°`;
}

function severityBadgeClass(sev: CoachingSeverity): string {
  if (sev === "critical") return "bg-rose-500/20 text-rose-300 border-rose-500/40";
  if (sev === "high") return "bg-amber-500/20 text-amber-300 border-amber-500/40";
  return "bg-slate-700/40 text-slate-300 border-white/15";
}

export const CoachingInsightsPanel: React.FC<CoachingInsightsPanelProps> = ({
  coaching,
  usTeam,
  onWatchAtTime,
}) => {
  const [selectedId, setSelectedId] = useState<string>("");

  useEffect(() => {
    if (coaching.players.length === 0) return;
    const stillValid = coaching.players.some((p) => p.playerId === selectedId);
    if (!stillValid) {
      const pov = coaching.players.find((p) => p.isPov) ?? coaching.players.find((p) => p.team === usTeam);
      setSelectedId((pov ?? coaching.players[0]).playerId);
    }
  }, [coaching.players, selectedId, usTeam]);

  if (coaching.players.length === 0) return null;

  const selected: PlayerCoachingProfile =
    coaching.players.find((p) => p.playerId === selectedId) ?? coaching.players[0];

  return (
    <div className="space-y-4 text-xs" data-testid="coaching-insights-panel">
      {/* Team Coaching Summary + Player Behavioral Matrix */}
      <div className="rounded-lg border border-white/10 bg-[#101214] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-white/10">
          <span className="font-semibold text-slate-100 flex items-center gap-2">
            <Crosshair className="w-4 h-4 text-prism" />
            Statistical Coaching Breakdown (Pre-Aim, Readiness, Range &amp; Trades)
          </span>
          <span className="text-[11px] text-slate-500">
            Select any player row to inspect behavioral leaks &amp; prescribed drills
          </span>
        </div>

        {/* Team Comparison Strip */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-4 border-b border-white/10 bg-[#08090a]/50">
          {([0, 1] as const).map((t) => {
            const ts = coaching.teams[t];
            const isUs = t === usTeam;
            return (
              <div key={t} className="rounded border border-white/10 bg-[#08090a] p-3 space-y-1.5">
                <div className={`font-semibold ${isUs ? "text-prism" : "text-rose-400"}`}>
                  {isUs ? "Us" : "Opponent"} (Team {t + 1})
                </div>
                <div className="grid grid-cols-3 gap-2 font-mono text-[11px] text-slate-300">
                  <div>
                    <div className="text-[10px] text-slate-500 font-sans">Pre-Aim Err (D / K)</div>
                    <div>
                      {fmtDeg(ts.avgDeathPreAimErrorDeg)} / {fmtDeg(ts.avgKillPreAimErrorDeg)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 font-sans">Unready / Over-Slide</div>
                    <div>
                      {ts.unreadyDeathsPct}% ({ts.overSlideDeaths} slide)
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 font-sans">Missed Trades / Bubble</div>
                    <div>
                      {ts.missedTrades} · {ts.avgCombatSpacingM !== null ? `${ts.avgCombatSpacingM}m` : "—"}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Mobile (<sm) stacked player cards */}
        <div className="sm:hidden divide-y divide-white/[0.06]">
          {coaching.players.map((pl) => {
            const isSelected = pl.playerId === selected.playerId;
            const isUs = pl.team === usTeam;
            return (
              <button
                key={pl.playerId}
                type="button"
                onClick={() => setSelectedId(pl.playerId)}
                className={`w-full text-left px-3 py-3 space-y-2 transition-colors ${
                  isSelected ? "bg-prism/10" : "active:bg-white/[0.04]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className={`text-xs font-semibold ${isUs ? "text-prism-soft" : "text-rose-300"}`}>
                      {pl.ign}
                    </span>
                    <span className="ml-2 text-[11px] text-slate-400">{pl.archetype}</span>
                  </div>
                  {pl.leaks.length > 0 && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 font-mono">
                      {pl.leaks.length} leak{pl.leaks.length === 1 ? "" : "s"}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-[11px]">
                  <div>
                    <div className="text-slate-500 font-sans">1st-Shot</div>
                    <div className="text-slate-200">{fmtPct(pl.firstShotWinPct)}</div>
                  </div>
                  <div>
                    <div className="text-slate-500 font-sans">Acc / Bubble</div>
                    <div className="text-slate-200">{fmtPct(pl.accuracyPct)} · {pl.avgCombatSpacingM !== null ? `${pl.avgCombatSpacingM}m` : "—"}</div>
                  </div>
                  <div>
                    <div className="text-slate-500 font-sans">Unready / Trd</div>
                    <div className="text-amber-300">{pl.unreadyDeathsPct}% / {pl.missedTrades}</div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Per-Player Interactive Table (sm+) */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left">
            <thead className="border-b border-white/10 bg-[#08090a] text-slate-400">
              <tr>
                <th className="px-3 py-2 font-medium">Player</th>
                <th className="px-3 py-2 font-medium">Role / Weapon</th>
                <th className="px-3 py-2 text-right font-medium">Pre-Aim Err (D/K)</th>
                <th className="px-3 py-2 text-right font-medium">1st-Shot Win</th>
                <th className="px-3 py-2 text-right font-medium">Hit Acc</th>
                <th className="px-3 py-2 text-right font-medium">Unready / Slide</th>
                <th className="px-3 py-2 text-right font-medium">&lt;10 / 10-25 / &gt;25m</th>
                <th className="px-3 py-2 text-right font-medium">Missed Trades</th>
                <th className="px-3 py-2 text-right font-medium">Bubble</th>
                <th className="px-3 py-2 text-right font-medium">Ping</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 font-mono tabular-nums">
              {coaching.players.map((pl) => {
                const isSelected = pl.playerId === selected.playerId;
                const isUs = pl.team === usTeam;
                return (
                  <tr
                    key={pl.playerId}
                    onClick={() => setSelectedId(pl.playerId)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? "bg-prism/10" : "hover:bg-white/[0.03]"
                    }`}
                  >
                    <td className="px-3 py-2 font-sans">
                      <span className={`font-medium ${isUs ? "text-prism-soft" : "text-rose-300"}`}>
                        {pl.ign}
                      </span>
                      {pl.leaks.length > 0 && (
                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300">
                          {pl.leaks.length}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 font-sans text-slate-300">
                      <div>{pl.archetype}</div>
                      <div className="text-[10px] text-slate-500">{pl.primaryWeaponName}</div>
                    </td>
                    <td className="px-3 py-2 text-right text-slate-200">
                      {fmtDeg(pl.avgDeathPreAimErrorDeg)} / {fmtDeg(pl.avgKillPreAimErrorDeg)}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-200">{fmtPct(pl.firstShotWinPct)}</td>
                    <td className="px-3 py-2 text-right text-slate-300">{fmtPct(pl.accuracyPct)}</td>
                    <td className="px-3 py-2 text-right text-amber-300">
                      {pl.unreadyDeathsPct}% ({pl.overSlideDeaths})
                    </td>
                    <td className="px-3 py-2 text-right text-slate-300">
                      {fmtPct(pl.closeDuelWinPct)} / {fmtPct(pl.midDuelWinPct)} / {fmtPct(pl.longDuelWinPct)}
                    </td>
                    <td className="px-3 py-2 text-right text-rose-300">{pl.missedTrades}</td>
                    <td className="px-3 py-2 text-right text-slate-300">
                      {pl.avgCombatSpacingM !== null ? `${pl.avgCombatSpacingM}m` : "—"}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-400">
                      {pl.medianPingMs !== null ? `${pl.medianPingMs}ms` : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected Player Prescription Card */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-100 flex items-center gap-2">
              <Target className="w-4 h-4 text-rose-400" />
              {selected.ign} — Detected Leaks ({selected.leaks.length})
            </span>
            <span className="text-[11px] text-slate-400 font-mono">{selected.archetype}</span>
          </div>
          {selected.leaks.length === 0 ? (
            <div className="rounded border border-white/10 bg-[#08090a] p-3 text-slate-400">
              No major statistical leaks triggered for {selected.ign} in this match.
            </div>
          ) : (
            <div className="space-y-2">
              {selected.leaks.map((lk) => (
                <div key={lk.id} className="rounded border border-white/10 bg-[#08090a] p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-100">{lk.title}</span>
                    <span
                      className={`text-[10px] uppercase px-1.5 py-0.5 rounded border font-mono ${severityBadgeClass(
                        lk.severity,
                      )}`}
                    >
                      {lk.severity}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-amber-300">{lk.metricLabel}</div>
                  <div className="text-slate-400">{lk.detail}</div>
                  <div className="text-[10px] text-slate-500">Target: {lk.targetBenchmark}</div>
                  {lk.clipTimesMs.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {lk.clipTimesMs.map((tMs, idx) => (
                        <button
                          key={`${lk.id}-${idx}`}
                          type="button"
                          onClick={() => onWatchAtTime(tMs)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-prism/15 text-prism-soft hover:bg-prism/25 font-mono text-[10px]"
                        >
                          <Play className="w-2.5 h-2.5" />
                          {formatClock(tMs)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-100 flex items-center gap-2">
              <Users className="w-4 h-4 text-prism" />
              Prescribed Personal Training Plan ({selected.drills.length})
            </span>
            <span className="text-[11px] text-slate-500">{selected.primaryWeaponName}</span>
          </div>
          {selected.drills.length === 0 ? (
            <div className="rounded border border-white/10 bg-[#08090a] p-3 text-slate-400">
              Maintain current routine and review individual engagement timestamps on the 2D board.
            </div>
          ) : (
            <div className="space-y-2">
              {selected.drills.map((dr) => (
                <div key={dr.id} className="rounded border border-white/10 bg-[#08090a] p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-prism-soft">{dr.title}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-prism/15 text-prism-soft">
                      {dr.focusArea}
                    </span>
                  </div>
                  <div className="text-slate-200">{dr.prescription}</div>
                  <div className="text-[11px] text-slate-500">Evidence: {dr.reason}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
