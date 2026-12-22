import React from "react";
import type {
  MatchDebrief,
  RosterPlayerDebriefCard,
  SessionDebriefResult,
  UtilityAnalysis,
} from "@codm/analytics";
import type { DebriefSessionResponse, SessionReviewRecord } from "../lib/api";

export type PdfReportPreset = "one_page" | "full";

export interface DebriefPrintReportProps {
  preset: PdfReportPreset;
  kind: "session" | "match";
  sessionDebrief?: SessionDebriefResult | null;
  sessionMeta?: DebriefSessionResponse["session"] | null;
  reviews?: SessionReviewRecord[];
  matchDebrief?: MatchDebrief | null;
  utilityAnalysis?: UtilityAnalysis | null;
}

function fmtMmSs(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function fmtOffset(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  return `${sec > 0 ? "+" : ""}${sec.toFixed(1)}s`;
}

function roleBadgeClass(roleTag: string): string {
  const r = roleTag.toLowerCase();
  if (r.includes("slayer")) return "bg-rose-500/15 text-rose-300 border-rose-500/40";
  if (r.includes("anchor")) return "bg-sky-500/15 text-sky-300 border-sky-500/40";
  if (r.includes("entry")) return "bg-amber-500/15 text-amber-300 border-amber-500/40";
  if (r.includes("support") || r.includes("utility")) return "bg-emerald-500/15 text-emerald-300 border-emerald-500/40";
  return "bg-slate-500/15 text-slate-300 border-slate-500/40";
}

function shortRole(roleTag: string): string {
  const r = roleTag.toLowerCase();
  if (r.includes("slayer")) return "SLAYER";
  if (r.includes("anchor")) return "HILL ANCHOR";
  if (r.includes("entry")) return "ENTRY";
  if (r.includes("support")) return "SUPPORT";
  return "FLEX";
}

export function buildPdfDocumentTitle(opts: {
  preset: PdfReportPreset;
  kind: "session" | "match";
  label?: string;
  team?: string;
  opp?: string;
}): string {
  const raw = `PRISM-${opts.team ?? "Team"}-vs-${opts.opp ?? "Opp"}-${opts.label ?? opts.kind}-${opts.preset === "one_page" ? "1Page" : "Full"}-Debrief`;
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

export function triggerDebriefPdfPrint(title: string): void {
  const prevTitle = document.title;
  document.title = title;
  try {
    window.print();
  } finally {
    setTimeout(() => {
      document.title = prevTitle;
    }, 300);
  }
}

export const DebriefPrintReport: React.FC<DebriefPrintReportProps> = ({
  preset,
  kind,
  sessionDebrief,
  sessionMeta,
  reviews = [],
  matchDebrief,
  utilityAnalysis,
}) => {
  const debriefTeamBrief =
    kind === "session" ? sessionDebrief?.teamBrief : matchDebrief?.teamBrief;
  const playerCards: RosterPlayerDebriefCard[] =
    (kind === "session" ? sessionDebrief?.playerCards : matchDebrief?.playerCards) ?? [];

  if (!debriefTeamBrief) return null;

  const focusLabel =
    (kind === "session" ? sessionDebrief?.focusTeamLabel : matchDebrief?.focusTeamLabel) ??
    debriefTeamBrief.focusTeamLabel;
  const oppLabel =
    (kind === "session" ? sessionDebrief?.opponentTeamLabel : matchDebrief?.opponentTeamLabel) ??
    debriefTeamBrief.opponentTeamLabel;

  const titleText =
    kind === "session"
      ? sessionMeta?.label ?? `Scrim Coaching Report · ${focusLabel} vs ${oppLabel}`
      : matchDebrief?.headline ?? `Match Coaching Report · ${focusLabel} vs ${oppLabel}`;

  const subtitleText =
    kind === "session" && sessionDebrief
      ? `${sessionMeta?.date ?? ""} · ${sessionDebrief.mapsCount} Maps (${sessionDebrief.wins}W–${sessionDebrief.losses}L${sessionDebrief.draws ? `–${sessionDebrief.draws}D` : ""}) · Focus: ${sessionDebrief.focusIgn}`
      : matchDebrief
        ? `Map: ${matchDebrief.mapName} · Duration ${fmtMmSs(Math.round(matchDebrief.durationMs / 1000))} · Goal: ${matchDebrief.nextSessionGoal}`
        : "";

  const topStrengths =
    kind === "session"
      ? sessionDebrief?.whatWorked ?? []
      : matchDebrief?.whatWorked.map((w) => ({ title: w.title, detail: w.detail, metric: w.metric })) ?? [];

  const topFocusNext =
    kind === "session"
      ? sessionDebrief?.focusNext.map((f) => ({
          title: f.title,
          detail: f.tip,
          metric: f.metricText,
        })) ?? []
      : matchDebrief?.toFix.map((f) => ({ title: f.title, detail: f.detail, metric: f.metric })) ?? [];

  const avgRatingDisplay =
    kind === "session" && sessionDebrief
      ? sessionDebrief.kpis.rating.toFixed(2)
      : playerCards.length > 0
        ? (playerCards.reduce((s, p) => s + p.rating, 0) / playerCards.length).toFixed(2)
        : "1.00";

  const hillPerMapSec =
    kind === "session"
      ? sessionDebrief?.kpis.hillTimeSecPerMap ?? null
      : matchDebrief?.quickFacts.hillTimeSec !== undefined
        ? Number(matchDebrief.quickFacts.hillTimeSec)
        : null;

  const isOnePage = preset === "one_page";
  const manyPlayers = playerCards.length >= 7;

  if (isOnePage) {
    return (
      <div className="print-report-sheet text-slate-900 bg-white space-y-2 text-[9.5px] leading-tight">
        {/* Compact Header */}
        <div className="flex items-center justify-between border-b-2 border-slate-900 pb-1.5">
          <div>
            <div className="text-[8px] font-bold uppercase tracking-wider text-prism-soft">
              PRISM · 1-PAGE EXECUTIVE SCRIM SHEET ({focusLabel} VS {oppLabel})
            </div>
            <h1 className="text-[14px] font-extrabold text-slate-950 leading-snug">{titleText}</h1>
            <div className="text-[9px] text-slate-600">{subtitleText}</div>
          </div>
          <div className="text-right font-mono shrink-0">
            <div className="text-[12px] font-extrabold text-slate-950">
              {debriefTeamBrief.verdictTitle}
            </div>
            <div className="text-[8.5px] text-slate-600">
              {new Date().toLocaleDateString()} · Custom Competitive
            </div>
          </div>
        </div>

        {/* 7-Box KPI Ribbon */}
        <div className="grid grid-cols-7 gap-1.5">
          {[
            { k: "TEAM MR", v: avgRatingDisplay, s: "1.00 = avg", cls: "text-prism-soft" },
            { k: "TEAM K/D", v: debriefTeamBrief.teamKd.toFixed(2), s: `vs ${debriefTeamBrief.oppKd.toFixed(2)} opp`, cls: debriefTeamBrief.teamKd >= 1 ? "text-prism-soft" : "text-amber-700" },
            { k: "DMG/MAP", v: `${Math.round(debriefTeamBrief.teamAdr)}`, s: `vs ${Math.round(debriefTeamBrief.oppAdr)} opp`, cls: "text-slate-900" },
            { k: hillPerMapSec !== null ? "HILL/MAP" : "TRADES", v: hillPerMapSec !== null ? fmtMmSs(hillPerMapSec) : `${debriefTeamBrief.teamTrades}`, s: `${debriefTeamBrief.deathsTradedPct}% traded`, cls: "text-sky-700" },
            { k: "ROT FASTER", v: debriefTeamBrief.rotFasterPct !== null ? `${debriefTeamBrief.rotFasterPct}%` : "—", s: debriefTeamBrief.rotLatePct !== null ? `${debriefTeamBrief.rotLatePct}% late` : "Non-HP", cls: (debriefTeamBrief.rotFasterPct ?? 50) >= 55 ? "text-prism-soft" : "text-amber-700" },
            { k: "UTIL EFF", v: `${debriefTeamBrief.utilityPressurePct}%`, s: `${debriefTeamBrief.utilityThrowsPerMap}/map · ${debriefTeamBrief.utilityVoidPct}% void`, cls: debriefTeamBrief.utilityVoidPct >= 45 ? "text-rose-700" : "text-prism-soft" },
            { k: "MAP CTRL", v: debriefTeamBrief.mapControlPct !== null ? `${debriefTeamBrief.mapControlPct}%` : "—", s: debriefTeamBrief.spawnFavorPct !== null ? `Spawn ${debriefTeamBrief.spawnFavorPct}%` : `Iso ${debriefTeamBrief.untradedIsolatedPct}%`, cls: "text-sky-700" },
          ].map((b) => (
            <div key={b.k} className="rounded border border-slate-300 bg-slate-50 px-1.5 py-1">
              <div className="text-[7.5px] font-mono font-bold text-slate-500 uppercase">{b.k}</div>
              <div className={`text-[12px] font-extrabold font-mono tabular-nums ${b.cls}`}>{b.v}</div>
              <div className="text-[7.5px] font-mono text-slate-600 truncate">{b.s}</div>
            </div>
          ))}
        </div>

        {/* Team Synthesis Strip: Standout, Watchlist, Team Takeaways */}
        <div className="grid grid-cols-12 gap-1.5">
          <div className="col-span-5 space-y-1">
            {debriefTeamBrief.standoutPlayer && (
              <div className="rounded border border-prism bg-prism/10 px-2 py-1">
                <div className="flex items-center justify-between text-[8px] font-bold text-prism-hi uppercase">
                  <span>Standout · {shortRole(debriefTeamBrief.standoutPlayer.roleTag)}</span>
                  <span className="font-mono">{debriefTeamBrief.standoutPlayer.metric}</span>
                </div>
                <div className="text-[9px] font-semibold text-slate-900 truncate">
                  {debriefTeamBrief.standoutPlayer.headline}
                </div>
              </div>
            )}
            {debriefTeamBrief.needsImprovementPlayer && (
              <div className="rounded border border-amber-400 bg-amber-50 px-2 py-1">
                <div className="flex items-center justify-between text-[8px] font-bold text-amber-800 uppercase">
                  <span>Watchlist · {shortRole(debriefTeamBrief.needsImprovementPlayer.roleTag)}</span>
                  <span className="font-mono">{debriefTeamBrief.needsImprovementPlayer.metric}</span>
                </div>
                <div className="text-[9px] font-semibold text-slate-900 truncate">
                  {debriefTeamBrief.needsImprovementPlayer.headline}
                </div>
              </div>
            )}
          </div>

          <div className="col-span-7 grid grid-cols-2 gap-1.5">
            <div className="rounded border border-slate-300 bg-slate-50 px-2 py-1 space-y-0.5">
              <div className="text-[8px] font-bold uppercase text-prism-hi">Team Worked</div>
              {topStrengths.slice(0, 2).map((w, i) => (
                <div key={i} className="text-[8.5px] text-slate-800 truncate">
                  <span className="font-semibold">+ {w.title}</span>
                  {w.metric ? ` (${w.metric})` : ""}
                </div>
              ))}
              {debriefTeamBrief.rotationVerdict && (
                <div className="text-[8px] text-slate-600 truncate">{debriefTeamBrief.rotationVerdict}</div>
              )}
            </div>
            <div className="rounded border border-slate-300 bg-slate-50 px-2 py-1 space-y-0.5">
              <div className="text-[8px] font-bold uppercase text-amber-800">Team Focus Next</div>
              {topFocusNext.slice(0, 2).map((f, i) => (
                <div key={i} className="text-[8.5px] text-slate-800 truncate">
                  <span className="font-semibold">! {f.title}</span>
                </div>
              ))}
              {debriefTeamBrief.utilityVerdict && (
                <div className="text-[8px] text-slate-600 truncate">{debriefTeamBrief.utilityVerdict}</div>
              )}
            </div>
          </div>
        </div>

        {/* Dense Player Cards Grid (Primary Focus of 1-Page Sheet) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[8.5px] font-bold uppercase tracking-wide text-slate-700 border-b border-slate-300 pb-0.5">
            <span>Roster Breakdown &amp; Roles ({focusLabel} · {playerCards.length} Players)</span>
            <span className="font-normal normal-case text-slate-500">
              DMG/Map · Trade% · Iso% · Rot/FB · No-Gun · Top Pro &amp; Fix
            </span>
          </div>
          <div className={`grid ${manyPlayers ? "grid-cols-3" : "grid-cols-2"} gap-1.5`}>
            {playerCards.map((pc) => (
              <div
                key={pc.playerId}
                className={`pr-card rounded border px-2 py-1.5 space-y-1 ${
                  pc.isStandout
                    ? "border-prism bg-prism/40"
                    : pc.needsFocus
                      ? "border-amber-500 bg-amber-50/40"
                      : "border-slate-300 bg-white"
                }`}
              >
                <div className="flex items-start justify-between gap-1">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="text-[10.5px] font-extrabold text-slate-950 truncate">{pc.ign}</span>
                      <span className={`px-1 py-[1px] rounded border text-[7.5px] font-mono font-bold ${roleBadgeClass(pc.roleTag)}`}>
                        {shortRole(pc.roleTag)}
                      </span>
                      {pc.isStandout && (
                        <span className="px-1 py-[1px] rounded bg-prism text-prism-ink text-[7px] font-mono font-bold">
                          MVP
                        </span>
                      )}
                      {pc.needsFocus && (
                        <span className="px-1 py-[1px] rounded bg-amber-700 text-white text-[7px] font-mono font-bold">
                          FOCUS
                        </span>
                      )}
                    </div>
                    <div className="text-[8px] text-slate-600 truncate">
                      {pc.maps}m{pc.topWeapon ? ` · ${pc.topWeapon}` : ""}
                      {pc.hillTimeSec > 0 ? ` · Hill ${fmtMmSs(pc.hillTimeSec)}` : ""}
                      {pc.avgTtkMs !== null ? ` · ${Math.round(pc.avgTtkMs)}ms` : ""}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0 leading-none">
                    <div className={`text-[11px] font-extrabold ${pc.rating >= 1.12 ? "text-prism-soft" : pc.rating < 0.9 ? "text-rose-700" : "text-slate-900"}`}>
                      {pc.rating.toFixed(2)}
                    </div>
                    <div className="text-[8px] text-slate-700 mt-0.5">
                      {pc.kills}/{pc.deaths} ({pc.kd.toFixed(2)})
                    </div>
                  </div>
                </div>

                {/* Dense 5-Stat Strip */}
                <div className="grid grid-cols-5 gap-1 text-[7.5px] font-mono tabular-nums bg-slate-100 rounded px-1 py-0.5 text-center">
                  <div>
                    <div className="text-slate-500">DMG</div>
                    <div className="font-bold text-slate-900">{pc.dmgPerMap}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">TRD</div>
                    <div className="font-bold text-emerald-700">{pc.trades} ({pc.deathsTradedPct ?? 0}%)</div>
                  </div>
                  <div>
                    <div className="text-slate-500">ISO</div>
                    <div className={`font-bold ${pc.untradedIsolatedPct >= 45 ? "text-rose-700" : "text-slate-900"}`}>
                      {pc.untradedIsolatedPct}%
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">{pc.rotTotal > 0 ? "LATE" : "FB/FD"}</div>
                    <div className="font-bold text-slate-900">
                      {pc.rotTotal > 0 ? `${pc.rotLatePct ?? 0}%` : `${pc.firstBloods}/${pc.firstDeaths}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">NG/SPR</div>
                    <div className="font-bold text-slate-900">{pc.noGunDeaths}/{pc.caughtSprintingPct}%</div>
                  </div>
                </div>

                {/* Top Pro + Top Con */}
                <div className="space-y-0.5 text-[8px]">
                  {pc.pros[0] && (
                    <div className="rounded bg-prism/10 border border-prism-hi px-1.5 py-0.5 text-prism-hi truncate">
                      <span className="font-bold">+ {pc.pros[0].title}</span>
                      {pc.pros[0].metric ? ` [${pc.pros[0].metric}]` : ""}
                    </div>
                  )}
                  {(pc.cons[0] || pc.focusNext[0]) && (
                    <div className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-amber-950 truncate">
                      <span className="font-bold">! {(pc.cons[0] ?? pc.focusNext[0]).title}</span>
                      {(pc.cons[0] ?? pc.focusNext[0]).metric ? ` [${(pc.cons[0] ?? pc.focusNext[0]).metric}]` : ""}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer Map Log Line */}
        {kind === "session" && sessionDebrief && sessionDebrief.mapByMap.length > 0 && (
          <div className="rounded border border-slate-300 bg-slate-50 px-2 py-1 text-[8px] font-mono text-slate-700 flex flex-wrap gap-x-3 gap-y-0.5">
            <span className="font-bold text-slate-900">MAPS:</span>
            {sessionDebrief.mapByMap.map((m) => (
              <span key={m.replayId}>
                {m.mapName} ({m.mode.toUpperCase()}){" "}
                <strong className={m.outcome === "W" ? "text-prism-soft" : m.outcome === "L" ? "text-rose-700" : "text-slate-700"}>
                  {m.outcome} {m.scoreLabel}
                </strong>
              </span>
            ))}
          </div>
        )}
      </div>
    );
  }

  // FULL COMPREHENSIVE COMPRESSED REPORT (2–3 Tight A4 Pages)
  return (
    <div className="print-report-sheet text-slate-900 bg-white space-y-2.5 text-[9.5px] leading-snug">
      {/* Page 1: Executive Header + Team Intelligence + Map/Match Tables */}
      <div className="space-y-2">
        <div className="flex items-start justify-between border-b-2 border-slate-900 pb-1.5">
          <div>
            <div className="text-[8px] font-bold uppercase tracking-wider text-prism-soft">
              PRISM · COMPREHENSIVE SCRIM &amp; MATCH DEBRIEF ({focusLabel} VS {oppLabel})
            </div>
            <h1 className="text-[15px] font-extrabold text-slate-950">{titleText}</h1>
            <div className="text-[9px] text-slate-600">{subtitleText}</div>
          </div>
          <div className="text-right font-mono shrink-0">
            <div className="text-[11px] font-extrabold text-slate-950">{debriefTeamBrief.verdictTitle}</div>
            <div className="text-[8px] text-slate-500">Generated {new Date().toLocaleString()}</div>
          </div>
        </div>

        {/* Team Strip + Mechanics */}
        <div className="grid grid-cols-6 gap-1.5">
          {[
            { k: "TEAM RATING", v: avgRatingDisplay, s: sessionDebrief?.kpis.ratingDelta !== undefined && sessionDebrief.kpis.ratingDelta !== null ? `${sessionDebrief.kpis.ratingDelta >= 0 ? "+" : ""}${sessionDebrief.kpis.ratingDelta.toFixed(2)} vs base` : "1.00 = lobby" },
            { k: "K/D (OPP)", v: `${debriefTeamBrief.teamKd.toFixed(2)} (${debriefTeamBrief.oppKd.toFixed(2)})`, s: kind === "session" && sessionDebrief ? `${sessionDebrief.kpis.kills}K / ${sessionDebrief.kpis.deaths}D` : `Trades ${debriefTeamBrief.teamTrades}` },
            { k: "DMG / MAP", v: `${Math.round(debriefTeamBrief.teamAdr)}`, s: `Opp ${Math.round(debriefTeamBrief.oppAdr)}` },
            { k: "HILL / MAP", v: fmtMmSs(hillPerMapSec), s: debriefTeamBrief.mapControlPct !== null ? `Ctrl ${debriefTeamBrief.mapControlPct}%` : "Map Control" },
            { k: "TRADED / ISO", v: `${debriefTeamBrief.deathsTradedPct}% / ${debriefTeamBrief.untradedIsolatedPct}%`, s: `Sprint ${debriefTeamBrief.caughtSprintingPct}% · NG ${debriefTeamBrief.noGunDeaths}` },
            { k: "MECHANICS", v: kind === "session" && sessionDebrief?.mechanics ? `${sessionDebrief.mechanics.slidesPerMap.toFixed(0)} sld / ${sessionDebrief.mechanics.jumpsPerMap.toFixed(0)} jmp` : "Combat Pace", s: kind === "session" && sessionDebrief?.mechanics?.avgTtkMs ? `${sessionDebrief.mechanics.avgTtkMs}ms TTK · ${sessionDebrief.mechanics.avgBulletsToKill ?? "—"} BTK` : `${debriefTeamBrief.operatorKills} OP kills` },
          ].map((b) => (
            <div key={b.k} className="rounded border border-slate-300 bg-slate-50 px-2 py-1">
              <div className="text-[7.5px] font-mono font-bold text-slate-500">{b.k}</div>
              <div className="text-[11px] font-extrabold font-mono text-slate-950 tabular-nums">{b.v}</div>
              <div className="text-[7.5px] text-slate-600 truncate">{b.s}</div>
            </div>
          ))}
        </div>

        {/* 4 Team Pillars in 1 Tight Row */}
        <div className="grid grid-cols-4 gap-1.5">
          <div className="pr-card rounded border border-slate-300 bg-white p-2 space-y-0.5">
            <div className="flex justify-between text-[8px] font-mono font-bold uppercase text-prism-hi">
              <span>Teamfight</span>
              <span>{debriefTeamBrief.teamKd.toFixed(2)} K/D</span>
            </div>
            <div className="text-[8.5px] font-mono text-slate-700">
              <div>Trades: {debriefTeamBrief.teamTrades} ({debriefTeamBrief.deathsTradedPct}%)</div>
              <div>Isolated: {debriefTeamBrief.untradedIsolatedPct}% · Sprint: {debriefTeamBrief.caughtSprintingPct}%</div>
              <div>No-Gun Deaths: {debriefTeamBrief.noGunDeaths}</div>
            </div>
          </div>

          <div className="pr-card rounded border border-slate-300 bg-white p-2 space-y-0.5">
            <div className="flex justify-between text-[8px] font-mono font-bold uppercase text-amber-800">
              <span>Rotations</span>
              <span>{debriefTeamBrief.rotFasterPct !== null ? `${debriefTeamBrief.rotFasterPct}% faster` : "N/A"}</span>
            </div>
            <div className="text-[8.5px] font-mono text-slate-700">
              <div>1st: {fmtOffset(debriefTeamBrief.teamAvg1stArrivalSec)} vs {fmtOffset(debriefTeamBrief.oppAvg1stArrivalSec)}</div>
              <div>3rd: {fmtOffset(debriefTeamBrief.teamAvg3rdArrivalSec)} vs {fmtOffset(debriefTeamBrief.oppAvg3rdArrivalSec)}</div>
              <div>Late: {debriefTeamBrief.rotLatePct ?? 0}% · Died: {debriefTeamBrief.rotDiedPct ?? 0}%</div>
            </div>
          </div>

          <div className="pr-card rounded border border-slate-300 bg-white p-2 space-y-0.5">
            <div className="flex justify-between text-[8px] font-mono font-bold uppercase text-orange-800">
              <span>Utility</span>
              <span>{debriefTeamBrief.utilityPressurePct}% eff</span>
            </div>
            <div className="text-[8.5px] font-mono text-slate-700">
              <div>Throws: {debriefTeamBrief.utilityThrowsPerMap}/m (Opp {debriefTeamBrief.oppUtilityThrowsPerMap})</div>
              <div>Void: {debriefTeamBrief.utilityVoidPct}% (Opp {debriefTeamBrief.oppUtilityVoidPct}%)</div>
              <div>OP: {debriefTeamBrief.operatorKills}K / {debriefTeamBrief.operatorWasted} wst · {debriefTeamBrief.trophyIntercepts} Trph</div>
            </div>
          </div>

          <div className="pr-card rounded border border-slate-300 bg-white p-2 space-y-0.5">
            <div className="flex justify-between text-[8px] font-mono font-bold uppercase text-sky-800">
              <span>Map &amp; Mode</span>
              <span>{debriefTeamBrief.mapControlPct !== null ? `${debriefTeamBrief.mapControlPct}% ctrl` : "—"}</span>
            </div>
            <div className="text-[8.5px] font-mono text-slate-700">
              <div>Footprint: {debriefTeamBrief.mapControlPct ?? "—"}% vs {debriefTeamBrief.oppMapControlPct ?? "—"}%</div>
              {debriefTeamBrief.spawnFavorPct !== null && <div>HP Spawns: {debriefTeamBrief.spawnFavorPct}% favor</div>}
              {(debriefTeamBrief.firstBloodsFor > 0 || debriefTeamBrief.firstBloodsAgainst > 0) && (
                <div>S&amp;D FB: {debriefTeamBrief.firstBloodsFor}-{debriefTeamBrief.firstBloodsAgainst}</div>
              )}
              {debriefTeamBrief.livesUsedFor !== null && (
                <div>Ctrl Lives: {debriefTeamBrief.livesUsedFor}/{debriefTeamBrief.livesUsedAgainst ?? "—"}</div>
              )}
            </div>
          </div>
        </div>

        {/* Standout + Watchlist + Rotation/Utility Verdicts */}
        <div className="grid grid-cols-2 gap-1.5">
          {debriefTeamBrief.standoutPlayer && (
            <div className="pr-card rounded border border-prism bg-prism/10 px-2.5 py-1.5">
              <div className="flex justify-between text-[8px] font-bold uppercase text-prism-hi">
                <span>Standout MVP · {debriefTeamBrief.standoutPlayer.roleTag}</span>
                <span className="font-mono">{debriefTeamBrief.standoutPlayer.metric}</span>
              </div>
              <div className="text-[10px] font-bold text-slate-950">{debriefTeamBrief.standoutPlayer.headline}</div>
              <div className="text-[8.5px] text-slate-700">{debriefTeamBrief.standoutPlayer.detail}</div>
            </div>
          )}
          {debriefTeamBrief.needsImprovementPlayer && (
            <div className="pr-card rounded border border-amber-400 bg-amber-50 px-2.5 py-1.5">
              <div className="flex justify-between text-[8px] font-bold uppercase text-amber-800">
                <span>Focus Watchlist · {debriefTeamBrief.needsImprovementPlayer.roleTag}</span>
                <span className="font-mono">{debriefTeamBrief.needsImprovementPlayer.metric}</span>
              </div>
              <div className="text-[10px] font-bold text-slate-950">{debriefTeamBrief.needsImprovementPlayer.headline}</div>
              <div className="text-[8.5px] text-slate-700">{debriefTeamBrief.needsImprovementPlayer.detail}</div>
            </div>
          )}
        </div>

        {/* 9-Factor Rating Strip (Session) */}
        {kind === "session" && sessionDebrief && (
          <div className="rounded border border-slate-300 bg-slate-50 px-2 py-1 space-y-1">
            <div className="flex justify-between text-[8px] text-slate-700">
              <span><strong>Session Verdict:</strong> {sessionDebrief.verdict.summaryLine}</span>
              {debriefTeamBrief.rotationVerdict && <span className="font-mono">{debriefTeamBrief.rotationVerdict}</span>}
            </div>
            <div className="grid grid-cols-9 gap-1 text-center font-mono text-[8px]">
              {(
                [
                  ["Kills", sessionDebrief.kpis.ratingFactors.kills],
                  ["DMG", sessionDebrief.kpis.ratingFactors.dmg],
                  ["Surv", sessionDebrief.kpis.ratingFactors.surv],
                  ["Ast", sessionDebrief.kpis.ratingFactors.assists],
                  ["Trades", sessionDebrief.kpis.ratingFactors.trades],
                  ["Obj", sessionDebrief.kpis.ratingFactors.obj],
                  ["Open", sessionDebrief.kpis.ratingFactors.open],
                  ["Util", sessionDebrief.kpis.ratingFactors.util],
                  ["Rot", sessionDebrief.kpis.ratingFactors.rot],
                ] as const
              ).map(([lbl, v]) => (
                <div key={lbl} className="rounded border border-slate-200 bg-white py-0.5">
                  <div className="text-slate-500 text-[7px]">{lbl}</div>
                  <div className={`font-bold ${v >= 1.15 ? "text-prism-soft" : v < 0.88 ? "text-rose-700" : "text-slate-900"}`}>
                    {v.toFixed(2)}×
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 3-Column Diagnostics Matrix */}
        <div className="grid grid-cols-3 gap-1.5">
          <div className="pr-card rounded border border-slate-300 bg-white p-2 space-y-1">
            <div className="text-[8.5px] font-bold uppercase text-prism-hi">What Worked &amp; Team Strengths</div>
            {topStrengths.map((w, i) => (
              <div key={i} className="text-[8.5px] border-b border-slate-100 pb-0.5 last:border-0">
                <div className="font-semibold text-slate-900">+ {w.title} {w.metric ? `(${w.metric})` : ""}</div>
                <div className="text-slate-600">{w.detail}</div>
              </div>
            ))}
            {debriefTeamBrief.teamStrengths.map((s, i) => (
              <div key={`ts-${i}`} className="text-[8.5px] text-prism-hi">
                <span className="font-semibold">+ {s.title}:</span> {s.detail}
              </div>
            ))}
          </div>

          <div className="pr-card rounded border border-slate-300 bg-white p-2 space-y-1">
            <div className="text-[8.5px] font-bold uppercase text-amber-800">Focus Next &amp; Team Leaks</div>
            {topFocusNext.map((f, i) => (
              <div key={i} className="text-[8.5px] border-b border-slate-100 pb-0.5 last:border-0">
                <div className="font-semibold text-slate-900">! {f.title} {f.metric ? `(${f.metric})` : ""}</div>
                <div className="text-slate-600">{f.detail}</div>
              </div>
            ))}
            {debriefTeamBrief.teamLeaks.map((l, i) => (
              <div key={`tl-${i}`} className="text-[8.5px] text-rose-900">
                <span className="font-semibold">! {l.title}:</span> {l.detail}
              </div>
            ))}
          </div>

          <div className="pr-card rounded border border-slate-300 bg-white p-2 space-y-1">
            <div className="text-[8.5px] font-bold uppercase text-slate-800">Deaths, Duels &amp; Hill Zones</div>
            {kind === "session" && sessionDebrief ? (
              <div className="space-y-1 text-[8px] font-mono">
                {sessionDebrief.whyYouDied.rows.slice(0, 5).map((r) => (
                  <div key={r.key} className="flex justify-between">
                    <span className="text-slate-700 truncate">{r.label}</span>
                    <span className="font-bold text-slate-900">{r.count} ({r.pct}%)</span>
                  </div>
                ))}
                <div className="border-t border-slate-200 pt-1">
                  {sessionDebrief.yourFights.duels.map((d) => (
                    <div key={d.bucket} className="flex justify-between">
                      <span>{d.bucket} duels</span>
                      <span className="font-bold">{d.wins}-{d.losses} ({d.winPct}%)</span>
                    </div>
                  ))}
                </div>
                {sessionDebrief.hillPositioning && (
                  <div className="border-t border-slate-200 pt-1 flex justify-between text-sky-800 font-bold">
                    <span>Hill On/Edge/Away</span>
                    <span>{sessionDebrief.hillPositioning.onPct}% / {sessionDebrief.hillPositioning.edge8mPct}% / {sessionDebrief.hillPositioning.awayPct}%</span>
                  </div>
                )}
              </div>
            ) : matchDebrief ? (
              <div className="space-y-1 text-[8px]">
                <div className="font-bold text-slate-700">Key Turning Points:</div>
                {matchDebrief.keyMoments.slice(0, 5).map((m, idx) => (
                  <div key={idx} className="text-slate-700">
                    <span className="font-mono font-bold text-prism-soft">[{m.timeLabel}]</span> {m.title}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        {/* Map-by-Map Table (Session) or Leaderboard + Utility (Single Match) */}
        {kind === "session" && sessionDebrief && sessionDebrief.mapByMap.length > 0 && (
          <div className="rounded border border-slate-300 bg-white overflow-hidden">
            <div className="bg-slate-100 px-2 py-1 text-[8.5px] font-bold uppercase text-slate-800 border-b border-slate-300">
              Map-by-Map Breakdown &amp; Rotation Timing
            </div>
            <table className="w-full text-[8px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-300 text-slate-600 font-mono">
                  <th className="py-1 px-2">Map</th>
                  <th className="py-1 px-1.5">Mode</th>
                  <th className="py-1 px-1.5">Score</th>
                  <th className="py-1 px-1.5 text-right">MR</th>
                  <th className="py-1 px-1.5 text-right">K/D</th>
                  <th className="py-1 px-1.5 text-right">DMG</th>
                  <th className="py-1 px-1.5 text-right">Hill/ADR</th>
                  <th className="py-1 px-2">Rotations / Factors</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-mono tabular-nums">
                {sessionDebrief.mapByMap.map((m) => (
                  <tr key={m.replayId}>
                    <td className="py-1 px-2 font-sans font-semibold text-slate-900">{m.mapName}</td>
                    <td className="py-1 px-1.5 font-sans text-slate-700">{m.mode.toUpperCase()}</td>
                    <td className={`py-1 px-1.5 font-bold ${m.outcome === "W" ? "text-prism-soft" : m.outcome === "L" ? "text-rose-700" : "text-slate-700"}`}>
                      {m.outcome} {m.scoreLabel}
                    </td>
                    <td className="py-1 px-1.5 text-right font-bold">{m.rating.toFixed(2)}</td>
                    <td className="py-1 px-1.5 text-right">{m.kills}/{m.deaths}</td>
                    <td className="py-1 px-1.5 text-right">{m.damage}</td>
                    <td className="py-1 px-1.5 text-right">
                      {m.hillTimeSec !== null ? fmtMmSs(m.hillTimeSec) : m.sndAdr ?? "—"}
                    </td>
                    <td className="py-1 px-2 text-[7.5px] font-sans text-slate-700">
                      {m.totalRotations > 0 && (
                        <span className="mr-1.5 font-mono">
                          Rot {m.totalRotations - m.lateCount}/{m.totalRotations} on time
                        </span>
                      )}
                      {m.strongestFactor && <span className="text-prism-soft mr-1">+{m.strongestFactor}</span>}
                      {m.weakestFactor && <span className="text-rose-700">-{m.weakestFactor}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {kind === "match" && matchDebrief && (
          <div className="grid grid-cols-12 gap-1.5">
            <div className="col-span-7 rounded border border-slate-300 bg-white overflow-hidden">
              <div className="bg-slate-100 px-2 py-1 text-[8px] font-bold uppercase text-slate-800 border-b border-slate-300">
                Match Rating Leaderboard (1.00 = Lobby Avg)
              </div>
              <table className="w-full text-[8px] text-left font-mono">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th className="py-0.5 px-1.5">#</th>
                    <th className="py-0.5 px-1.5 font-sans">Player</th>
                    <th className="py-0.5 px-1 text-right">Eff K/D</th>
                    <th className="py-0.5 px-1 text-right">Gun</th>
                    <th className="py-0.5 px-1 text-right">Obj</th>
                    <th className="py-0.5 px-1.5 text-right">MR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {matchDebrief.ratingSummary.players.map((rp) => (
                    <tr key={rp.playerId}>
                      <td className="py-0.5 px-1.5 text-slate-500">{rp.rank}</td>
                      <td className={`py-0.5 px-1.5 font-sans font-semibold ${rp.team === matchDebrief.focusTeam ? "text-prism-hi" : "text-rose-800"}`}>
                        {rp.ign}
                      </td>
                      <td className="py-0.5 px-1 text-right">{rp.effectiveKills}/{rp.deaths}</td>
                      <td className="py-0.5 px-1 text-right">{rp.components.gunfight.toFixed(2)}</td>
                      <td className="py-0.5 px-1 text-right">{rp.components.objective.toFixed(2)}</td>
                      <td className="py-0.5 px-1.5 text-right font-bold">{rp.rating.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {utilityAnalysis && (
              <div className="col-span-5 rounded border border-slate-300 bg-white overflow-hidden">
                <div className="bg-slate-100 px-2 py-1 text-[8px] font-bold uppercase text-slate-800 border-b border-slate-300">
                  Utility &amp; Operator Prop Usage
                </div>
                <table className="w-full text-[7.5px] text-left font-mono">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      <th className="py-0.5 px-1.5 font-sans">Player</th>
                      <th className="py-0.5 px-1 text-right">Prop</th>
                      <th className="py-0.5 px-1 text-right">Util</th>
                      <th className="py-0.5 px-1.5 text-right">OP K</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...utilityAnalysis.players]
                      .sort((a, b) => (b.propScore ?? 0) - (a.propScore ?? 0))
                      .slice(0, 10)
                      .map((u) => (
                        <tr key={u.playerId}>
                          <td className="py-0.5 px-1.5 font-sans truncate max-w-[90px]">{u.ign}</td>
                          <td className="py-0.5 px-1 text-right font-bold">{u.propScore ?? 0}</td>
                          <td className="py-0.5 px-1 text-right">{u.lethalTacticalTotal ?? u.throwsTotal}</td>
                          <td className="py-0.5 px-1.5 text-right">{u.operatorKills ?? 0}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Page 2+: Full Individual Roster Debriefs */}
      {playerCards.length > 0 && (
        <div className="pr-page-break space-y-2">
          <div className="flex items-center justify-between border-b-2 border-slate-900 pb-1 [break-after:avoid]">
            <div>
              <h2 className="text-[12px] font-extrabold text-slate-950 uppercase">
                Full Roster Individual Debriefs — Roles, Telemetry, Pros, Cons &amp; Drills ({focusLabel} · {playerCards.length})
              </h2>
            </div>
            <span className="text-[8px] font-mono text-slate-500">All players · Zero POV switching required</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {playerCards.map((pc) => (
              <div
                key={pc.playerId}
                className={`pr-card rounded border p-2 space-y-1.5 ${
                  pc.isStandout
                    ? "border-prism bg-prism/30"
                    : pc.needsFocus
                      ? "border-amber-500 bg-amber-50/30"
                      : "border-slate-300 bg-white"
                }`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="text-[11px] font-extrabold text-slate-950">{pc.ign}</span>
                      <span className={`px-1.5 py-[1px] rounded border text-[7.5px] font-mono font-bold ${roleBadgeClass(pc.roleTag)}`}>
                        {pc.roleTag.toUpperCase()}
                      </span>
                      {pc.isStandout && (
                        <span className="px-1 py-[1px] rounded bg-prism text-prism-ink text-[7px] font-mono font-bold">
                          STANDOUT
                        </span>
                      )}
                      {pc.needsFocus && (
                        <span className="px-1 py-[1px] rounded bg-amber-700 text-white text-[7px] font-mono font-bold">
                          FOCUS TARGET
                        </span>
                      )}
                    </div>
                    <div className="text-[8px] text-slate-600">
                      {pc.maps} map{pc.maps > 1 ? "s" : ""}
                      {pc.topWeapon ? ` · ${pc.topWeapon}` : ""}
                      {pc.hillTimeSec > 0 ? ` · Hill ${fmtMmSs(pc.hillTimeSec)}/m` : ""}
                      {pc.avgTtkMs !== null ? ` · ${Math.round(pc.avgTtkMs)}ms TTK` : ""}
                      {` · ${pc.slides} sld / ${pc.jumps} jmp`}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0 leading-tight">
                    <div className={`text-[12px] font-extrabold ${pc.rating >= 1.12 ? "text-prism-soft" : pc.rating < 0.9 ? "text-rose-700" : "text-slate-950"}`}>
                      {pc.rating.toFixed(2)} MR
                    </div>
                    <div className="text-[8.5px] text-slate-700">
                      {pc.kills}/{pc.deaths}/{pc.assists} ({pc.kd.toFixed(2)})
                    </div>
                  </div>
                </div>

                {/* Full 6-Cell Stat Strip */}
                <div className="grid grid-cols-6 gap-1 text-[7.5px] font-mono tabular-nums bg-slate-100 rounded px-1 py-1 text-center">
                  <div>
                    <div className="text-slate-500">DMG/M</div>
                    <div className="font-bold">{pc.dmgPerMap}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">TRD</div>
                    <div className="font-bold text-emerald-700">{pc.trades} ({pc.deathsTradedPct ?? 0}%)</div>
                  </div>
                  <div>
                    <div className="text-slate-500">ISO</div>
                    <div className={`font-bold ${pc.untradedIsolatedPct >= 45 ? "text-rose-700" : ""}`}>{pc.untradedIsolatedPct}%</div>
                  </div>
                  <div>
                    <div className="text-slate-500">UTIL</div>
                    <div className="font-bold">{pc.utilityPressurePct !== null ? `${pc.utilityPressurePct}%` : "—"} ({pc.utilityThrows})</div>
                  </div>
                  <div>
                    <div className="text-slate-500">{pc.rotTotal > 0 ? "LATE" : "FB/FD"}</div>
                    <div className="font-bold">{pc.rotTotal > 0 ? `${pc.rotLatePct ?? 0}%` : `${pc.firstBloods}/${pc.firstDeaths}`}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">SPR/NG</div>
                    <div className="font-bold">{pc.caughtSprintingPct}% / {pc.noGunDeaths}</div>
                  </div>
                </div>

                <div className="text-[7.5px] font-mono text-slate-600 flex justify-between">
                  <span>Duels &lt;10m: <strong>{pc.duels.closePct ?? "—"}%</strong> · 10–25m: <strong>{pc.duels.midPct ?? "—"}%</strong> · &gt;25m: <strong>{pc.duels.longPct ?? "—"}%</strong></span>
                  {pc.mapControlPct !== null && <span>Ctrl: <strong>{pc.mapControlPct}%</strong></span>}
                </div>

                {/* All Pros & What Worked */}
                <div className="space-y-0.5">
                  <div className="text-[7.5px] font-mono font-bold uppercase text-prism-hi">Pros &amp; What Worked</div>
                  {pc.pros.map((item, idx) => (
                    <div key={idx} className="rounded border border-prism-hi bg-prism/70 px-1.5 py-0.5 text-[8px]">
                      <div className="flex justify-between gap-1 font-semibold text-prism-hi">
                        <span>+ {item.title}</span>
                        {item.metric && <span className="font-mono shrink-0">{item.metric}</span>}
                      </div>
                      <div className="text-slate-700 leading-tight">{item.detail}</div>
                    </div>
                  ))}
                </div>

                {/* All Cons & Focus Next Drills */}
                <div className="space-y-0.5">
                  <div className="text-[7.5px] font-mono font-bold uppercase text-amber-800">Cons &amp; Focus Next Drills</div>
                  {(() => {
                    const seen = new Set<string>();
                    const merged = [...pc.cons, ...pc.focusNext].filter((it) => {
                      const k = `${it.title}|${it.metric ?? ""}`;
                      if (seen.has(k)) return false;
                      seen.add(k);
                      return true;
                    });
                    return merged.slice(0, 5).map((item, idx) => (
                      <div key={idx} className="rounded border border-amber-200 bg-amber-50/70 px-1.5 py-0.5 text-[8px]">
                        <div className="flex justify-between gap-1 font-semibold text-amber-950">
                          <span>! {item.title}</span>
                          <span className="font-mono shrink-0">
                            {item.metric ?? ""}
                            {item.clip ? ` [${item.clip.mapName} @${item.clip.timeLabel}]` : ""}
                          </span>
                        </div>
                        <div className="text-slate-700 leading-tight">{item.detail}</div>
                      </div>
                    ));
                  })()}
                </div>
              </div>
            ))}
          </div>

          {/* Saved Reviews Footer (if any) */}
          {reviews.length > 0 && (
            <div className="pr-card rounded border border-slate-300 bg-slate-50 p-2 space-y-1">
              <div className="text-[8.5px] font-bold uppercase text-slate-800">
                Saved Coach &amp; Player Reviews ({reviews.length})
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {reviews.map((rev) => (
                  <div key={rev.id} className="rounded border border-slate-200 bg-white px-2 py-1 text-[8px]">
                    <div className="flex justify-between font-semibold text-slate-900">
                      <span>{rev.reviewerName}</span>
                      <span className="font-mono text-amber-700">
                        {rev.stars}★ (C{rev.comms} TW{rev.teamwork} M{rev.mental} A{rev.aim})
                      </span>
                    </div>
                    {rev.notes && <div className="text-slate-600 mt-0.5">{rev.notes}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
