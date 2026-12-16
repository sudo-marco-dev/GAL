import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { MatchDebrief, UtilityAnalysis } from "@codm/analytics";
import { getTacticalMapById } from "@codm/maps";
import { lookupWeapon, type MatchReplayV1 } from "@codm/replay-parser";
import {
  ArrowLeft,
  Award,
  BarChart2,
  Crosshair,
  Download,
  FileText,
  Flame,
  Ghost,
  MapPin,
  Play,
  Printer,
  Save,
  Shield,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { MapCalibrator } from "../components/MapCalibrator";
import { ReplayCanvas } from "../components/ReplayCanvas";
import {
  createAnnotation,
  deleteAnnotation,
  fetchAnnotations,
  fetchMapDetail,
  fetchReplayAnalytics,
  fetchReplayDebrief,
  fetchReplayDebriefMarkdown,
  fetchReplayDetail,
  fetchReplays,
  fetchReplayUtility,
  mergeReplayPov,
  patchReplay,
  type AnnotationGeometry,
  type AnnotationRecord,
  type MapCalibrationRecord,
  type ReplayAnalyticsResponse,
  type ReplayDetailResponse,
  type ReplaySummary,
} from "../lib/api";
import { formatClockMs, formatModeLabel } from "../lib/telemetry";

export type ReplayTab = "players" | "kills" | "zones" | "stuff" | "notes";
export type ReplayViewMode = "replay" | "analysis";

export interface ReplayPageProps {
  replayId: string;
  initialTimeMs?: number;
  initialViewMode?: ReplayViewMode;
  onBackToLibrary?: () => void;
}

export const ReplayPage: React.FC<ReplayPageProps> = ({
  replayId,
  initialTimeMs = 0,
  initialViewMode = "replay",
  onBackToLibrary,
}) => {
  const [detail, setDetail] = useState<ReplayDetailResponse | null>(null);
  const [analytics, setAnalytics] = useState<ReplayAnalyticsResponse | null>(null);
  const [debrief, setDebrief] = useState<MatchDebrief | null>(null);
  const [utilityAnalysis, setUtilityAnalysis] = useState<UtilityAnalysis | null>(null);
  const [calibration, setCalibration] = useState<MapCalibrationRecord | null>(null);
  const [userImageUrl, setUserImageUrl] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [libraryReplays, setLibraryReplays] = useState<ReplaySummary[]>([]);

  const [ghostReplay, setGhostReplay] = useState<MatchReplayV1 | null>(null);
  const [ghostReplayId, setGhostReplayId] = useState<string>("");
  const [followedPlayerId, setFollowedPlayerId] = useState<string | null>(null);

  const [timeMs, setTimeMs] = useState<number>(initialTimeMs);
  const [viewMode, setViewMode] = useState<ReplayViewMode>(initialViewMode);
  const [activeTab, setActiveTab] = useState<ReplayTab>("players");
  const [stuffFilter, setStuffFilter] = useState<"all" | "t0" | "t1" | "wasted">("all");
  const [showCalibrator, setShowCalibrator] = useState(false);
  const [showMergeModal, setShowMergeModal] = useState(false);

  const [notesDraft, setNotesDraft] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);
  const [mergeSecondaryId, setMergeSecondaryId] = useState("");
  const [busyMerge, setBusyMerge] = useState(false);
  const [mapControlOpen, setMapControlOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setTimeMs(initialTimeMs);
  }, [replayId, initialTimeMs]);

  useEffect(() => {
    setViewMode(initialViewMode);
  }, [replayId, initialViewMode]);

  const loadReplay = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [det, an, debRes, utRes, anns, lib] = await Promise.all([
        fetchReplayDetail(replayId),
        fetchReplayAnalytics(replayId).catch(() => null),
        fetchReplayDebrief(replayId).catch(() => null),
        fetchReplayUtility(replayId).catch(() => null),
        fetchAnnotations(replayId).catch(() => ({ replayId, annotations: [] })),
        fetchReplays({ includeTraining: true }).catch(() => ({ replays: [] })),
      ]);
      setDetail(det);
      if (initialTimeMs <= 0 && (det.replay.meta.liveStartMs ?? 0) > 3500) {
        setTimeMs(Math.max(0, (det.replay.meta.liveStartMs ?? 0) - 3000));
      }
      setNotesDraft(det.metaRow.notes ?? "");
      setAnalytics(an);
      setDebrief(debRes?.debrief ?? null);
      setUtilityAnalysis(utRes?.utility ?? null);
      setAnnotations(anns.annotations);
      setLibraryReplays(lib.replays.filter((r) => r.id !== replayId));

      const mapRes = await fetchMapDetail(det.replay.meta.mapId).catch(() => null);
      setCalibration(mapRes?.calibration ?? null);
      setUserImageUrl(mapRes?.userImageUrl ?? null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load replay");
    } finally {
      setLoading(false);
    }
  }, [replayId]);

  useEffect(() => {
    loadReplay();
  }, [loadReplay]);

  const handleSelectGhost = async (selectedId: string) => {
    setGhostReplayId(selectedId);
    if (!selectedId) {
      setGhostReplay(null);
      return;
    }
    try {
      const det = await fetchReplayDetail(selectedId);
      setGhostReplay(det.replay);
    } catch {
      setGhostReplay(null);
    }
  };

  const handleCreateAnnotation = async (payload: {
    roundLabel: string | null;
    tMs: number;
    kind: "stroke" | "arrow" | "circle" | "pin";
    geometry: AnnotationGeometry;
    label?: string | null;
    color: string;
  }) => {
    const res = await createAnnotation(replayId, payload);
    setAnnotations((prev) => [...prev, res.annotation]);
    return res.annotation;
  };

  const handleDeleteAnnotation = async (annotationId: string) => {
    await deleteAnnotation(replayId, annotationId);
    setAnnotations((prev) => prev.filter((a) => a.id !== annotationId));
  };

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    try {
      await patchReplay(replayId, { notes: notesDraft.trim() || null });
    } finally {
      setSavingNotes(false);
    }
  };

  const handleMergeById = async () => {
    if (!mergeSecondaryId) return;
    setBusyMerge(true);
    try {
      const res = await mergeReplayPov(replayId, { secondaryReplayId: mergeSecondaryId });
      setDetail((prev) =>
        prev ? { ...prev, replay: res.replay, summary: res.summary, povs: res.povs } : prev,
      );
      const an = await fetchReplayAnalytics(replayId).catch(() => null);
      if (an) setAnalytics(an);
      setShowMergeModal(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to merge POV");
    } finally {
      setBusyMerge(false);
    }
  };

  const handleMergeFile = async (file: File) => {
    setBusyMerge(true);
    try {
      const res = await mergeReplayPov(replayId, { file });
      setDetail((prev) =>
        prev ? { ...prev, replay: res.replay, summary: res.summary, povs: res.povs } : prev,
      );
      const an = await fetchReplayAnalytics(replayId).catch(() => null);
      if (an) setAnalytics(an);
      setShowMergeModal(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to merge POV file");
    } finally {
      setBusyMerge(false);
    }
  };

  const watchAtTime = (targetMs: number) => {
    setTimeMs(targetMs);
    setViewMode("replay");
  };

  const playerMap = useMemo(
    () => new Map((detail?.replay.players ?? []).map((p) => [p.id, p])),
    [detail?.replay.players],
  );

  const gunfightByPlayer = useMemo(
    () => new Map((analytics?.gunfights.players ?? []).map((p) => [p.playerId, p])),
    [analytics],
  );

  const killEvents = useMemo(
    () => (detail?.replay.events ?? []).filter((e) => e.type === "kill").sort((a, b) => a.tMs - b.tMs),
    [detail?.replay.events],
  );

  const playerWeaponsMap = useMemo(() => {
    const out = new Map<string, string[]>();
    if (!detail?.replay) return out;
    const gunCats = new Set(["AR", "SMG", "SR", "Marksman", "SG", "LMG"]);
    const secCats = new Set(["Melee", "Pistol", "Launcher"]);
    const presetByPlayer = new Map<string, number[]>();
    for (const pr of detail.replay.loadoutPresets ?? []) {
      const arr = presetByPlayer.get(pr.playerId) ?? [];
      if (pr.primaryId) arr.push(pr.primaryId);
      if (pr.secondaryId) arr.push(pr.secondaryId);
      presetByPlayer.set(pr.playerId, arr);
    }
    for (const p of detail.replay.players) {
      const counts = new Map<string, { cat: string; n: number }>();
      for (const ev of detail.replay.events) {
        if (ev.type === "kill" && ev.actorId === p.id && ev.weaponId) {
          const info = lookupWeapon(ev.weaponId);
          if (info.category === "Unknown") continue;
          const prev = counts.get(info.name) ?? { cat: info.category, n: 0 };
          counts.set(info.name, { cat: info.category, n: prev.n + 1 });
        }
      }
      const ids = [...(presetByPlayer.get(p.id) ?? []), ...p.weaponLoadouts];
      for (const id of ids) {
        if (!id || id <= 0) continue;
        const info = lookupWeapon(id);
        if (info.category === "Unknown") continue;
        if (!counts.has(info.name)) {
          counts.set(info.name, { cat: info.category, n: 0 });
        }
      }
      const entries = Array.from(counts.entries());
      const primaries = entries
        .filter(([, v]) => gunCats.has(v.cat))
        .sort((a, b) => b[1].n - a[1].n)
        .map(([k]) => k);
      const secondaries = entries
        .filter(([, v]) => secCats.has(v.cat))
        .sort((a, b) => b[1].n - a[1].n)
        .map(([k]) => k);
      const picked: string[] = [];
      if (primaries[0]) picked.push(primaries[0]);
      if (secondaries[0]) picked.push(secondaries[0]);
      if (picked.length === 0 && entries[0]) picked.push(entries[0][0]);
      out.set(p.id, picked.slice(0, 2));
    }
    return out;
  }, [detail?.replay]);

  const filteredStuffEvents = useMemo(() => {
    if (!utilityAnalysis) return [];
    return utilityAnalysis.events.filter((ev) => {
      if (stuffFilter === "t0") return ev.team === 0;
      if (stuffFilter === "t1") return ev.team === 1;
      if (stuffFilter === "wasted") return ev.impact === "Wasted" || ev.impact === "Intercepted";
      return true;
    });
  }, [utilityAnalysis, stuffFilter]);

  if (loading) {
    return (
      <div className="rounded-lg border border-white/10 bg-[#12161d] p-8 text-center text-sm text-slate-400">
        Loading replay telemetry...
      </div>
    );
  }

  if (errorMsg || !detail) {
    return (
      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-6 text-sm text-rose-200 space-y-3">
        <div>{errorMsg ?? "Replay not found."}</div>
        {onBackToLibrary && (
          <button
            type="button"
            onClick={onBackToLibrary}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/10 bg-[#12161d] text-slate-200 text-xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Matches
          </button>
        )}
      </div>
    );
  }

  const { replay, summary, povs } = detail;

  return (
    <div className="space-y-4">
      {/* Quiet Top Bar + [2D Replay | Match Analysis] Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#12161d] px-4 py-2.5">
        <div className="flex items-center gap-3">
          {onBackToLibrary && (
            <button
              type="button"
              onClick={onBackToLibrary}
              className="no-print inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-white/10 bg-[#0b0d11] text-xs text-slate-300 hover:text-white"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Matches
            </button>
          )}
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold text-slate-100">
                {getTacticalMapById(replay.meta.mapId)?.displayName ?? replay.meta.mapName}
              </h1>
              <span className="px-1.5 py-0.5 rounded bg-white/5 text-[11px] text-slate-300">
                {formatModeLabel(replay.meta.mode)}
              </span>
              {replay.meta.roomType === "ranked" ? (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 font-mono text-[10px] uppercase text-amber-300">
                  RANKED
                </span>
              ) : replay.meta.roomType === "custom" ? (
                <span className="px-1.5 py-0.5 rounded bg-teal-500/15 border border-teal-500/30 font-mono text-[10px] uppercase text-teal-300">
                  CUSTOM ROOM
                </span>
              ) : null}
              <span className="font-mono text-xs tabular-nums text-slate-400">
                <span className="text-teal-400 font-semibold">{replay.meta.finalScore[0]}</span>–
                <span className="text-rose-400 font-semibold">{replay.meta.finalScore[1]}</span>
              </span>
              {povs.length > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-teal-500/15 text-[10px] font-mono text-teal-300">
                  {povs.length + 1} POVs
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-400" title={summary.filename}>
              {replay.meta.recordedAt
                ? new Date(replay.meta.recordedAt).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "Scrim Replay"}{" "}
              · {replay.players.filter((p) => !p.isSpectator).length} players
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 no-print">
          {/* Segmented View Toggle */}
          <div className="flex items-center rounded-md border border-white/10 bg-[#0b0d11] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode("replay")}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded font-medium transition-colors ${
                viewMode === "replay"
                  ? "bg-white/10 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Play className="w-3 h-3 text-teal-400" />
              2D Replay
            </button>
            <button
              type="button"
              onClick={() => setViewMode("analysis")}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded font-medium transition-colors ${
                viewMode === "analysis"
                  ? "bg-white/10 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <BarChart2 className="w-3 h-3 text-amber-400" />
              Match Analysis &amp; Debrief
            </button>
          </div>

          {viewMode === "replay" && (
            <div className="flex items-center gap-1.5 text-xs">
              <Ghost className="w-3.5 h-3.5 text-slate-400" />
              <select
                aria-label="Ghost comparison match"
                value={ghostReplayId}
                onChange={(e) => handleSelectGhost(e.target.value)}
                className="rounded border border-white/10 bg-[#0b0d11] px-2 py-1 text-slate-200 max-w-[180px]"
              >
                <option value="">Ghost: None</option>
                {libraryReplays
                  .filter((r) => r.mapId === replay.meta.mapId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {getTacticalMapById(r.mapId)?.displayName ?? r.mapName} ({r.finalScore[0]}–{r.finalScore[1]})
                    </option>
                  ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Advanced 2-Point Calibrator Modal/Drawer */}
      {showCalibrator && (
        <MapCalibrator
          mapId={replay.meta.mapId}
          replay={replay}
          initialCalibration={calibration}
          initialImageUrl={userImageUrl}
          onSaved={(cal, imgUrl) => {
            setCalibration(cal);
            if (imgUrl) setUserImageUrl(imgUrl);
          }}
          onClose={() => setShowCalibrator(false)}
        />
      )}

      {/* + POV Merge Drawer */}
      {showMergeModal && (
        <div className="rounded-lg border border-teal-500/40 bg-[#12161d] p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-100">Merge Secondary POV Recording</h3>
            <button type="button" onClick={() => setShowMergeModal(false)} className="text-slate-400 hover:text-white">
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="flex items-center gap-2">
              <select
                aria-label="Select library replay to merge"
                value={mergeSecondaryId}
                onChange={(e) => setMergeSecondaryId(e.target.value)}
                className="flex-1 rounded border border-white/10 bg-[#0b0d11] px-2 py-1.5 text-slate-200"
              >
                <option value="">Pick existing library replay...</option>
                {libraryReplays.map((r) => (
                  <option key={r.id} value={r.id}>
                    {getTacticalMapById(r.mapId)?.displayName ?? r.mapName} · {r.finalScore[0]}–{r.finalScore[1]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busyMerge || !mergeSecondaryId}
                onClick={handleMergeById}
                className="px-3 py-1.5 rounded bg-teal-500 text-slate-950 font-semibold disabled:opacity-50"
              >
                Merge
              </button>
            </div>
            <label className="flex items-center justify-center gap-2 rounded border border-dashed border-white/15 bg-[#0b0d11] px-3 py-1.5 cursor-pointer hover:border-teal-500/50">
              <Upload className="w-3.5 h-3.5 text-teal-400" />
              <span className="text-slate-300">Or upload teammate .bin</span>
              <input
                type="file"
                accept=".bin,application/octet-stream"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleMergeFile(f);
                }}
              />
            </label>
          </div>
        </div>
      )}

      {/* VIEW 1: 2D REPLAY VIEWER + 5-TAB INSPECTOR */}
      {viewMode === "replay" && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          <div className="xl:col-span-8">
            <ReplayCanvas
              replay={replay}
              ghostReplay={ghostReplay}
              calibration={calibration}
              userImageUrl={userImageUrl}
              annotations={annotations}
              rotations={analytics?.hardpoint?.rotations}
              utilityEvents={utilityAnalysis?.events}
              timeMs={timeMs}
              onTimeChange={setTimeMs}
              focusedPlayerId={followedPlayerId}
              onFocusPlayerChange={setFollowedPlayerId}
              onCreateAnnotation={handleCreateAnnotation}
              onDeleteAnnotation={handleDeleteAnnotation}
              onCalibrationSaved={(cal, imgUrl) => {
                setCalibration(cal);
                if (imgUrl) setUserImageUrl(imgUrl);
              }}
              onOpenCalibrator={() => setShowCalibrator((v) => !v)}
              onOpenMergePov={() => setShowMergeModal((v) => !v)}
            />

            {/* Collapsible GSN Map Control Strip */}
            {analytics?.mapControl?.hasAxis && (
              <div className="mt-2 rounded-lg border border-white/10 bg-[#12161d] overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setMapControlOpen((o) => !o)}
                  className="w-full px-3.5 py-2 flex items-center justify-between hover:bg-white/[0.03] transition-colors"
                >
                  <div className="flex items-center gap-3 font-mono">
                    <span className="text-[11px] uppercase tracking-wider text-slate-400">
                      {mapControlOpen ? "▼" : "▶"} Map Control
                    </span>
                    <span className="text-teal-400 font-semibold tabular-nums">
                      Us {analytics.mapControl.teamSharePct[0]}%
                    </span>
                    <span className="text-slate-500">vs</span>
                    <span className="text-rose-400 font-semibold tabular-nums">
                      Opp {analytics.mapControl.teamSharePct[1]}%
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                    &gt;50% Hold: {Math.round(analytics.mapControl.majorityHoldMs[0] / 1000)}s vs {Math.round(analytics.mapControl.majorityHoldMs[1] / 1000)}s
                  </span>
                </button>
                {mapControlOpen && (
                  <div className="px-3.5 pb-3 pt-1 border-t border-white/10 grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {analytics.mapControl.thirds.map((th) => (
                      <div key={th.zone} className="rounded border border-white/10 bg-[#0b0d11] p-2.5 space-y-1 font-mono">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-slate-300 font-sans font-medium">{th.label}</span>
                          <span className="text-slate-400">
                            <span className="text-teal-400">{th.team0ControlPct}%</span> / <span className="text-rose-400">{th.team1ControlPct}%</span>
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded bg-slate-800 overflow-hidden flex">
                          <div className="bg-teal-400" style={{ width: `${th.team0ControlPct}%` }} />
                          <div className="bg-rose-400" style={{ width: `${th.team1ControlPct}%` }} />
                        </div>
                        <div className="text-[10px] text-slate-500">
                          Avg alive: {th.team0AvgAlive} vs {th.team1AvgAlive}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="xl:col-span-4 rounded-lg border border-white/10 bg-[#12161d] overflow-hidden flex flex-col max-h-[790px]">
            <div className="grid grid-cols-5 border-b border-white/10 bg-[#0b0d11] text-[11px] font-medium">
              {(
                [
                  ["players", "Players", Users],
                  ["kills", "Kills", Crosshair],
                  ["zones", "Zones", Shield],
                  ["stuff", "Stuff", Flame],
                  ["notes", "Notes", FileText],
                ] as const
              ).map(([tabId, label, Icon]) => (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setActiveTab(tabId)}
                  className={`py-2.5 px-1 inline-flex items-center justify-center gap-1 border-b-2 transition-colors ${
                    activeTab === tabId
                      ? "border-teal-400 text-white bg-[#12161d]"
                      : "border-transparent text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="p-3 overflow-y-auto flex-1 text-xs space-y-3">
              {/* TAB 1: PLAYERS */}
              {activeTab === "players" && (
                <div className="space-y-4">
                  {([0, 1] as const).map((team) => {
                    const teamPlayers = replay.players.filter((p) => !p.isSpectator && p.team === team);
                    return (
                      <div key={team} className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-medium px-1">
                          <span className={team === 0 ? "text-teal-400" : "text-rose-400"}>
                            {team === 0 ? "Us" : "Opponent"} ({replay.meta.finalScore[team]})
                          </span>
                          <span className="text-slate-500 font-mono">K / D / ADR</span>
                        </div>
                        <div className="divide-y divide-white/5 rounded-md border border-white/10 bg-[#0b0d11]">
                          {teamPlayers.map((p) => {
                            const gf = gunfightByPlayer.get(p.id);
                            const isFocused = followedPlayerId === p.id;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => setFollowedPlayerId((prev) => (prev === p.id ? null : p.id))}
                                title="Click to follow player camera in 2D replay"
                                className={`w-full text-left px-2.5 py-2 flex items-center justify-between gap-2 transition-colors ${
                                  isFocused ? "bg-amber-500/10" : "hover:bg-white/[0.03]"
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`w-2 h-2 rounded-full shrink-0 ${
                                        team === 0 ? "bg-teal-400" : "bg-rose-400"
                                      }`}
                                    />
                                    <span className="font-medium text-slate-100 truncate">{p.ign}</span>
                                    {p.isPov && (
                                      <span className="px-1 rounded bg-white/10 text-[9px] font-mono text-slate-300">
                                        POV
                                      </span>
                                    )}
                                    {isFocused && (
                                      <Crosshair className="w-3 h-3 text-amber-300 shrink-0" />
                                    )}
                                  </div>
                                  <div className="text-[10px] text-slate-400 pl-3.5 mt-0.5 flex flex-wrap items-center gap-x-1.5">
                                    {(playerWeaponsMap.get(p.id)?.length ?? 0) > 0 && (
                                      <span className="text-slate-300 font-medium">
                                        {playerWeaponsMap.get(p.id)!.join(" · ")}
                                      </span>
                                    )}
                                    <span className="text-slate-500 font-mono">
                                      · {gf?.trades ?? 0}T / {gf?.untradedIsolatedDeaths ?? 0}U
                                    </span>
                                  </div>
                                </div>
                                <div className="text-right font-mono tabular-nums shrink-0">
                                  <div className="text-slate-200">
                                    {gf?.kills ?? p.stats.kills} / {gf?.deaths ?? p.stats.deaths}
                                  </div>
                                  <div className="text-[10px] text-slate-500">
                                    {gf?.adr ?? 0} ADR
                                    {(gf?.shotsHit ?? 0) > 0 && ` · ${gf!.shotsHit} hit (${gf!.headshotPct}%)`}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* TAB 2: KILLS */}
              {activeTab === "kills" && (
                <div className="space-y-2">
                  <div className="text-[11px] font-mono text-slate-400">
                    Kill Feed ({killEvents.length}) · click to watch
                  </div>
                  {killEvents.map((ev, idx) => {
                    const killer = ev.actorId ? playerMap.get(ev.actorId) : undefined;
                    const victim = ev.targetId ? playerMap.get(ev.targetId) : undefined;
                    const wName = ev.weaponId ? lookupWeapon(ev.weaponId).name : null;
                    const vHeld = (ev.data as { victimHeldWeaponId?: number } | undefined)?.victimHeldWeaponId;
                    const vMelee = vHeld ? lookupWeapon(vHeld).category === "Melee" : false;
                    return (
                      <button
                        key={`${ev.tMs}-${idx}`}
                        type="button"
                        onClick={() => setTimeMs(Math.max(0, ev.tMs - 800))}
                        className="w-full flex items-center justify-between rounded border border-white/10 bg-[#0b0d11] px-2.5 py-1.5 hover:border-teal-500/50 text-left"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                            {formatClockMs(ev.tMs)}
                          </span>
                          <span className={`truncate font-medium ${killer?.team === 1 ? "text-rose-400" : "text-teal-400"}`}>
                            {killer?.ign ?? "?"}
                          </span>
                          <span className="text-slate-500">›</span>
                          <span className={`truncate font-medium ${victim?.team === 1 ? "text-rose-400" : "text-teal-400"}`}>
                            {victim?.ign ?? "?"}
                          </span>
                          {wName && <span className="text-[10px] font-mono text-slate-400 truncate">({wName})</span>}
                          {vMelee && <span className="text-[10px] font-mono text-amber-300">no gun</span>}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* TAB 3: ZONES */}
              {activeTab === "zones" && (
                <div className="space-y-2.5">
                  {analytics?.hardpoint && (
                    <div className="space-y-2">
                      <div className="rounded border border-white/10 bg-[#0b0d11] p-2.5 flex justify-between font-mono tabular-nums text-[11px]">
                        <span>
                          Hill Time:{" "}
                          <span className="text-teal-400">{Math.round(analytics.hardpoint.totalHillTimeMs[0] / 1000)}s</span>
                          {" vs "}
                          <span className="text-rose-400">{Math.round(analytics.hardpoint.totalHillTimeMs[1] / 1000)}s</span>
                        </span>
                        <span className="text-amber-300">
                          Contested {Math.round(analytics.hardpoint.totalContestedMs / 1000)}s
                        </span>
                      </div>
                      {analytics.hardpoint.rotations.map((rot) => (
                        <button
                          key={rot.rotationIndex}
                          type="button"
                          onClick={() => setTimeMs(rot.unlockMs)}
                          className="w-full text-left rounded border border-white/10 bg-[#0b0d11] p-2.5 hover:border-teal-500/50 space-y-1"
                        >
                          <div className="flex justify-between font-mono">
                            <span className="font-semibold text-slate-100">
                              {rot.label} (Cycle {rot.cycle})
                            </span>
                            <span className="text-slate-400">{formatClockMs(rot.unlockMs)}</span>
                          </div>
                          <div className="flex justify-between font-mono tabular-nums text-[11px] text-slate-400">
                            <span>
                              Pts: <span className="text-teal-400">{rot.pointsScored[0]}</span>–
                              <span className="text-rose-400">{rot.pointsScored[1]}</span>
                            </span>
                            <span>
                              Spawns: {rot.spawnsHeldTeam !== null ? `T${rot.spawnsHeldTeam + 1}` : "Split"}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                  {analytics?.snd &&
                    analytics.snd.rounds.map((rnd) => (
                      <button
                        key={rnd.index}
                        type="button"
                        onClick={() => setTimeMs(rnd.startMs)}
                        className="w-full text-left rounded border border-white/10 bg-[#0b0d11] p-2.5 hover:border-teal-500/50 space-y-1"
                      >
                        <div className="flex justify-between font-mono">
                          <span className="font-semibold text-slate-100">
                            {rnd.label} · {rnd.outcome}
                          </span>
                          <span className={rnd.winnerTeam === 0 ? "text-teal-400" : "text-rose-400"}>
                            {rnd.winnerTeam !== undefined ? `T${rnd.winnerTeam + 1} Win` : "—"}
                          </span>
                        </div>
                        {rnd.firstBlood && (
                          <div className="text-[11px] text-slate-400">
                            FB: {rnd.firstBlood.killerIgn} → {rnd.firstBlood.victimIgn}
                          </div>
                        )}
                      </button>
                    ))}
                  {analytics?.control &&
                    analytics.control.rounds.map((rnd) => (
                      <button
                        key={rnd.index}
                        type="button"
                        onClick={() => setTimeMs(rnd.startMs)}
                        className="w-full text-left rounded border border-white/10 bg-[#0b0d11] p-2.5 hover:border-teal-500/50 space-y-1"
                      >
                        <div className="flex justify-between font-mono">
                          <span className="font-semibold text-slate-100">
                            {rnd.label} · {rnd.winCondition}
                          </span>
                          <span className="text-slate-400">
                            Lives {rnd.livesRemaining[0]}–{rnd.livesRemaining[1]}
                          </span>
                        </div>
                      </button>
                    ))}
                </div>
              )}

              {/* TAB 4: STUFF (UTILITY & LOADOUTS) */}
              {activeTab === "stuff" && (
                <div className="space-y-3">
                  {!utilityAnalysis ? (
                    <div className="text-slate-400 py-4 text-center">No utility events extracted.</div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        {utilityAnalysis.teams.map((t) => (
                          <div key={t.team} className="rounded border border-white/10 bg-[#0b0d11] p-2 font-mono">
                            <div className={`text-[11px] font-semibold ${t.team === 0 ? "text-teal-400" : "text-rose-400"}`}>
                              {t.team === 0 ? "Us" : "Opponent"} · {t.pressurePct}% eff
                            </div>
                            <div className="text-[10px] text-slate-400 tabular-nums mt-0.5">
                              {t.direct}✓ · {t.pressure}~ · {t.wasted}✗ · {t.trophyIntercepts} Trophy
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="flex gap-1 text-[11px]">
                        {(
                          [
                            ["all", "All"],
                            ["t0", "Us"],
                            ["t1", "Opponent"],
                            ["wasted", "In the void"],
                          ] as const
                        ).map(([f, lbl]) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => setStuffFilter(f)}
                            className={`px-2 py-1 rounded border ${
                              stuffFilter === f
                                ? "border-teal-500/50 bg-teal-500/15 text-teal-200"
                                : "border-white/10 bg-[#0b0d11] text-slate-400"
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-1">
                        {filteredStuffEvents.slice(0, 60).map((ev) => (
                          <button
                            key={`${ev.objectId}-${ev.spawnMs}`}
                            type="button"
                            onClick={() => setTimeMs(ev.spawnMs)}
                            className="w-full flex items-center justify-between rounded border border-white/10 bg-[#0b0d11] px-2.5 py-1.5 hover:border-teal-500/50 text-left"
                          >
                            <div className="min-w-0 pr-2">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`font-mono text-[10px] ${
                                    ev.impact === "Direct"
                                      ? "text-emerald-400"
                                      : ev.impact === "Pressure"
                                        ? "text-teal-300"
                                        : ev.impact === "Intercepted"
                                          ? "text-amber-300"
                                          : "text-rose-400"
                                  }`}
                                >
                                  {ev.impact === "Direct"
                                    ? "✓"
                                    : ev.impact === "Pressure"
                                      ? "~"
                                      : ev.impact === "Intercepted"
                                        ? "🛡"
                                        : "✗"}
                                </span>
                                <span className="text-slate-200 font-medium truncate">
                                  {ev.ownerIgn ?? "Player"} · {ev.itemName}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-500 truncate">{ev.impactReason}</div>
                            </div>
                            <span className="font-mono tabular-nums text-slate-400 text-[11px] shrink-0">
                              {formatClockMs(ev.spawnMs)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* TAB 5: NOTES */}
              {activeTab === "notes" && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <textarea
                      rows={3}
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      placeholder="Match takeaways, spawn fixes, mid-round calls..."
                      className="w-full rounded border border-white/10 bg-[#0b0d11] p-2 text-xs text-slate-200"
                    />
                    <button
                      type="button"
                      disabled={savingNotes}
                      onClick={handleSaveNotes}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-teal-500 text-slate-950 font-semibold hover:bg-teal-400 disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingNotes ? "Saving..." : "Save Match Notes"}
                    </button>
                  </div>

                  <div className="pt-2 border-t border-white/10 space-y-1.5">
                    <div className="text-[11px] font-mono text-slate-400">
                      Timestamped Notes &amp; Drawings ({annotations.length})
                    </div>
                    {annotations.map((ann) => (
                      <div
                        key={ann.id}
                        className="flex items-center justify-between rounded border border-white/10 bg-[#0b0d11] px-2.5 py-1.5"
                      >
                        <button
                          type="button"
                          onClick={() => ann.tMs !== null && setTimeMs(ann.tMs)}
                          className="flex items-center gap-2 text-left min-w-0"
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: ann.color ?? "#ef4444" }}
                          />
                          <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                          <span className="truncate text-slate-200">
                            {ann.label ?? `${ann.roundLabel ? `${ann.roundLabel} · ` : ""}${ann.kind}`}
                          </span>
                          {ann.tMs !== null && (
                            <span className="font-mono text-teal-400 shrink-0">
                              {formatClockMs(ann.tMs)}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteAnnotation(ann.id)}
                          aria-label={`Delete annotation ${ann.id}`}
                          className="text-slate-500 hover:text-rose-400 ml-2 shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: FULL-WIDTH MATCH ANALYSIS & DEBRIEF */}
      {viewMode === "analysis" && (
        <div className="space-y-4">
          {!debrief ? (
            <div className="rounded-lg border border-white/10 bg-[#12161d] p-8 text-center text-sm text-slate-400">
              Match debrief analysis unavailable.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#12161d] p-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-100">{debrief.headline}</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Automated post-match debrief · {debrief.nextSessionGoal}
                  </p>
                </div>
                <div className="no-print flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={async () => {
                      const md = await fetchReplayDebriefMarkdown(replayId, debrief.focusTeam);
                      const blob = new Blob([md], { type: "text/markdown" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = `debrief-${replay.meta.mapId}-${replay.meta.mode}.md`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/10 bg-[#0b0d11] text-slate-200 hover:border-teal-500/50"
                  >
                    <Download className="w-3.5 h-3.5 text-teal-400" />
                    Export Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/10 bg-[#0b0d11] text-slate-200 hover:border-white/25"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                <div className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-2.5">
                  <div className="font-semibold text-teal-400">What Worked</div>
                  {debrief.whatWorked.map((w, i) => (
                    <div key={i} className="flex items-start justify-between gap-2 rounded border border-white/10 bg-[#0b0d11] p-2.5">
                      <div>
                        <div className="font-medium text-slate-100">{w.title}</div>
                        <div className="text-slate-400 mt-0.5">{w.detail}</div>
                      </div>
                      {w.tMs !== undefined && (
                        <button
                          type="button"
                          onClick={() => watchAtTime(w.tMs!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-500/15 text-teal-300 font-mono text-[11px] shrink-0"
                        >
                          <Play className="w-3 h-3" />
                          Watch
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-2.5">
                  <div className="font-semibold text-rose-400">To Fix Next</div>
                  {debrief.toFix.map((w, i) => (
                    <div key={i} className="flex items-start justify-between gap-2 rounded border border-white/10 bg-[#0b0d11] p-2.5">
                      <div>
                        <div className="font-medium text-slate-100">{w.title}</div>
                        <div className="text-slate-400 mt-0.5">{w.detail}</div>
                      </div>
                      {w.tMs !== undefined && (
                        <button
                          type="button"
                          onClick={() => watchAtTime(w.tMs!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-500/15 text-teal-300 font-mono text-[11px] shrink-0"
                        >
                          <Play className="w-3 h-3" />
                          Watch
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {debrief.keyMoments.length > 0 && (
                <div className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-2.5 text-xs">
                  <div className="font-semibold text-slate-100">Key Turning Points</div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {debrief.keyMoments.map((m, i) => (
                      <div key={i} className="flex items-center justify-between gap-2 rounded border border-white/10 bg-[#0b0d11] p-2.5">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-100 truncate">
                            <span className="font-mono text-teal-400 mr-1.5">[{m.timeLabel}]</span>
                            {m.title}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">{m.detail}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => watchAtTime(m.tMs)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-500 text-slate-950 font-semibold text-[11px] shrink-0"
                        >
                          <Play className="w-3 h-3" />
                          Watch
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-lg border border-white/10 bg-[#12161d] overflow-hidden text-xs">
                <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
                  <span className="font-semibold text-slate-100 flex items-center gap-2">
                    <Award className="w-4 h-4 text-amber-400" />
                    Match Rating Leaderboard (1.00 = Lobby Avg)
                  </span>
                  <span className="text-[11px] text-slate-500">{debrief.ratingSummary.formulaDescription}</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="border-b border-white/10 bg-[#0b0d11] text-slate-400">
                      <tr>
                        <th className="px-4 py-2 font-medium">#</th>
                        <th className="px-4 py-2 font-medium">Player</th>
                        <th className="px-4 py-2 text-right font-medium">Eff K / D</th>
                        <th className="px-4 py-2 text-right font-medium">Adj K/D</th>
                        <th className="px-4 py-2 text-right font-medium">Gunfight</th>
                        <th className="px-4 py-2 text-right font-medium">Trades</th>
                        <th className="px-4 py-2 text-right font-medium">Obj</th>
                        <th className="px-4 py-2 text-right font-medium">Utility</th>
                        <th className="px-4 py-2 text-right font-medium">Rating</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 font-mono tabular-nums">
                      {debrief.ratingSummary.players.map((rp) => (
                        <tr key={rp.playerId} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-2 text-slate-500">{rp.rank}</td>
                          <td className={`px-4 py-2 font-sans font-medium ${rp.team === 0 ? "text-teal-300" : "text-rose-300"}`}>
                            {rp.ign}
                          </td>
                          <td className="px-4 py-2 text-right text-slate-200">
                            {rp.effectiveKills} / {rp.deaths}
                          </td>
                          <td className="px-4 py-2 text-right text-slate-300">{rp.adjustedKd.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right text-slate-400">{rp.components.gunfight.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right text-slate-400">{rp.components.trades.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right text-slate-400">{rp.components.objective.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right text-slate-400">{rp.components.utility.toFixed(2)}</td>
                          <td className="px-4 py-2 text-right font-semibold text-white">{rp.rating.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Spawn Relay + Why You Died + 5v5 Matrix + Control Rounds */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                {analytics?.gunfights?.teams && analytics.gunfights.teams.length > 0 && (
                  <div className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-3">
                    <div className="font-semibold text-slate-100">Why You Died &amp; Shot Precision (0x06)</div>
                    <div className="grid grid-cols-2 gap-2 font-mono">
                      {[0, 1].map((t) => {
                        const ts = analytics.gunfights.teams[t as 0 | 1];
                        if (!ts) return null;
                        return (
                          <div key={t} className="rounded border border-white/10 bg-[#0b0d11] p-2.5 space-y-1">
                            <div className={t === 0 ? "text-teal-400 font-semibold font-sans" : "text-rose-400 font-semibold font-sans"}>
                              {t === 0 ? "Us (Team 1)" : "Opponent (Team 2)"}
                            </div>
                            <div className="text-[11px] text-slate-300">
                              Shots Hit: {ts.shotsHit ?? 0} · HS: {ts.headshotPct ?? 0}%
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Weapon Dmg: {ts.weaponDamage ?? ts.damage} · Weak Esc: {ts.weakEscapes ?? 0}
                            </div>
                            {ts.whyYouDied && (
                              <div className="pt-1 border-t border-white/5 text-[10px] text-slate-400 space-y-0.5">
                                <div>Alone (&gt;12m): <span className="text-rose-300">{ts.whyYouDied.alone}</span></div>
                                <div>Caught Sprinting: <span className="text-amber-300">{ts.whyYouDied.caughtSprinting}</span></div>
                                <div>Mate Near (No Trade): <span className="text-slate-200">{ts.whyYouDied.mateNearDidntTrade}</span></div>
                                <div>On Hill / Obj: <span className="text-teal-300">{ts.whyYouDied.onObjective}</span></div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {analytics?.spawnRelay && (
                  <div className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-100">Spawn Relay BETA</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        Spawn Favor: <span className="text-teal-400">{analytics.spawnRelay.spawnsFavorPct[0]}%</span> vs{" "}
                        <span className="text-rose-400">{analytics.spawnRelay.spawnsFavorPct[1]}%</span>
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                      <div className="rounded border border-white/10 bg-[#0b0d11] p-2">
                        <div className="text-slate-500 font-sans">Side Split</div>
                        <div className="text-slate-200 mt-0.5">
                          {analytics.spawnRelay.hasSplit ? `${analytics.spawnRelay.centroidSeparationM}m` : "Low (<30m)"}
                        </div>
                      </div>
                      <div className="rounded border border-white/10 bg-[#0b0d11] p-2">
                        <div className="text-slate-500 font-sans">Flips Held (T1/T2)</div>
                        <div className="text-amber-300 mt-0.5">
                          {analytics.spawnRelay.teamHeldFlipCounts[0]} / {analytics.spawnRelay.teamHeldFlipCounts[1]}
                        </div>
                      </div>
                      <div className="rounded border border-white/10 bg-[#0b0d11] p-2">
                        <div className="text-slate-500 font-sans">Flips Open (T1/T2)</div>
                        <div className="text-slate-200 mt-0.5">
                          {analytics.spawnRelay.teamOpenFlipCounts[0]} / {analytics.spawnRelay.teamOpenFlipCounts[1]}
                        </div>
                      </div>
                    </div>
                    {analytics.spawnRelay.flips.length > 0 && (
                      <div className="max-h-32 overflow-y-auto space-y-1 font-mono text-[11px]">
                        {analytics.spawnRelay.flips.slice(0, 8).map((fl, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => watchAtTime(fl.tMs)}
                            className="w-full flex items-center justify-between rounded border border-white/5 bg-[#0b0d11] px-2 py-1 hover:border-teal-500/40 text-left"
                          >
                            <span>
                              <span className="text-slate-500 mr-1.5">{formatClockMs(fl.tMs)}</span>
                              <span className={fl.team === 0 ? "text-teal-300" : "text-rose-300"}>{fl.playerIgn}</span>{" "}
                              ({fl.fromSide}→{fl.toSide})
                            </span>
                            <span className={fl.attribution === "held" ? "text-amber-300" : "text-slate-400"}>
                              {fl.attribution === "held" ? `held (${fl.anchorIgn ?? "anchor"})` : "open"}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {analytics?.control && (
                  <div className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-2.5 lg:col-span-2">
                    <div className="font-semibold text-slate-100">Control Round &amp; Zone Capture Ledger</div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left font-mono text-[11px]">
                        <thead className="border-b border-white/10 bg-[#0b0d11] text-slate-400">
                          <tr>
                            <th className="px-3 py-1.5">Round</th>
                            <th className="px-3 py-1.5">ATK Side</th>
                            <th className="px-3 py-1.5">Outcome</th>
                            <th className="px-3 py-1.5">Lives Left (T1/T2)</th>
                            <th className="px-3 py-1.5">Zone A</th>
                            <th className="px-3 py-1.5">Zone B</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                          {analytics.control.rounds.map((cr) => (
                            <tr key={cr.index} className="hover:bg-white/[0.02]">
                              <td className="px-3 py-1.5 text-slate-200">{cr.label}</td>
                              <td className="px-3 py-1.5 text-slate-300">T{cr.atkTeam + 1}</td>
                              <td className="px-3 py-1.5 text-amber-300">{cr.winCondition}</td>
                              <td className="px-3 py-1.5 text-slate-200">{cr.livesRemaining[0]}♥ / {cr.livesRemaining[1]}♥</td>
                              <td className="px-3 py-1.5 text-slate-300">
                                {cr.zoneA.captured ? "Captured" : `${cr.zoneA.ticks}/3 ticks`}
                              </td>
                              <td className="px-3 py-1.5 text-slate-300">
                                {cr.zoneB.captured ? "Captured" : `${cr.zoneB.ticks}/3 ticks`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
