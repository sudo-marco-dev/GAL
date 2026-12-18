import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  MatchDebrief,
  RosterPlayerDebriefCard,
  SessionDebriefResult,
  UtilityAnalysis,
} from "@codm/analytics";

export type PdfReportPreset = "one_page" | "full";
export type ReportExportFormat = "pdf" | "png";

export interface RenderHtmlOptions {
  forImage?: boolean;
  chunked?: boolean;
}

export interface PngChunkItem {
  index: number;
  total: number;
  title: string;
  filename: string;
  width: number;
  height: number;
  mimeType: "image/png";
  base64: string;
}

export interface PdfReportInput {
  preset: PdfReportPreset;
  kind: "session" | "match";
  sessionDebrief?: SessionDebriefResult | null;
  sessionMeta?: {
    sessionKey: string;
    label: string;
    date: string;
    opponent: string | null;
    mapCount: number;
  } | null;
  reviews?: Array<{
    reviewerName: string;
    stars: number;
    comms: number;
    teamwork: number;
    mental: number;
    aim: number;
    notes: string | null;
  }>;
  matchDebrief?: MatchDebrief | null;
  utilityAnalysis?: UtilityAnalysis | null;
}

function esc(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtMmSs(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function fmtOffset(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  return `${sec > 0 ? "+" : ""}${sec.toFixed(1)}s`;
}

function roleColors(roleTag: string): { bg: string; border: string; text: string; short: string } {
  const r = roleTag.toLowerCase();
  if (r.includes("slayer")) {
    return { bg: "rgba(244,63,94,0.16)", border: "rgba(251,113,133,0.45)", text: "#fda4af", short: "SLAYER" };
  }
  if (r.includes("anchor")) {
    return { bg: "rgba(56,189,248,0.16)", border: "rgba(56,189,248,0.45)", text: "#7dd3fc", short: "HILL ANCHOR" };
  }
  if (r.includes("entry")) {
    return { bg: "rgba(245,158,11,0.16)", border: "rgba(251,191,36,0.45)", text: "#fcd34d", short: "ENTRY" };
  }
  if (r.includes("support") || r.includes("utility")) {
    return { bg: "rgba(16,185,129,0.16)", border: "rgba(52,211,153,0.45)", text: "#6ee7b7", short: "SUPPORT" };
  }
  return { bg: "rgba(148,163,184,0.16)", border: "rgba(148,163,184,0.40)", text: "#cbd5e1", short: "FLEX" };
}

function buildInlineDuelBarSvg(duels: RosterPlayerDebriefCard["duels"]): string {
  const items = [
    { label: "<10m", pct: duels.closePct },
    { label: "10-25m", pct: duels.midPct },
    { label: ">25m", pct: duels.longPct },
  ];
  return `<div class="duel-bars">${items
    .map((it) => {
      const p = it.pct ?? 0;
      const color = it.pct === null ? "#334155" : p >= 55 ? "#2dd4bf" : p <= 40 ? "#fb7185" : "#fbbf24";
      return `<div class="duel-item">
        <span class="duel-lbl">${esc(it.label)}</span>
        <span class="duel-track"><span class="duel-fill" style="width:${Math.max(4, Math.min(100, p))}%;background:${color}"></span></span>
        <span class="duel-val" style="color:${color}">${it.pct !== null ? `${it.pct}%` : "—"}</span>
      </div>`;
    })
    .join("")}</div>`;
}

export function buildPdfFilename(
  input: PdfReportInput,
  ext: ReportExportFormat = "pdf",
): string {
  const team =
    input.kind === "session"
      ? input.sessionDebrief?.focusTeamLabel
      : input.matchDebrief?.focusTeamLabel;
  const opp =
    input.kind === "session"
      ? input.sessionDebrief?.opponentTeamLabel
      : input.matchDebrief?.opponentTeamLabel;
  const label =
    input.kind === "session"
      ? input.sessionMeta?.date ?? input.sessionMeta?.label ?? "scrim"
      : `${input.matchDebrief?.mapName ?? "match"}-${input.matchDebrief?.mode ?? ""}`;
  const suffix = input.preset === "one_page" ? "1Page" : "Full";
  const clean = `${team ?? "Team"}-vs-${opp ?? "Opp"}-${label}-${suffix}-Debrief`
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${clean || "debrief-report"}.${ext}`;
}

export function renderDebriefPdfHtml(
  input: PdfReportInput,
  opts: RenderHtmlOptions = {},
): string {
  const isSession = input.kind === "session";
  const sess = input.sessionDebrief;
  const match = input.matchDebrief;
  const tb = isSession ? sess?.teamBrief : match?.teamBrief;
  if (!tb) {
    throw new Error("Missing debrief data to render PDF");
  }

  const cards = (isSession ? sess?.playerCards : match?.playerCards) ?? [];
  const focusLabel = (isSession ? sess?.focusTeamLabel : match?.focusTeamLabel) ?? tb.focusTeamLabel;
  const oppLabel = (isSession ? sess?.opponentTeamLabel : match?.opponentTeamLabel) ?? tb.opponentTeamLabel;
  const reviews = input.reviews ?? [];

  const titleText = isSession
    ? input.sessionMeta?.label ?? `${focusLabel} vs ${oppLabel} Scrim Debrief`
    : match?.headline ?? `${focusLabel} vs ${oppLabel} Match Debrief`;

  const subtitleText =
    isSession && sess
      ? `${input.sessionMeta?.date ?? ""} · ${sess.mapsCount} Maps (${sess.wins}W–${sess.losses}L${sess.draws ? `–${sess.draws}D` : ""}) · Focus: ${sess.focusIgn}`
      : match
        ? `${match.mapName} · Duration ${fmtMmSs(Math.round(match.durationMs / 1000))} · Custom Competitive`
        : "";

  const avgRatingDisplay =
    isSession && sess
      ? sess.kpis.rating.toFixed(2)
      : cards.length > 0
        ? (cards.reduce((s, p) => s + p.rating, 0) / cards.length).toFixed(2)
        : "1.00";

  const hillPerMapSec = isSession
    ? sess?.kpis.hillTimeSecPerMap ?? null
    : match?.quickFacts.hillTimeSec !== undefined
      ? Number(match.quickFacts.hillTimeSec)
      : null;

  const strengths = isSession
    ? sess?.whatWorked ?? []
    : (match?.whatWorked ?? []).map((w) => ({ title: w.title, detail: w.detail, metric: w.metric }));

  const focusNext = isSession
    ? (sess?.focusNext ?? []).map((f) => ({ title: f.title, detail: f.tip, metric: f.metricText }))
    : (match?.toFix ?? []).map((f) => ({ title: f.title, detail: f.detail, metric: f.metric }));

  const styles = `
    @page { size: A4 portrait; margin: 0; background: #0b0d11; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      background: #0b0d11;
      color: #f1f5f9;
      font-family: "Segoe UI", "Inter", system-ui, -apple-system, sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
      line-height: 1.32;
    }
    .mono { font-family: "Cascadia Mono", "Consolas", "SFMono-Regular", ui-monospace, monospace; font-variant-numeric: tabular-nums; }
    .sheet-one {
      width: 794px;
      height: 1122px;
      padding: 18px 20px;
      background: #0b0d11;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 9px;
      overflow: hidden;
    }
    .sheet-page {
      width: 794px;
      min-height: 1122px;
      padding: 18px 20px;
      background: #0b0d11;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .page-break { break-before: page; page-break-before: always; }
    .png-chunk {
      width: 794px;
      padding: 18px 20px;
      background: #0b0d11;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    ${
      opts.forImage || opts.chunked
        ? `html, body { width: 794px; margin: 0; overflow: hidden; background: #0b0d11; }
           body { display: flex; flex-direction: column; gap: 28px; }
           .sheet-page { min-height: auto; padding-bottom: 18px; }
           .sheet-page + .sheet-page { padding-top: 6px; }`
        : ""
    }
    .hdr {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      border-bottom: 1.5px solid rgba(45, 212, 191, 0.35);
      padding-bottom: 8px;
    }
    .kicker { font-size: 9px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #2dd4bf; }
    .h1 { font-size: 17px; font-weight: 800; color: #f8fafc; margin-top: 2px; }
    .sub { font-size: 10.5px; color: #94a3b8; margin-top: 2px; }
    .hdr-right { text-align: right; shrink: 0; }
    .verdict-pill { font-size: 13px; font-weight: 800; color: #f8fafc; }
    .stamp { font-size: 9px; color: #64748b; margin-top: 2px; }
    .kpi-grid-6 { display: grid; grid-template-columns: repeat(6, 1fr); gap: 7px; }
    .kpi-card {
      background: #12161d;
      border: 1px solid rgba(255,255,255,0.09);
      border-radius: 6px;
      padding: 7px 9px;
    }
    .kpi-lbl { font-size: 8.5px; font-weight: 700; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-val { font-size: 16.5px; font-weight: 800; margin-top: 2px; color: #f8fafc; }
    .kpi-sub { font-size: 8.5px; color: #94a3b8; margin-top: 1px; }
    .card {
      background: #12161d;
      border: 1px solid rgba(255,255,255,0.09);
      border-radius: 6px;
      padding: 8px 10px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .card-inset {
      background: #171c25;
      border: 1px solid rgba(255,255,255,0.07);
      border-radius: 5px;
      padding: 6px 8px;
    }
    .syn-grid { display: grid; grid-template-columns: 5fr 7fr; gap: 8px; }
    .spotlight-teal { background: rgba(20,184,166,0.10); border: 1px solid rgba(45,212,191,0.38); border-radius: 6px; padding: 7px 9px; }
    .spotlight-amber { background: rgba(245,158,11,0.10); border: 1px solid rgba(251,191,36,0.38); border-radius: 6px; padding: 7px 9px; }
    .roster-wrap { flex: 1; display: flex; flex-direction: column; min-height: 0; gap: 6px; }
    .roster-hdr {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #cbd5e1;
      border-bottom: 1px solid rgba(255,255,255,0.10);
      padding-bottom: 4px;
    }
    .roster-grid-one {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      grid-auto-rows: 1fr;
      gap: 8px;
      min-height: 0;
    }
    .roster-grid-3 { grid-template-columns: repeat(3, 1fr); }
    .player-card {
      background: #12161d;
      border: 1px solid rgba(255,255,255,0.10);
      border-radius: 7px;
      padding: 9px 11px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 6px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .player-card.standout { border-color: rgba(45,212,191,0.55); background: linear-gradient(180deg, rgba(20,184,166,0.08) 0%, #12161d 45%); }
    .player-card.watch { border-color: rgba(251,191,36,0.50); background: linear-gradient(180deg, rgba(245,158,11,0.08) 0%, #12161d 45%); }
    .pc-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 6px; }
    .pc-ign { font-size: 13.5px; font-weight: 800; color: #f8fafc; }
    .badge {
      display: inline-block;
      padding: 1.5px 6px;
      border-radius: 4px;
      border: 1px solid transparent;
      font-size: 8.5px;
      font-weight: 800;
      letter-spacing: 0.03em;
      vertical-align: middle;
    }
    .pc-sub { font-size: 9.5px; color: #94a3b8; margin-top: 2px; }
    .pc-rating { text-align: right; shrink: 0; }
    .pc-mr { font-size: 15px; font-weight: 800; line-height: 1.1; }
    .pc-kda { font-size: 10px; color: #cbd5e1; margin-top: 2px; }
    .stat-strip-5 {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 4px;
      background: #171c25;
      border: 1px solid rgba(255,255,255,0.06);
      border-radius: 5px;
      padding: 4px 5px;
      text-align: center;
    }
    .stat-strip-6 {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 4px;
      background: #171c25;
      border: 1px solid rgba(255,255,255,0.06);
      border-radius: 5px;
      padding: 4px 5px;
      text-align: center;
    }
    .st-k { font-size: 7.5px; color: #94a3b8; text-transform: uppercase; }
    .st-v { font-size: 10.5px; font-weight: 700; color: #f1f5f9; margin-top: 1px; }
    .duel-bars { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; align-items: center; }
    .duel-item { display: flex; align-items: center; gap: 4px; font-size: 8.5px; }
    .duel-lbl { color: #94a3b8; width: 34px; shrink: 0; }
    .duel-track { flex: 1; height: 5px; border-radius: 999px; background: #1e293b; overflow: hidden; display: inline-block; }
    .duel-fill { display: block; height: 100%; border-radius: 999px; }
    .duel-val { font-weight: 700; font-family: ui-monospace, monospace; width: 24px; text-align: right; }
    .fb-stack { display: flex; flex-direction: column; gap: 4px; }
    .fb-pro {
      background: rgba(20,184,166,0.09);
      border-left: 3px solid #2dd4bf;
      border-radius: 0 4px 4px 0;
      padding: 4px 7px;
      font-size: 9.5px;
      color: #ccfbf1;
    }
    .fb-con {
      background: rgba(245,158,11,0.09);
      border-left: 3px solid #fbbf24;
      border-radius: 0 4px 4px 0;
      padding: 4px 7px;
      font-size: 9.5px;
      color: #fef3c7;
    }
    .fb-title { font-weight: 700; display: flex; justify-content: space-between; gap: 6px; }
    .fb-detail { color: #cbd5e1; font-size: 8.8px; margin-top: 1px; line-height: 1.25; }
    .maps-footer {
      background: #12161d;
      border: 1px solid rgba(255,255,255,0.09);
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 9.5px;
      display: flex;
      flex-wrap: wrap;
      gap: 6px 14px;
      align-items: center;
    }
    .pillars-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .diag-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .factors-9 { display: grid; grid-template-columns: repeat(9, 1fr); gap: 5px; }
    table { width: 100%; border-collapse: collapse; font-size: 9.5px; }
    th { text-align: left; padding: 5px 7px; color: #94a3b8; font-weight: 700; border-bottom: 1px solid rgba(255,255,255,0.12); background: #171c25; font-size: 8.5px; text-transform: uppercase; }
    td { padding: 4.5px 7px; border-bottom: 1px solid rgba(255,255,255,0.06); color: #e2e8f0; }
    .teal { color: #2dd4bf; } .emerald { color: #34d399; } .amber { color: #fbbf24; } .rose { color: #fb7185; } .sky { color: #38bdf8; } .muted { color: #94a3b8; }
  `;

  if (input.preset === "one_page") {
    const use3Cols = !opts.chunked && cards.length >= 7;
    const rowsCap = opts.chunked ? 2 : cards.length >= 7 ? 1 : 2;
    const headerBlock = `
    <div class="hdr">
      <div>
        <div class="kicker">CODM TACTICAL · 1-PAGE EXECUTIVE SCRIM SHEET (${esc(focusLabel)} VS ${esc(oppLabel)})</div>
        <div class="h1">${esc(titleText)}</div>
        <div class="sub">${esc(subtitleText)}</div>
      </div>
      <div class="hdr-right">
        <div class="verdict-pill">${esc(tb.verdictTitle)}</div>
        <div class="stamp mono">${esc(new Date().toLocaleDateString())} · Custom Competitive</div>
      </div>
    </div>`;
    const kpiStripBlock = `
    <div class="kpi-grid-6">
      <div class="kpi-card">
        <div class="kpi-lbl">Team Rating</div>
        <div class="kpi-val mono teal">${esc(avgRatingDisplay)}</div>
        <div class="kpi-sub mono">1.00 = lobby avg</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">Team K / D</div>
        <div class="kpi-val mono ${tb.teamKd >= 1 ? "teal" : "amber"}">${tb.teamKd.toFixed(2)}</div>
        <div class="kpi-sub mono">Opp ${tb.oppKd.toFixed(2)} · Trd ${tb.deathsTradedPct}%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">DMG / Map</div>
        <div class="kpi-val mono">${Math.round(tb.teamAdr)}</div>
        <div class="kpi-sub mono">Opp ${Math.round(tb.oppAdr)} avg</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">${hillPerMapSec !== null ? "Hill / Map" : "Rot Faster"}</div>
        <div class="kpi-val mono sky">${hillPerMapSec !== null ? fmtMmSs(hillPerMapSec) : tb.rotFasterPct !== null ? `${tb.rotFasterPct}%` : "—"}</div>
        <div class="kpi-sub mono">${tb.rotFasterPct !== null ? `Rot ${tb.rotFasterPct}% faster (${tb.rotLatePct ?? 0}% late)` : `Trades ${tb.teamTrades}`}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">Utility Eff</div>
        <div class="kpi-val mono ${tb.utilityVoidPct >= 45 ? "rose" : "teal"}">${tb.utilityPressurePct}%</div>
        <div class="kpi-sub mono">${tb.utilityThrowsPerMap}/m · ${tb.utilityVoidPct}% void</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">Map Control</div>
        <div class="kpi-val mono sky">${tb.mapControlPct !== null ? `${tb.mapControlPct}%` : "—"}</div>
        <div class="kpi-sub mono">${tb.spawnFavorPct !== null ? `Spawn ${tb.spawnFavorPct}% favor` : `Isolated ${tb.untradedIsolatedPct}%`}</div>
      </div>
    </div>`;
    const synGridBlock = `
    <div class="syn-grid">
      <div style="display:flex;flex-direction:column;gap:6px;">
        ${
          tb.standoutPlayer
            ? `<div class="spotlight-teal">
                <div style="display:flex;justify-content:space-between;font-size:8.5px;font-weight:800;color:#2dd4bf;text-transform:uppercase;">
                  <span>Standout · ${esc(roleColors(tb.standoutPlayer.roleTag).short)}</span>
                  <span class="mono">${esc(tb.standoutPlayer.metric)}</span>
                </div>
                <div style="font-size:10.5px;font-weight:700;color:#f8fafc;margin-top:2px;">${esc(tb.standoutPlayer.headline)}</div>
                <div style="font-size:9px;color:#cbd5e1;margin-top:1px;">${esc(tb.standoutPlayer.detail)}</div>
              </div>`
            : ""
        }
        ${
          tb.needsImprovementPlayer
            ? `<div class="spotlight-amber">
                <div style="display:flex;justify-content:space-between;font-size:8.5px;font-weight:800;color:#fbbf24;text-transform:uppercase;">
                  <span>Watchlist · ${esc(roleColors(tb.needsImprovementPlayer.roleTag).short)}</span>
                  <span class="mono">${esc(tb.needsImprovementPlayer.metric)}</span>
                </div>
                <div style="font-size:10.5px;font-weight:700;color:#f8fafc;margin-top:2px;">${esc(tb.needsImprovementPlayer.headline)}</div>
                <div style="font-size:9px;color:#cbd5e1;margin-top:1px;">${esc(tb.needsImprovementPlayer.detail)}</div>
              </div>`
            : ""
        }
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
        <div class="card" style="display:flex;flex-direction:column;gap:4px;">
          <div style="font-size:9px;font-weight:800;color:#2dd4bf;text-transform:uppercase;">Team What Worked</div>
          ${strengths
            .slice(0, 2)
            .map(
              (w) => `<div style="font-size:9.5px;color:#e2e8f0;line-height:1.25;">
                <strong class="teal">+ ${esc(w.title)}</strong>${w.metric ? ` <span class="mono muted">(${esc(w.metric)})</span>` : ""}
              </div>`,
            )
            .join("")}
          ${tb.rotationVerdict ? `<div style="font-size:8.8px;color:#94a3b8;margin-top:auto;">${esc(tb.rotationVerdict)}</div>` : ""}
        </div>
        <div class="card" style="display:flex;flex-direction:column;gap:4px;">
          <div style="font-size:9px;font-weight:800;color:#fbbf24;text-transform:uppercase;">Team Focus Next</div>
          ${focusNext
            .slice(0, 2)
            .map(
              (f) => `<div style="font-size:9.5px;color:#e2e8f0;line-height:1.25;">
                <strong class="amber">! ${esc(f.title)}</strong>
              </div>`,
            )
            .join("")}
          ${tb.utilityVerdict ? `<div style="font-size:8.8px;color:#94a3b8;margin-top:auto;">${esc(tb.utilityVerdict)}</div>` : ""}
        </div>
      </div>
    </div>`;
    const renderCompactCard = (pc: RosterPlayerDebriefCard) => {
      const rc = roleColors(pc.roleTag);
      const consList = (pc.cons.length > 0 ? pc.cons : pc.focusNext).slice(0, rowsCap);
      const prosList = pc.pros.slice(0, rowsCap);
      return `<div class="player-card ${pc.isStandout ? "standout" : pc.needsFocus ? "watch" : ""}">
        <div>
          <div class="pc-top">
            <div>
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span class="pc-ign">${esc(pc.ign)}</span>
                <span class="badge mono" style="background:${rc.bg};border-color:${rc.border};color:${rc.text};">${esc(rc.short)}</span>
                ${pc.isStandout ? `<span class="badge mono" style="background:#0f766e;color:#f0fdfa;">MVP</span>` : ""}
                ${pc.needsFocus ? `<span class="badge mono" style="background:#b45309;color:#fffbeb;">FOCUS</span>` : ""}
              </div>
              <div class="pc-sub">
                ${pc.maps}m${pc.topWeapon ? ` · ${esc(pc.topWeapon)}` : ""}${pc.hillTimeSec > 0 ? ` · Hill ${fmtMmSs(pc.hillTimeSec)}` : ""}${pc.avgTtkMs !== null ? ` · ${Math.round(pc.avgTtkMs)}ms` : ""}
              </div>
            </div>
            <div class="pc-rating mono">
              <div class="pc-mr ${pc.rating >= 1.12 ? "teal" : pc.rating < 0.9 ? "rose" : ""}">${pc.rating.toFixed(2)}</div>
              <div class="pc-kda">${pc.kills}/${pc.deaths}/${pc.assists} (${pc.kd.toFixed(2)})</div>
            </div>
          </div>
        </div>

        <div class="stat-strip-5 mono">
          <div><div class="st-k">DMG/M</div><div class="st-v">${pc.dmgPerMap}</div></div>
          <div><div class="st-k">TRADES</div><div class="st-v emerald">${pc.trades} (${pc.deathsTradedPct ?? 0}%)</div></div>
          <div><div class="st-k">ISOLATED</div><div class="st-v ${pc.untradedIsolatedPct >= 45 ? "rose" : ""}">${pc.untradedIsolatedPct}%</div></div>
          <div><div class="st-k">${pc.rotTotal > 0 ? "LATE ROT" : "FB / FD"}</div><div class="st-v">${pc.rotTotal > 0 ? `${pc.rotLatePct ?? 0}%` : `${pc.firstBloods}/${pc.firstDeaths}`}</div></div>
          <div><div class="st-k">SPR / NG</div><div class="st-v">${pc.caughtSprintingPct}% / ${pc.noGunDeaths}</div></div>
        </div>

        ${buildInlineDuelBarSvg(pc.duels)}

        <div class="fb-stack">
          ${prosList
            .map(
              (p) => `<div class="fb-pro">
                <div class="fb-title"><span>+ ${esc(p.title)}</span>${p.metric ? `<span class="mono">${esc(p.metric)}</span>` : ""}</div>
              </div>`,
            )
            .join("")}
          ${consList
            .map(
              (c) => `<div class="fb-con">
                <div class="fb-title"><span>! ${esc(c.title)}</span>${c.metric ? `<span class="mono">${esc(c.metric)}</span>` : ""}</div>
              </div>`,
            )
            .join("")}
        </div>
      </div>`;
    };
    const footerStrip =
      isSession && sess && sess.mapByMap.length > 0
        ? `<div class="maps-footer mono">
            <strong class="teal">MAPS:</strong>
            ${sess.mapByMap
              .map(
                (m) =>
                  `<span>${esc(m.mapName)} (${esc(m.mode.toUpperCase())}) <strong class="${
                    m.outcome === "W" ? "teal" : m.outcome === "L" ? "rose" : "muted"
                  }">${esc(m.outcome)} ${esc(m.scoreLabel)}</strong></span>`,
              )
              .join("")}
          </div>`
        : match && match.keyMoments.length > 0
          ? `<div class="maps-footer">
              <strong class="teal mono">KEY TURNING POINTS:</strong>
              ${match.keyMoments
                .slice(0, 3)
                .map((m) => `<span><strong class="mono teal">[${esc(m.timeLabel)}]</strong> ${esc(m.title)}</span>`)
                .join("")}
            </div>`
          : "";

    if (opts.chunked) {
      const cardGroups: RosterPlayerDebriefCard[][] = [];
      for (let i = 0; i < cards.length; i += 4) {
        cardGroups.push(cards.slice(i, i + 4));
      }
      return `<!doctype html>
<html>
<head><meta charset="utf-8" /><title>${esc(buildPdfFilename(input, "png"))}</title><style>${styles}</style></head>
<body>
  <div class="png-chunk" data-title="Part 1 · Team Executive Summary">
    ${headerBlock}
    ${kpiStripBlock}
    ${synGridBlock}
    ${cardGroups.length === 0 ? footerStrip : ""}
  </div>
  ${cardGroups
    .map((group, gi) => {
      const startNum = gi * 4 + 1;
      const endNum = startNum + group.length - 1;
      const isLast = gi === cardGroups.length - 1;
      return `<div class="png-chunk" data-title="Part ${gi + 2} · Roster Players ${startNum}–${endNum}">
        <div class="roster-hdr">
          <span>${esc(focusLabel)} Roster (${startNum}–${endNum} of ${cards.length})</span>
          <span class="mono muted" style="font-weight:500;text-transform:none;font-size:9px;">${esc(titleText)}</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;align-content:start;">
          ${group.map(renderCompactCard).join("")}
        </div>
        ${isLast ? footerStrip : ""}
      </div>`;
    })
    .join("")}
</body>
</html>`;
    }

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${esc(buildPdfFilename(input))}</title>
<style>${styles}</style>
</head>
<body>
  <div class="sheet-one">
    ${headerBlock}
    ${kpiStripBlock}
    ${synGridBlock}
    <!-- Roster Player Cards (Fills Remainder of Page Cleanly!) -->
    <div class="roster-wrap">
      <div class="roster-hdr">
        <span>Roster Roles &amp; Individual Takeaways (${esc(focusLabel)} · ${cards.length} Players)</span>
        <span class="mono muted" style="font-weight:500;text-transform:none;font-size:9px;">Role · Rating · K/D/A · Duel Distance Bars · Top Pros &amp; Fixes</span>
      </div>
      <div class="roster-grid-one ${use3Cols ? "roster-grid-3" : ""}">
        ${cards.map(renderCompactCard).join("")}
      </div>
    </div>
    ${footerStrip}
  </div>
</body>
</html>`;
  }

  // FULL COMPREHENSIVE DARK REPORT (Page 1: Team & Match Intelligence, Page 2+: Full Roster Cards)
  const renderRosterCardFull = (pc: RosterPlayerDebriefCard) => {
    const rc = roleColors(pc.roleTag);
    const seen = new Set<string>();
    const combinedCons = [...pc.cons, ...pc.focusNext].filter((it) => {
      const k = `${it.title}|${it.metric ?? ""}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return `<div class="player-card ${pc.isStandout ? "standout" : pc.needsFocus ? "watch" : ""}" style="padding:10px 12px;gap:7px;">
      <div class="pc-top">
        <div>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <span class="pc-ign">${esc(pc.ign)}</span>
            <span class="badge mono" style="background:${rc.bg};border-color:${rc.border};color:${rc.text};">${esc(pc.roleTag.toUpperCase())}</span>
            ${pc.isStandout ? `<span class="badge mono" style="background:#0f766e;color:#f0fdfa;">STANDOUT</span>` : ""}
            ${pc.needsFocus ? `<span class="badge mono" style="background:#b45309;color:#fffbeb;">FOCUS TARGET</span>` : ""}
          </div>
          <div class="pc-sub">
            ${pc.maps} map${pc.maps > 1 ? "s" : ""}${pc.topWeapon ? ` · ${esc(pc.topWeapon)}` : ""}${pc.hillTimeSec > 0 ? ` · Hill ${fmtMmSs(pc.hillTimeSec)}/m` : ""}${pc.avgTtkMs !== null ? ` · ${Math.round(pc.avgTtkMs)}ms TTK` : ""} · ${pc.slides} sld / ${pc.jumps} jmp
          </div>
        </div>
        <div class="pc-rating mono">
          <div class="pc-mr ${pc.rating >= 1.12 ? "teal" : pc.rating < 0.9 ? "rose" : ""}">${pc.rating.toFixed(2)} MR</div>
          <div class="pc-kda">${pc.kills}/${pc.deaths}/${pc.assists} (${pc.kd.toFixed(2)})</div>
        </div>
      </div>

      <div class="stat-strip-6 mono">
        <div><div class="st-k">DMG/M</div><div class="st-v">${pc.dmgPerMap}</div></div>
        <div><div class="st-k">TRADES</div><div class="st-v emerald">${pc.trades} (${pc.deathsTradedPct ?? 0}%)</div></div>
        <div><div class="st-k">ISOLATED</div><div class="st-v ${pc.untradedIsolatedPct >= 45 ? "rose" : ""}">${pc.untradedIsolatedPct}%</div></div>
        <div><div class="st-k">UTIL</div><div class="st-v">${pc.utilityPressurePct !== null ? `${pc.utilityPressurePct}%` : "—"} (${pc.utilityThrows})</div></div>
        <div><div class="st-k">${pc.rotTotal > 0 ? "LATE" : "FB/FD"}</div><div class="st-v">${pc.rotTotal > 0 ? `${pc.rotLatePct ?? 0}%` : `${pc.firstBloods}/${pc.firstDeaths}`}</div></div>
        <div><div class="st-k">SPR/NG</div><div class="st-v">${pc.caughtSprintingPct}% / ${pc.noGunDeaths}</div></div>
      </div>

      ${buildInlineDuelBarSvg(pc.duels)}

      <div class="fb-stack">
        <div style="font-size:8px;font-weight:800;text-transform:uppercase;color:#2dd4bf;letter-spacing:0.04em;">Pros &amp; What Worked</div>
        ${pc.pros
          .map(
            (p) => `<div class="fb-pro">
              <div class="fb-title"><span>+ ${esc(p.title)}</span>${p.metric ? `<span class="mono">${esc(p.metric)}</span>` : ""}</div>
              <div class="fb-detail">${esc(p.detail)}</div>
            </div>`,
          )
          .join("")}
      </div>

      <div class="fb-stack">
        <div style="font-size:8px;font-weight:800;text-transform:uppercase;color:#fbbf24;letter-spacing:0.04em;">Cons &amp; Focus Next Drills</div>
        ${combinedCons
          .slice(0, 4)
          .map(
            (c) => `<div class="fb-con">
              <div class="fb-title">
                <span>! ${esc(c.title)}</span>
                <span class="mono">${c.metric ? esc(c.metric) : ""}${c.clip ? ` [${esc(c.clip.mapName)} @${esc(c.clip.timeLabel)}]` : ""}</span>
              </div>
              <div class="fb-detail">${esc(c.detail)}</div>
            </div>`,
          )
          .join("")}
      </div>
    </div>`;
  };

  const fullHdrBlock = `
    <div class="hdr">
      <div>
        <div class="kicker">CODM TACTICAL · COMPREHENSIVE SCRIM &amp; MATCH REPORT (${esc(focusLabel)} VS ${esc(oppLabel)})</div>
        <div class="h1">${esc(titleText)}</div>
        <div class="sub">${esc(subtitleText)}</div>
      </div>
      <div class="hdr-right">
        <div class="verdict-pill">${esc(tb.verdictTitle)}</div>
        <div class="stamp mono">Generated ${esc(new Date().toLocaleString())} · Custom Competitive</div>
      </div>
    </div>

    <div class="kpi-grid-6">
      <div class="kpi-card">
        <div class="kpi-lbl">Team Rating</div>
        <div class="kpi-val mono teal">${esc(avgRatingDisplay)}</div>
        <div class="kpi-sub mono">${
          sess?.kpis.ratingDelta !== undefined && sess.kpis.ratingDelta !== null
            ? `${sess.kpis.ratingDelta >= 0 ? "+" : ""}${sess.kpis.ratingDelta.toFixed(2)} vs baseline`
            : "1.00 = lobby avg"
        }</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">K / D (Opp)</div>
        <div class="kpi-val mono ${tb.teamKd >= 1 ? "teal" : "amber"}">${tb.teamKd.toFixed(2)} <span style="font-size:11px;color:#94a3b8;">(${tb.oppKd.toFixed(2)})</span></div>
        <div class="kpi-sub mono">${isSession && sess ? `${sess.kpis.kills}K / ${sess.kpis.deaths}D` : `${tb.teamTrades} trades`}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">DMG / Map</div>
        <div class="kpi-val mono">${Math.round(tb.teamAdr)}</div>
        <div class="kpi-sub mono">Opp ${Math.round(tb.oppAdr)} avg</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">Hill / Map</div>
        <div class="kpi-val mono sky">${fmtMmSs(hillPerMapSec)}</div>
        <div class="kpi-sub mono">${tb.mapControlPct !== null ? `Control ${tb.mapControlPct}%` : "Objective presence"}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">Traded / Iso</div>
        <div class="kpi-val mono">${tb.deathsTradedPct}% / <span class="${tb.untradedIsolatedPct >= 45 ? "rose" : "teal"}">${tb.untradedIsolatedPct}%</span></div>
        <div class="kpi-sub mono">Sprint ${tb.caughtSprintingPct}% · NG ${tb.noGunDeaths}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">Mechanics</div>
        <div class="kpi-val mono" style="font-size:12px;white-space:nowrap;">${
          isSession && sess?.mechanics
            ? `${sess.mechanics.slidesPerMap.toFixed(0)} sld / ${sess.mechanics.jumpsPerMap.toFixed(0)} jmp`
            : `${tb.operatorKills} OP Kills`
        }</div>
        <div class="kpi-sub mono">${
          isSession && sess?.mechanics?.avgTtkMs
            ? `${sess.mechanics.avgTtkMs}ms TTK · ${sess.mechanics.avgBulletsToKill ?? "—"} BTK`
            : `${tb.trophyIntercepts} Trophy stops`
        }</div>
      </div>
    </div>

    <div class="pillars-4">
      <div class="card">
        <div style="display:flex;justify-content:space-between;font-size:9px;font-weight:800;color:#2dd4bf;text-transform:uppercase;margin-bottom:4px;">
          <span>Teamfight</span><span class="mono">${tb.teamKd.toFixed(2)} K/D</span>
        </div>
        <div class="mono" style="font-size:9.5px;color:#cbd5e1;line-height:1.45;">
          <div>Trades: <strong style="color:#f8fafc;">${tb.teamTrades}</strong> (${tb.deathsTradedPct}%)</div>
          <div>Isolated: <strong class="${tb.untradedIsolatedPct >= 45 ? "rose" : ""}">${tb.untradedIsolatedPct}%</strong> · Sprint: ${tb.caughtSprintingPct}%</div>
          <div>No-Gun Deaths: <strong>${tb.noGunDeaths}</strong></div>
        </div>
      </div>
      <div class="card">
        <div style="display:flex;justify-content:space-between;font-size:9px;font-weight:800;color:#fbbf24;text-transform:uppercase;margin-bottom:4px;">
          <span>Rotations</span><span class="mono">${tb.rotFasterPct !== null ? `${tb.rotFasterPct}% faster` : "N/A"}</span>
        </div>
        <div class="mono" style="font-size:9.5px;color:#cbd5e1;line-height:1.45;">
          <div>1st: <strong>${fmtOffset(tb.teamAvg1stArrivalSec)}</strong> vs ${fmtOffset(tb.oppAvg1stArrivalSec)}</div>
          <div>3rd: <strong>${fmtOffset(tb.teamAvg3rdArrivalSec)}</strong> vs ${fmtOffset(tb.oppAvg3rdArrivalSec)}</div>
          <div>Late: <strong>${tb.rotLatePct ?? 0}%</strong> · Died: ${tb.rotDiedPct ?? 0}%</div>
        </div>
      </div>
      <div class="card">
        <div style="display:flex;justify-content:space-between;font-size:9px;font-weight:800;color:#fb923c;text-transform:uppercase;margin-bottom:4px;">
          <span>Utility</span><span class="mono">${tb.utilityPressurePct}% eff</span>
        </div>
        <div class="mono" style="font-size:9.5px;color:#cbd5e1;line-height:1.45;">
          <div>Throws: <strong>${tb.utilityThrowsPerMap}/m</strong> (Opp ${tb.oppUtilityThrowsPerMap})</div>
          <div>Void: <strong class="${tb.utilityVoidPct >= 42 ? "rose" : ""}">${tb.utilityVoidPct}%</strong> (Opp ${tb.oppUtilityVoidPct}%)</div>
          <div>OP: ${tb.operatorKills}K / ${tb.operatorWasted} wst · ${tb.trophyIntercepts} Trph</div>
        </div>
      </div>
      <div class="card">
        <div style="display:flex;justify-content:space-between;font-size:9px;font-weight:800;color:#38bdf8;text-transform:uppercase;margin-bottom:4px;">
          <span>Map &amp; Mode</span><span class="mono">${tb.mapControlPct !== null ? `${tb.mapControlPct}% ctrl` : "—"}</span>
        </div>
        <div class="mono" style="font-size:9.5px;color:#cbd5e1;line-height:1.45;">
          <div>Footprint: <strong>${tb.mapControlPct ?? "—"}%</strong> vs ${tb.oppMapControlPct ?? "—"}%</div>
          ${tb.spawnFavorPct !== null ? `<div>HP Spawns: <strong class="teal">${tb.spawnFavorPct}% favor</strong></div>` : ""}
          ${tb.firstBloodsFor > 0 || tb.firstBloodsAgainst > 0 ? `<div>S&amp;D FB: <strong>${tb.firstBloodsFor}-${tb.firstBloodsAgainst}</strong></div>` : ""}
          ${tb.livesUsedFor !== null ? `<div>Ctrl Lives: <strong>${tb.livesUsedFor} / ${tb.livesUsedAgainst ?? "—"}</strong></div>` : ""}
        </div>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      ${
        tb.standoutPlayer
          ? `<div class="spotlight-teal">
              <div style="display:flex;justify-content:space-between;font-size:9px;font-weight:800;color:#2dd4bf;text-transform:uppercase;">
                <span>Standout MVP · ${esc(tb.standoutPlayer.roleTag)}</span>
                <span class="mono">${esc(tb.standoutPlayer.metric)}</span>
              </div>
              <div style="font-size:12px;font-weight:800;color:#f8fafc;margin-top:2px;">${esc(tb.standoutPlayer.headline)}</div>
              <div style="font-size:9.5px;color:#cbd5e1;margin-top:2px;">${esc(tb.standoutPlayer.detail)}</div>
            </div>`
          : ""
      }
      ${
        tb.needsImprovementPlayer
          ? `<div class="spotlight-amber">
              <div style="display:flex;justify-content:space-between;font-size:9px;font-weight:800;color:#fbbf24;text-transform:uppercase;">
                <span>Focus Watchlist · ${esc(tb.needsImprovementPlayer.roleTag)}</span>
                <span class="mono">${esc(tb.needsImprovementPlayer.metric)}</span>
              </div>
              <div style="font-size:12px;font-weight:800;color:#f8fafc;margin-top:2px;">${esc(tb.needsImprovementPlayer.headline)}</div>
              <div style="font-size:9.5px;color:#cbd5e1;margin-top:2px;">${esc(tb.needsImprovementPlayer.detail)}</div>
            </div>`
          : ""
      }
    </div>

    ${
      isSession && sess
        ? `<div class="card" style="padding:7px 10px;">
            <div style="display:flex;justify-content:space-between;font-size:9.5px;color:#cbd5e1;margin-bottom:6px;">
              <span><strong style="color:#f8fafc;">Session Verdict:</strong> ${esc(sess.verdict.summaryLine)}</span>
              ${tb.rotationVerdict ? `<span class="mono amber">${esc(tb.rotationVerdict)}</span>` : ""}
            </div>
            <div class="factors-9">
              ${(
                [
                  ["Kills", sess.kpis.ratingFactors.kills],
                  ["DMG", sess.kpis.ratingFactors.dmg],
                  ["Surv", sess.kpis.ratingFactors.surv],
                  ["Ast", sess.kpis.ratingFactors.assists],
                  ["Trades", sess.kpis.ratingFactors.trades],
                  ["Obj", sess.kpis.ratingFactors.obj],
                  ["Open", sess.kpis.ratingFactors.open],
                  ["Util", sess.kpis.ratingFactors.util],
                  ["Rot", sess.kpis.ratingFactors.rot],
                ] as const
              )
                .map(([lbl, v]) => {
                  const pct = Math.max(8, Math.min(100, Math.round((v / 1.6) * 100)));
                  const col = v >= 1.15 ? "#2dd4bf" : v < 0.88 ? "#fb7185" : "#38bdf8";
                  return `<div class="card-inset" style="text-align:center;padding:4px;">
                    <div style="font-size:8px;color:#94a3b8;">${esc(lbl)}</div>
                    <div class="mono" style="font-size:10.5px;font-weight:800;color:${col};">${v.toFixed(2)}×</div>
                    <div style="height:3px;border-radius:99px;background:#0b0d11;margin-top:3px;overflow:hidden;">
                      <div style="height:100%;width:${pct}%;background:${col};"></div>
                    </div>
                  </div>`;
                })
                .join("")}
            </div>
          </div>`
        : ""
    }`;

  const diagAndLogBlock = `
    <div class="diag-3">
      <div class="card" style="display:flex;flex-direction:column;gap:5px;">
        <div style="font-size:9.5px;font-weight:800;color:#2dd4bf;text-transform:uppercase;">What Worked &amp; Strengths</div>
        ${strengths
          .map(
            (w) => `<div style="border-bottom:1px solid rgba(255,255,255,0.06);padding-bottom:4px;">
              <div style="font-size:9.5px;font-weight:700;color:#f1f5f9;">+ ${esc(w.title)} ${w.metric ? `<span class="mono teal">(${esc(w.metric)})</span>` : ""}</div>
              <div style="font-size:8.8px;color:#94a3b8;">${esc(w.detail)}</div>
            </div>`,
          )
          .join("")}
        ${tb.teamStrengths
          .map(
            (s) => `<div style="font-size:9px;color:#99f6e4;"><strong>+ ${esc(s.title)}:</strong> ${esc(s.detail)}</div>`,
          )
          .join("")}
      </div>

      <div class="card" style="display:flex;flex-direction:column;gap:5px;">
        <div style="font-size:9.5px;font-weight:800;color:#fbbf24;text-transform:uppercase;">Focus Next &amp; Team Leaks</div>
        ${focusNext
          .map(
            (f) => `<div style="border-bottom:1px solid rgba(255,255,255,0.06);padding-bottom:4px;">
              <div style="font-size:9.5px;font-weight:700;color:#f1f5f9;">! ${esc(f.title)} ${f.metric ? `<span class="mono amber">(${esc(f.metric)})</span>` : ""}</div>
              <div style="font-size:8.8px;color:#94a3b8;">${esc(f.detail)}</div>
            </div>`,
          )
          .join("")}
        ${tb.teamLeaks
          .map(
            (l) => `<div style="font-size:9px;color:#fecdd3;"><strong>! ${esc(l.title)}:</strong> ${esc(l.detail)}</div>`,
          )
          .join("")}
      </div>

      <div class="card" style="display:flex;flex-direction:column;gap:5px;">
        <div style="font-size:9.5px;font-weight:800;color:#f8fafc;text-transform:uppercase;">Deaths, Duels &amp; Hill Zones</div>
        ${
          isSession && sess
            ? `<div class="mono" style="font-size:9px;display:flex;flex-direction:column;gap:3px;">
                ${sess.whyYouDied.rows
                  .slice(0, 5)
                  .map(
                    (r) => `<div style="display:flex;justify-content:space-between;">
                      <span style="font-family:inherit;color:#cbd5e1;">${esc(r.label)}</span>
                      <strong class="${r.tone === "bad" ? "rose" : ""}">${r.count} (${r.pct}%)</strong>
                    </div>`,
                  )
                  .join("")}
                <div style="border-top:1px solid rgba(255,255,255,0.08);margin-top:3px;padding-top:4px;display:flex;flex-direction:column;gap:3px;">
                  ${sess.yourFights.duels
                    .map(
                      (d) => `<div style="display:flex;justify-content:space-between;">
                        <span class="muted">${esc(d.bucket)}</span>
                        <strong>${d.wins}-${d.losses} (${d.winPct}%)</strong>
                      </div>`,
                    )
                    .join("")}
                </div>
                ${
                  sess.hillPositioning
                    ? `<div style="border-top:1px solid rgba(255,255,255,0.08);margin-top:3px;padding-top:4px;">
                        <div style="display:flex;justify-content:space-between;margin-bottom:3px;" class="sky">
                          <span>Hill On/Edge/Away</span>
                          <strong>${sess.hillPositioning.onPct}% / ${sess.hillPositioning.edge8mPct}% / ${sess.hillPositioning.awayPct}%</strong>
                        </div>
                        <div style="height:6px;border-radius:99px;overflow:hidden;display:flex;background:#1e293b;">
                          <span style="width:${sess.hillPositioning.onPct}%;background:#2dd4bf;"></span>
                          <span style="width:${sess.hillPositioning.edge8mPct}%;background:#38bdf8;"></span>
                          <span style="width:${sess.hillPositioning.awayPct}%;background:#475569;"></span>
                        </div>
                      </div>`
                    : ""
                }
              </div>`
            : match
              ? `<div style="font-size:9px;display:flex;flex-direction:column;gap:4px;">
                  ${match.keyMoments
                    .slice(0, 6)
                    .map(
                      (m) => `<div><span class="mono teal" style="font-weight:700;">[${esc(m.timeLabel)}]</span> <span style="color:#e2e8f0;">${esc(m.title)}</span></div>`,
                    )
                    .join("")}
                </div>`
              : ""
        }
      </div>
    </div>

    ${
      isSession && sess && sess.mapByMap.length > 0
        ? `<div class="card" style="padding:0;overflow:hidden;">
            <div style="padding:6px 10px;background:#171c25;border-bottom:1px solid rgba(255,255,255,0.08);font-size:9.5px;font-weight:800;text-transform:uppercase;color:#f8fafc;">
              Map-by-Map Session Log &amp; Rotations
            </div>
            <table>
              <thead>
                <tr><th>Map</th><th>Mode</th><th>Score</th><th style="text-align:right;">MR</th><th style="text-align:right;">K/D</th><th style="text-align:right;">DMG</th><th style="text-align:right;">Hill/ADR</th><th>Rotations / Factors</th></tr>
              </thead>
              <tbody class="mono">
                ${sess.mapByMap
                  .map(
                    (m) => `<tr>
                      <td style="font-family:inherit;font-weight:700;color:#f8fafc;">${esc(m.mapName)}</td>
                      <td style="font-family:inherit;" class="muted">${esc(m.mode.toUpperCase())}</td>
                      <td class="${m.outcome === "W" ? "teal" : m.outcome === "L" ? "rose" : "muted"}" style="font-weight:800;">${esc(m.outcome)} ${esc(m.scoreLabel)}</td>
                      <td style="text-align:right;font-weight:700;">${m.rating.toFixed(2)}</td>
                      <td style="text-align:right;">${m.kills}/${m.deaths}</td>
                      <td style="text-align:right;">${m.damage}</td>
                      <td style="text-align:right;">${m.hillTimeSec !== null ? fmtMmSs(m.hillTimeSec) : m.sndAdr ?? "—"}</td>
                      <td style="font-family:inherit;font-size:9px;">
                        ${m.totalRotations > 0 ? `<span class="mono muted" style="margin-right:6px;">Rot ${m.totalRotations - m.lateCount}/${m.totalRotations} on time</span>` : ""}
                        ${m.strongestFactor ? `<span class="teal" style="margin-right:4px;">${esc(m.strongestFactor)}</span>` : ""}
                        ${m.weakestFactor ? `<span class="rose">${esc(m.weakestFactor)}</span>` : ""}
                      </td>
                    </tr>`,
                  )
                  .join("")}
              </tbody>
            </table>
          </div>`
        : !isSession && match
          ? `<div style="display:grid;grid-template-columns:7fr 5fr;gap:8px;">
              <div class="card" style="padding:0;overflow:hidden;">
                <div style="padding:5px 8px;background:#171c25;border-bottom:1px solid rgba(255,255,255,0.08);font-size:9px;font-weight:800;text-transform:uppercase;">Match Rating Leaderboard</div>
                <table>
                  <thead><tr><th>#</th><th>Player</th><th style="text-align:right;">Eff K/D</th><th style="text-align:right;">Gun</th><th style="text-align:right;">Obj</th><th style="text-align:right;">MR</th></tr></thead>
                  <tbody class="mono">
                    ${match.ratingSummary.players
                      .map(
                        (rp) => `<tr>
                          <td class="muted">${rp.rank}</td>
                          <td style="font-family:inherit;font-weight:700;" class="${rp.team === match.focusTeam ? "teal" : "rose"}">${esc(rp.ign)}</td>
                          <td style="text-align:right;">${rp.effectiveKills}/${rp.deaths}</td>
                          <td style="text-align:right;">${rp.components.gunfight.toFixed(2)}</td>
                          <td style="text-align:right;">${rp.components.objective.toFixed(2)}</td>
                          <td style="text-align:right;font-weight:800;">${rp.rating.toFixed(2)}</td>
                        </tr>`,
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
              ${
                input.utilityAnalysis
                  ? `<div class="card" style="padding:0;overflow:hidden;">
                      <div style="padding:5px 8px;background:#171c25;border-bottom:1px solid rgba(255,255,255,0.08);font-size:9px;font-weight:800;text-transform:uppercase;">Prop &amp; Operator Usage</div>
                      <table>
                        <thead><tr><th>Player</th><th style="text-align:right;">Prop</th><th style="text-align:right;">Util</th><th style="text-align:right;">OP K</th></tr></thead>
                        <tbody class="mono">
                          ${[...input.utilityAnalysis.players]
                            .sort((a, b) => (b.propScore ?? 0) - (a.propScore ?? 0))
                            .slice(0, 10)
                            .map(
                              (u) => `<tr>
                                <td style="font-family:inherit;">${esc(u.ign)}</td>
                                <td style="text-align:right;font-weight:700;">${u.propScore ?? 0}</td>
                                <td style="text-align:right;">${u.lethalTacticalTotal ?? u.throwsTotal}</td>
                                <td style="text-align:right;">${u.operatorKills ?? 0}</td>
                              </tr>`,
                            )
                            .join("")}
                        </tbody>
                      </table>
                    </div>`
                  : ""
              }
            </div>`
          : ""
    }`;

  const reviewsBlock =
    reviews.length > 0
      ? `<div class="card" style="margin-top:4px;">
          <div style="font-size:9.5px;font-weight:800;text-transform:uppercase;color:#fbbf24;margin-bottom:5px;">
            Saved Coach &amp; Player Reviews (${reviews.length})
          </div>
          <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:6px;">
            ${reviews
              .map(
                (rev) => `<div class="card-inset">
                  <div style="display:flex;justify-content:space-between;font-size:9.5px;font-weight:700;">
                    <span>${esc(rev.reviewerName)}</span>
                    <span class="mono amber">${rev.stars}★ (C${rev.comms} TW${rev.teamwork} M${rev.mental} A${rev.aim})</span>
                  </div>
                  ${rev.notes ? `<div style="font-size:9px;color:#cbd5e1;margin-top:2px;">${esc(rev.notes)}</div>` : ""}
                </div>`,
              )
              .join("")}
          </div>
        </div>`
      : "";

  if (opts.chunked) {
    const rosterPairs: RosterPlayerDebriefCard[][] = [];
    for (let i = 0; i < cards.length; i += 2) {
      rosterPairs.push(cards.slice(i, i + 2));
    }
    return `<!doctype html>
<html>
<head><meta charset="utf-8" /><title>${esc(buildPdfFilename(input, "png"))}</title><style>${styles}</style></head>
<body>
  <div class="png-chunk" data-title="Part 1 · Team Overview, KPIs &amp; Verdict">
    ${fullHdrBlock}
  </div>
  <div class="png-chunk" data-title="Part 2 · Diagnostics, Duels &amp; Map Log">
    <div class="hdr" style="padding-bottom:6px;">
      <div>
        <div class="kicker">COACHING DIAGNOSTICS · DUELS · ${esc(isSession ? "SESSION LOG" : "LEADERBOARD")} (${esc(focusLabel)})</div>
        <div class="h1" style="font-size:15px;">${esc(titleText)}</div>
      </div>
      <div class="hdr-right"><div class="stamp mono">Part 2</div></div>
    </div>
    ${diagAndLogBlock}
  </div>
  ${rosterPairs
    .map((pair, pi) => {
      const namesLabel = pair.map((p) => p.ign).join(" & ");
      const partNum = pi + 3;
      return `<div class="png-chunk" data-title="Part ${partNum} · ${esc(namesLabel)}">
        <div class="hdr" style="padding-bottom:6px;">
          <div>
            <div class="kicker">INDIVIDUAL TELEMETRY · ROLES · PROS · CONS &amp; DRILLS (${esc(focusLabel)})</div>
            <div class="h1" style="font-size:15px;">${esc(namesLabel)}</div>
          </div>
          <div class="hdr-right"><div class="stamp mono">Roster ${pi * 2 + 1}–${pi * 2 + pair.length} of ${cards.length}</div></div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;align-content:start;">
          ${pair.map(renderRosterCardFull).join("")}
        </div>
      </div>`;
    })
    .join("")}
  ${
    reviewsBlock
      ? `<div class="png-chunk" data-title="Part ${rosterPairs.length + 3} · Coach &amp; Player Reviews">${reviewsBlock}</div>`
      : ""
  }
</body>
</html>`;
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${esc(buildPdfFilename(input))}</title>
<style>${styles}</style>
</head>
<body>
  <!-- PAGE 1: FULL TEAM INTELLIGENCE & SESSION LOG -->
  <div class="sheet-page">
    ${fullHdrBlock}
    ${diagAndLogBlock}
  </div>

  <!-- PAGE 2+: COMPLETE INDIVIDUAL ROSTER DEBRIEFS -->
  ${
    cards.length > 0
      ? `<div class="sheet-page page-break">
          <div class="hdr">
            <div>
              <div class="kicker">INDIVIDUAL TELEMETRY · ROLES · PROS · CONS &amp; DRILLS (${esc(focusLabel)})</div>
              <div class="h1">Full Roster Breakdown (${cards.length} Players)</div>
            </div>
            <div class="hdr-right">
              <div class="stamp mono">All teammates evaluated side-by-side · Zero POV switching</div>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;align-content:start;">
            ${cards.map(renderRosterCardFull).join("")}
          </div>

          ${reviewsBlock}
        </div>`
      : ""
  }
</body>
</html>`;
}

let cachedBrowserBin: string | null | undefined;

export function findChromiumBinary(): string | null {
  if (cachedBrowserBin !== undefined) return cachedBrowserBin;

  const candidates: string[] = [];
  if (process.env.CODM_PDF_BROWSER) candidates.push(process.env.CODM_PDF_BROWSER);

  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || "";
    candidates.push(
      path.join(pf, "Google\\Chrome\\Application\\chrome.exe"),
      path.join(pf86, "Google\\Chrome\\Application\\chrome.exe"),
      ...(local ? [path.join(local, "Google\\Chrome\\Application\\chrome.exe")] : []),
      path.join(pf86, "Microsoft\\Edge\\Application\\msedge.exe"),
      path.join(pf, "Microsoft\\Edge\\Application\\msedge.exe"),
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
  } else {
    candidates.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      cachedBrowserBin = c;
      return c;
    }
  }
  cachedBrowserBin = null;
  return null;
}

async function withCdpSession<T>(
  html: string,
  browserBin: string,
  fn: (
    sendCdp: <R = unknown>(method: string, params?: Record<string, unknown>) => Promise<R>,
  ) => Promise<T>,
): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codm-png-"));
  const profileDir = path.join(tmpDir, "profile");
  const htmlPath = path.join(tmpDir, "report.html");

  let proc: ReturnType<typeof spawn> | null = null;
  let ws: WebSocket | null = null;

  try {
    fs.writeFileSync(htmlPath, html, "utf8");
    const fileUrl = pathToFileURL(htmlPath).href;

    proc = spawn(
      browserBin,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--hide-scrollbars",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir}`,
        "--window-size=794,1122",
        fileUrl,
      ],
      { windowsHide: true },
    );

    const activeProc = proc;
    const wsBaseUrl = await new Promise<string>((resolve, reject) => {
      let settled = false;
      let stderr = "";
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`Headless PNG DevTools timed out: ${stderr.slice(0, 200)}`));
      }, 20_000);

      activeProc.stderr?.on("data", (d) => {
        stderr += String(d);
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
        if (m && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      activeProc.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      activeProc.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Headless PNG exited early (${code}): ${stderr.slice(0, 200)}`));
      });
    });

    const port = new URL(wsBaseUrl).port;
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
      type?: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageWsUrl = targets.find((t) => t.type === "page")?.webSocketDebuggerUrl;
    if (!pageWsUrl) {
      throw new Error("Headless PNG page target unavailable");
    }

    const socket = new WebSocket(pageWsUrl);
    ws = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket connect timed out")), 10_000);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("CDP WebSocket connect error"));
      });
    });

    let msgId = 1;
    const sendCdp = <R = unknown>(method: string, params: Record<string, unknown> = {}): Promise<R> =>
      new Promise((resolve, reject) => {
        const id = msgId++;
        const timer = setTimeout(() => {
          socket.removeEventListener("message", onMessage);
          reject(new Error(`CDP ${method} timed out`));
        }, 15_000);
        const onMessage = (ev: MessageEvent) => {
          const parsed = JSON.parse(String(ev.data)) as {
            id?: number;
            error?: { message?: string };
            result?: R;
          };
          if (parsed.id !== id) return;
          clearTimeout(timer);
          socket.removeEventListener("message", onMessage);
          if (parsed.error) reject(new Error(parsed.error.message ?? `CDP ${method} failed`));
          else resolve(parsed.result as R);
        };
        socket.addEventListener("message", onMessage);
        socket.send(JSON.stringify({ id, method, params }));
      });

    await sendCdp("Runtime.evaluate", {
      expression: `(async () => {
        if (document.readyState !== "complete") {
          await new Promise((r) => window.addEventListener("load", r, { once: true }));
        }
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }
        return true;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });

    return await fn(sendCdp);
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore close failure
    }
    if (proc && !proc.killed) {
      await new Promise<void>((resolve) => {
        const active = proc!;
        const timer = setTimeout(resolve, 1500);
        active.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        active.kill();
      });
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure on locked files
    }
  }
}

export async function renderDebriefPngBuffer(
  input: PdfReportInput,
  browserBin = findChromiumBinary(),
): Promise<{ buffer: Buffer; filename: string }> {
  if (!browserBin) {
    throw new Error("PDF_BROWSER_NOT_FOUND");
  }
  const html = renderDebriefPdfHtml(input, { forImage: true });
  const filename = buildPdfFilename(input, "png");
  return withCdpSession(html, browserBin, async (sendCdp) => {
    let heightPx = 1122;
    if (input.preset === "full") {
      const evalRes = await sendCdp<{ result?: { value?: number } }>("Runtime.evaluate", {
        expression: "Math.min(16384, Math.max(1122, Math.ceil(document.documentElement.scrollHeight)))",
        returnByValue: true,
      });
      if (typeof evalRes?.result?.value === "number" && Number.isFinite(evalRes.result.value)) {
        heightPx = evalRes.result.value;
      }
    }
    await sendCdp("Emulation.setDeviceMetricsOverride", {
      width: 794,
      height: heightPx,
      deviceScaleFactor: 2,
      mobile: false,
    });
    const shot = await sendCdp<{ data: string }>("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    return {
      buffer: Buffer.from(shot.data, "base64"),
      filename,
    };
  });
}

/**
 * Splits a debrief report into Messenger-sized retina PNG chunks (each ~1588px wide and <= 2048px
 * longest side so chat platforms preserve legible text without blurry downscaling).
 */
export async function renderDebriefPngChunks(
  input: PdfReportInput,
  browserBin = findChromiumBinary(),
): Promise<PngChunkItem[]> {
  if (!browserBin) {
    throw new Error("PDF_BROWSER_NOT_FOUND");
  }
  const html = renderDebriefPdfHtml(input, { forImage: true, chunked: true });
  const baseName = buildPdfFilename(input, "png").replace(/\.png$/i, "");

  return withCdpSession(html, browserBin, async (sendCdp) => {
    const layoutRes = await sendCdp<{
      result?: {
        value?: {
          totalHeight: number;
          boxes: Array<{ title: string; y: number; h: number }>;
        };
      };
    }>("Runtime.evaluate", {
      expression: `(() => {
        const totalHeight = Math.min(16384, Math.max(1122, Math.ceil(document.documentElement.scrollHeight)));
        const boxes = Array.from(document.querySelectorAll(".png-chunk")).map((el, i) => {
          const r = el.getBoundingClientRect();
          return {
            title: el.getAttribute("data-title") || ("Part " + (i + 1)),
            y: Math.max(0, Math.floor(r.top)),
            h: Math.max(120, Math.ceil(r.height)),
          };
        });
        return { totalHeight, boxes };
      })()`,
      returnByValue: true,
    });

    const layout = layoutRes?.result?.value;
    if (!layout || layout.boxes.length === 0) {
      throw new Error("No PNG chunks found in rendered layout");
    }

    const total = layout.boxes.length;
    const chunks: PngChunkItem[] = [];

    for (let i = 0; i < total; i++) {
      const box = layout.boxes[i];
      // Keep longest edge <= 2048px so Messenger/Discord don't crush text resolution
      const scale = box.h * 2 > 2048 ? Math.max(1, Math.floor((2048 / box.h) * 100) / 100) : 2;
      await sendCdp("Emulation.setDeviceMetricsOverride", {
        width: 794,
        height: layout.totalHeight,
        deviceScaleFactor: scale,
        mobile: false,
      });
      const shot = await sendCdp<{ data: string }>("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        clip: { x: 0, y: box.y, width: 794, height: box.h, scale: 1 },
      });
      const buf = Buffer.from(shot.data, "base64");
      const width = buf.byteLength >= 24 ? buf.readUInt32BE(16) : Math.round(794 * scale);
      const height = buf.byteLength >= 24 ? buf.readUInt32BE(20) : Math.round(box.h * scale);
      chunks.push({
        index: i + 1,
        total,
        title: box.title,
        filename: `${baseName}-Part${i + 1}of${total}.png`,
        width,
        height,
        mimeType: "image/png",
        base64: shot.data,
      });
    }

    return chunks;
  });
}

export async function renderDebriefReportBuffer(
  input: PdfReportInput,
  format: ReportExportFormat = "pdf",
  browserBin = findChromiumBinary(),
): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
  if (format === "png") {
    const res = await renderDebriefPngBuffer(input, browserBin);
    return { ...res, contentType: "image/png" };
  }
  const res = await renderDebriefPdfBuffer(input, browserBin);
  return { ...res, contentType: "application/pdf" };
}

export async function renderDebriefPdfBuffer(
  input: PdfReportInput,
  browserBin = findChromiumBinary(),
): Promise<{ buffer: Buffer; filename: string }> {
  if (!browserBin) {
    throw new Error("PDF_BROWSER_NOT_FOUND");
  }
  const html = renderDebriefPdfHtml(input);
  const filename = buildPdfFilename(input);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codm-pdf-"));
  const htmlPath = path.join(tmpDir, "report.html");
  const pdfPath = path.join(tmpDir, "report.pdf");

  try {
    fs.writeFileSync(htmlPath, html, "utf8");
    const fileUrl = pathToFileURL(htmlPath).href;

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(
        browserBin,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          "--no-pdf-header-footer",
          "--virtual-time-budget=2000",
          `--print-to-pdf=${pdfPath}`,
          fileUrl,
        ],
        { windowsHide: true },
      );
      const timer = setTimeout(() => {
        proc.kill("SIGKILL");
        reject(new Error("Headless PDF generation timed out"));
      }, 20_000);
      let stderr = "";
      proc.stderr?.on("data", (d) => {
        stderr += String(d);
      });
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0 && fs.existsSync(pdfPath)) {
          resolve();
        } else {
          reject(new Error(`Headless browser PDF failed (code ${code}): ${stderr.slice(0, 240)}`));
        }
      });
    });

    const buffer = fs.readFileSync(pdfPath);
    return { buffer, filename };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}
