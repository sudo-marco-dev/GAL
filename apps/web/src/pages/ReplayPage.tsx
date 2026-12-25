import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { MatchDebrief, UtilityAnalysis } from "@codm/analytics";
import { getTacticalMapById } from "@codm/maps";
import { lookupWeapon, type MatchReplayV1, type TeamId } from "@codm/replay-parser";
import {
  ArrowLeft,
  Award,
  BarChart2,
  CheckCircle2,
  Cpu,
  Crosshair,
  Download,
  FileText,
  Flame,
  Ghost,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Play,
  Printer,
  Save,
  Shield,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  isAbortError,
  OperationProgressModal,
  SkeletonBlock,
  UpdatingBadge,
  useGlobalLoadingIndicator,
} from "../components/LoadingUI";
import { MapCalibrator } from "../components/MapCalibrator";
import { CoachingInsightsPanel } from "../components/CoachingInsightsPanel";
import { ReplayCanvas } from "../components/ReplayCanvas";
import { useAuth } from "../context/AuthContext";
import { fetchCloudReplayInstant, fetchCloudReplays } from "../lib/cloudApi";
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
import { BroadcastTopBar } from "../components/broadcast/BroadcastTopBar";
import {
  buildBroadcastHudIndex,
  evaluateBroadcastHudAtTime,
} from "../lib/broadcastHud";
import {
  buildSmoothMotionTracks,
  evaluateSmoothFrame,
  resolveLiveMatchHudAtTime,
} from "../lib/telemetry";
import {
  createAnnotation,
  DebriefPdfUnavailableError,
  deleteAnnotation,
  downloadDebriefPdf,
  downloadDebriefPngChunks,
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
  triggerBlobDownload,
  updateAnnotation,
  type AnnotationGeometry,
  type AnnotationRecord,
  type DebriefPngChunk,
  type MapCalibrationRecord,
  type ReplayAnalyticsResponse,
  type ReplayDetailResponse,
  type ReplaySummary,
} from "../lib/api";
import { PngChunksModal } from "../components/PngChunksModal";
import {
  getCachedReplayBundle,
  getMemoryCache,
  invalidateClientCache,
  setCachedReplayBundle,
  setMemoryCache,
} from "../lib/clientCache";
import { formatClockMs, formatModeLabel } from "../lib/telemetry";
import { PrismSelect } from "../components/PrismSelect";
import { usePrismDialog } from "../components/PrismDialog";

export type ReplayTab = "players" | "kills" | "zones" | "stuff" | "notes" | "forensics";
export type ReplayViewMode = "replay" | "analysis";

export interface ReplayPageProps {
  replayId: string;
  initialTimeMs?: number;
  initialViewMode?: ReplayViewMode;
  onViewModeChange?: (mode: ReplayViewMode) => void;
  onSelectReplay?: (replayId: string) => void;
  onBackToLibrary?: () => void;
}

export const ReplayPage: React.FC<ReplayPageProps> = ({
  replayId,
  initialTimeMs = 0,
  initialViewMode = "replay",
  onViewModeChange,
  onSelectReplay,
  onBackToLibrary,
}) => {
  const { authEnabled, activeTeam, profile } = useAuth();
  const { confirm, prompt } = usePrismDialog();
  const isDeveloper = !authEnabled || Boolean(profile?.isPlatformAdmin);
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
  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [swapTeams, setSwapTeams] = useState(false);
  const [debriefSide, setDebriefSide] = useState<"us" | "opponent">("us");
  const [pdfPreset, setPdfPreset] = useState<PdfReportPreset>("full");
  const [exportingPdf, setExportingPdf] = useState<string | null>(null);
  const [pngChunks, setPngChunks] = useState<DebriefPngChunk[] | null>(null);

  const handleExportMatchPdf = async (
    preset: PdfReportPreset,
    meta: { label: string; team: string; opp: string; focusTeam: number },
    format: "pdf" | "png" = "pdf",
  ) => {
    setExportingPdf(`${preset}:${format}`);
    try {
      const req = {
        kind: "match" as const,
        preset,
        replayId,
        focusTeam: meta.focusTeam,
        focusSide: debriefSide,
      };
      if (format === "png") {
        const res = await downloadDebriefPngChunks(req);
        setPngChunks(res.chunks);
        return;
      }
      const { blob, filename } = await downloadDebriefPdf({ ...req, format: "pdf" });
      triggerBlobDownload(blob, filename);
    } catch (err) {
      if (err instanceof DebriefPdfUnavailableError && format === "pdf") {
        flushSync(() => setPdfPreset(preset));
        triggerDebriefPdfPrint(
          buildPdfDocumentTitle({
            preset,
            kind: "match",
            label: meta.label,
            team: meta.team,
            opp: meta.opp,
          }),
        );
      } else {
        setErrorMsg(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}`);
      }
    } finally {
      setExportingPdf(null);
    }
  };

  const [timeMs, setTimeMs] = useState<number>(initialTimeMs);
  const [viewMode, setViewMode] = useState<ReplayViewMode>(initialViewMode);
  useEffect(() => {
    onViewModeChange?.(viewMode);
  }, [viewMode, onViewModeChange]);
  const [activeTab, setActiveTab] = useState<ReplayTab>("players");
  const [stuffFilter, setStuffFilter] = useState<"all" | "t0" | "t1" | "wasted">("all");
  const [showCalibrator, setShowCalibrator] = useState(false);
  const [showMergeModal, setShowMergeModal] = useState(false);

  const [notesDraft, setNotesDraft] = useState("");
  const [savingNotes, setSavingNotes] = useState(false);
  const [mergeSecondaryId, setMergeSecondaryId] = useState("");
  const [busyMerge, setBusyMerge] = useState(false);
  const [busyGhost, setBusyGhost] = useState(false);
  const [mapControlOpen, setMapControlOpen] = useState(false);
  const [fsRequestNonce, setFsRequestNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [loadStages, setLoadStages] = useState<{
    detail: "loading" | "done" | "error";
    map: "pending" | "loading" | "done";
    analytics: "loading" | "done";
  }>({ detail: "loading", map: "pending", analytics: "loading" });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const mergeAbortRef = useRef<AbortController | null>(null);

  useGlobalLoadingIndicator("replay-fetch", loading || analyticsLoading || busyGhost);

  useEffect(() => {
    setTimeMs(initialTimeMs);
  }, [replayId, initialTimeMs]);

  useEffect(() => {
    setViewMode(initialViewMode);
  }, [replayId, initialViewMode]);

  const loadReplay = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;

    const cachedBundle = await getCachedReplayBundle<
      ReplayDetailResponse,
      ReplayAnalyticsResponse,
      MatchDebrief,
      UtilityAnalysis
    >(replayId);
    if (controller.signal.aborted) return;

    if (cachedBundle?.detail) {
      setDetail(cachedBundle.detail);
      const cachedMap = getMemoryCache<{ calibration: MapCalibrationRecord | null; userImageUrl: string | null }>(
        `map-detail:${cachedBundle.detail.replay.meta.mapId}`,
      );
      if (cachedMap) {
        setCalibration(cachedMap.calibration);
        setUserImageUrl(cachedMap.userImageUrl);
      } else {
        setCalibration(null);
      }
      if (initialTimeMs <= 0 && (cachedBundle.detail.replay.meta.liveStartMs ?? 0) > 3500) {
        setTimeMs(Math.max(0, (cachedBundle.detail.replay.meta.liveStartMs ?? 0) - 3000));
      }
      setNotesDraft(cachedBundle.detail.metaRow.notes ?? "");
      if (cachedBundle.analytics) setAnalytics(cachedBundle.analytics);
      if (cachedBundle.debrief) setDebrief(cachedBundle.debrief);
      if (cachedBundle.utility) setUtilityAnalysis(cachedBundle.utility);
      setLoadStages({ detail: "done", map: "loading", analytics: cachedBundle.analytics ? "done" : "loading" });
      setLoading(false);
    } else {
      setLoading(true);
      setLoadStages({ detail: "loading", map: "pending", analytics: "loading" });
    }
    setAnalyticsLoading(true);
    setErrorMsg(null);

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(replayId);
    if (authEnabled && activeTeam && isUuid) {
      try {
        const cloud = await fetchCloudReplayInstant(replayId, controller.signal);
        if (controller.signal.aborted) return;
        const det: ReplayDetailResponse = {
          replay: cloud.replay,
          summary: cloud.summary,
          metaRow: {
            id: cloud.summary.id,
            sha256: cloud.summary.sha256,
            filename: cloud.summary.filename,
            rawPath: "",
            region: cloud.summary.region,
            packageName: cloud.summary.packageName,
            matchSessionId: cloud.summary.matchSessionId,
            recordedAt: cloud.summary.recordedAt,
            mapId: cloud.summary.mapId,
            mapName: cloud.summary.mapName,
            mode: cloud.summary.mode,
            roomType: cloud.summary.roomType,
            durationMs: cloud.summary.durationMs,
            scoreTeam0: cloud.summary.finalScore[0],
            scoreTeam1: cloud.summary.finalScore[1],
            scrimId: cloud.summary.scrimId,
            teamTag: cloud.summary.teamTag ?? null,
            notes: cloud.summary.notes,
            qualityFlags: cloud.summary.qualityFlags ?? [],
            flagOverride: cloud.summary.flagOverride ?? null,
            isFlagged: Boolean(cloud.summary.isFlagged),
            uploadedByUserId: cloud.summary.uploadedByUserId ?? null,
            uploadedByName: cloud.summary.uploadedByName ?? null,
            createdAt: cloud.summary.createdAt,
          },
          povs: cloud.povs.map((p) => ({
            id: p.id,
            replayId: cloud.summary.id,
            sha256: p.sha256,
            filename: p.filename,
            povPlayerId: p.pov_player_uid,
            rawPath: "",
            uploadedByUserId: p.uploadedByUserId ?? null,
            uploadedByName: p.uploadedByName ?? null,
            createdAt: p.created_at ? Date.parse(String(p.created_at)) || cloud.summary.createdAt : cloud.summary.createdAt,
          })),
        };
        setDetail(det);
        if (initialTimeMs <= 0 && (det.replay.meta.liveStartMs ?? 0) > 3500) {
          setTimeMs(Math.max(0, (det.replay.meta.liveStartMs ?? 0) - 3000));
        }
        setNotesDraft(det.metaRow.notes ?? "");
        const snap = cloud.analytics as
          | {
              debrief?: MatchDebrief;
              utility?: UtilityAnalysis;
              gunfights?: ReplayAnalyticsResponse["gunfights"];
              rating?: ReplayAnalyticsResponse["rating"];
              mapControl?: ReplayAnalyticsResponse["mapControl"];
              hardpoint?: ReplayAnalyticsResponse["modeAnalytics"];
              snd?: ReplayAnalyticsResponse["modeAnalytics"];
              control?: ReplayAnalyticsResponse["modeAnalytics"];
              spawnRelay?: ReplayAnalyticsResponse["spawnRelay"];
              coaching?: ReplayAnalyticsResponse["coaching"];
            }
          | null
          | undefined;
        if (snap) {
          if (snap.debrief) setDebrief(snap.debrief);
          if (snap.utility) setUtilityAnalysis(snap.utility);
          if (snap.gunfights && snap.rating && snap.mapControl) {
            setAnalytics({
              id: cloud.summary.id,
              mode: cloud.summary.mode,
              roomType: cloud.summary.roomType,
              gunfights: snap.gunfights,
              rating: snap.rating,
              mapControl: snap.mapControl,
              utility: snap.utility,
              modeAnalytics: snap.hardpoint ?? snap.snd ?? snap.control ?? null,
              spawnRelay: snap.spawnRelay,
              coaching: snap.coaching,
            });
          }
        }
        setLoadStages({ detail: "done", map: "loading", analytics: "done" });
        setAnalyticsLoading(false);
        setLoading(false);

        const [mapRes, libRes] = await Promise.all([
          fetchMapDetail(det.replay.meta.mapId, { signal: controller.signal }).catch(() => null),
          fetchCloudReplays().catch(() => ({ replays: [] })),
        ]);
        if (controller.signal.aborted) return;
        setCalibration(mapRes?.calibration ?? null);
        setUserImageUrl(mapRes?.userImageUrl ?? null);
        setLibraryReplays(libRes.replays.filter((r) => r.id !== replayId));
        setLoadStages((prev) => ({ ...prev, map: "done" }));
        return;
      } catch (err) {
        if (isAbortError(err)) return;
        // Fall through to local SQLite detail endpoint if not found in cloud
      }
    }

    const secondaryPromise = Promise.all([
      fetchReplayAnalytics(replayId, undefined, { signal: controller.signal }).catch(() => null),
      fetchReplayDebrief(replayId, { signal: controller.signal }).catch(() => null),
      fetchReplayUtility(replayId, undefined, { signal: controller.signal }).catch(() => null),
      fetchAnnotations(replayId, { signal: controller.signal }).catch(() => ({
        replayId,
        annotations: [],
      })),
      fetchReplays({ includeTraining: true, signal: controller.signal }).catch(() => ({
        replays: [],
      })),
    ]).then(([an, debRes, utRes, anns, lib]) => {
      if (controller.signal.aborted) return null;
      if (an) setAnalytics(an);
      if (debRes?.debrief) setDebrief(debRes.debrief);
      if (utRes?.utility) setUtilityAnalysis(utRes.utility);
      setAnnotations(anns.annotations);
      setLibraryReplays(lib.replays.filter((r) => r.id !== replayId));
      setAnalyticsLoading(false);
      setLoadStages((prev) => ({ ...prev, analytics: "done" }));
      return { an, debrief: debRes?.debrief ?? null, utility: utRes?.utility ?? null };
    });

    try {
      const det = await fetchReplayDetail(replayId, { signal: controller.signal });
      if (controller.signal.aborted) return;

      setDetail(det);
      if (!cachedBundle?.detail && initialTimeMs <= 0 && (det.replay.meta.liveStartMs ?? 0) > 3500) {
        setTimeMs(Math.max(0, (det.replay.meta.liveStartMs ?? 0) - 3000));
      }
      setNotesDraft(det.metaRow.notes ?? "");
      setLoadStages((prev) => ({ ...prev, detail: "done", map: "loading" }));

      const mapRes = await fetchMapDetail(det.replay.meta.mapId, {
        signal: controller.signal,
      }).catch(() => null);
      if (controller.signal.aborted) return;

      const mapCal = mapRes?.calibration ?? null;
      const mapImg = mapRes?.userImageUrl ?? null;
      setCalibration(mapCal);
      setUserImageUrl(mapImg);
      setMemoryCache(`map-detail:${det.replay.meta.mapId}`, {
        calibration: mapCal,
        userImageUrl: mapImg,
      });
      setLoadStages((prev) => ({ ...prev, map: "done" }));
      setLoading(false);

      const sec = await secondaryPromise;
      if (!controller.signal.aborted && sec) {
        void setCachedReplayBundle({
          id: replayId,
          detail: det,
          analytics: sec.an ?? cachedBundle?.analytics ?? null,
          debrief: sec.debrief ?? cachedBundle?.debrief ?? null,
          utility: sec.utility ?? cachedBundle?.utility ?? null,
        });
      }
    } catch (err) {
      if (isAbortError(err)) return;
      if (!cachedBundle?.detail) {
        setLoadStages((prev) => ({ ...prev, detail: "error" }));
        setErrorMsg(err instanceof Error ? err.message : "Failed to load replay");
        setLoading(false);
      }
      setAnalyticsLoading(false);
    }
  }, [replayId, authEnabled, activeTeam, initialTimeMs]);

  useEffect(() => {
    loadReplay();
    return () => loadAbortRef.current?.abort();
  }, [loadReplay]);

  const handleSelectGhost = async (selectedId: string) => {
    setGhostReplayId(selectedId);
    if (!selectedId) {
      setGhostReplay(null);
      return;
    }
    setBusyGhost(true);
    try {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(selectedId);
      if (authEnabled && activeTeam && isUuid) {
        const cloud = await fetchCloudReplayInstant(selectedId);
        setGhostReplay(cloud.replay);
      } else {
        const det = await fetchReplayDetail(selectedId);
        setGhostReplay(det.replay);
      }
    } catch {
      setGhostReplay(null);
    } finally {
      setBusyGhost(false);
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
    const ok = await confirm({
      title: "Delete annotation",
      message: "Delete this timestamped note/drawing?",
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    await deleteAnnotation(replayId, annotationId);
    setAnnotations((prev) => prev.filter((a) => a.id !== annotationId));
  };

  const handleRenameAnnotation = async (ann: AnnotationRecord) => {
    const nextLabel = await prompt({
      title: "Edit note label",
      message: "Update the label for this annotation (leave blank to clear).",
      defaultValue: ann.label ?? "",
      placeholder: "Optional label...",
      confirmLabel: "Save label",
    });
    if (nextLabel === null) return;
    const res = await updateAnnotation(replayId, ann.id, {
      label: nextLabel.trim() || null,
    });
    setAnnotations((prev) => prev.map((a) => (a.id === ann.id ? res.annotation : a)));
  };

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    try {
      await patchReplay(replayId, { notes: notesDraft.trim() || null });
      invalidateClientCache("replays");
    } finally {
      setSavingNotes(false);
    }
  };

  const handleMergeById = async () => {
    if (!mergeSecondaryId) return;
    mergeAbortRef.current?.abort();
    const controller = new AbortController();
    mergeAbortRef.current = controller;
    setBusyMerge(true);
    try {
      const res = await mergeReplayPov(
        replayId,
        { secondaryReplayId: mergeSecondaryId },
        { signal: controller.signal },
      );
      setDetail((prev) =>
        prev ? { ...prev, replay: res.replay, summary: res.summary, povs: res.povs } : prev,
      );
      const [an, dbRes, utRes] = await Promise.all([
        fetchReplayAnalytics(replayId).catch(() => null),
        fetchReplayDebrief(replayId).catch(() => null),
        fetchReplayUtility(replayId).catch(() => null),
      ]);
      if (an) setAnalytics(an);
      if (dbRes?.debrief) setDebrief(dbRes.debrief);
      if (utRes?.utility) setUtilityAnalysis(utRes.utility);
      invalidateClientCache("all");
      setShowMergeModal(false);
    } catch (err) {
      if (!isAbortError(err)) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to merge POV");
      }
    } finally {
      mergeAbortRef.current = null;
      setBusyMerge(false);
    }
  };

  const handleMergeFile = async (file: File) => {
    mergeAbortRef.current?.abort();
    const controller = new AbortController();
    mergeAbortRef.current = controller;
    setBusyMerge(true);
    try {
      const res = await mergeReplayPov(replayId, { file }, { signal: controller.signal });
      setDetail((prev) =>
        prev ? { ...prev, replay: res.replay, summary: res.summary, povs: res.povs } : prev,
      );
      const [an, dbRes, utRes] = await Promise.all([
        fetchReplayAnalytics(replayId).catch(() => null),
        fetchReplayDebrief(replayId).catch(() => null),
        fetchReplayUtility(replayId).catch(() => null),
      ]);
      if (an) setAnalytics(an);
      if (dbRes?.debrief) setDebrief(dbRes.debrief);
      if (utRes?.utility) setUtilityAnalysis(utRes.utility);
      invalidateClientCache("all");
      setShowMergeModal(false);
    } catch (err) {
      if (!isAbortError(err)) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to merge POV file");
      }
    } finally {
      mergeAbortRef.current = null;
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
    () => new Map((analytics?.gunfights?.players ?? []).map((p) => [p.playerId, p])),
    [analytics],
  );

  // Default selectedPlayerId & manual swapTeams cleanly whenever a new replay loads
  const loadedHash = detail?.replay.meta.replayHash;
  useEffect(() => {
    if (!detail?.replay) return;
    const pov =
      detail.replay.players.find(
        (p) => !p.isSpectator && (detail.replay.meta.povPlayerIds.includes(p.id) || p.isPov),
      ) ?? detail.replay.players.find((p) => !p.isSpectator);
    setSelectedPlayerId(pov?.id ?? null);
    setFollowedPlayerId(null);
    setSwapTeams(false);
  }, [loadedHash]);

  const smoothCache = useMemo(
    () => (detail?.replay ? buildSmoothMotionTracks(detail.replay) : null),
    [detail?.replay],
  );
  const broadcastIndex = useMemo(
    () => (detail?.replay ? buildBroadcastHudIndex(detail.replay) : null),
    [detail?.replay],
  );
  const liveFrames = useMemo(
    () => (smoothCache ? evaluateSmoothFrame(smoothCache, timeMs, playerMap) : []),
    [smoothCache, timeMs, playerMap],
  );
  const broadcastSnapshots = useMemo(
    () =>
      broadcastIndex
        ? evaluateBroadcastHudAtTime(broadcastIndex, liveFrames, timeMs)
        : new Map(),
    [broadcastIndex, liveFrames, timeMs],
  );
  const liveBroadcastHud = useMemo(
    () =>
      detail?.replay
        ? resolveLiveMatchHudAtTime(detail.replay, timeMs, analytics?.hardpoint?.rotations)
        : null,
    [detail?.replay, timeMs, analytics?.hardpoint?.rotations],
  );
  const orderedBroadcastPlayers = useMemo(() => {
    if (!detail?.replay) {
      return { us: [] as string[], opp: [] as string[], slotByPlayerId: new Map<string, number>() };
    }
    const baseUs: TeamId =
      detail.summary.focusTeam ??
      detail.replay.players.find((p) => !p.isSpectator && (detail.replay.meta.povPlayerIds.includes(p.id) || p.isPov))
        ?.team ??
      0;
    const leftTeam: TeamId = swapTeams ? (baseUs === 0 ? 1 : 0) : baseUs;
    const rightTeam: TeamId = leftTeam === 0 ? 1 : 0;
    const bySlot = (a: { slot: number; ign: string }, b: { slot: number; ign: string }) =>
      a.slot - b.slot || a.ign.localeCompare(b.ign);
    const active = detail.replay.players.filter((p) => !p.isSpectator);
    const us = active.filter((p) => p.team === leftTeam).sort(bySlot).map((p) => p.id);
    const opp = active.filter((p) => p.team === rightTeam).sort(bySlot).map((p) => p.id);
    const slotByPlayerId = new Map<string, number>();
    us.forEach((pid, idx) => slotByPlayerId.set(pid, idx + 1));
    opp.forEach((pid, idx) => slotByPlayerId.set(pid, idx + 1));
    return { us, opp, slotByPlayerId };
  }, [detail?.replay, detail?.summary.focusTeam, swapTeams]);

  const gunfightStatsByPlayer = useMemo(
    () =>
      new Map(
        (analytics?.gunfights?.players ?? []).map((gp) => [
          gp.playerId,
          {
            shotsHit: gp.shotsHit,
            headshotPct: gp.headshotPct,
            avgBulletsToKill: gp.avgBulletsToKill ?? 0,
            avgTtkMs: gp.avgTtkMs ?? 0,
            kills: gp.kills,
            deaths: gp.deaths,
          },
        ]),
      ),
    [analytics?.gunfights?.players],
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

  const usTeamId: TeamId =
    detail?.summary.focusTeam ??
    detail?.replay.players.find((p) => !p.isSpectator && (detail.replay.meta.povPlayerIds.includes(p.id) || p.isPov))
      ?.team ??
    0;
  const oppTeamId: TeamId = usTeamId === 0 ? 1 : 0;

  const filteredStuffEvents = useMemo(() => {
    if (!utilityAnalysis) return [];
    return utilityAnalysis.events.filter((ev) => {
      if (stuffFilter === "t0") return ev.team === usTeamId;
      if (stuffFilter === "t1") return ev.team === oppTeamId;
      if (stuffFilter === "wasted") return ev.impact === "Wasted" || ev.impact === "Intercepted";
      return true;
    });
  }, [utilityAnalysis, stuffFilter, usTeamId, oppTeamId]);

  if (loading) {
    const stageRows = [
      { key: "detail", label: "Decoding replay telemetry", status: loadStages.detail },
      { key: "map", label: "Loading map geometry & calibration", status: loadStages.map },
      { key: "analytics", label: "Computing gunfights, spawns & debrief", status: loadStages.analytics },
    ] as const;

    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading replay telemetry">
        <div className="flex items-center justify-between rounded-lg border border-white/10 bg-[#101214] px-4 py-3">
          <div className="flex items-center gap-3">
            <SkeletonBlock className="h-7 w-20" />
            <div className="space-y-1.5">
              <SkeletonBlock className="h-4 w-48" />
              <SkeletonBlock className="h-3 w-32" />
            </div>
          </div>
          <SkeletonBlock className="h-7 w-44" />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          <div className="xl:col-span-8 rounded-lg border border-white/10 bg-[#101214] p-6 min-h-[420px] flex items-center justify-center">
            <div className="w-full max-w-sm rounded-xl border border-white/10 bg-[#08090a] p-5 space-y-3 shadow-xl">
              <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-100">
                <Loader2 className="w-4 h-4 text-prism animate-spin" />
                Loading Replay Telemetry
              </div>
              <div className="space-y-2 text-xs">
                {stageRows.map((st) => (
                  <div
                    key={st.key}
                    className="flex items-center justify-between rounded border border-white/5 bg-[#101214] px-3 py-2"
                  >
                    <span className={st.status === "done" ? "text-slate-200" : "text-slate-400"}>
                      {st.label}
                    </span>
                    {st.status === "done" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-prism shrink-0" />
                    ) : st.status === "loading" ? (
                      <Loader2 className="w-3.5 h-3.5 text-prism animate-spin shrink-0" />
                    ) : (
                      <span className="text-[10px] font-mono text-slate-500">Queued</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="xl:col-span-4 rounded-lg border border-white/10 bg-[#101214] p-4 space-y-3">
            <div className="grid grid-cols-5 gap-1">
              <SkeletonBlock className="h-7 w-full" />
              <SkeletonBlock className="h-7 w-full" />
              <SkeletonBlock className="h-7 w-full" />
              <SkeletonBlock className="h-7 w-full" />
              <SkeletonBlock className="h-7 w-full" />
            </div>
            <SkeletonBlock className="h-12 w-full" />
            <SkeletonBlock className="h-12 w-full" />
            <SkeletonBlock className="h-12 w-full" />
            <SkeletonBlock className="h-12 w-full" />
          </div>
        </div>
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
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/10 bg-[#101214] text-slate-200 text-xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Matches
          </button>
        )}
      </div>
    );
  }

  const { replay, summary, povs } = detail;
  const povFallbackTeam =
    replay.players.find((p) => !p.isSpectator && (replay.meta.povPlayerIds.includes(p.id) || p.isPov))
      ?.team ?? 0;
  const usTeam: TeamId = summary.focusTeam ?? povFallbackTeam;
  const oppTeam: TeamId = usTeam === 0 ? 1 : 0;
  const switcherReplays = [
    summary,
    ...libraryReplays.filter((r) => r.id !== summary.id),
  ].sort((a, b) => (b.recordedAt ?? 0) - (a.recordedAt ?? 0));

  const isReplayMode = viewMode === "replay";

  const mobileReplayOverflow = (
    <>
      <button
        type="button"
        onClick={() => setViewMode("analysis")}
        className="w-full h-9 inline-flex items-center justify-center gap-1.5 rounded-[6px] border border-white/12 bg-raised text-xs font-medium text-bone"
      >
        <BarChart2 className="w-3.5 h-3.5 text-amber-400" />
        Switch to Match Analysis &amp; Debrief
      </button>
      {onSelectReplay && switcherReplays.length > 0 && (
        <label className="block space-y-1">
          <span className="text-[11px] font-mono text-ink-3">Switch match</span>
          <PrismSelect
            aria-label="Switch match (mobile)"
            sheetTitle="Switch match"
            value={replayId}
            onChange={(e) => {
              if (e.target.value && e.target.value !== replayId) {
                onSelectReplay(e.target.value);
              }
            }}
            className="w-full h-9 rounded-[6px] border border-white/10 bg-[#08090a] px-2.5 text-xs text-slate-200"
          >
            {switcherReplays.map((r) => {
              const rPov = r.players?.find(
                (p) => !p.isSpectator && (r.povPlayerIds?.includes(p.id) || p.isPov),
              )?.team ?? 0;
              const rUs = r.focusTeam ?? rPov;
              const rOpp = rUs === 0 ? 1 : 0;
              return (
                <option key={r.id} value={r.id}>
                  {getTacticalMapById(r.mapId)?.displayName ?? r.mapName} · {formatModeLabel(r.mode)} · {r.finalScore[rUs] ?? 0}–{r.finalScore[rOpp] ?? 0}
                </option>
              );
            })}
          </PrismSelect>
        </label>
      )}
      <label className="block space-y-1">
        <span className="text-[11px] font-mono text-ink-3">Ghost overlay match</span>
        <PrismSelect
          aria-label="Ghost comparison match (mobile)"
          sheetTitle="Ghost overlay match"
          value={ghostReplayId}
          onChange={(e) => handleSelectGhost(e.target.value)}
          className="w-full h-9 rounded-[6px] border border-white/10 bg-[#08090a] px-2.5 text-xs text-slate-200"
        >
          <option value="">Ghost: None</option>
          {libraryReplays
            .filter((r) => r.mapId === replay.meta.mapId)
            .map((r) => (
              <option key={r.id} value={r.id}>
                {getTacticalMapById(r.mapId)?.displayName ?? r.mapName} ({r.finalScore[0]}–{r.finalScore[1]})
              </option>
            ))}
        </PrismSelect>
      </label>
    </>
  );

  return (
    <div
      className={
        isReplayMode
          ? "flex flex-col flex-1 min-h-0 overflow-hidden space-y-0 lg:block lg:overflow-visible lg:space-y-4"
          : "space-y-4"
      }
    >
      <OperationProgressModal
        open={busyMerge}
        title="Merging Secondary POV"
        subtitle="Synchronizing multi-POV trajectories and re-evaluating match analytics..."
        cancellable
        onCancel={() => {
          mergeAbortRef.current?.abort();
          mergeAbortRef.current = null;
          setBusyMerge(false);
        }}
      />
      {/* Mobile (<lg) single consolidated safe-area Replay bar (owns top chrome on phones) */}
      {isReplayMode && (
        <div className="no-print lg:hidden shrink-0 bg-[#101214] border-b border-white/[0.08] prism-safe-top">
        <div className="flex items-center justify-between gap-2 px-2.5 h-11 replay-landscape-bar">
          <div className="flex items-center gap-2 min-w-0">
            {onBackToLibrary && (
              <button
                type="button"
                onClick={onBackToLibrary}
                aria-label="Back to matches"
                className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-[6px] border border-white/10 bg-[#08090a] text-ink-2 hover:text-bone shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="min-w-0 flex items-center gap-1.5">
              <span className="text-xs font-semibold text-bone truncate">
                {getTacticalMapById(replay.meta.mapId)?.displayName ?? replay.meta.mapName}
              </span>
              <span className="text-[11px] font-mono text-ink-3 shrink-0">
                {formatModeLabel(replay.meta.mode)}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="mobile-enter-fullscreen-btn"
              onClick={() => setFsRequestNonce((n) => n + 1)}
              aria-label="Enter fullscreen spectator mode"
              title="Fullscreen Horizontal Spectator Mode"
              className="inline-flex items-center justify-center h-9 w-9 rounded-[6px] border border-prism/40 bg-prism/12 text-prism"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("analysis")}
              aria-label="Open match analysis"
              className="inline-flex items-center gap-1 h-9 px-2.5 rounded-[6px] border border-white/10 bg-[#08090a] text-[11px] font-medium text-ink-2"
            >
              <BarChart2 className="w-3.5 h-3.5 text-amber-400" />
              <span>Stats</span>
            </button>
            <button
              type="button"
              data-testid="mobile-toggle-inspector-btn"
              onClick={() => setInspectorOpen((o) => !o)}
              aria-label="Toggle match inspector"
              className={`inline-flex items-center gap-1 h-9 px-2.5 rounded-[6px] border text-[11px] font-medium ${
                inspectorOpen
                  ? "border-prism/60 bg-prism/15 text-prism-hi"
                  : "border-white/10 bg-[#08090a] text-bone"
              }`}
            >
              <PanelRightOpen className="w-3.5 h-3.5 text-prism" />
              <span>Info</span>
            </button>
          </div>
        </div>
        </div>
      )}

      {/* Quiet Top Bar + [2D Replay | Match Analysis] Toggle (Desktop lg+, or mobile Analysis mode) */}
      <div
        className={`no-print ${
          isReplayMode ? "hidden lg:flex" : "flex"
        } flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#101214] px-4 py-2.5`}
      >
        <div className="flex items-center gap-3">
          {onBackToLibrary && (
            <button
              type="button"
              onClick={onBackToLibrary}
              className="no-print inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-white/10 bg-[#08090a] text-xs text-slate-300 hover:text-white"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Matches
            </button>
          )}
          <div>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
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
                <span className="px-1.5 py-0.5 rounded bg-prism/15 border border-prism/30 font-mono text-[10px] uppercase text-prism-soft">
                  CUSTOM ROOM
                </span>
              ) : null}
              {(summary.qualityFlags ?? []).map((f) => (
                <span
                  key={f}
                  className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 font-mono text-[10px] uppercase text-amber-200"
                >
                  {f.replace(/_/g, " ")}
                </span>
              ))}
              {summary.flagOverride === "keep" && (
                <span className="px-1.5 py-0.5 rounded bg-prism/15 border border-prism/35 font-mono text-[10px] uppercase text-prism-hi">
                  KEPT
                </span>
              )}
              {summary.isFlagged &&
                (!authEnabled ||
                  Boolean(profile?.isPlatformAdmin) ||
                  activeTeam?.role === "captain" ||
                  activeTeam?.role === "coach") && (
                  <button
                    type="button"
                    onClick={async () => {
                      await patchReplay(replayId, { flagOverride: "keep" });
                      invalidateClientCache("all");
                      setDetail((prev) =>
                        prev
                          ? {
                              ...prev,
                              summary: { ...prev.summary, flagOverride: "keep", isFlagged: false },
                              metaRow: { ...prev.metaRow, flagOverride: "keep", isFlagged: false },
                            }
                          : prev,
                      );
                    }}
                    className="px-2 py-0.5 rounded border border-prism/40 bg-prism/15 hover:bg-prism/25 text-[10px] font-medium text-prism-hi"
                  >
                    Keep as Scrim
                  </button>
                )}
              <span className="font-mono text-xs tabular-nums text-slate-400">
                <span className="text-prism font-semibold">{replay.meta.finalScore[usTeam]}</span>–
                <span className="text-rose-400 font-semibold">{replay.meta.finalScore[oppTeam]}</span>
              </span>
              {(() => {
                const povDisplayCount =
                  authEnabled && activeTeam ? povs.length : povs.length > 0 ? povs.length + 1 : 0;
                if (povDisplayCount < 2 && !(povs.length > 0 && povs.some((p) => p.uploadedByName))) {
                  return null;
                }
                const tooltip = povs
                  .map(
                    (p, idx) =>
                      `POV ${idx + 1}: ${p.filename ?? p.sha256.slice(0, 8)}${p.uploadedByName ? ` (by ${p.uploadedByName})` : ""}`,
                  )
                  .join("\n");
                return (
                  <span
                    className="px-1.5 py-0.5 rounded bg-prism/15 text-[10px] font-mono text-prism-soft cursor-help"
                    title={tooltip || undefined}
                  >
                    {povDisplayCount} POV{povDisplayCount === 1 ? "" : "s"}
                  </span>
                );
              })()}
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
              {summary.uploadedByName ? ` · Imported by ${summary.uploadedByName}` : ""}
            </div>
          </div>
          {onSelectReplay && switcherReplays.length > 0 && (
            <PrismSelect
              aria-label="Switch match"
              value={replayId}
              onChange={(e) => {
                if (e.target.value && e.target.value !== replayId) {
                  onSelectReplay(e.target.value);
                }
              }}
              className="no-print rounded border border-white/10 bg-[#08090a] px-2.5 py-1.5 text-xs text-slate-200 w-full sm:w-auto sm:max-w-[270px]"
              title="Switch directly to another match"
            >
              {switcherReplays.map((r) => {
                const rPov = r.players?.find(
                  (p) => !p.isSpectator && (r.povPlayerIds?.includes(p.id) || p.isPov),
                )?.team ?? 0;
                const rUs = r.focusTeam ?? rPov;
                const rOpp = rUs === 0 ? 1 : 0;
                const sU = r.finalScore[rUs] ?? 0;
                const sO = r.finalScore[rOpp] ?? 0;
                const dt = r.recordedAt
                  ? new Date(r.recordedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })
                  : "";
                return (
                  <option key={r.id} value={r.id}>
                    {getTacticalMapById(r.mapId)?.displayName ?? r.mapName} · {formatModeLabel(r.mode)} · {sU}–{sO}
                    {r.roomType ? ` (${r.roomType}${dt ? ` · ${dt}` : ""})` : dt ? ` (${dt})` : ""}
                  </option>
                );
              })}
            </PrismSelect>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 no-print">
          {analyticsLoading && <UpdatingBadge label="Hydrating analytics..." />}
          {busyGhost && <UpdatingBadge label="Loading ghost..." />}
          {/* Segmented View Toggle */}
          <div className="flex flex-wrap items-center rounded-md border border-white/10 bg-[#08090a] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode("replay")}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded font-medium transition-colors ${
                viewMode === "replay"
                  ? "bg-white/10 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Play className="w-3 h-3 text-prism" />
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
              <PrismSelect
                aria-label="Ghost comparison match"
                value={ghostReplayId}
                onChange={(e) => handleSelectGhost(e.target.value)}
                className="rounded border border-white/10 bg-[#08090a] px-2 py-1 text-slate-200 max-w-[180px]"
              >
                <option value="">Ghost: None</option>
                {libraryReplays
                  .filter((r) => r.mapId === replay.meta.mapId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {getTacticalMapById(r.mapId)?.displayName ?? r.mapName} ({r.finalScore[0]}–{r.finalScore[1]})
                    </option>
                  ))}
              </PrismSelect>
            </div>
          )}

          {viewMode === "replay" && (
            <button
              type="button"
              data-testid="toggle-inspector-drawer"
              onClick={() => setInspectorOpen((o) => !o)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                inspectorOpen
                  ? "border-prism/60 bg-prism/15 text-prism-hi"
                  : "border-white/10 bg-[#08090a] text-slate-200 hover:border-white/25"
              }`}
            >
              {inspectorOpen ? (
                <PanelRightClose className="w-3.5 h-3.5 text-prism" />
              ) : (
                <PanelRightOpen className="w-3.5 h-3.5 text-prism" />
              )}
              Inspector
            </button>
          )}
        </div>
      </div>

      {/* Advanced 2-Point Calibrator Modal/Drawer (Developer role only) */}
      {isDeveloper && showCalibrator && (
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
        <div className="rounded-lg border border-prism/40 bg-[#101214] p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-slate-100">Merge Secondary POV Recording</h3>
            <button type="button" onClick={() => setShowMergeModal(false)} className="text-slate-400 hover:text-white">
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <PrismSelect
                aria-label="Select library replay to merge"
                value={mergeSecondaryId}
                onChange={(e) => setMergeSecondaryId(e.target.value)}
                className="flex-1 rounded border border-white/10 bg-[#08090a] px-2 py-1.5 text-slate-200"
              >
                <option value="">Pick existing library replay...</option>
                {libraryReplays.map((r) => (
                  <option key={r.id} value={r.id}>
                    {getTacticalMapById(r.mapId)?.displayName ?? r.mapName} · {r.finalScore[0]}–{r.finalScore[1]}
                  </option>
                ))}
              </PrismSelect>
              <button
                type="button"
                disabled={busyMerge || !mergeSecondaryId}
                onClick={handleMergeById}
                className="px-3 py-1.5 rounded bg-prism text-slate-950 font-semibold disabled:opacity-50"
              >
                Merge
              </button>
            </div>
            <label className="flex items-center justify-center gap-2 rounded border border-dashed border-white/15 bg-[#08090a] px-3 py-1.5 cursor-pointer hover:border-prism/50">
              <Upload className="w-3.5 h-3.5 text-prism" />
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

      {/* VIEW 1: FULL-WIDTH BROADCAST HUD + COLLAPSIBLE INSPECTOR DRAWER */}
      {viewMode === "replay" && (
        <div className="relative flex flex-col flex-1 min-h-0 overflow-hidden space-y-0 lg:block lg:overflow-visible lg:space-y-2.5 max-w-full lg:overflow-x-clip">
          {liveBroadcastHud && broadcastIndex && (
            <BroadcastTopBar
              snapshots={broadcastSnapshots}
              orderedPlayers={orderedBroadcastPlayers}
              liveHud={liveBroadcastHud}
              timeMs={timeMs}
              liveStartMs={replay.meta.liveStartMs ?? 0}
              targetScore={broadcastIndex.matchTargetScore}
              modeLabel={formatModeLabel(replay.meta.mode)}
              usTeam={usTeam}
              swapTeams={swapTeams}
              selectedPlayerId={selectedPlayerId}
              onSelectPlayer={(pid) => setSelectedPlayerId(pid)}
            />
          )}

          <div
            className={
              inspectorOpen
                ? "flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_390px] xl:grid-cols-[minmax(0,1fr)_430px] gap-0 lg:gap-3 lg:items-start"
                : "flex-1 min-h-0 flex flex-col lg:block w-full"
            }
          >
            <div className="min-w-0 w-full flex-1 min-h-0 flex flex-col lg:block">
              <ReplayCanvas
                fillMobileViewport
                mobileOverflowSlot={mobileReplayOverflow}
                orderedBroadcastPlayers={orderedBroadcastPlayers}
                liveHudOverride={liveBroadcastHud}
                targetScore={broadcastIndex?.matchTargetScore ?? 250}
                modeLabel={formatModeLabel(replay.meta.mode)}
                fullscreenRequestNonce={fsRequestNonce}
                replay={replay}
              ghostReplay={ghostReplay}
              calibration={calibration}
              userImageUrl={userImageUrl}
              annotations={annotations}
              rotations={analytics?.hardpoint?.rotations}
              utilityEvents={utilityAnalysis?.events}
              timeMs={timeMs}
              onTimeChange={setTimeMs}
              focusTeam={usTeam}
              focusedPlayerId={followedPlayerId}
              onFocusPlayerChange={setFollowedPlayerId}
              selectedPlayerId={selectedPlayerId}
              selectedDisplaySlot={
                selectedPlayerId
                  ? orderedBroadcastPlayers.slotByPlayerId.get(selectedPlayerId)
                  : undefined
              }
              onSelectPlayer={setSelectedPlayerId}
              broadcastSnapshots={broadcastSnapshots}
              hideInternalScoreboard={Boolean(liveBroadcastHud && broadcastIndex)}
              swapTeams={swapTeams}
              onSwapTeamsChange={setSwapTeams}
              gunfightStatsByPlayer={gunfightStatsByPlayer}
              onCreateAnnotation={handleCreateAnnotation}
              onDeleteAnnotation={handleDeleteAnnotation}
              onCalibrationSaved={(cal, imgUrl) => {
                setCalibration(cal);
                if (imgUrl) setUserImageUrl(imgUrl);
                if (replay?.meta?.mapId) {
                  setMemoryCache(`map-detail:${replay.meta.mapId}`, {
                    calibration: cal,
                    userImageUrl: imgUrl ?? userImageUrl,
                  });
                }
              }}
              onOpenCalibrator={isDeveloper ? () => setShowCalibrator((v) => !v) : undefined}
              allowMapAlign={isDeveloper}
              onOpenMergePov={() => setShowMergeModal((v) => !v)}
            />

            {/* Collapsible GSN Map Control Strip (Desktop lg+) */}
            {analytics?.mapControl?.hasAxis && (
              <div className="hidden lg:block mt-2 rounded-lg border border-white/10 bg-[#101214] overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setMapControlOpen((o) => !o)}
                  className="w-full px-3.5 py-2 flex items-center justify-between hover:bg-white/[0.03] transition-colors"
                >
                  <div className="flex items-center gap-3 font-mono">
                    <span className="text-[11px] text-[#a0a6b2]">
                      {mapControlOpen ? "▼" : "▶"} Map Control
                    </span>
                    <span className="text-prism font-semibold tabular-nums">
                      Us {analytics.mapControl.teamSharePct[usTeam]}%
                    </span>
                    <span className="text-slate-500">vs</span>
                    <span className="text-rose-400 font-semibold tabular-nums">
                      Opp {analytics.mapControl.teamSharePct[oppTeam]}%
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                    &gt;50% Hold: {Math.round(analytics.mapControl.majorityHoldMs[usTeam] / 1000)}s vs {Math.round(analytics.mapControl.majorityHoldMs[oppTeam] / 1000)}s
                  </span>
                </button>
                {mapControlOpen && (
                  <div className="px-3.5 pb-3 pt-1 border-t border-white/10 grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {analytics.mapControl.thirds.map((th) => {
                      const usPct = usTeam === 0 ? th.team0ControlPct : th.team1ControlPct;
                      const oppPct = usTeam === 0 ? th.team1ControlPct : th.team0ControlPct;
                      const usAlive = usTeam === 0 ? th.team0AvgAlive : th.team1AvgAlive;
                      const oppAlive = usTeam === 0 ? th.team1AvgAlive : th.team0AvgAlive;
                      return (
                        <div key={th.zone} className="rounded border border-white/10 bg-[#08090a] p-2.5 space-y-1 font-mono">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-slate-300 font-sans font-medium">{th.label}</span>
                            <span className="text-slate-400">
                              <span className="text-prism">{usPct}%</span> / <span className="text-rose-400">{oppPct}%</span>
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded bg-slate-800 overflow-hidden flex">
                            <div className="bg-prism" style={{ width: `${usPct}%` }} />
                            <div className="bg-rose-400" style={{ width: `${oppPct}%` }} />
                          </div>
                          <div className="text-[10px] text-slate-500">
                            Avg alive: {usAlive} vs {oppAlive}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Expanded Side-by-Side Inspector Panel (Desktop lg+) / Slide-up Bottom Sheet (Mobile <lg) */}
          {inspectorOpen && (
            <>
              <div
                aria-hidden="true"
                onClick={() => setInspectorOpen(false)}
                className="fixed inset-0 z-[64] bg-black/60 backdrop-blur-[2px] lg:hidden"
              />
              <aside
                data-testid="replay-inspector-drawer"
                className="fixed inset-x-0 bottom-0 z-[65] h-[78dvh] rounded-t-[14px] border-t border-x border-white/15 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:static lg:inset-auto lg:z-auto lg:w-full lg:rounded-lg lg:border lg:h-[clamp(480px,calc(100vh-205px),760px)] lg:pb-0 bg-[#101214] overflow-hidden flex flex-col shadow-2xl"
              >
              <div className="flex items-center justify-between px-3.5 py-2 border-b border-white/10 bg-[#08090a]">
                <span className="text-[11px] font-medium text-[#f4f5f7]">
                  Match Inspector
                </span>
                <button
                  type="button"
                  onClick={() => setInspectorOpen(false)}
                  aria-label="Close inspector drawer"
                  className="p-1 rounded text-slate-400 hover:text-white hover:bg-white/5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className={`grid ${isDeveloper ? "grid-cols-6" : "grid-cols-5"} border-b border-white/10 bg-[#08090a] text-[11px] font-medium`}>
              {(
                [
                  ["players", "Players", Users],
                  ["kills", "Kills", Crosshair],
                  ["zones", "Zones", Shield],
                  ["stuff", "Stuff", Flame],
                  ["notes", "Notes", FileText],
                  ...(isDeveloper ? [["forensics", "Bin", Cpu] as const] : []),
                ] as const
              ).map(([tabId, label, Icon]) => (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setActiveTab(tabId)}
                  className={`py-2.5 px-1 inline-flex items-center justify-center gap-1 border-b-2 transition-colors ${
                    activeTab === tabId
                      ? "border-prism text-white bg-[#101214]"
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
                  {([usTeam, oppTeam] as const).map((team) => {
                    const isUs = team === usTeam;
                    const teamPlayers = replay.players.filter((p) => !p.isSpectator && p.team === team);
                    return (
                      <div key={team} className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-medium px-1">
                          <span className={isUs ? "text-prism" : "text-rose-400"}>
                            {isUs ? "Us" : "Opponent"} ({replay.meta.finalScore[team]})
                          </span>
                          <span className="text-slate-500 font-mono">K / D / ADR</span>
                        </div>
                        <div className="divide-y divide-white/5 rounded-md border border-white/10 bg-[#08090a]">
                          {teamPlayers.map((p) => {
                            const gf = gunfightByPlayer.get(p.id);
                            const isFocused = followedPlayerId === p.id;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => {
                                  setSelectedPlayerId(p.id);
                                  setFollowedPlayerId((prev) => (prev === p.id ? null : p.id));
                                }}
                                title="Click to follow player camera in 2D replay"
                                className={`w-full text-left px-2.5 py-2 flex items-center justify-between gap-2 transition-colors ${
                                  isFocused ? "bg-amber-500/10" : "hover:bg-white/[0.03]"
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`w-2 h-2 rounded-full shrink-0 ${
                                        isUs ? "bg-prism" : "bg-rose-400"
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
                                  {(p.profile?.deviceModel ||
                                    (p.profile?.accountBind && p.profile.accountBind !== "none") ||
                                    p.movement) && (
                                    <div className="text-[10px] text-slate-400 pl-3.5 mt-0.5 flex flex-wrap items-center gap-1 font-mono">
                                      {p.profile?.accountBind && p.profile.accountBind !== "none" && (
                                        <span className="px-1 rounded bg-white/10 text-[9px] uppercase text-slate-300">
                                          {p.profile.accountBind === "facebook"
                                            ? "FB"
                                            : p.profile.accountBind === "garena"
                                              ? "Garena"
                                              : "Linked"}
                                        </span>
                                      )}
                                      {p.profile?.deviceModel && (
                                        <span className="text-slate-400 truncate max-w-[115px]">
                                          {p.profile.deviceModel}
                                        </span>
                                      )}
                                      {p.profile?.minPingMs !== undefined && (
                                        <span className="text-prism-soft/90">{p.profile.minPingMs}ms</span>
                                      )}
                                      {p.movement && (
                                        <span className="text-slate-500">
                                          {p.movement.slides}S/{p.movement.jumps}J
                                        </span>
                                      )}
                                      {gf?.avgTtkMs !== null && gf?.avgTtkMs !== undefined && (
                                        <span className="text-amber-300/90">
                                          {Math.round(gf.avgTtkMs)}ms TTK
                                          {gf.avgBulletsToKill ? ` · ${gf.avgBulletsToKill}B` : ""}
                                        </span>
                                      )}
                                    </div>
                                  )}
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
                    const gfLog = (analytics?.gunfights?.gunfightLogs ?? []).find(
                      (g) =>
                        g.tMs === ev.tMs &&
                        g.killerId === ev.actorId &&
                        g.victimId === ev.targetId,
                    );
                    return (
                      <button
                        key={`${ev.tMs}-${idx}`}
                        type="button"
                        onClick={() => setTimeMs(Math.max(0, ev.tMs - 800))}
                        className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-1.5 hover:border-prism/50 text-left space-y-1"
                      >
                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                              {formatClockMs(ev.tMs)}
                            </span>
                            <span className={`truncate font-medium ${killer?.team === usTeam ? "text-prism" : "text-rose-400"}`}>
                              {killer?.ign ?? "?"}
                            </span>
                            <span className="text-slate-500">›</span>
                            <span className={`truncate font-medium ${victim?.team === usTeam ? "text-prism" : "text-rose-400"}`}>
                              {victim?.ign ?? "?"}
                            </span>
                            {wName && <span className="text-[10px] font-mono text-slate-400 truncate">({wName})</span>}
                            {vMelee && <span className="text-[10px] font-mono text-amber-300">no gun</span>}
                          </div>
                        </div>
                        {gfLog && (
                          <div className="flex flex-wrap items-center gap-1.5 pl-10 text-[10px] font-mono text-slate-400">
                            {gfLog.bulletsHit > 0 && (
                              <span className="text-slate-300">{gfLog.bulletsHit}B hit</span>
                            )}
                            {gfLog.headshots > 0 && (
                              <span className="px-1 rounded bg-amber-500/20 text-amber-300">
                                {gfLog.headshots} HS
                              </span>
                            )}
                            {gfLog.ttkMs !== null && (
                              <span className="text-prism-soft">{Math.round(gfLog.ttkMs)}ms</span>
                            )}
                            {gfLog.distanceM !== null && (
                              <span>{gfLog.distanceM.toFixed(1)}m</span>
                            )}
                            {gfLog.killerStance && gfLog.killerStance !== "stand" && (
                              <span className="uppercase text-sky-300">{gfLog.killerStance}</span>
                            )}
                          </div>
                        )}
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
                      <div className="rounded border border-white/10 bg-[#08090a] p-2.5 flex justify-between font-mono tabular-nums text-[11px]">
                        <span>
                          Hill Time:{" "}
                          <span className="text-prism">{Math.round(analytics.hardpoint.totalHillTimeMs[usTeam] / 1000)}s</span>
                          {" vs "}
                          <span className="text-rose-400">{Math.round(analytics.hardpoint.totalHillTimeMs[oppTeam] / 1000)}s</span>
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
                          className="w-full text-left rounded border border-white/10 bg-[#08090a] p-2.5 hover:border-prism/50 space-y-1"
                        >
                          <div className="flex justify-between font-mono">
                            <span className="font-semibold text-slate-100">
                              {rot.label} (Cycle {rot.cycle})
                            </span>
                            <span className="text-slate-400">{formatClockMs(rot.unlockMs)}</span>
                          </div>
                          <div className="flex justify-between font-mono tabular-nums text-[11px] text-slate-400">
                            <span>
                              Pts: <span className="text-prism">{rot.pointsScored[usTeam]}</span>–
                              <span className="text-rose-400">{rot.pointsScored[oppTeam]}</span>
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
                        className="w-full text-left rounded border border-white/10 bg-[#08090a] p-2.5 hover:border-prism/50 space-y-1"
                      >
                        <div className="flex justify-between font-mono">
                          <span className="font-semibold text-slate-100">
                            {rnd.label} · {rnd.outcome}
                          </span>
                          <span className={rnd.winnerTeam === usTeam ? "text-prism" : "text-rose-400"}>
                            {rnd.winnerTeam !== undefined
                              ? rnd.winnerTeam === usTeam
                                ? `Us (T${rnd.winnerTeam + 1}) Win`
                                : `Opp (T${rnd.winnerTeam + 1}) Win`
                              : "—"}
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
                        className="w-full text-left rounded border border-white/10 bg-[#08090a] p-2.5 hover:border-prism/50 space-y-1"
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
                          <div key={t.team} className="rounded border border-white/10 bg-[#08090a] p-2 font-mono">
                            <div className={`text-[11px] font-semibold ${t.team === usTeam ? "text-prism" : "text-rose-400"}`}>
                              {t.team === usTeam ? "Us" : "Opponent"} · {t.pressurePct}% eff
                            </div>
                            <div className="text-[10px] text-slate-400 tabular-nums mt-0.5">
                              {t.direct}✓ · {t.pressure}~ · {t.wasted}✗ · {t.trophyIntercepts} Trophy
                            </div>
                          </div>
                        ))}
                      </div>

                      {utilityAnalysis.players.length > 0 && (
                        <div className="rounded border border-white/10 bg-[#08090a] p-2 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-200">
                            <span>Prop Summary (Util · Op · Streaks)</span>
                            <span className="font-mono text-[10px] text-slate-400">L+T+🛡 / Op / SS</span>
                          </div>
                          <div className="space-y-1 max-h-40 overflow-y-auto pr-1 font-mono text-[10px] tabular-nums">
                            {[...utilityAnalysis.players]
                              .sort(
                                (a, b) =>
                                  (b.propScore ?? 0) - (a.propScore ?? 0) ||
                                  (b.lethalTacticalTotal ?? b.throwsTotal) - (a.lethalTacticalTotal ?? a.throwsTotal),
                              )
                              .map((ps) => (
                                <div key={ps.playerId} className="flex items-center justify-between gap-2 text-slate-300">
                                  <span className={`font-sans truncate ${ps.team === usTeam ? "text-prism-soft" : "text-rose-300"}`}>
                                    {ps.ign}
                                  </span>
                                  <span className="shrink-0 text-slate-400">
                                    ×{ps.lethalTacticalTotal ?? ps.lethals + ps.smokes + ps.tacticals + ps.trophies} · Op×
                                    {ps.operatorActivations ?? ps.operators} · SS×{ps.scorestreaks}
                                  </span>
                                </div>
                              ))}
                          </div>
                        </div>
                      )}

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
                                ? "border-prism/50 bg-prism/15 text-prism-hi"
                                : "border-white/10 bg-[#08090a] text-slate-400"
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
                            className="w-full flex items-center justify-between rounded border border-white/10 bg-[#08090a] px-2.5 py-1.5 hover:border-prism/50 text-left"
                          >
                            <div className="min-w-0 pr-2">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`font-mono text-[10px] ${
                                    ev.impact === "Direct"
                                      ? "text-emerald-400"
                                      : ev.impact === "Pressure"
                                        ? "text-prism-soft"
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
                      className="w-full rounded border border-white/10 bg-[#08090a] p-2 text-xs text-slate-200"
                    />
                    <button
                      type="button"
                      disabled={savingNotes}
                      onClick={handleSaveNotes}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-prism text-slate-950 font-semibold hover:bg-prism disabled:opacity-50"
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
                        className="flex items-center justify-between rounded border border-white/10 bg-[#08090a] px-2.5 py-1.5"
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
                            <span className="font-mono text-prism shrink-0">
                              {formatClockMs(ann.tMs)}
                            </span>
                          )}
                        </button>
                        <div className="flex items-center gap-1.5 ml-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleRenameAnnotation(ann)}
                            aria-label={`Edit annotation ${ann.id}`}
                            title="Edit note label"
                            className="text-slate-500 hover:text-prism-soft"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteAnnotation(ann.id)}
                            aria-label={`Delete annotation ${ann.id}`}
                            className="text-slate-500 hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                  {(povs.length > 0 || summary.uploadedByName) && (
                    <div className="pt-3 border-t border-white/10 space-y-1.5">
                      <div className="text-[11px] font-semibold text-slate-300">
                        Import &amp; POV Sources
                      </div>
                      {summary.uploadedByName && (
                        <div className="text-[11px] text-slate-400">
                          Match imported by <span className="text-slate-200">{summary.uploadedByName}</span>
                        </div>
                      )}
                      {povs.length > 0 && (
                        <div className="space-y-1">
                          {povs.map((p, idx) => (
                            <div
                              key={p.id}
                              className="rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2"
                            >
                              <span className="font-mono text-slate-300 truncate max-w-[180px]" title={p.filename ?? p.sha256}>
                                POV {idx + 1}: {p.filename ?? p.sha256.slice(0, 10)}
                              </span>
                              {p.uploadedByName && (
                                <span className="text-[10px] text-[#a0a6b2]">by {p.uploadedByName}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 6: BIN FORENSICS */}
              {activeTab === "forensics" && (
                <div className="space-y-3" data-testid="bin-forensics-tab">
                  <div className="text-[11px] font-mono text-slate-400">
                    Native `.bin` Forensic Telemetry (offline decoded)
                  </div>

                  {/* Stream & Opcode Census */}
                  <div className="rounded border border-white/10 bg-[#08090a] p-2.5 space-y-1.5 font-mono text-[10px]">
                    <div className="text-slate-200 font-sans font-semibold text-[11px]">
                      Stream &amp; Opcode Census
                    </div>
                    <div className="grid grid-cols-2 gap-1 text-slate-400">
                      <div>
                        Format: <span className="text-slate-200">v{replay.meta.formatVersion} · 20 Hz</span>
                      </div>
                      <div>
                        Ticks: <span className="text-slate-200">{replay.ticks.length}</span>
                      </div>
                      {replay.forensics && (
                        <>
                          <div>
                            Chunks: <span className="text-slate-200">{replay.forensics.chunkCount}</span>
                          </div>
                          <div>
                            Packets: <span className="text-slate-200">{replay.forensics.totalSubpackets}</span>
                          </div>
                          <div>
                            0x07 Spawns: <span className="text-prism-soft">{replay.forensics.nativeSpawnCount}</span>
                          </div>
                          <div>
                            0x06 Hits: <span className="text-amber-300">{replay.forensics.damageHitCount}</span>
                          </div>
                          <div>
                            0x13 Equip: <span className="text-slate-200">{replay.forensics.equipmentUpdateCount}</span>
                          </div>
                          <div>
                            Header: <span className="text-slate-200">{replay.forensics.headerBytes}B</span>
                          </div>
                        </>
                      )}
                    </div>
                    {replay.forensics?.serverToken && (
                      <div className="text-slate-500 truncate">
                        Server: {replay.forensics.serverToken}
                      </div>
                    )}
                  </div>

                  {/* Lobby Hardware & Profile Intel */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-200">
                      Lobby Hardware &amp; Account Profiles
                    </div>
                    {replay.players
                      .filter((p) => !p.isSpectator)
                      .map((p) => {
                        const prof = p.profile;
                        const mov = p.movement;
                        const mastery = prof?.weaponMastery
                          ? lookupWeapon(prof.weaponMastery.weaponId).name
                          : null;
                        return (
                          <div
                            key={p.id}
                            className="rounded border border-white/10 bg-[#08090a] p-2 space-y-1 text-[10px]"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`font-semibold truncate ${
                                    p.team === usTeam ? "text-prism-soft" : "text-rose-300"
                                  }`}
                                >
                                  {p.ign}
                                </span>
                                {prof?.clan && (
                                  <span className="text-slate-400 font-mono">[{prof.clan}]</span>
                                )}
                              </div>
                              <div className="flex items-center gap-1 shrink-0 font-mono">
                                {prof?.accountBind && (
                                  <span className="px-1 rounded bg-white/10 uppercase text-[9px] text-slate-300">
                                    {prof.accountBind === "facebook" ? "FB" : prof.accountBind}
                                  </span>
                                )}
                                {prof?.mpRankPoints !== undefined && (
                                  <span className="text-amber-300">{prof.mpRankPoints} RP</span>
                                )}
                              </div>
                            </div>
                            <div className="font-mono text-slate-400 flex flex-wrap gap-x-2 gap-y-0.5">
                              <span>{prof?.deviceModel ?? "Unknown Device"}</span>
                              {prof?.osVersion && <span>· {prof.osVersion}</span>}
                              {prof?.gpu && <span>· {prof.gpu}</span>}
                              {prof?.networkType && <span>· {prof.networkType}</span>}
                              {prof?.minPingMs !== undefined && (
                                <span className="text-prism-soft">{prof.minPingMs}ms ping</span>
                              )}
                            </div>
                            {(mov || mastery || prof?.level) && (
                              <div className="font-mono text-slate-500 flex flex-wrap gap-x-2">
                                {prof?.level && <span>Lv.{prof.level}</span>}
                                {mastery && (
                                  <span className="text-slate-300">
                                    Mastery: {prof?.weaponMastery?.customName || mastery}
                                  </span>
                                )}
                                {mov && (
                                  <span>
                                    {mov.slides} SLD · {mov.jumps} JMP · {mov.prones} PRN · {Math.round(mov.distanceM)}m
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>

                  {/* Gunsmith Loadout Presets (0x3e) */}
                  {replay.loadoutPresets && replay.loadoutPresets.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-slate-200">
                        Gunsmith Loadouts &amp; Attachments ({replay.loadoutPresets.length})
                      </div>
                      <div className="space-y-1 max-h-56 overflow-y-auto">
                        {replay.loadoutPresets.slice(0, 20).map((lp, idx) => {
                          const owner = playerMap.get(lp.playerId);
                          const primary = lp.primaryId ? lookupWeapon(lp.primaryId).name : null;
                          return (
                            <div
                              key={`${lp.playerId}-${lp.slot}-${idx}`}
                              className="rounded border border-white/10 bg-[#08090a] px-2 py-1.5 text-[10px] font-mono"
                            >
                              <div className="flex justify-between text-slate-200">
                                <span className="truncate font-sans font-medium">
                                  {owner?.ign ?? lp.playerId} · #{lp.slot + 1} {lp.name}
                                </span>
                                {primary && <span className="text-prism-soft">{primary}</span>}
                              </div>
                              {lp.attachmentIds.length > 0 && (
                                <div className="text-slate-500 truncate">
                                  Attachments: {lp.attachmentIds.join(", ")}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
              </div>
              </aside>
            </>
          )}
          </div>
        </div>
      )}

      {/* VIEW 2: FULL-WIDTH MATCH ANALYSIS & DEBRIEF */}
      {viewMode === "analysis" && (
        <div className={debrief ? "has-print-report" : ""}>
        <div className="print-screen-view space-y-4">
          {analyticsLoading && !debrief ? (
            <div className="rounded-lg border border-white/10 bg-[#101214] p-6 space-y-4">
              <div className="flex items-center gap-2 text-xs font-medium text-prism-soft">
                <Loader2 className="w-4 h-4 animate-spin" />
                Computing post-match debrief &amp; ratings...
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <SkeletonBlock className="h-24 w-full" />
                <SkeletonBlock className="h-24 w-full" />
                <SkeletonBlock className="h-24 w-full" />
              </div>
              <SkeletonBlock className="h-44 w-full" />
            </div>
          ) : !debrief ? (
            <div className="rounded-lg border border-white/10 bg-[#101214] p-8 text-center text-sm text-slate-400">
              Match debrief analysis unavailable.
            </div>
          ) : (
            <>
              <div className="print-card flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#101214] p-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-100">{debrief.headline}</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Automated post-match debrief · {debrief.nextSessionGoal}
                  </p>
                </div>
                <div className="no-print flex flex-wrap items-center gap-2 text-xs">
                  <TeamSideSwitcher
                    focusSide={debriefSide}
                    focusTeamLabel={debrief.focusTeamLabel}
                    opponentTeamLabel={debrief.opponentTeamLabel}
                    onChangeSide={async (nextSide) => {
                      setDebriefSide(nextSide);
                      try {
                        const res = await fetchReplayDebrief(replayId, { focusSide: nextSide });
                        if (res?.debrief) setDebrief(res.debrief);
                      } catch {
                        // ignore transient switch error
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const md = await fetchReplayDebriefMarkdown(replayId, debrief.focusTeam, debriefSide);
                      const blob = new Blob([md], { type: "text/markdown" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = `debrief-${replay.meta.mapId}-${replay.meta.mode}.md`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-prism/50"
                  >
                    <Download className="w-3.5 h-3.5 text-prism" />
                    Export Markdown
                  </button>
                  <button
                    type="button"
                    disabled={exportingPdf !== null}
                    onClick={() =>
                      void handleExportMatchPdf(
                        "one_page",
                        {
                          label: `${debrief.mapName}-${debrief.mode}`,
                          team: debrief.focusTeamLabel,
                          opp: debrief.opponentTeamLabel,
                          focusTeam: debrief.focusTeam,
                        },
                        "pdf",
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-prism/40 bg-prism/15 text-prism-hi hover:bg-prism/25 disabled:opacity-40"
                    title="Download dark 1-page A4 summary PDF"
                  >
                    <Printer className="w-3.5 h-3.5 text-prism-soft" />
                    {exportingPdf === "one_page:pdf" ? "Generating…" : "1-Page PDF"}
                  </button>
                  <button
                    type="button"
                    disabled={exportingPdf !== null}
                    onClick={() =>
                      void handleExportMatchPdf(
                        "full",
                        {
                          label: `${debrief.mapName}-${debrief.mode}`,
                          team: debrief.focusTeamLabel,
                          opp: debrief.opponentTeamLabel,
                          focusTeam: debrief.focusTeam,
                        },
                        "pdf",
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-prism/40 disabled:opacity-40"
                    title="Download dark full match debrief PDF"
                  >
                    <Printer className="w-3.5 h-3.5 text-prism" />
                    {exportingPdf === "full:pdf" ? "Generating…" : "Full PDF"}
                  </button>
                  <button
                    type="button"
                    disabled={exportingPdf !== null}
                    onClick={() =>
                      void handleExportMatchPdf(
                        "one_page",
                        {
                          label: `${debrief.mapName}-${debrief.mode}`,
                          team: debrief.focusTeamLabel,
                          opp: debrief.opponentTeamLabel,
                          focusTeam: debrief.focusTeam,
                        },
                        "png",
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-sky-500/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                    title="Download dark 2x retina 1-page summary PNG"
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-sky-300" />
                    {exportingPdf === "one_page:png" ? "Rendering…" : "1-Page PNG"}
                  </button>
                  <button
                    type="button"
                    disabled={exportingPdf !== null}
                    onClick={() =>
                      void handleExportMatchPdf(
                        "full",
                        {
                          label: `${debrief.mapName}-${debrief.mode}`,
                          team: debrief.focusTeamLabel,
                          opp: debrief.opponentTeamLabel,
                          focusTeam: debrief.focusTeam,
                        },
                        "png",
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-sky-500/40 disabled:opacity-40"
                    title="Download dark 2x retina full match report PNG"
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-sky-400" />
                    {exportingPdf === "full:png" ? "Rendering…" : "Full PNG"}
                  </button>
                </div>
              </div>

              {debrief.teamBrief && <TeamBriefOverviewPanel teamBrief={debrief.teamBrief} />}

              {debrief.playerCards && debrief.playerCards.length > 0 && (
                <RosterDebriefGrid
                  cards={debrief.playerCards}
                  teamLabel={debrief.focusTeamLabel}
                  onWatchClip={(_rid, tMs) => watchAtTime(tMs)}
                />
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 print:grid-cols-2 gap-4 text-xs">
                <div className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-2.5 print-card">
                  <div className="font-semibold text-prism">What Worked</div>
                  {debrief.whatWorked.map((w, i) => (
                    <div key={i} className="flex items-start justify-between gap-2 rounded border border-white/10 bg-[#08090a] p-2.5">
                      <div>
                        <div className="font-medium text-slate-100">{w.title}</div>
                        <div className="text-slate-400 mt-0.5">{w.detail}</div>
                      </div>
                      {w.tMs !== undefined && (
                        <button
                          type="button"
                          onClick={() => watchAtTime(w.tMs!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-prism/15 text-prism-soft font-mono text-[11px] shrink-0"
                        >
                          <Play className="w-3 h-3" />
                          Watch
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-2.5 print-card">
                  <div className="font-semibold text-rose-400">To Fix Next</div>
                  {debrief.toFix.map((w, i) => (
                    <div key={i} className="flex items-start justify-between gap-2 rounded border border-white/10 bg-[#08090a] p-2.5">
                      <div>
                        <div className="font-medium text-slate-100">{w.title}</div>
                        <div className="text-slate-400 mt-0.5">{w.detail}</div>
                      </div>
                      {w.tMs !== undefined && (
                        <button
                          type="button"
                          onClick={() => watchAtTime(w.tMs!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-prism/15 text-prism-soft font-mono text-[11px] shrink-0"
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
                <div className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-2.5 text-xs print-section">
                  <div className="font-semibold text-slate-100">Key Turning Points</div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 print:grid-cols-2 gap-2.5">
                    {debrief.keyMoments.map((m, i) => (
                      <div key={i} className="flex items-center justify-between gap-2 rounded border border-white/10 bg-[#08090a] p-2.5">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-100 truncate">
                            <span className="font-mono text-prism mr-1.5">[{m.timeLabel}]</span>
                            {m.title}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">{m.detail}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => watchAtTime(m.tMs)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-prism text-slate-950 font-semibold text-[11px] shrink-0"
                        >
                          <Play className="w-3 h-3" />
                          Watch
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-lg border border-white/10 bg-[#101214] overflow-hidden text-xs print-section">
                <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
                  <span className="font-semibold text-slate-100 flex items-center gap-2">
                    <Award className="w-4 h-4 text-amber-400" />
                    Match Rating Leaderboard (1.00 = Lobby Avg)
                  </span>
                  <span className="text-[11px] text-slate-500">{debrief.ratingSummary.formulaDescription}</span>
                </div>
                <div className="sm:hidden divide-y divide-white/[0.06] no-print">
                  {debrief.ratingSummary.players.map((rp) => (
                    <div key={rp.playerId} className="px-3.5 py-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-[11px] text-slate-500 w-4 shrink-0">#{rp.rank}</span>
                          <span className={`font-medium truncate ${rp.team === usTeam ? "text-prism-soft" : "text-rose-300"}`}>
                            {rp.ign}
                          </span>
                        </div>
                        <span className="font-mono font-semibold text-white tabular-nums shrink-0">
                          {rp.rating.toFixed(2)}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5 pl-6 font-mono tabular-nums text-[11px]">
                        <div>
                          <div className="text-slate-500 font-sans">Eff K/D</div>
                          <div className="text-slate-200">{rp.effectiveKills}/{rp.deaths}</div>
                        </div>
                        <div>
                          <div className="text-slate-500 font-sans">Adj</div>
                          <div className="text-slate-300">{rp.adjustedKd.toFixed(2)}</div>
                        </div>
                        <div>
                          <div className="text-slate-500 font-sans">GF/Trd</div>
                          <div className="text-slate-300">{rp.components.gunfight.toFixed(1)}/{rp.components.trades.toFixed(1)}</div>
                        </div>
                        <div>
                          <div className="text-slate-500 font-sans">Obj/Util</div>
                          <div className="text-slate-300">{rp.components.objective.toFixed(1)}/{rp.components.utility.toFixed(1)}</div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden sm:block print:block overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="border-b border-white/10 bg-[#08090a] text-slate-400">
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
                          <td className={`px-4 py-2 font-sans font-medium ${rp.team === usTeam ? "text-prism-soft" : "text-rose-300"}`}>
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

              {utilityAnalysis && (
                <div className="rounded-lg border border-white/10 bg-[#101214] overflow-hidden text-xs print-section">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-white/10">
                    <span className="font-semibold text-slate-100 flex items-center gap-2">
                      <Flame className="w-4 h-4 text-prism" />
                      Post-Game Prop, Utility &amp; Operator Usage
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Decoded from 0x13 equip, 0x0140/0x02 projectiles &amp; 110xx operator sessions
                    </span>
                  </div>
                  {utilityAnalysis.players.length === 0 ? (
                    <div className="px-4 py-4 text-slate-400 text-center">No per-player prop usage recorded.</div>
                  ) : (
                    <>
                    <div className="sm:hidden divide-y divide-white/[0.06] no-print">
                      {[...utilityAnalysis.players]
                        .sort(
                          (a, b) =>
                            (b.propScore ?? 0) - (a.propScore ?? 0) ||
                            (b.operatorActivations ?? b.operators) - (a.operatorActivations ?? a.operators),
                        )
                        .map((ps) => {
                          const ltTotal =
                            ps.lethalTacticalTotal ??
                            ps.lethals + ps.smokes + ps.tacticals + ps.trophies;
                          const opActs = ps.operatorActivations ?? ps.operators;
                          const opKills = ps.operatorKills ?? 0;
                          const ssKills = ps.scorestreakKills ?? 0;
                          const propScore = ps.propScore ?? 0;
                          return (
                            <div key={ps.playerId} className="px-3.5 py-2.5 space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className={`font-medium truncate ${ps.team === usTeam ? "text-prism-soft" : "text-rose-300"}`}>
                                  {ps.ign}
                                </span>
                                <span className="font-mono text-white font-semibold tabular-nums">
                                  Score {propScore}
                                </span>
                              </div>
                              <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-[11px] text-slate-300">
                                <div>
                                  <div className="text-slate-500 font-sans">Props</div>
                                  <div>×{ltTotal} ({ps.pressurePct}%)</div>
                                </div>
                                <div>
                                  <div className="text-slate-500 font-sans">Operator</div>
                                  <div>×{opActs}{opKills > 0 ? ` · ${opKills}K` : ""}</div>
                                </div>
                                <div>
                                  <div className="text-slate-500 font-sans">Streaks</div>
                                  <div>{ssKills > 0 ? `${ssKills}K` : "—"}</div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                    <div className="hidden sm:block print:block overflow-x-auto">
                      <table className="w-full text-left">
                        <thead className="border-b border-white/10 bg-[#08090a] text-slate-400">
                          <tr>
                            <th className="px-4 py-2 font-medium">Player</th>
                            <th className="px-4 py-2 text-right font-medium">Prop Score</th>
                            <th className="px-4 py-2 font-medium">Lethal / Tactical / Trophy</th>
                            <th className="px-4 py-2 font-medium">Operator Skill</th>
                            <th className="px-4 py-2 font-medium">Scorestreaks</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5 font-mono tabular-nums">
                          {[...utilityAnalysis.players]
                            .sort(
                              (a, b) =>
                                (b.propScore ?? 0) - (a.propScore ?? 0) ||
                                (b.operatorActivations ?? b.operators) - (a.operatorActivations ?? a.operators),
                            )
                            .map((ps) => {
                              const ltTotal =
                                ps.lethalTacticalTotal ??
                                ps.lethals + ps.smokes + ps.tacticals + ps.trophies;
                              const opActs = ps.operatorActivations ?? ps.operators;
                              const opKills = ps.operatorKills ?? 0;
                              const opNames = ps.operatorNames ?? [];
                              const ssKills = ps.scorestreakKills ?? 0;
                              const ssNames = ps.scorestreakNames ?? [];
                              const propScore = ps.propScore ?? 0;
                              return (
                                <tr key={ps.playerId} className="hover:bg-white/[0.02]">
                                  <td className="px-4 py-2">
                                    <span
                                      className={`font-sans font-medium ${
                                        ps.team === usTeam ? "text-prism-soft" : "text-rose-300"
                                      }`}
                                    >
                                      {ps.ign}
                                    </span>
                                  </td>
                                  <td className="px-4 py-2 text-right font-semibold text-white">{propScore}</td>
                                  <td className="px-4 py-2 text-slate-200">
                                    <span>×{ltTotal}</span>
                                    <span className="text-slate-500 text-[11px] ml-2">
                                      ({ps.lethals}L · {ps.smokes + ps.tacticals}T · {ps.trophies}🛡 · {ps.pressurePct}% eff)
                                    </span>
                                  </td>
                                  <td className="px-4 py-2 text-slate-200">
                                    <span>×{opActs}</span>
                                    {opKills > 0 && (
                                      <span className="text-prism-soft text-[11px] ml-1.5">{opKills}K</span>
                                    )}
                                    {opNames.length > 0 && (
                                      <span className="text-slate-400 font-sans text-[11px] ml-2">
                                        {opNames.join(", ")}
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-4 py-2 text-slate-200">
                                    <span>×{ps.scorestreaks}</span>
                                    {ssKills > 0 && (
                                      <span className="text-amber-300 text-[11px] ml-1.5">{ssKills}K</span>
                                    )}
                                    {ssNames.length > 0 && (
                                      <span className="text-slate-400 font-sans text-[11px] ml-2">
                                        {ssNames.join(", ")}
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                    </>
                  )}
                </div>
              )}

              {/* Spawn Relay + Why You Died + 5v5 Matrix + Control Rounds */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                {analytics?.gunfights?.teams && analytics.gunfights.teams.length > 0 && (
                  <div className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-3">
                    <div className="font-semibold text-slate-100">Why You Died &amp; Shot Precision (0x06)</div>
                    <div className="grid grid-cols-2 gap-2 font-mono">
                      {([usTeam, oppTeam] as const).map((t) => {
                        const ts = analytics.gunfights.teams[t];
                        if (!ts) return null;
                        const isUsCol = t === usTeam;
                        return (
                          <div key={t} className="rounded border border-white/10 bg-[#08090a] p-2.5 space-y-1">
                            <div className={isUsCol ? "text-prism font-semibold font-sans" : "text-rose-400 font-semibold font-sans"}>
                              {isUsCol ? `Us (Team ${t + 1})` : `Opponent (Team ${t + 1})`}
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
                                <div>On Hill / Obj: <span className="text-prism-soft">{ts.whyYouDied.onObjective}</span></div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {analytics?.spawnRelay && (
                  <div className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-100">Spawn Relay BETA</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        Spawn Favor: <span className="text-prism">{analytics.spawnRelay.spawnsFavorPct[usTeam]}%</span> vs{" "}
                        <span className="text-rose-400">{analytics.spawnRelay.spawnsFavorPct[oppTeam]}%</span>
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                      <div className="rounded border border-white/10 bg-[#08090a] p-2">
                        <div className="text-slate-500 font-sans">Side Split</div>
                        <div className="text-slate-200 mt-0.5">
                          {analytics.spawnRelay.hasSplit ? `${analytics.spawnRelay.centroidSeparationM}m` : "Low (<30m)"}
                        </div>
                      </div>
                      <div className="rounded border border-white/10 bg-[#08090a] p-2">
                        <div className="text-slate-500 font-sans">Flips Held (Us/Opp)</div>
                        <div className="text-amber-300 mt-0.5">
                          {analytics.spawnRelay.teamHeldFlipCounts[usTeam]} / {analytics.spawnRelay.teamHeldFlipCounts[oppTeam]}
                        </div>
                      </div>
                      <div className="rounded border border-white/10 bg-[#08090a] p-2">
                        <div className="text-slate-500 font-sans">Flips Open (Us/Opp)</div>
                        <div className="text-slate-200 mt-0.5">
                          {analytics.spawnRelay.teamOpenFlipCounts[usTeam]} / {analytics.spawnRelay.teamOpenFlipCounts[oppTeam]}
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
                            className="w-full flex items-center justify-between rounded border border-white/5 bg-[#08090a] px-2 py-1 hover:border-prism/40 text-left"
                          >
                            <span>
                              <span className="text-slate-500 mr-1.5">{formatClockMs(fl.tMs)}</span>
                              <span className={fl.team === usTeam ? "text-prism-soft" : "text-rose-300"}>{fl.playerIgn}</span>{" "}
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
                  <div className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-2.5 lg:col-span-2">
                    <div className="font-semibold text-slate-100">Control Round &amp; Zone Capture Ledger</div>
                    <div className="sm:hidden divide-y divide-white/[0.06] font-mono text-[11px]">
                      {analytics.control.rounds.map((cr) => (
                        <div key={cr.index} className="py-2.5 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-200 font-semibold">{cr.label} · ATK T{cr.atkTeam + 1}</span>
                            <span className="text-amber-300">{cr.winCondition}</span>
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-slate-300">
                            <span>Lives {cr.livesRemaining[0]}♥/{cr.livesRemaining[1]}♥</span>
                            <span>A: {cr.zoneA.captured ? "Captured" : `${cr.zoneA.ticks}/3`}</span>
                            <span>B: {cr.zoneB.captured ? "Captured" : `${cr.zoneB.ticks}/3`}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="hidden sm:block overflow-x-auto">
                      <table className="w-full text-left font-mono text-[11px]">
                        <thead className="border-b border-white/10 bg-[#08090a] text-slate-400">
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

              {analytics?.coaching && (
                <CoachingInsightsPanel
                  coaching={analytics.coaching}
                  usTeam={usTeam}
                  onWatchAtTime={watchAtTime}
                />
              )}
            </>
          )}
        </div>
        {debrief && (
          <DebriefPrintReport
            preset={pdfPreset}
            kind="match"
            matchDebrief={debrief}
            utilityAnalysis={utilityAnalysis}
          />
        )}
        <PngChunksModal chunks={pngChunks} onClose={() => setPngChunks(null)} />
        </div>
      )}
    </div>
  );
};
