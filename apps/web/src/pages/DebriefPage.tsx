import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { usePrismToast } from "../components/MotionPrimitives";
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Crosshair,
  Flame,
  Image as ImageIcon,
  Play,
  Printer,
  Shield,
  Star,
  Target,
  Trash2,
  Users,
} from "lucide-react";
import {
  InlineErrorBanner,
  isAbortError,
  SkeletonBlock,
  UpdatingBadge,
  useGlobalLoadingIndicator,
} from "../components/LoadingUI";
import {
  createObjective,
  DebriefPdfUnavailableError,
  deleteSessionReview,
  downloadDebriefPdf,
  downloadDebriefPngChunks,
  fetchDebriefSessions,
  fetchSessionDebrief,
  saveSessionReview,
  triggerBlobDownload,
  type DebriefPngChunk,
  type DebriefSessionItem,
  type DebriefSessionResponse,
  type SessionReviewRecord,
} from "../lib/api";
import { PngChunksModal } from "../components/PngChunksModal";
import {
  RosterDebriefGrid,
  TeamBriefOverviewPanel,
  TeamSideSwitcher,
} from "../components/TeamRosterDebriefSection";
import {
  buildPdfDocumentTitle,
  DebriefPrintReport,
  triggerDebriefPdfPrint,
  type PdfReportPreset,
} from "../components/DebriefPrintReport";
import { formatDebriefDiscordBrief } from "../lib/discordBrief";
import { formatModeLabel } from "../lib/telemetry";
import { PrismSelect } from "../components/PrismSelect";

export interface DebriefPageProps {
  onOpenReplay: (replayId: string, tMs?: number) => void;
}

function formatDelta(val: number | null, suffix = "", digits = 2): string | null {
  if (val === null || !Number.isFinite(val)) return null;
  const sign = val > 0 ? "+" : "";
  return `${sign}${digits === 0 ? Math.round(val) : val.toFixed(digits)}${suffix} vs baseline`;
}

function formatHillMmSs(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

const FACTOR_DISPLAY: Array<{ key: keyof DebriefSessionResponse["debrief"]["kpis"]["ratingFactors"]; label: string }> = [
  { key: "kills", label: "Kills" },
  { key: "dmg", label: "Damage" },
  { key: "surv", label: "Survival" },
  { key: "assists", label: "Assists" },
  { key: "trades", label: "Trades" },
  { key: "obj", label: "Objective" },
  { key: "open", label: "Openings" },
  { key: "util", label: "Utility" },
  { key: "rot", label: "Rot Cuts" },
];

const ReviewRadarChart: React.FC<{
  comms: number;
  teamwork: number;
  mental: number;
  aim: number;
  avg?: { comms: number; teamwork: number; mental: number; aim: number } | null;
}> = ({ comms, teamwork, mental, aim, avg }) => {
  const cx = 100;
  const cy = 96;
  const maxR = 66;
  const axes = [
    { label: "Comms", val: comms, avgVal: avg?.comms, angle: -Math.PI / 2 },
    { label: "Teamwork", val: teamwork, avgVal: avg?.teamwork, angle: 0 },
    { label: "Mental", val: mental, avgVal: avg?.mental, angle: Math.PI / 2 },
    { label: "Aim", val: aim, avgVal: avg?.aim, angle: Math.PI },
  ];

  const pt = (val: number, angle: number) => {
    const r = (Math.max(0, Math.min(5, val)) / 5) * maxR;
    return `${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`;
  };

  return (
    <svg viewBox="0 0 200 192" className="w-44 h-44 mx-auto">
      {[1, 2, 3, 4, 5].map((ring) => {
        const pts = axes.map((a) => pt(ring, a.angle)).join(" ");
        return (
          <polygon
            key={ring}
            points={pts}
            fill="none"
            stroke="rgba(148,163,184,0.18)"
            strokeWidth={ring === 5 ? 1.2 : 0.8}
          />
        );
      })}
      {axes.map((a) => (
        <line
          key={a.label}
          x1={cx}
          y1={cy}
          x2={cx + maxR * Math.cos(a.angle)}
          y2={cy + maxR * Math.sin(a.angle)}
          stroke="rgba(148,163,184,0.22)"
          strokeWidth={1}
        />
      ))}
      {avg && (
        <polygon
          points={axes.map((a) => pt(a.avgVal ?? 0, a.angle)).join(" ")}
          fill="rgba(245,158,11,0.14)"
          stroke="#f59e0b"
          strokeDasharray="3 2"
          strokeWidth={1.4}
        />
      )}
      <polygon
        points={axes.map((a) => pt(a.val, a.angle)).join(" ")}
        fill="rgba(212, 255, 59,0.26)"
        stroke="#d4ff3b"
        strokeWidth={2}
      />
      {axes.map((a) => {
        const lx = cx + (maxR + 18) * Math.cos(a.angle);
        const ly = cy + (maxR + 16) * Math.sin(a.angle) + 3;
        return (
          <text
            key={a.label}
            x={lx}
            y={ly}
            textAnchor="middle"
            fontSize="9.5"
            fill="#cbd5e1"
            className="font-medium"
          >
            {a.label} ({a.val})
          </text>
        );
      })}
    </svg>
  );
};

export const DebriefPage: React.FC<DebriefPageProps> = ({ onOpenReplay }) => {
  const pushToast = usePrismToast();
  const [focusSide, setFocusSide] = useState<"us" | "opponent">("us");
  const [sessions, setSessions] = useState<DebriefSessionItem[]>([]);
  const [selectedSessionKey, setSelectedSessionKey] = useState<string>("");
  const [focusPlayerId, setFocusPlayerId] = useState<string>("");
  const [pdfPreset, setPdfPreset] = useState<PdfReportPreset>(() =>
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("pdf") === "1page"
      ? "one_page"
      : "full",
  );
  const [exportingPdf, setExportingPdf] = useState<string | null>(null);
  const [pngChunks, setPngChunks] = useState<DebriefPngChunk[] | null>(null);
  const [data, setData] = useState<DebriefSessionResponse | null>(null);
  const [expandedMaps, setExpandedMaps] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [copiedBrief, setCopiedBrief] = useState(false);
  const [savedObjKeys, setSavedObjKeys] = useState<Record<string, boolean>>({});

  // Review form state
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewerName, setReviewerName] = useState("Coach / Self");
  const [stars, setStars] = useState(4);
  const [comms, setComms] = useState(4);
  const [teamwork, setTeamwork] = useState(4);
  const [mental, setMental] = useState(4);
  const [aim, setAim] = useState(4);
  const [reviewNotes, setReviewNotes] = useState("");
  const [savingReview, setSavingReview] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const selectedSessionKeyRef = useRef(selectedSessionKey);
  selectedSessionKeyRef.current = selectedSessionKey;
  useGlobalLoadingIndicator("debrief-fetch", loading || refreshing);

  const loadSessionsAndDebrief = useCallback(
    async (explicitSessionKey?: string, explicitPlayerId?: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setRefreshing(true);
      setErrorMsg(null);
      try {
        const sRes = await fetchDebriefSessions({ roomType: "custom", signal: controller.signal });
        if (controller.signal.aborted) return;
        setSessions(sRes.sessions);

        const curSession = selectedSessionKeyRef.current;
        const targetKey =
          explicitSessionKey && sRes.sessions.some((s) => s.sessionKey === explicitSessionKey)
            ? explicitSessionKey
            : curSession && sRes.sessions.some((s) => s.sessionKey === curSession)
              ? curSession
              : sRes.sessions[0]?.sessionKey ?? "";

        if (targetKey !== curSession) {
          setSelectedSessionKey(targetKey);
        }

        const dRes = await fetchSessionDebrief({
          sessionKey: targetKey || undefined,
          roomType: "custom",
          focusSide,
          focusPlayerId: (explicitPlayerId ?? focusPlayerId) || undefined,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setData(dRes);
      } catch (err) {
        if (isAbortError(err)) return;
        setErrorMsg(err instanceof Error ? err.message : "Failed to load session debrief");
      } finally {
        if (abortRef.current === controller) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [focusSide, focusPlayerId],
  );

  useEffect(() => {
    loadSessionsAndDebrief();
    return () => abortRef.current?.abort();
  }, [loadSessionsAndDebrief]);

  const debrief = data?.debrief ?? null;
  const reviews: SessionReviewRecord[] = data?.reviews ?? [];

  const avgReviewScores = useMemo(() => {
    if (reviews.length === 0) return null;
    const n = reviews.length;
    return {
      stars: Math.round((reviews.reduce((s, r) => s + r.stars, 0) / n) * 10) / 10,
      comms: Math.round((reviews.reduce((s, r) => s + r.comms, 0) / n) * 10) / 10,
      teamwork: Math.round((reviews.reduce((s, r) => s + r.teamwork, 0) / n) * 10) / 10,
      mental: Math.round((reviews.reduce((s, r) => s + r.mental, 0) / n) * 10) / 10,
      aim: Math.round((reviews.reduce((s, r) => s + r.aim, 0) / n) * 10) / 10,
    };
  }, [reviews]);

  const handleMakeObjective = async (
    idx: number,
    sug: NonNullable<DebriefSessionResponse["debrief"]["focusNext"][number]["suggestObjective"]>,
  ) => {
    const key = `${idx}:${sug.metricKey}`;
    try {
      await createObjective({
        title: sug.title,
        metricKey: sug.metricKey,
        targetValue: sug.targetValue,
        comparator: sug.comparator,
        scopeMode: sug.scopeMode,
      });
      setSavedObjKeys((prev) => ({ ...prev, [key]: true }));
      setToastMsg(`Objective added: "${sug.title}"`);
      setTimeout(() => setToastMsg(null), 3500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save objective");
    }
  };

  const handleSaveReview = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSessionKey = data?.sessionKey ?? selectedSessionKey;
    if (!targetSessionKey || !reviewerName.trim()) return;
    setSavingReview(true);
    try {
      await saveSessionReview({
        sessionKey: targetSessionKey,
        scrimId: data?.session?.scrimId ?? null,
        reviewerName: reviewerName.trim(),
        focusPlayerId: focusPlayerId || null,
        stars,
        comms,
        teamwork,
        mental,
        aim,
        notes: reviewNotes.trim() || null,
      });
      setReviewNotes("");
      setToastMsg("Session review saved");
      setTimeout(() => setToastMsg(null), 3000);
      await loadSessionsAndDebrief(targetSessionKey, focusPlayerId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save review");
    } finally {
      setSavingReview(false);
    }
  };

  const handleDeleteReview = async (id: string) => {
    try {
      await deleteSessionReview(id);
      await loadSessionsAndDebrief(selectedSessionKey, focusPlayerId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to delete review");
    }
  };

  const handleExportPdf = async (preset: PdfReportPreset, format: "pdf" | "png" = "pdf") => {
    const key = `${preset}:${format}`;
    setExportingPdf(key);
    setErrorMsg(null);
    try {
      const req = {
        kind: "session" as const,
        preset,
        sessionKey: selectedSessionKey || data?.sessionKey || undefined,
        roomType: "custom" as const,
        focusPlayerId: focusPlayerId || undefined,
        focusSide,
      };
      if (format === "png") {
        const res = await downloadDebriefPngChunks(req);
        setPngChunks(res.chunks);
        setToastMsg(
          `Split ${preset === "one_page" ? "1-Page" : "Full"} debrief into ${res.chunks.length} Messenger HD PNG chunks`,
        );
        setTimeout(() => setToastMsg(null), 3500);
        return;
      }
      const { blob, filename } = await downloadDebriefPdf({ ...req, format: "pdf" });
      triggerBlobDownload(blob, filename);
      setToastMsg(
        `Exported ${preset === "one_page" ? "1-Page" : "Full"} dark PDF (${filename})`,
      );
      setTimeout(() => setToastMsg(null), 3500);
    } catch (err) {
      if (err instanceof DebriefPdfUnavailableError && format === "pdf") {
        flushSync(() => setPdfPreset(preset));
        triggerDebriefPdfPrint(
          buildPdfDocumentTitle({
            preset,
            kind: "session",
            label: data?.session?.date ?? data?.session?.label,
            team: debrief?.focusTeamLabel,
            opp: debrief?.opponentTeamLabel,
          }),
        );
      } else {
        setErrorMsg(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}`);
      }
    } finally {
      setExportingPdf(null);
    }
  };

  return (
    <div className={debrief && debrief.mapsCount > 0 ? "has-print-report" : ""}>
      <div className="print-screen-view space-y-5">
      {/* Header & Controls */}
      <div className="prism-ticks rounded-[6px] border border-white/[0.08] bg-surface p-4 space-y-3 print-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Award className="w-4 h-4 text-prism" />
              Scrim &amp; Match Debrief
            </h1>
            <p className="text-xs text-slate-400 print-muted">
              {data?.session
                ? `${data.session.label} · ${debrief?.mapsCount ?? 0} maps (${debrief?.wins ?? 0}W–${debrief?.losses ?? 0}L${debrief?.draws ? `–${debrief.draws}D` : ""}) · Focus: ${debrief?.focusIgn ?? "Team Overview"}`
                : "Post-session coaching summary, death causes, fight distance W–L, and VOD clip jumps"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs no-print">
            {refreshing && !loading && <UpdatingBadge />}
            <button
              type="button"
              disabled={!data || !debrief || debrief.mapsCount === 0}
              onClick={() => {
                if (!data || !debrief) return;
                const text = formatDebriefDiscordBrief(data, { rosterName: debrief.focusTeamLabel });
                void navigator.clipboard?.writeText(text).then(() => {
                  setCopiedBrief(true);
                  pushToast("Copied Discord debrief brief");
                  window.setTimeout(() => setCopiedBrief(false), 2000);
                });
              }}
              className="no-print inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#101214] text-[#f4f5f7] hover:bg-[#171a1f] disabled:opacity-40 transition-colors"
              title="Copy formatted scrim debrief summary for Discord or group chat"
            >
              {copiedBrief ? <Check className="w-3.5 h-3.5 text-prism" /> : <Copy className="w-3.5 h-3.5 text-[#a0a6b2]" />}
              {copiedBrief ? "Copied" : "Copy Discord brief"}
            </button>
            <button
              type="button"
              disabled={!debrief || debrief.mapsCount === 0 || exportingPdf !== null}
              onClick={() => void handleExportPdf("one_page", "pdf")}
              className="no-print inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-prism/40 bg-prism/15 text-prism-hi hover:bg-prism/25 disabled:opacity-40"
              title="Download dark A4 1-page executive sheet PDF"
            >
              <Printer className="w-3.5 h-3.5 text-prism-soft" />
              {exportingPdf === "one_page:pdf" ? "Generating…" : "1-Page PDF"}
            </button>
            <button
              type="button"
              disabled={!debrief || debrief.mapsCount === 0 || exportingPdf !== null}
              onClick={() => void handleExportPdf("full", "pdf")}
              className="no-print inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/[0.12] bg-[#171a1f] text-slate-200 hover:text-white hover:border-prism/40 disabled:opacity-40"
              title="Download dark full multi-page debrief PDF"
            >
              <Printer className="w-3.5 h-3.5 text-prism" />
              {exportingPdf === "full:pdf" ? "Generating…" : "Full PDF"}
            </button>
            <button
              type="button"
              disabled={!debrief || debrief.mapsCount === 0 || exportingPdf !== null}
              onClick={() => void handleExportPdf("one_page", "png")}
              className="no-print inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[6px] border border-white/[0.14] bg-raised text-bone hover:border-prism/45 disabled:opacity-40 transition-colors"
              title="Download dark 2x retina 1-page executive PNG image"
            >
              <ImageIcon className="w-3.5 h-3.5 text-ink-2" />
              {exportingPdf === "one_page:png" ? "Rendering…" : "1-Page PNG"}
            </button>
            <button
              type="button"
              disabled={!debrief || debrief.mapsCount === 0 || exportingPdf !== null}
              onClick={() => void handleExportPdf("full", "png")}
              className="no-print inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[6px] border border-white/[0.12] bg-raised text-ink-2 hover:text-bone hover:border-white/[0.24] disabled:opacity-40 transition-colors"
              title="Download full-length dark 2x retina debrief PNG image"
            >
              <ImageIcon className="w-3.5 h-3.5 text-ink-3" />
              {exportingPdf === "full:png" ? "Rendering…" : "Full PNG"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 text-xs no-print">
          <div className="md:col-span-5">
            <label className="block text-[11px] text-slate-400 mb-1">Scrim / Session Block</label>
            <PrismSelect
              aria-label="Session block"
              value={selectedSessionKey}
              onChange={(e) => {
                setSelectedSessionKey(e.target.value);
                void loadSessionsAndDebrief(e.target.value, focusPlayerId);
              }}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
            >
              {sessions.length === 0 ? (
                <option value="">No matching sessions</option>
              ) : (
                sessions.map((s) => (
                  <option key={s.sessionKey} value={s.sessionKey}>
                    {s.label} ({s.wins}W-{s.losses}L · {s.mapCount} maps)
                  </option>
                ))
              )}
            </PrismSelect>
          </div>

          <div className="md:col-span-4">
            <label className="block text-[11px] text-slate-400 mb-1">Perspective (Player / Coach Overview)</label>
            <PrismSelect
              aria-label="Focus perspective"
              value={focusPlayerId}
              onChange={(e) => {
                setFocusPlayerId(e.target.value);
              }}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
            >
              <option value="">Coach Team Overview (All Roster)</option>
              {(debrief?.availablePlayers ?? []).map((p) => (
                <option key={p.playerId} value={p.playerId}>
                  {p.ign} {p.isPov ? "★ POV" : ""} ({p.maps} maps)
                </option>
              ))}
            </PrismSelect>
          </div>

          <div className="md:col-span-3">
            <label className="block text-[11px] text-slate-400 mb-1">Team View (Custom Scrims)</label>
            <TeamSideSwitcher
              focusSide={focusSide}
              focusTeamLabel={debrief?.focusTeamLabel ?? "Team 1"}
              opponentTeamLabel={debrief?.opponentTeamLabel ?? "Team 2"}
              onChangeSide={(side) => {
                setFocusSide(side);
                setFocusPlayerId("");
              }}
            />
          </div>
        </div>
      </div>

      {toastMsg && (
        <div className="rounded-md border border-prism/40 bg-prism/15 px-3 py-2 text-xs text-prism-hi flex items-center gap-2 no-print">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <InlineErrorBanner
          message={errorMsg}
          onRetry={() => loadSessionsAndDebrief()}
          onDismiss={() => setErrorMsg(null)}
        />
      )}

      {loading && !debrief ? (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-20 rounded-lg" />
          ))}
        </div>
      ) : !debrief || debrief.mapsCount === 0 ? (
        <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-8 text-center text-xs text-slate-400">
          No custom scrim replays found yet. Import custom scrim `.bin` files in Matches to generate team and roster debriefs.
        </div>
      ) : (
        <>
          <TeamBriefOverviewPanel teamBrief={debrief.teamBrief} />

          {/* 6 KPI Tiles */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 print:grid-cols-3 gap-3">
            {[
              {
                label: "Match Rating",
                value: debrief.kpis.rating.toFixed(2),
                sub: formatDelta(debrief.kpis.ratingDelta, "", 2) ?? "1.00 = lobby avg",
                accent: debrief.kpis.rating >= 1.05 ? "text-prism-soft" : debrief.kpis.rating < 0.92 ? "text-rose-300" : "text-slate-100",
              },
              {
                label: "K / D",
                value: debrief.kpis.kd.toFixed(2),
                sub: `${debrief.kpis.kills}K / ${debrief.kpis.deaths}D${debrief.kpis.kdDelta !== null ? ` (${debrief.kpis.kdDelta >= 0 ? "+" : ""}${debrief.kpis.kdDelta.toFixed(2)})` : ""}`,
                accent: debrief.kpis.kd >= 1 ? "text-prism-soft" : "text-amber-300",
              },
              {
                label: debrief.kpis.hasSnd && debrief.kpis.sndAdr !== null ? "S&D ADR" : "Dmg / Map",
                value:
                  debrief.kpis.hasSnd && debrief.kpis.sndAdr !== null
                    ? `${Math.round(debrief.kpis.sndAdr)}`
                    : debrief.kpis.dmgPerMap !== null
                      ? `${Math.round(debrief.kpis.dmgPerMap)}`
                      : "—",
                sub: debrief.kpis.dmgPerMap !== null ? `${Math.round(debrief.kpis.dmgPerMap)} total dmg/map` : "No damage telemetry",
                accent: "text-slate-100",
              },
              {
                label: "Hill Time / Map",
                value: formatHillMmSs(debrief.kpis.hillTimeSecPerMap),
                sub:
                  formatDelta(debrief.kpis.hillTimeDeltaSec, "s", 0) ??
                  (debrief.kpis.hasHp ? "Hardpoint objective" : "No HP maps"),
                accent: "text-sky-300",
              },
              {
                label: "Deaths Traded",
                value: debrief.kpis.deathsTradedPct !== null ? `${debrief.kpis.deathsTradedPct.toFixed(0)}%` : "—",
                sub: `${debrief.whyYouDied.tradedPct.toFixed(0)}% lobby trade rate`,
                accent: (debrief.kpis.deathsTradedPct ?? 0) >= 45 ? "text-prism-soft" : "text-amber-300",
              },
              {
                label: "Avg Alive / Life",
                value:
                  debrief.kpis.avgAliveSecPerLife !== null
                    ? `${debrief.kpis.avgAliveSecPerLife.toFixed(1)}s`
                    : "—",
                sub: `${debrief.wins}W – ${debrief.losses}L session`,
                accent: "text-slate-100",
              },
            ].map((tile) => (
              <div
                key={tile.label}
                className="rounded-lg border border-white/[0.08] bg-[#101214] p-3 print-card"
              >
                <div className="text-[11px] text-slate-400 print-muted">{tile.label}</div>
                <div className={`text-xl font-bold tabular-nums mt-0.5 ${tile.accent}`}>{tile.value}</div>
                <div className="text-[11px] text-slate-500 mt-0.5 truncate print-muted">{tile.sub}</div>
              </div>
            ))}
          </div>

          {debrief.mechanics && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 print-card">
              {[
                { label: "Slides / Map", value: debrief.mechanics.slidesPerMap.toFixed(1) },
                { label: "Jumps / Map", value: debrief.mechanics.jumpsPerMap.toFixed(1) },
                { label: "Prones / Map", value: debrief.mechanics.pronesPerMap.toFixed(1) },
                {
                  label: "Avg Bullets / Kill",
                  value:
                    debrief.mechanics.avgBulletsToKill !== null
                      ? debrief.mechanics.avgBulletsToKill.toFixed(2)
                      : "—",
                },
                {
                  label: "Avg TTK",
                  value:
                    debrief.mechanics.avgTtkMs !== null
                      ? `${Math.round(debrief.mechanics.avgTtkMs)} ms`
                      : "—",
                },
              ].map((m) => (
                <div
                  key={m.label}
                  className="rounded-lg border border-white/[0.08] bg-[#101214] px-3 py-2"
                >
                  <div className="text-[10px] text-slate-400">{m.label}</div>
                  <div className="text-sm font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                    {m.value}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Narrative Verdict + 9 Rating Factors */}
          <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 print-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                <Flame className="w-4 h-4 text-amber-400" />
                Session Verdict
                {debrief.verdict.comparedMaps > 0 && (
                  <span className="text-[11px] font-normal text-slate-400 print-muted">
                    (compared vs prior {debrief.verdict.comparedMaps} maps)
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                {debrief.verdict.bestFactor && (
                  <span className="px-2 py-0.5 rounded bg-prism/15 border border-prism/40 text-prism-hi">
                    Peak: {debrief.verdict.bestFactor.label} {debrief.verdict.bestFactor.value.toFixed(2)}×
                  </span>
                )}
                {debrief.verdict.weakestFactor && (
                  <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200">
                    Drag: {debrief.verdict.weakestFactor.label} {debrief.verdict.weakestFactor.value.toFixed(2)}×
                  </span>
                )}
              </div>
            </div>
            <p className="text-xs text-slate-200 leading-relaxed">{debrief.verdict.summaryLine}</p>
            <div className="grid grid-cols-3 sm:grid-cols-5 xl:grid-cols-9 gap-1.5 pt-1">
              {FACTOR_DISPLAY.map(({ key, label }) => {
                const v = debrief.kpis.ratingFactors[key];
                const tone =
                  v >= 1.15
                    ? "border-prism/40 bg-prism/10 text-prism-hi"
                    : v < 0.85
                      ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                      : "border-white/[0.08] bg-[#08090a] text-slate-300";
                return (
                  <div key={key} className={`rounded border px-2 py-1 text-center ${tone}`}>
                    <div className="text-[10px] opacity-80">{label}</div>
                    <div className="text-xs font-mono font-semibold tabular-nums">{v.toFixed(2)}×</div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* What Worked vs Focus Next */}
          <div className="grid grid-cols-1 lg:grid-cols-2 print:grid-cols-2 gap-4">
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2.5 print-card">
              <div className="text-xs font-semibold text-prism-soft flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                What Worked
              </div>
              {debrief.whatWorked.length === 0 ? (
                <div className="text-xs text-slate-500">Not enough standout highs recorded yet.</div>
              ) : (
                <div className="space-y-2">
                  {debrief.whatWorked.map((item, idx) => (
                    <div
                      key={idx}
                      className="rounded border border-prism/20 bg-prism/[0.05] p-2.5 space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-100">
                        <span>{item.title}</span>
                        {item.metric && (
                          <span className="font-mono text-[11px] text-prism-soft">{item.metric}</span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 print-muted">{item.detail}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2.5 print-card">
              <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                Focus Next (Actionable VOD + Objectives)
              </div>
              {debrief.focusNext.length === 0 ? (
                <div className="text-xs text-slate-500">Clean session — no red-flag drags detected.</div>
              ) : (
                <div className="space-y-2.5">
                  {debrief.focusNext.map((item, idx) => {
                    const objKey = item.suggestObjective
                      ? `${idx}:${item.suggestObjective.metricKey}`
                      : "";
                    const alreadySaved = objKey ? Boolean(savedObjKeys[objKey]) : false;
                    return (
                      <div
                        key={idx}
                        className="rounded border border-amber-500/25 bg-amber-500/[0.05] p-2.5 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-100">
                          <span>{item.title}</span>
                          {item.metricText && (
                            <span className="font-mono text-[11px] text-amber-300">{item.metricText}</span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-300 print-muted">{item.tip}</p>
                        {(item.clips.length > 0 || item.suggestObjective) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 no-print">
                            {item.clips.map((clip, cIdx) => (
                              <button
                                key={`${clip.replayId}-${clip.tMs}-${cIdx}`}
                                type="button"
                                onClick={() => onOpenReplay(clip.replayId, clip.tMs)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#08090a] border border-white/[0.1] text-[11px] text-prism-soft hover:border-prism"
                              >
                                <Play className="w-2.5 h-2.5 fill-current" />
                                {clip.mapName} {clip.timeLabel}
                              </button>
                            ))}
                            {item.suggestObjective && (
                              <button
                                type="button"
                                disabled={alreadySaved}
                                onClick={() => handleMakeObjective(idx, item.suggestObjective!)}
                                className={`ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium ${
                                  alreadySaved
                                    ? "border-prism/40 bg-prism/20 text-prism-hi"
                                    : "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                                }`}
                              >
                                <Target className="w-3 h-3" />
                                {alreadySaved ? "Objective Added" : "Make it an objective"}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 3-Column Diagnostics: Why You Died | Your Fights | Hill Positioning */}
          <div className="grid grid-cols-1 lg:grid-cols-3 print:grid-cols-2 gap-4">
            {/* Why You Died */}
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 print-card">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                  <Shield className="w-4 h-4 text-rose-400" />
                  Why You Died ({debrief.whyYouDied.totalDeaths})
                </h2>
                <span className="text-[11px] text-slate-400">
                  Traded: <strong className="text-prism-soft">{debrief.whyYouDied.tradedPct.toFixed(0)}%</strong>
                </span>
              </div>
              <div className="space-y-2">
                {debrief.whyYouDied.rows.map((r) => {
                  const barColor =
                    r.tone === "bad"
                      ? "bg-rose-500"
                      : r.tone === "ok"
                        ? "bg-prism"
                        : "bg-slate-500";
                  return (
                    <div key={r.key} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-200">{r.label}</span>
                        <span className="font-mono text-slate-300 tabular-nums">
                          {r.count} ({r.pct.toFixed(0)}%)
                          {r.lobbyPct !== null && (
                            <span className="text-slate-500"> · lobby {r.lobbyPct.toFixed(0)}%</span>
                          )}
                        </span>
                      </div>
                      <div className="h-1.5 rounded bg-[#08090a] overflow-hidden">
                        <div
                          className={`h-full rounded ${barColor}`}
                          style={{ width: `${Math.min(100, Math.max(2, r.pct))}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              {debrief.whyYouDied.killedMostlyBy.length > 0 && (
                <div className="pt-2 border-t border-white/[0.06] text-[11px] text-slate-400 flex flex-wrap gap-1.5">
                  <span className="text-slate-500">Killed mostly by:</span>
                  {debrief.whyYouDied.killedMostlyBy.map((k) => (
                    <span key={k.category} className="px-1.5 py-0.5 rounded bg-[#08090a] text-slate-300">
                      {k.category} ({k.count})
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Your Fights */}
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 print-card">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                  <Crosshair className="w-4 h-4 text-prism" />
                  Your Fights (Distance W–L)
                </h2>
                {debrief.yourFights.topWeapon && (
                  <span className="text-[11px] text-prism-soft">
                    Top: {debrief.yourFights.topWeapon.name} ({debrief.yourFights.topWeapon.kills}K)
                  </span>
                )}
              </div>
              <div className="space-y-2.5">
                {debrief.yourFights.duels.map((d) => {
                  const tot = d.wins + d.losses;
                  return (
                    <div key={d.bucket} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-200 font-medium">{d.label} ({d.bucket})</span>
                        <span className="font-mono tabular-nums text-slate-300">
                          {d.wins}W – {d.losses}L ·{" "}
                          <strong className={d.winPct >= 52 ? "text-prism-soft" : d.winPct < 45 ? "text-rose-300" : "text-slate-200"}>
                            {tot > 0 ? `${d.winPct.toFixed(0)}%` : "—"}
                          </strong>
                        </span>
                      </div>
                      <div className="h-2 rounded bg-[#08090a] overflow-hidden flex">
                        <div
                          className="h-full bg-prism"
                          style={{ width: `${tot > 0 ? d.winPct : 0}%` }}
                        />
                        <div
                          className="h-full bg-rose-500/70"
                          style={{ width: `${tot > 0 ? 100 - d.winPct : 0}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              {debrief.yourFights.killCategories.length > 0 && (
                <div className="pt-2 border-t border-white/[0.06] flex flex-wrap gap-1.5 text-[11px]">
                  {debrief.yourFights.killCategories.map((c) => (
                    <span
                      key={c.category}
                      className="px-2 py-0.5 rounded bg-[#08090a] border border-white/[0.06] text-slate-300"
                    >
                      {c.category}: {c.sharePct.toFixed(0)}%
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Hill Positioning */}
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 print-card">
              <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                <Target className="w-4 h-4 text-sky-400" />
                Hill Positioning (Hardpoint)
              </h2>
              {debrief.hillPositioning ? (
                <div className="space-y-3">
                  <div className="h-4 rounded bg-[#08090a] overflow-hidden flex text-[10px] font-mono">
                    <div
                      className="bg-prism text-slate-950 font-semibold flex items-center justify-center"
                      style={{ width: `${debrief.hillPositioning.onPct}%` }}
                      title={`On hill ${debrief.hillPositioning.onPct.toFixed(0)}%`}
                    >
                      {debrief.hillPositioning.onPct >= 14 ? `${debrief.hillPositioning.onPct.toFixed(0)}%` : ""}
                    </div>
                    <div
                      className="bg-sky-500/80 text-slate-950 font-semibold flex items-center justify-center"
                      style={{ width: `${debrief.hillPositioning.edge8mPct}%` }}
                      title={`Edge <=8m ${debrief.hillPositioning.edge8mPct.toFixed(0)}%`}
                    >
                      {debrief.hillPositioning.edge8mPct >= 14 ? `${debrief.hillPositioning.edge8mPct.toFixed(0)}%` : ""}
                    </div>
                    <div
                      className="bg-slate-600 text-slate-100 flex items-center justify-center"
                      style={{ width: `${debrief.hillPositioning.awayPct}%` }}
                      title={`Away ${debrief.hillPositioning.awayPct.toFixed(0)}%`}
                    >
                      {debrief.hillPositioning.awayPct >= 14 ? `${debrief.hillPositioning.awayPct.toFixed(0)}%` : ""}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center text-[11px]">
                    <div className="rounded bg-[#08090a] p-2">
                      <div className="text-prism-soft font-semibold tabular-nums">
                        {debrief.hillPositioning.onPct.toFixed(1)}%
                      </div>
                      <div className="text-slate-400">On Hill</div>
                    </div>
                    <div className="rounded bg-[#08090a] p-2">
                      <div className="text-sky-300 font-semibold tabular-nums">
                        {debrief.hillPositioning.edge8mPct.toFixed(1)}%
                      </div>
                      <div className="text-slate-400">Edge (&le;8m)</div>
                    </div>
                    <div className="rounded bg-[#08090a] p-2">
                      <div className="text-slate-300 font-semibold tabular-nums">
                        {debrief.hillPositioning.awayPct.toFixed(1)}%
                      </div>
                      <div className="text-slate-400">Away</div>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Contested hill time / HP map:{" "}
                    <strong className="text-slate-200 tabular-nums">
                      {debrief.hillPositioning.contestedSecPerMap.toFixed(1)}s
                    </strong>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-500">
                  No Hardpoint maps in this session block (position telemetry applies to HP hills).
                </div>
              )}
            </div>
          </div>

          {/* Map-by-Map Breakdown + Expandable Rotation Grid */}
          <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 print-section">
            <h2 className="text-xs font-semibold text-slate-100">Map-by-Map Session Log</h2>
            <div className="sm:hidden divide-y divide-white/[0.06] no-print">
              {debrief.mapByMap.map((m) => {
                const expanded = Boolean(expandedMaps[m.replayId]);
                const hasRot = m.rotationGrid.length > 0;
                return (
                  <div key={m.replayId} className="py-3 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-100 truncate">{m.mapName}</div>
                        <div className="text-[11px] text-slate-400">
                          {formatModeLabel(m.mode)}{m.opponent ? ` · vs ${m.opponent}` : ""}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded font-semibold text-[11px] shrink-0 tabular-nums ${
                          m.outcome === "W"
                            ? "bg-prism/20 text-prism-soft"
                            : m.outcome === "L"
                              ? "bg-rose-500/20 text-rose-300"
                              : "bg-slate-600/30 text-slate-300"
                        }`}
                      >
                        {m.outcome} {m.scoreLabel}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-[11px]">
                      <div>
                        <div className="text-slate-500 font-sans">Rating</div>
                        <div className="text-slate-100 font-semibold">{m.rating.toFixed(2)}</div>
                      </div>
                      <div>
                        <div className="text-slate-500 font-sans">K / D</div>
                        <div className="text-slate-200">{m.kills}/{m.deaths}</div>
                      </div>
                      <div>
                        <div className="text-slate-500 font-sans">Dmg</div>
                        <div className="text-slate-300">{Math.round(m.damage)}</div>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      {hasRot ? (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedMaps((prev) => ({
                              ...prev,
                              [m.replayId]: !prev[m.replayId],
                            }))
                          }
                          className="inline-flex items-center gap-1 h-9 px-2.5 rounded border border-white/10 bg-[#08090a] text-[11px] text-slate-300"
                        >
                          {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          Rotations
                        </button>
                      ) : <span />}
                      <button
                        type="button"
                        onClick={() => onOpenReplay(m.replayId)}
                        className="inline-flex items-center gap-1 h-9 px-3 rounded bg-prism/15 border border-prism/35 text-[11px] font-medium text-prism-hi"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        Watch
                      </button>
                    </div>
                    {expanded && hasRot && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {m.rotationGrid.map((cell, cIdx) => {
                          const cls =
                            cell.status === "ok"
                              ? "bg-prism/20 border-prism/50 text-prism-hi"
                              : cell.status === "late"
                                ? "bg-amber-500/20 border-amber-500/50 text-amber-200"
                                : cell.status === "died"
                                  ? "bg-rose-500/20 border-rose-500/50 text-rose-200"
                                  : cell.status === "deep"
                                    ? "bg-purple-500/20 border-purple-500/50 text-purple-200"
                                    : "bg-slate-800/60 border-white/[0.08] text-slate-400";
                          return (
                            <span
                              key={`${cell.label}-${cell.cycle}-${cIdx}`}
                              className={`px-2 py-1 rounded border text-[11px] font-mono ${cls}`}
                            >
                              {cell.label}
                              {cell.arrivalSec !== null ? ` ${cell.arrivalSec.toFixed(1)}s` : ""}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="hidden sm:block print:block overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/[0.08] text-slate-400 text-[11px]">
                    <th className="py-2 pr-2">Map</th>
                    <th className="py-2 px-2">Mode</th>
                    <th className="py-2 px-2">Opponent</th>
                    <th className="py-2 px-2">Result</th>
                    <th className="py-2 px-2 text-right">Rating</th>
                    <th className="py-2 px-2 text-right">K / D</th>
                    <th className="py-2 px-2 text-right">Dmg</th>
                    <th className="py-2 px-2 text-right">Hill / ADR</th>
                    <th className="py-2 px-2">Best / Drag</th>
                    <th className="py-2 pl-2 text-right no-print">Replay</th>
                  </tr>
                </thead>
                <tbody>
                  {debrief.mapByMap.map((m) => {
                    const expanded = Boolean(expandedMaps[m.replayId]);
                    const hasRot = m.rotationGrid.length > 0;
                    return (
                      <React.Fragment key={m.replayId}>
                        <tr className="border-b border-white/[0.05] hover:bg-white/[0.03]">
                          <td className="py-2 pr-2 font-medium text-slate-100">
                            <div className="flex items-center gap-1.5">
                              {hasRot ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedMaps((prev) => ({
                                      ...prev,
                                      [m.replayId]: !prev[m.replayId],
                                    }))
                                  }
                                  className="text-slate-400 hover:text-white no-print"
                                  aria-label={`Toggle rotation grid for ${m.mapName}`}
                                >
                                  {expanded ? (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              ) : (
                                <span className="w-3.5 inline-block" />
                              )}
                              {m.mapName}
                            </div>
                          </td>
                          <td className="py-2 px-2 text-slate-300">{formatModeLabel(m.mode)}</td>
                          <td className="py-2 px-2 text-slate-300">{m.opponent || "—"}</td>
                          <td className="py-2 px-2 tabular-nums">
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold text-[11px] ${
                                m.outcome === "W"
                                  ? "bg-prism/20 text-prism-soft"
                                  : m.outcome === "L"
                                    ? "bg-rose-500/20 text-rose-300"
                                    : "bg-slate-600/30 text-slate-300"
                              }`}
                            >
                              {m.outcome} {m.scoreLabel}
                            </span>
                          </td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-100">
                            {m.rating.toFixed(2)}
                          </td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                            {m.kills}/{m.deaths}
                          </td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-300">
                            {Math.round(m.damage)}
                          </td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-300">
                            {m.hillTimeSec !== null
                              ? `${formatHillMmSs(m.hillTimeSec)}`
                              : m.sndAdr !== null
                                ? `${Math.round(m.sndAdr)} ADR`
                                : "—"}
                          </td>
                          <td className="py-2 px-2 text-[11px] text-slate-400">
                            {m.strongestFactor && <span className="text-prism-soft">+{m.strongestFactor}</span>}
                            {m.strongestFactor && m.weakestFactor ? " / " : ""}
                            {m.weakestFactor && <span className="text-rose-300">-{m.weakestFactor}</span>}
                          </td>
                          <td className="py-2 pl-2 text-right no-print">
                            <button
                              type="button"
                              onClick={() => onOpenReplay(m.replayId)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#08090a] border border-white/[0.1] text-[11px] text-prism-soft hover:border-prism"
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              Watch
                            </button>
                          </td>
                        </tr>
                        {expanded && hasRot && (
                          <tr className="bg-[#08090a]/80 border-b border-white/[0.06]">
                            <td colSpan={10} className="px-4 py-2.5">
                              <div className="text-[11px] text-slate-400 mb-1.5">
                                Hardpoint Rotation Grid ({m.totalRotations - m.lateCount}/{m.totalRotations} on time)
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {m.rotationGrid.map((cell, cIdx) => {
                                  const cls =
                                    cell.status === "ok"
                                      ? "bg-prism/20 border-prism/50 text-prism-hi"
                                      : cell.status === "late"
                                        ? "bg-amber-500/20 border-amber-500/50 text-amber-200"
                                        : cell.status === "died"
                                          ? "bg-rose-500/20 border-rose-500/50 text-rose-200"
                                          : cell.status === "deep"
                                            ? "bg-purple-500/20 border-purple-500/50 text-purple-200"
                                            : "bg-slate-800/60 border-white/[0.08] text-slate-400";
                                  return (
                                    <span
                                      key={`${cell.label}-${cell.cycle}-${cIdx}`}
                                      className={`px-2 py-1 rounded border text-[11px] font-mono ${cls}`}
                                    >
                                      {cell.label} ({cell.status}
                                      {cell.arrivalSec !== null ? ` ${cell.arrivalSec.toFixed(1)}s` : ""})
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Full Roster Individual Debriefs (Pros / Cons / What Worked / Focus Next) */}
          <RosterDebriefGrid
            cards={debrief.playerCards}
            focusedPlayerId={debrief.focusPlayerId}
            teamLabel={debrief.focusTeamLabel}
            onWatchClip={onOpenReplay}
          />

          {/* Rate This Session + SVG Radar + Reviews Feed */}
          <div className={`rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 ${reviews.length > 0 ? "print-section" : "no-print"}`}>
            <button
              type="button"
              onClick={() => setReviewOpen((o) => !o)}
              className="w-full flex items-center justify-between text-left"
            >
              <div className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                <Star className="w-4 h-4 text-amber-400" />
                Rate This Session &amp; Team Reviews ({reviews.length})
                {avgReviewScores && (
                  <span className="text-[11px] font-normal text-amber-300">
                    Avg {avgReviewScores.stars}★ · Comms {avgReviewScores.comms} · TW {avgReviewScores.teamwork} · Mental {avgReviewScores.mental} · Aim {avgReviewScores.aim}
                  </span>
                )}
              </div>
              {reviewOpen ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {(reviewOpen || reviews.length > 0) && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2 border-t border-white/[0.06]">
                <form onSubmit={handleSaveReview} className="lg:col-span-5 space-y-2.5 text-xs no-print">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={reviewerName}
                      onChange={(e) => setReviewerName(e.target.value)}
                      placeholder="Reviewer / Player Name"
                      className="flex-1 rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
                    />
                    <div className="flex items-center gap-1" aria-label="Star rating">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setStars(n)}
                          aria-label={`${n} stars`}
                          className="p-0.5"
                        >
                          <Star
                            className={`w-4 h-4 ${
                              n <= stars ? "text-amber-400 fill-amber-400" : "text-slate-600"
                            }`}
                          />
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { label: "Comms", val: comms, set: setComms },
                      { label: "Teamwork", val: teamwork, set: setTeamwork },
                      { label: "Mental", val: mental, set: setMental },
                      { label: "Aim", val: aim, set: setAim },
                    ].map((axis) => (
                      <div key={axis.label} className="rounded bg-[#08090a] p-2">
                        <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                          <span>{axis.label}</span>
                          <span className="font-mono text-prism-soft">{axis.val}/5</span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={5}
                          step={1}
                          value={axis.val}
                          onChange={(e) => axis.set(Number(e.target.value))}
                          className="w-full accent-prism"
                        />
                      </div>
                    ))}
                  </div>

                  <textarea
                    rows={2}
                    placeholder="Key callout / discipline takeaways from this session..."
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                    className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
                  />

                  <button
                    type="submit"
                    disabled={savingReview || !reviewerName.trim()}
                    className="px-3 py-1.5 rounded bg-prism text-slate-950 font-semibold hover:bg-prism disabled:opacity-50"
                  >
                    {savingReview ? "Saving..." : "Submit Session Review"}
                  </button>
                </form>

                <div className="lg:col-span-3 flex flex-col items-center justify-center rounded bg-[#08090a] p-3">
                  <ReviewRadarChart
                    comms={comms}
                    teamwork={teamwork}
                    mental={mental}
                    aim={aim}
                    avg={avgReviewScores}
                  />
                  <div className="text-[10px] text-slate-400 mt-1">
                    Teal: Draft {avgReviewScores ? "· Amber dashed: Session avg" : ""}
                  </div>
                </div>

                <div className="lg:col-span-4 space-y-2 max-h-60 overflow-y-auto">
                  {reviews.length === 0 ? (
                    <div className="text-xs text-slate-500 p-3 rounded bg-[#08090a]">
                      No reviews saved for this session yet.
                    </div>
                  ) : (
                    reviews.map((rev) => (
                      <div key={rev.id} className="rounded bg-[#08090a] border border-white/[0.06] p-2.5 space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-100">{rev.reviewerName}</span>
                          <div className="flex items-center gap-2">
                            <span className="text-amber-300 font-mono">{rev.stars}★</span>
                            <button
                              type="button"
                              onClick={() => handleDeleteReview(rev.id)}
                              className="text-slate-500 hover:text-rose-400 no-print"
                              aria-label="Delete review"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          Comms {rev.comms} · TW {rev.teamwork} · Mental {rev.mental} · Aim {rev.aim}
                        </div>
                        {rev.notes && <p className="text-[11px] text-slate-300">{rev.notes}</p>}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}
      </div>

      {debrief && debrief.mapsCount > 0 && (
        <DebriefPrintReport
          preset={pdfPreset}
          kind="session"
          sessionDebrief={debrief}
          sessionMeta={data?.session ?? null}
          reviews={reviews}
        />
      )}
      <PngChunksModal chunks={pngChunks} onClose={() => setPngChunks(null)} />
    </div>
  );
};
