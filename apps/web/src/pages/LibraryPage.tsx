import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getTacticalMapById } from "@codm/maps";
import {
  formatQualityReasonLabel,
  type GameMode,
  type ReplayFlagOverride,
  type ReplayRegion,
} from "@codm/replay-parser";
import {
  ArrowDown,
  ArrowUp,
  BarChart2,
  Check,
  Cloud,
  Download,
  ExternalLink,
  Flag,
  FolderOpen,
  History,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  InlineErrorBanner,
  isAbortError,
  OperationProgressModal,
  SkeletonBlock,
  TableSkeletonRows,
  UpdatingBadge,
  useGlobalLoadingIndicator,
} from "../components/LoadingUI";
import { BinImportGuide } from "../components/BinImportGuide";
import { ImportHistoryPanel } from "../components/ImportHistoryPanel";
import {
  PreImportTriageModal,
  type PreImportSelectionEntry,
} from "../components/PreImportTriageModal";
import { TeamRosterModal } from "../components/TeamRosterModal";
import { InstallInstructionsSheet, InstallPwaBanner } from "../components/InstallPwaBanner";
import { SortableHeader, toggleSort, type SortState } from "../components/SortableHeader";
import { useAuth } from "../context/AuthContext";
import { usePwaInstall } from "../lib/pwa";
import {
  deleteCloudReplay,
  fetchCloudReplays,
  fetchHealthStatus,
  uploadCloudReplaysDirect,
} from "../lib/cloudApi";
import {
  bulkDeleteReplays,
  createScrim,
  DEFAULT_CODM_PACKAGE,
  deleteReplay,
  deleteScrim,
  exportBundle,
  fetchAdbStatus,
  fetchDriveStatus,
  fetchReplays,
  fetchScrims,
  fetchTeams,
  importBundle,
  importLocalDriveSamples,
  patchReplay,
  SUPPORTED_CODM_PACKAGES,
  syncAdbReplays,
  syncRemoteDrive,
  updateScrim,
  uploadReplayFilesBulk,
  type AdbStatusResponse,
  type DriveStatusResponse,
  type ExportBundleV1,
  type PerspectiveSettings,
  type ReplaySummary,
  type ScrimRecord,
  type SupportedCodmPackage,
  type TeamRosterRecord,
} from "../lib/api";
import {
  getLocalSnapshot,
  getMemoryCache,
  invalidateClientCache,
  setLocalSnapshot,
  setMemoryCache,
} from "../lib/clientCache";
import { formatDurationCompact, formatModeLabel } from "../lib/telemetry";
import { PrismSelect } from "../components/PrismSelect";
import { usePrismDialog } from "../components/PrismDialog";

interface LibraryFilterState {
  teamTag: string;
  scrimId: string;
  mode: "" | GameMode;
  roomType: "all" | "custom" | "ranked";
  includeTraining: boolean;
}

const DEFAULT_LIBRARY_FILTERS: LibraryFilterState = {
  teamTag: "",
  scrimId: "",
  mode: "",
  roomType: "custom",
  includeTraining: false,
};

const FLAG_BADGE_LABELS: Record<string, string> = {
  zero_zero_draw: "0–0 DRAW",
  non_comp_map: "NON-COMP MAP",
  small_lobby: "SMALL LOBBY",
  unfinished: "UNFINISHED",
};

export interface LibraryPageProps {
  onOpenReplay: (replayId: string) => void;
  onOpenAnalysis?: (replayId: string) => void;
}

export const LibraryPage: React.FC<LibraryPageProps> = ({
  onOpenReplay,
  onOpenAnalysis,
}) => {
  const { authEnabled, activeTeam, teams: authTeams, profile } = useAuth();
  const { confirm } = usePrismDialog();
  const pwaInstall = usePwaInstall();
  const [installSheetOpen, setInstallSheetOpen] = useState(false);
  const canManageMatches =
    !authEnabled ||
    Boolean(profile?.isPlatformAdmin) ||
    activeTeam?.role === "captain" ||
    activeTeam?.role === "coach";
  const [libraryTab, setLibraryTab] = useState<"matches" | "history">("matches");
  const [flaggedView, setFlaggedView] = useState<"clean" | "include" | "only">("clean");
  const [flaggedCount, setFlaggedCount] = useState<number>(0);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [isCloudRuntime, setIsCloudRuntime] = useState(false);
  const [cloudBackendReady, setCloudBackendReady] = useState(false);
  const initialSavedFilters = useMemo(
    () => getLocalSnapshot<LibraryFilterState>("library:appliedFilters") ?? DEFAULT_LIBRARY_FILTERS,
    [],
  );
  const [draftFilters, setDraftFilters] = useState<LibraryFilterState>(initialSavedFilters);
  const [appliedFilters, setAppliedFilters] = useState<LibraryFilterState>(initialSavedFilters);
  const initialCacheKey = useMemo(
    () => `replays:lib:${JSON.stringify(initialSavedFilters)}`,
    [initialSavedFilters],
  );
  const [replays, setReplays] = useState<ReplaySummary[]>(
    () =>
      getMemoryCache<ReplaySummary[]>(initialCacheKey) ??
      getLocalSnapshot<ReplaySummary[]>(initialCacheKey) ??
      [],
  );
  const [scrims, setScrims] = useState<ScrimRecord[]>(
    () => getMemoryCache<ScrimRecord[]>("scrims:all") ?? getLocalSnapshot<ScrimRecord[]>("scrims:all") ?? [],
  );
  const [teams, setTeams] = useState<string[]>(
    () => getMemoryCache<string[]>("teams") ?? getLocalSnapshot<string[]>("teams") ?? [],
  );
  const [rosters, setRosters] = useState<TeamRosterRecord[]>(
    () => getMemoryCache<TeamRosterRecord[]>("rosters") ?? getLocalSnapshot<TeamRosterRecord[]>("rosters") ?? [],
  );
  const [perspective, setPerspective] = useState<PerspectiveSettings>(
    () =>
      getMemoryCache<PerspectiveSettings>("perspective") ??
      getLocalSnapshot<PerspectiveSettings>("perspective") ?? { playerId: null, rosterId: null },
  );
  const [rosterModalOpen, setRosterModalOpen] = useState(false);
  const [tableSearch, setTableSearch] = useState("");
  const [tableSort, setTableSort] = useState<SortState<"date" | "map" | "mode" | "result" | "duration">>({
    key: "date",
    dir: "desc",
  });
  const [adbStatus, setAdbStatus] = useState<AdbStatusResponse | null>(null);
  const [driveStatus, setDriveStatus] = useState<DriveStatusResponse | null>(null);

  const [selectedPackage, setSelectedPackage] =
    useState<SupportedCodmPackage>(DEFAULT_CODM_PACKAGE);
  const [uploadRegion, setUploadRegion] = useState<"auto" | ReplayRegion>("auto");
  const [uploadScrimId, setUploadScrimId] = useState<string>("");
  const [uploadTeamTag, setUploadTeamTag] = useState<string>("");

  const [importDrawerOpen, setImportDrawerOpen] = useState(false);
  const [newScrimName, setNewScrimName] = useState("");
  const [newScrimOpponent, setNewScrimOpponent] = useState("");
  const [newScrimTeamTag, setNewScrimTeamTag] = useState("");
  const [editingScrim, setEditingScrim] = useState<ScrimRecord | null>(null);
  const [scrimDraft, setScrimDraft] = useState({ name: "", opponent: "", teamTag: "", notes: "" });
  const [editingMatch, setEditingMatch] = useState<ReplaySummary | null>(null);
  const [matchDraft, setMatchDraft] = useState<{
    scrimId: string;
    teamTag: string;
    mapName: string;
    notes: string;
    flagOverride: "" | ReplayFlagOverride;
  }>({ scrimId: "", teamTag: "", mapName: "", notes: "", flagOverride: "" });
  const [savingEdit, setSavingEdit] = useState(false);
  const [pendingImportFiles, setPendingImportFiles] = useState<File[] | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [initialLoading, setInitialLoading] = useState(
    () =>
      (getMemoryCache<ReplaySummary[]>(initialCacheKey) ??
        getLocalSnapshot<ReplaySummary[]>(initialCacheKey)) === null,
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const [modalOp, setModalOp] = useState<{
    title: string;
    subtitle: string;
    cancellable?: boolean;
  } | null>(null);
  const [localBulkDir, setLocalBulkDir] = useState("");
  const [driveFolderInput, setDriveFolderInput] = useState("");
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const bundleInputRef = useRef<HTMLInputElement | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const opAbortRef = useRef<AbortController | null>(null);

  const isFiltersDirty = JSON.stringify(draftFilters) !== JSON.stringify(appliedFilters);

  useGlobalLoadingIndicator("library-fetch", initialLoading || isRefreshing);

  const refreshAll = useCallback(async () => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    const cacheKey = `replays:lib:${JSON.stringify(appliedFilters)}:${flaggedView}`;
    const cached =
      getMemoryCache<ReplaySummary[]>(cacheKey) ?? getLocalSnapshot<ReplaySummary[]>(cacheKey);
    if (cached) {
      setReplays(cached);
      setInitialLoading(false);
    }

    setIsRefreshing(true);
    setLoadError(null);
    try {
      const healthRes = await fetchHealthStatus().catch(() => null);
      const cloudRuntime = healthRes?.runtime === "cloud";
      const useCloud = Boolean(authEnabled && activeTeam && healthRes?.cloudEnabled);
      setIsCloudRuntime(cloudRuntime);
      setCloudBackendReady(Boolean(healthRes?.cloudEnabled));

      if (useCloud) {
        const [repRes, scrimRes, teamsRes] = await Promise.all([
          fetchReplays({
            teamTag: appliedFilters.teamTag || undefined,
            scrimId: appliedFilters.scrimId || undefined,
            mode: appliedFilters.mode || undefined,
            roomType: appliedFilters.roomType === "all" ? undefined : appliedFilters.roomType,
            includeTraining: appliedFilters.includeTraining,
            includeFlagged: flaggedView === "include",
            onlyFlagged: flaggedView === "only",
            signal: controller.signal,
          }).catch(() => fetchCloudReplays()),
          fetchScrims({ signal: controller.signal }).catch(() => ({ scrims: [] })),
          fetchTeams({ signal: controller.signal }).catch(() => ({
            teams: [],
            rosters: [],
            perspective: { playerId: null, rosterId: null },
          })),
        ]);
        if (controller.signal.aborted) return;
        const nextReplays = repRes?.replays ?? [];
        const nextScrims = scrimRes?.scrims ?? [];
        const nextTeams = teamsRes?.teams ?? [];
        const nextRosters = teamsRes?.rosters ?? [];
        const nextPerspective = teamsRes?.perspective ?? { playerId: null, rosterId: null };
        setReplays(nextReplays);
        setFlaggedCount(repRes?.flaggedCount ?? 0);
        setScrims(nextScrims);
        setTeams(nextTeams);
        setRosters(nextRosters);
        setPerspective(nextPerspective);
        setMemoryCache(cacheKey, nextReplays);
        setLocalSnapshot(cacheKey, nextReplays);
        setMemoryCache("scrims:all", nextScrims);
        setLocalSnapshot("scrims:all", nextScrims);
        setMemoryCache("teams", nextTeams);
        setLocalSnapshot("teams", nextTeams);
        setMemoryCache("rosters", nextRosters);
        setLocalSnapshot("rosters", nextRosters);
        setMemoryCache("perspective", nextPerspective);
        setLocalSnapshot("perspective", nextPerspective);
        setInitialLoading(false);
        return;
      }

      const [repRes, scrimRes, teamsRes] = await Promise.all([
        fetchReplays({
          teamTag: appliedFilters.teamTag || undefined,
          scrimId: appliedFilters.scrimId || undefined,
          mode: appliedFilters.mode || undefined,
          roomType: appliedFilters.roomType === "all" ? undefined : appliedFilters.roomType,
          includeTraining: appliedFilters.includeTraining,
          includeFlagged: flaggedView === "include",
          onlyFlagged: flaggedView === "only",
          signal: controller.signal,
        }),
        fetchScrims({ signal: controller.signal }),
        fetchTeams({ signal: controller.signal }).catch(() => ({
          teams: [],
          rosters: [],
          perspective: { playerId: null, rosterId: null },
        })),
      ]);
      const [adbRes, drvRes] = cloudRuntime
        ? [null, null]
        : await Promise.all([
            fetchAdbStatus({ signal: controller.signal }).catch(() => null),
            fetchDriveStatus({ signal: controller.signal }).catch(() => null),
          ]);
      if (controller.signal.aborted) return;
      const nextReplays = repRes?.replays ?? [];
      const nextScrims = scrimRes?.scrims ?? [];
      const nextTeams = teamsRes?.teams ?? [];
      const nextRosters = teamsRes?.rosters ?? [];
      const nextPerspective = teamsRes?.perspective ?? { playerId: null, rosterId: null };
      setReplays(nextReplays);
      setFlaggedCount(repRes?.flaggedCount ?? 0);
      setScrims(nextScrims);
      setTeams(nextTeams);
      setRosters(nextRosters);
      setPerspective(nextPerspective);
      setMemoryCache(cacheKey, nextReplays);
      setLocalSnapshot(cacheKey, nextReplays);
      setMemoryCache("scrims:all", nextScrims);
      setLocalSnapshot("scrims:all", nextScrims);
      setMemoryCache("teams", nextTeams);
      setLocalSnapshot("teams", nextTeams);
      setMemoryCache("rosters", nextRosters);
      setLocalSnapshot("rosters", nextRosters);
      setMemoryCache("perspective", nextPerspective);
      setLocalSnapshot("perspective", nextPerspective);
      if (adbRes) {
        setAdbStatus(adbRes);
        setSelectedPackage(adbRes.defaultPackage);
      }
      if (drvRes) setDriveStatus(drvRes);
      setInitialLoading(false);
    } catch (err) {
      if (isAbortError(err)) return;
      setLoadError(err instanceof Error ? err.message : "Failed to load replay library");
      setInitialLoading(false);
    } finally {
      if (fetchAbortRef.current === controller) {
        setIsRefreshing(false);
      }
    }
  }, [appliedFilters, authEnabled, activeTeam, flaggedView]);

  useEffect(() => {
    refreshAll();
    return () => fetchAbortRef.current?.abort();
  }, [refreshAll]);

  const handleApplyFilters = () => {
    setLocalSnapshot("library:appliedFilters", draftFilters);
    if (JSON.stringify(draftFilters) === JSON.stringify(appliedFilters)) {
      refreshAll();
    } else {
      setAppliedFilters(draftFilters);
    }
  };

  const handleResetFilters = () => {
    setDraftFilters(appliedFilters);
  };

  const startCancelableOp = (title: string, subtitle: string): AbortController => {
    opAbortRef.current?.abort();
    const controller = new AbortController();
    opAbortRef.current = controller;
    setModalOp({ title, subtitle, cancellable: true });
    return controller;
  };

  const handleCancelOp = () => {
    opAbortRef.current?.abort();
    opAbortRef.current = null;
    setModalOp(null);
    setBusyAction(null);
    setUploadProgress(null);
  };

  const collectDroppedBinFiles = async (dataTransfer: DataTransfer): Promise<File[]> => {
    const collected: File[] = [];
    const items = dataTransfer.items;

    const readEntry = async (entry: FileSystemEntry): Promise<void> => {
      if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) =>
          (entry as FileSystemFileEntry).file(resolve, reject),
        );
        if (file.name.toLowerCase().endsWith(".bin")) {
          collected.push(file);
        }
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        const readAllEntries = async (): Promise<FileSystemEntry[]> => {
          const out: FileSystemEntry[] = [];
          while (true) {
            const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
              reader.readEntries(resolve, reject),
            );
            if (batch.length === 0) break;
            out.push(...batch);
          }
          return out;
        };
        const subEntries = await readAllEntries();
        for (const sub of subEntries) {
          await readEntry(sub);
        }
      }
    };

    if (items && items.length > 0 && typeof items[0].webkitGetAsEntry === "function") {
      const entries: FileSystemEntry[] = [];
      for (const item of Array.from(items)) {
        const entry = item.webkitGetAsEntry();
        if (entry) entries.push(entry);
      }
      if (entries.length > 0) {
        for (const entry of entries) {
          await readEntry(entry);
        }
        return collected;
      }
    }

    return Array.from(dataTransfer.files).filter((f) => f.name.toLowerCase().endsWith(".bin"));
  };

  const handleFilesUpload = async (files: FileList | File[]) => {
    const allFiles = Array.from(files);
    if (allFiles.length === 0) return;
    const binFiles = allFiles.filter((f) => f.name.toLowerCase().endsWith(".bin"));
    if (binFiles.length === 0) {
      setBanner({ kind: "err", text: "No .bin replay files found in selection." });
      return;
    }
    setBanner(null);
    setPendingImportFiles(binFiles);
  };

  const executeConfirmedUpload = async (selected: PreImportSelectionEntry[]) => {
    setPendingImportFiles(null);
    if (selected.length === 0) return;

    setBusyAction("upload");
    setUploadProgress({ done: 0, total: selected.length });
    setBanner(null);
    const controller = startCancelableOp(
      "Importing Selected .bin Replays",
      `Decoding and indexing ${selected.length} replay file(s)...`,
    );

    try {
      if (authEnabled && activeTeam && cloudBackendReady) {
        // Group files by destination team so 2-team players can route matches cleanly in one batch
        const groups = new Map<string, File[]>();
        for (const entry of selected) {
          const tid = entry.targetTeamId || activeTeam.teamId;
          const list = groups.get(tid) ?? [];
          list.push(entry.file);
          groups.set(tid, list);
        }

        let importedCnt = 0;
        let mergedCnt = 0;
        let dupCnt = 0;
        let rejectedCnt = 0;
        let completedOverall = 0;
        const errItems: Array<{ filename: string; error?: string }> = [];
        const rejectedItems: Array<{ filename: string; error?: string; reasons?: string[] }> = [];
        const routeSummary: string[] = [];

        for (const [targetTeamId, groupFiles] of groups.entries()) {
          const cloudResults = await uploadCloudReplaysDirect(groupFiles, {
            region: uploadRegion === "auto" ? undefined : uploadRegion,
            scrimId: targetTeamId === activeTeam.teamId ? uploadScrimId || null : null,
            teamTag: uploadTeamTag.trim() || null,
            targetTeamId,
            onProgress: (done) => setUploadProgress({ done: completedOverall + done, total: selected.length }),
          });
          completedOverall += groupFiles.length;
          const gImp = cloudResults.filter((r) => r.status === "imported").length;
          const gMrg = cloudResults.filter((r) => r.status === "merged").length;
          const gDup = cloudResults.filter((r) => r.status === "duplicate").length;
          const gRej = cloudResults.filter((r) => r.status === "rejected");
          const gErr = cloudResults.filter((r) => r.status === "error");
          importedCnt += gImp;
          mergedCnt += gMrg;
          dupCnt += gDup;
          rejectedCnt += gRej.length;
          rejectedItems.push(...gRej);
          errItems.push(...gErr);

          const tm = authTeams.find((t) => t.teamId === targetTeamId);
          const lbl = tm ? (tm.clanTag ? `[${tm.clanTag}] ${tm.name}` : tm.name) : "workspace";
          if (gImp > 0 || gMrg > 0) {
            routeSummary.push(`${gImp + gMrg} → ${lbl}`);
          }
        }

        invalidateClientCache("all");
        await refreshAll();
        const rejectedSuffix =
          rejectedItems.length > 0
            ? `, rejected ${rejectedCnt} (${rejectedItems
                .map((r) => `${r.filename}: ${(r.reasons ?? []).map(formatQualityReasonLabel).join("/") || r.error}`)
                .join(" | ")})`
            : "";
        if (errItems.length > 0 || rejectedItems.length > 0) {
          setBanner({
            kind: errItems.length > 0 ? "err" : "ok",
            text: `Imported ${importedCnt}, merged POV ${mergedCnt}, duplicates ${dupCnt}${rejectedSuffix}${errItems.length > 0 ? `, failed ${errItems.length}: ${errItems.map((e) => `${e.filename}: ${e.error}`).join(" | ")}` : ""}.`,
          });
          if (errItems.length === 0) setImportDrawerOpen(false);
        } else {
          const routedText = routeSummary.length > 0 ? ` (${routeSummary.join(" · ")})` : "";
          setBanner({
            kind: "ok",
            text: `Uploaded ${importedCnt} new, merged ${mergedCnt} POV(s), skipped ${dupCnt} duplicate(s)${routedText}.`,
          });
          setImportDrawerOpen(false);
        }
        return;
      }

      const filesToSend = selected.map((s) => s.file);
      const res = await uploadReplayFilesBulk(filesToSend, {
        region: uploadRegion === "auto" ? undefined : uploadRegion,
        scrimId: uploadScrimId || null,
        teamTag: uploadTeamTag.trim() || null,
        signal: controller.signal,
        onProgress: (done, total) => setUploadProgress({ done, total }),
      });

      invalidateClientCache("all");
      await refreshAll();
      if (res.errors.length > 0) {
        const errText = res.errors.map((e) => `${e.file}: ${e.error}`).join(" | ");
        setBanner({
          kind: "err",
          text: `Imported ${res.imported}, duplicates ${res.duplicates}, failed ${res.errors.length}: ${errText}`,
        });
      } else {
        setBanner({
          kind: "ok",
          text: `Bulk imported ${res.imported} .bin replay(s) (${res.duplicates} duplicate skipped out of ${res.total}).`,
        });
        setImportDrawerOpen(false);
      }
    } catch (err) {
      if (isAbortError(err)) {
        setBanner({ kind: "ok", text: "Bulk .bin import cancelled." });
      } else {
        setBanner({
          kind: "err",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      opAbortRef.current = null;
      setModalOp(null);
      setBusyAction(null);
      setUploadProgress(null);
    }
  };

  const handleLocalDirBulkImport = async () => {
    const dir = localBulkDir.trim();
    if (!dir) return;
    setBusyAction("local-dir");
    setBanner(null);
    const controller = startCancelableOp(
      "Importing Local Folder",
      `Scanning ${dir} for .bin replays...`,
    );
    try {
      const res = await importLocalDriveSamples(
        {
          dir,
          scrimId: uploadScrimId || null,
          teamTag: uploadTeamTag.trim() || null,
          region: uploadRegion === "auto" ? undefined : uploadRegion,
          recursive: true,
        },
        { signal: controller.signal },
      );
      invalidateClientCache("all");
      await refreshAll();
      const errSuffix =
        res.errors.length > 0 ? ` (${res.errors.length} failed)` : "";
      setBanner({
        kind: res.errors.length > 0 && res.imported === 0 ? "err" : "ok",
        text: `Bulk folder import (${res.dir}): found ${res.found} .bin, imported ${res.imported}, duplicates ${res.duplicates}${errSuffix}.`,
      });
    } catch (err) {
      if (isAbortError(err)) {
        setBanner({ kind: "ok", text: "Folder import cancelled." });
      } else {
        setBanner({
          kind: "err",
          text: err instanceof Error ? err.message : "Bulk folder import failed",
        });
      }
    } finally {
      opAbortRef.current = null;
      setModalOp(null);
      setBusyAction(null);
    }
  };

  const handleAdbSync = async () => {
    setBusyAction("adb");
    setBanner(null);
    const controller = startCancelableOp(
      "Pulling Custom Room Replays via ADB (Read-Only)",
      `Inspecting ${selectedPackage} headers read-only and skipping ranked/practice...`,
    );
    try {
      const res = await syncAdbReplays(
        {
          packageName: selectedPackage,
          scrimId: uploadScrimId || null,
          customOnly: true,
        },
        { signal: controller.signal },
      );
      invalidateClientCache("all");
      await refreshAll();
      const skipped = res.skippedNonCustom ?? 0;
      const skipTxt = skipped > 0 ? ` · skipped ${skipped} ranked/practice` : "";
      setBanner({
        kind: "ok",
        text: `ADB read-only pull (${res.packageName}): found ${res.found}, imported ${res.imported} custom${skipTxt}, duplicates ${res.duplicates}.`,
      });
    } catch (err) {
      if (isAbortError(err)) {
        setBanner({ kind: "ok", text: "ADB sync cancelled." });
      } else {
        setBanner({
          kind: "err",
          text: err instanceof Error ? err.message : "ADB sync failed",
        });
      }
    } finally {
      opAbortRef.current = null;
      setModalOp(null);
      setBusyAction(null);
    }
  };

  const handleDriveImport = async () => {
    setBusyAction("drive");
    setBanner(null);
    const controller = startCancelableOp(
      "Importing Local Drive Samples",
      "Scanning local samples directory for .bin files...",
    );
    try {
      const res = await importLocalDriveSamples(
        { scrimId: uploadScrimId || null },
        { signal: controller.signal },
      );
      invalidateClientCache("all");
      await refreshAll();
      setBanner({
        kind: "ok",
        text: `Drive/Samples import: found ${res.found}, imported ${res.imported}, duplicates ${res.duplicates}.`,
      });
    } catch (err) {
      if (isAbortError(err)) {
        setBanner({ kind: "ok", text: "Local sample import cancelled." });
      } else {
        setBanner({
          kind: "err",
          text: err instanceof Error ? err.message : "Drive sample import failed",
        });
      }
    } finally {
      opAbortRef.current = null;
      setModalOp(null);
      setBusyAction(null);
    }
  };

  const handleRemoteDriveSync = async () => {
    setBusyAction("drive-sync");
    setBanner(null);
    const controller = startCancelableOp(
      "Syncing from Google Drive",
      driveFolderInput.trim()
        ? `Listing & downloading .bin files from ${driveFolderInput.trim()}...`
        : "Listing & downloading .bin files from Drive folder...",
    );
    try {
      const res = await syncRemoteDrive(
        {
          folderId: driveFolderInput.trim() || undefined,
          scrimId: uploadScrimId || null,
          teamTag: uploadTeamTag.trim() || null,
          region: uploadRegion === "auto" ? undefined : uploadRegion,
        },
        { signal: controller.signal },
      );
      invalidateClientCache("all");
      await refreshAll();
      const errSuffix =
        res.errors.length > 0 ? `, failed ${res.errors.length}` : "";
      setBanner({
        kind: res.errors.length > 0 && res.imported === 0 ? "err" : "ok",
        text: `Live Drive sync: found ${res.found} .bin, imported ${res.imported}, duplicates ${res.duplicates}${errSuffix}.`,
      });
    } catch (err) {
      if (isAbortError(err)) {
        setBanner({ kind: "ok", text: "Google Drive sync cancelled." });
      } else {
        setBanner({
          kind: "err",
          text: err instanceof Error ? err.message : "Live Google Drive sync failed",
        });
      }
    } finally {
      opAbortRef.current = null;
      setModalOp(null);
      setBusyAction(null);
    }
  };

  const handleCreateScrim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newScrimName.trim()) return;
    setBusyAction("scrim");
    try {
      await createScrim({
        name: newScrimName.trim(),
        opponent: newScrimOpponent.trim() || null,
        teamTag: newScrimTeamTag.trim() || null,
      });
      setNewScrimName("");
      setNewScrimOpponent("");
      setNewScrimTeamTag("");
      invalidateClientCache("all");
      await refreshAll();
    } catch (err) {
      setBanner({ kind: "err", text: err instanceof Error ? err.message : "Failed to create scrim" });
    } finally {
      setBusyAction(null);
    }
  };

  const openEditScrim = (s: ScrimRecord) => {
    setEditingScrim(s);
    setScrimDraft({
      name: s.name,
      opponent: s.opponent ?? "",
      teamTag: s.teamTag ?? "",
      notes: s.notes ?? "",
    });
  };

  const handleSaveScrimEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingScrim || !scrimDraft.name.trim()) return;
    setSavingEdit(true);
    try {
      await updateScrim(editingScrim.id, {
        name: scrimDraft.name.trim(),
        opponent: scrimDraft.opponent.trim() || null,
        teamTag: scrimDraft.teamTag.trim() || null,
        notes: scrimDraft.notes.trim() || null,
      });
      setEditingScrim(null);
      setBanner({ kind: "ok", text: `Updated scrim "${scrimDraft.name.trim()}".` });
      invalidateClientCache("all");
      await refreshAll();
    } catch (err) {
      setBanner({ kind: "err", text: err instanceof Error ? err.message : "Failed to update scrim" });
    } finally {
      setSavingEdit(false);
    }
  };

  const openEditMatch = (r: ReplaySummary) => {
    setEditingMatch(r);
    setMatchDraft({
      scrimId: r.scrimId ?? "",
      teamTag: r.teamTag ?? "",
      mapName: r.mapName,
      notes: r.notes ?? "",
      flagOverride: r.flagOverride ?? "",
    });
  };

  const handleSaveMatchEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMatch) return;
    setSavingEdit(true);
    try {
      await patchReplay(editingMatch.id, {
        scrimId: matchDraft.scrimId || null,
        teamTag: matchDraft.teamTag.trim() || null,
        mapName: matchDraft.mapName.trim() || editingMatch.mapName,
        notes: matchDraft.notes.trim() || null,
        flagOverride: matchDraft.flagOverride || null,
      });
      setEditingMatch(null);
      setBanner({ kind: "ok", text: "Updated match metadata." });
      invalidateClientCache("all");
      await refreshAll();
    } catch (err) {
      setBanner({ kind: "err", text: err instanceof Error ? err.message : "Failed to update match" });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleQuickFlagOverride = async (r: ReplaySummary, nextOverride: ReplayFlagOverride | null) => {
    try {
      await patchReplay(r.id, { flagOverride: nextOverride });
      setBanner({
        kind: "ok",
        text:
          nextOverride === "keep"
            ? `Marked "${getTacticalMapById(r.mapId)?.displayName ?? r.mapName}" as valid scrim.`
            : nextOverride === "flagged"
              ? `Flagged "${getTacticalMapById(r.mapId)?.displayName ?? r.mapName}" as non-scrim.`
              : `Reset "${getTacticalMapById(r.mapId)?.displayName ?? r.mapName}" flag to auto.`,
      });
      invalidateClientCache("all");
      await refreshAll();
    } catch (err) {
      setBanner({ kind: "err", text: err instanceof Error ? err.message : "Failed to update flag" });
    }
  };

  const flaggedVisibleReplays = useMemo(
    () => replays.filter((r) => Boolean(r.isFlagged)),
    [replays],
  );

  const handleBulkDeleteFlagged = async () => {
    const ids = flaggedVisibleReplays.map((r) => r.id);
    if (ids.length === 0) {
      setBulkDeleteOpen(false);
      return;
    }
    setBulkDeleting(true);
    try {
      const res = await bulkDeleteReplays(ids);
      setBulkDeleteOpen(false);
      setFlaggedView("clean");
      setBanner({
        kind: "ok",
        text: `Deleted ${res.deletedCount} flagged replay(s).`,
      });
      invalidateClientCache("all");
      await refreshAll();
    } catch (err) {
      setBanner({ kind: "err", text: err instanceof Error ? err.message : "Bulk delete failed" });
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleDeleteReplayConfirm = async (r: ReplaySummary) => {
    const label = getTacticalMapById(r.mapId)?.displayName ?? r.mapName;
    const ok = await confirm({
      title: "Delete match",
      message: `Delete match "${label}" (${formatModeLabel(r.mode)})? This cannot be undone.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    try {
      if (authEnabled && activeTeam && cloudBackendReady) {
        await deleteCloudReplay(r.id);
      } else {
        await deleteReplay(r.id);
      }
      invalidateClientCache("all");
      await refreshAll();
    } catch (err) {
      setBanner({ kind: "err", text: err instanceof Error ? err.message : "Failed to delete match" });
    }
  };

  const handleExportBundle = async () => {
    setBusyAction("export");
    const controller = startCancelableOp(
      "Exporting JSON Backup",
      "Packaging replays, scrims, calibrations, and notes...",
    );
    try {
      const bundle = await exportBundle({ signal: controller.signal });
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `codm-analytics-bundle-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBanner({ kind: "ok", text: "Exported portable JSON bundle." });
    } catch (err) {
      if (isAbortError(err)) {
        setBanner({ kind: "ok", text: "Export cancelled." });
      } else {
        setBanner({
          kind: "err",
          text: err instanceof Error ? err.message : "Export bundle failed",
        });
      }
    } finally {
      opAbortRef.current = null;
      setModalOp(null);
      setBusyAction(null);
    }
  };

  const handleImportBundle = async (file: File) => {
    setBusyAction("import");
    const controller = startCancelableOp(
      "Restoring JSON Backup",
      `Importing ${file.name}...`,
    );
    try {
      const parsed = JSON.parse(await file.text()) as ExportBundleV1;
      const res = await importBundle(parsed, { signal: controller.signal });
      invalidateClientCache("all");
      await refreshAll();
      setBanner({
        kind: "ok",
        text: `Imported bundle: ${res.imported.replays ?? 0} replays, ${res.imported.scrims ?? 0} scrims.`,
      });
    } catch (err) {
      if (isAbortError(err)) {
        setBanner({ kind: "ok", text: "Restore cancelled." });
      } else {
        setBanner({
          kind: "err",
          text: err instanceof Error ? err.message : "Import bundle failed",
        });
      }
    } finally {
      opAbortRef.current = null;
      setModalOp(null);
      setBusyAction(null);
    }
  };

  const resolveFocusScores = useCallback((r: ReplaySummary) => {
    const povId = r.povPlayerIds?.[0];
    const povPlayer = povId ? r.players?.find((p) => p.id === povId) : undefined;
    const usTeam = r.focusTeam ?? povPlayer?.team ?? 0;
    const oppTeam = usTeam === 0 ? 1 : 0;
    const usScore = r.finalScore[usTeam] ?? 0;
    const oppScore = r.finalScore[oppTeam] ?? 0;
    return { usScore, oppScore };
  }, []);

  const summaryStats = useMemo(() => {
    const nonTrain = replays.filter((r) => r.mode !== "training");
    let w = 0;
    let l = 0;
    for (const r of nonTrain) {
      const { usScore, oppScore } = resolveFocusScores(r);
      if (usScore > oppScore) w++;
      else if (oppScore > usScore) l++;
    }
    const wr = nonTrain.length > 0 ? Number(((w / nonTrain.length) * 100).toFixed(1)) : 0;
    return { count: replays.length, wins: w, losses: l, winRate: wr };
  }, [replays, resolveFocusScores]);

  const visibleReplays = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    const filtered = q
      ? replays.filter((r) => {
          const mapName = (getTacticalMapById(r.mapId)?.displayName ?? r.mapName).toLowerCase();
          const modeLabel = formatModeLabel(r.mode).toLowerCase();
          const scrimName = (scrims.find((s) => s.id === r.scrimId)?.name ?? "").toLowerCase();
          const playerHit = (r.players ?? []).some((p) => p.ign.toLowerCase().includes(q));
          return (
            mapName.includes(q) ||
            modeLabel.includes(q) ||
            r.filename.toLowerCase().includes(q) ||
            scrimName.includes(q) ||
            playerHit
          );
        })
      : replays;

    const dir = tableSort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (tableSort.key) {
        case "map": {
          const ma = getTacticalMapById(a.mapId)?.displayName ?? a.mapName;
          const mb = getTacticalMapById(b.mapId)?.displayName ?? b.mapName;
          return ma.localeCompare(mb) * dir;
        }
        case "mode":
          return formatModeLabel(a.mode).localeCompare(formatModeLabel(b.mode)) * dir;
        case "result": {
          const sa = resolveFocusScores(a);
          const sb = resolveFocusScores(b);
          const da = sa.usScore - sa.oppScore;
          const db = sb.usScore - sb.oppScore;
          return (da - db) * dir;
        }
        case "duration":
          return (a.durationMs - b.durationMs) * dir;
        case "date":
        default: {
          const ta = a.recordedAt ?? 0;
          const tb = b.recordedAt ?? 0;
          return (ta - tb) * dir;
        }
      }
    });
  }, [replays, tableSearch, tableSort, scrims, resolveFocusScores]);

  return (
    <div
      className="space-y-5"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
        setImportDrawerOpen(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={async (e) => {
        e.preventDefault();
        setIsDragging(false);
        const binFiles = await collectDroppedBinFiles(e.dataTransfer);
        if (binFiles.length > 0) {
          await handleFilesUpload(binFiles);
        } else if (e.dataTransfer.files.length > 0) {
          setBanner({ kind: "err", text: "No .bin replay files found in dropped items." });
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">My Matches</h1>
          <p className="text-xs text-slate-400">
            Review Garena &amp; Global CODM replays, organize scrim sets, or import new .bin files.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={refreshAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/10 bg-[#101214] text-xs text-slate-300 hover:text-white"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setImportDrawerOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[6px] bg-bone text-canvas text-xs font-semibold hover:bg-white active:scale-[0.98] transition-[background-color,transform] duration-150"
          >
            {importDrawerOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            Import Replays
          </button>
        </div>
      </div>

      {pwaInstall.showBanner && (
        <InstallPwaBanner
          canPromptNative={pwaInstall.canPromptNative}
          isIos={pwaInstall.isIos}
          onInstall={async () => {
            const res = await pwaInstall.promptInstall();
            if (res === "manual") setInstallSheetOpen(true);
          }}
          onDismiss={pwaInstall.dismissBanner}
        />
      )}

      <InstallInstructionsSheet
        open={installSheetOpen}
        onClose={() => setInstallSheetOpen(false)}
        isIos={pwaInstall.isIos}
      />

      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] pb-2.5">
        <button
          type="button"
          onClick={() => setLibraryTab("matches")}
          className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
            libraryTab === "matches"
              ? "border-prism/40 bg-prism/15 text-prism-hi"
              : "border-white/10 bg-[#101214] text-slate-400 hover:text-slate-200"
          }`}
        >
          Matches
        </button>
        <button
          type="button"
          onClick={() => setLibraryTab("history")}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
            libraryTab === "history"
              ? "border-prism/40 bg-prism/15 text-prism-hi"
              : "border-white/10 bg-[#101214] text-slate-400 hover:text-slate-200"
          }`}
        >
          <History className="w-3.5 h-3.5" />
          Import History
        </button>
      </div>

      {banner && (
        <div
          className={`rounded-md border px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
            banner.kind === "err"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
              : "border-prism/40 bg-prism/10 text-prism-hi"
          }`}
        >
          <span className="break-words">{banner.text}</span>
          <div className="flex items-center gap-3 shrink-0">
            {isCloudRuntime && libraryTab !== "history" && (
              <button
                type="button"
                onClick={() => setLibraryTab("history")}
                className="text-prism hover:text-prism-soft underline underline-offset-2"
              >
                Import History
              </button>
            )}
            <button type="button" onClick={() => setBanner(null)} className="text-slate-400 hover:text-white">
              Dismiss
            </button>
          </div>
        </div>
      )}

      {loadError && (
        <InlineErrorBanner
          message={loadError}
          onRetry={refreshAll}
          onDismiss={() => setLoadError(null)}
        />
      )}

      <OperationProgressModal
        open={modalOp !== null}
        title={modalOp?.title ?? ""}
        subtitle={modalOp?.subtitle}
        progress={uploadProgress}
        cancellable={modalOp?.cancellable}
        onCancel={handleCancelOp}
      />

      {importDrawerOpen && (
        <div className="rounded-lg border border-white/10 bg-[#101214] p-3.5 sm:p-4 space-y-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="text-sm font-medium text-slate-100">
              {isCloudRuntime ? "Import CODM .bin Replays" : "Import CODM Replays & Backups"}
            </span>
            <button
              type="button"
              onClick={() => setImportDrawerOpen(false)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>

          <div className={`grid grid-cols-1 gap-4 ${isCloudRuntime ? "lg:grid-cols-2" : "lg:grid-cols-3"}`}>
            <div
              className={`rounded-lg border p-4 transition-colors flex flex-col justify-between ${
                isDragging ? "border-prism bg-prism/10" : "border-white/10 bg-[#08090a]"
              }`}
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                    <Upload className="w-4 h-4 text-prism" />
                    Bulk Import .bin Replays
                  </h2>
                  <span className="text-[11px] font-mono text-slate-500">50 MB / file</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-400">Region</span>
                    <PrismSelect
                      aria-label="Upload region override"
                      value={uploadRegion}
                      onChange={(e) => setUploadRegion(e.target.value as "auto" | ReplayRegion)}
                      className="w-full rounded border border-white/10 bg-[#101214] px-2 py-1.5 text-slate-200"
                    >
                      <option value="auto">Auto-detect</option>
                      <option value="garena">Garena</option>
                      <option value="global">Global</option>
                    </PrismSelect>
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">Scrim Set</span>
                    <PrismSelect
                      aria-label="Target scrim for imports"
                      value={uploadScrimId}
                      onChange={(e) => setUploadScrimId(e.target.value)}
                      disabled={scrims.length === 0}
                      className="w-full rounded border border-white/10 bg-[#101214] px-2 py-1.5 text-slate-200 disabled:opacity-50"
                    >
                      <option value="">{scrims.length === 0 ? "No scrims yet" : "No scrim"}</option>
                      {scrims.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </PrismSelect>
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">Team Tag</span>
                    <input
                      type="text"
                      placeholder="Roster..."
                      aria-label="Team tag for imports"
                      value={uploadTeamTag}
                      onChange={(e) => setUploadTeamTag(e.target.value)}
                      className="w-full rounded border border-white/10 bg-[#101214] px-2 py-1.5 text-slate-200"
                    />
                  </label>
                </div>
              </div>
              <div className="pt-3 space-y-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".bin,application/octet-stream"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) handleFilesUpload(e.target.files);
                    e.target.value = "";
                  }}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  accept=".bin,application/octet-stream"
                  multiple
                  {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) handleFilesUpload(e.target.files);
                    e.target.value = "";
                  }}
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction === "upload" || busyAction === "local-dir"}
                    onClick={() => fileInputRef.current?.click()}
                    className="py-2.5 sm:py-2 px-2.5 rounded bg-prism text-slate-950 font-semibold text-xs hover:bg-prism disabled:opacity-50"
                  >
                    {busyAction === "upload" && uploadProgress
                      ? `Uploading ${uploadProgress.done}/${uploadProgress.total}...`
                      : "Select .bin File(s)"}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === "upload" || busyAction === "local-dir"}
                    onClick={() => folderInputRef.current?.click()}
                    className="py-2.5 sm:py-2 px-2.5 rounded border border-prism/40 bg-prism/15 text-prism-hi font-semibold text-xs hover:bg-prism/25 disabled:opacity-50"
                  >
                    Select Folder (.bin)
                  </button>
                </div>
                {!isCloudRuntime && (
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    placeholder="Local folder path (e.g. F:\replays\dec16)"
                    aria-label="Local folder path for bulk .bin import"
                    value={localBulkDir}
                    onChange={(e) => setLocalBulkDir(e.target.value)}
                    className="flex-1 min-w-0 rounded border border-white/10 bg-[#101214] px-2 py-1 font-mono text-[11px] text-slate-200"
                  />
                  <button
                    type="button"
                    disabled={busyAction === "upload" || busyAction === "local-dir" || !localBulkDir.trim()}
                    onClick={handleLocalDirBulkImport}
                    className="px-2.5 py-1 rounded border border-white/10 bg-[#101214] text-slate-200 text-[11px] font-medium hover:border-prism/60 disabled:opacity-40 shrink-0"
                  >
                    {busyAction === "local-dir" ? "Importing..." : "Bulk Import"}
                  </button>
                </div>
                )}
              </div>
            </div>

            {!isCloudRuntime && (
            <div className="rounded-lg border border-white/10 bg-[#08090a] p-4 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-prism" />
                    Android ADB Pull (Read-Only)
                  </h2>
                  <span className="text-[11px] font-mono text-slate-400">
                    {adbStatus?.available
                      ? `${adbStatus.devices.length} device`
                      : "ADB check"}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Pulls Custom Rooms only via read-only stream (ranked &amp; practice skipped at header; zero writes to game files).
                </p>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-400">CODM Package</span>
                  <PrismSelect
                    aria-label="CODM Android package"
                    value={selectedPackage}
                    onChange={(e) => setSelectedPackage(e.target.value as SupportedCodmPackage)}
                    className="w-full rounded border border-white/10 bg-[#101214] px-2 py-1 font-mono text-xs text-slate-200"
                  >
                    {SUPPORTED_CODM_PACKAGES.map((pkg) => (
                      <option key={pkg} value={pkg}>
                        {pkg} {pkg === DEFAULT_CODM_PACKAGE ? "(Garena)" : "(Global)"}
                      </option>
                    ))}
                  </PrismSelect>
                </label>
              </div>
              <div className="pt-3">
                <button
                  type="button"
                  disabled={busyAction === "adb"}
                  onClick={handleAdbSync}
                  className="w-full py-2 px-3 rounded border border-prism/40 bg-prism/15 text-prism-hi font-medium text-xs hover:bg-prism/25 disabled:opacity-50"
                >
                  {busyAction === "adb" ? "Pulling Custom Replays..." : "Pull Custom Scrims (Read-Only)"}
                </button>
              </div>
            </div>
            )}

            {isCloudRuntime ? (
              <BinImportGuide />
            ) : (
            <div className="rounded-lg border border-white/10 bg-[#08090a] p-4 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                    <Cloud className="w-4 h-4 text-amber-400" />
                    ZArchiver → Drive <span className="font-mono text-slate-400">bin</span>
                  </h2>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                    {driveStatus?.availableFiles.length ?? 0} local
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate">
                  {driveStatus?.folderId ?? "1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq"}
                </div>
                <input
                  type="text"
                  placeholder="Custom Drive folder URL or ID (optional)"
                  aria-label="Google Drive folder URL or ID"
                  value={driveFolderInput}
                  onChange={(e) => setDriveFolderInput(e.target.value)}
                  className="w-full rounded border border-white/10 bg-[#101214] px-2 py-1 font-mono text-[11px] text-slate-200"
                />
                {driveStatus?.folderUrl && (
                  <a
                    href={driveStatus.folderUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-prism hover:text-prism-soft"
                  >
                    Open Drive Folder
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>

              <div className="pt-3 space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction === "drive" || busyAction === "drive-sync"}
                    onClick={handleDriveImport}
                    className="py-1.5 px-2 rounded border border-amber-500/40 bg-amber-500/15 text-amber-200 font-medium text-xs hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    {busyAction === "drive" ? "Importing..." : "Import Local Drive Samples"}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === "drive" || busyAction === "drive-sync"}
                    onClick={handleRemoteDriveSync}
                    className="py-1.5 px-2 rounded border border-white/10 bg-[#101214] text-slate-200 font-medium text-xs hover:border-amber-400/60 disabled:opacity-50"
                  >
                    {busyAction === "drive-sync" ? "Syncing..." : "Sync Live Drive"}
                  </button>
                </div>
                <div className="flex gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={handleExportBundle}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded border border-white/10 bg-[#101214] text-slate-300 hover:text-white"
                  >
                    <Download className="w-3 h-3" />
                    Export JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => bundleInputRef.current?.click()}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded border border-white/10 bg-[#101214] text-slate-300 hover:text-white"
                  >
                    <Upload className="w-3 h-3" />
                    Restore JSON
                  </button>
                  <input
                    ref={bundleInputRef}
                    type="file"
                    accept="application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleImportBundle(f);
                    }}
                  />
                </div>
              </div>
            </div>
            )}
          </div>
        </div>
      )}

      {libraryTab === "history" ? (
        <ImportHistoryPanel isCloudRuntime={isCloudRuntime} />
      ) : (
      <>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-4 rounded-lg border border-white/10 bg-[#101214] p-4 flex items-center justify-between">
          {initialLoading ? (
            <>
              <div className="space-y-2">
                <SkeletonBlock className="h-3 w-24" />
                <SkeletonBlock className="h-7 w-16" />
              </div>
              <div className="space-y-2 flex flex-col items-end">
                <SkeletonBlock className="h-5 w-28" />
                <SkeletonBlock className="h-3 w-16" />
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="text-xs text-slate-400">Matches Shown</div>
                <div className="text-2xl font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
                  {summaryStats.count}
                </div>
              </div>
              <div className="text-right font-mono tabular-nums">
                <div className="text-lg font-semibold font-mono tabular-nums text-prism">{summaryStats.winRate.toFixed(1)}% Win Rate</div>
                <div className="text-xs text-slate-400">
                  {summaryStats.wins}W – {summaryStats.losses}L
                </div>
              </div>
            </>
          )}
        </div>

        <div className="lg:col-span-8 rounded-lg border border-white/10 bg-[#101214] p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
              <FolderOpen className="w-4 h-4 text-prism" />
              Scrim Sessions
            </div>
            <form onSubmit={handleCreateScrim} className="flex flex-wrap items-center gap-1.5 text-xs">
              <input
                type="text"
                placeholder="Scrim title"
                value={newScrimName}
                onChange={(e) => setNewScrimName(e.target.value)}
                className="rounded border border-white/10 bg-[#08090a] px-2.5 py-1 text-slate-200 w-32"
              />
              <input
                type="text"
                placeholder="Opponent"
                value={newScrimOpponent}
                onChange={(e) => setNewScrimOpponent(e.target.value)}
                className="rounded border border-white/10 bg-[#08090a] px-2.5 py-1 text-slate-200 w-24"
              />
              <input
                type="text"
                placeholder="Team"
                aria-label="Scrim team tag"
                value={newScrimTeamTag}
                onChange={(e) => setNewScrimTeamTag(e.target.value)}
                className="rounded border border-white/10 bg-[#08090a] px-2.5 py-1 text-slate-200 w-20"
              />
              <button
                type="submit"
                disabled={busyAction === "scrim" || !newScrimName.trim()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-prism/60 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5 text-prism" />
                Add
              </button>
            </form>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setDraftFilters((prev) => ({ ...prev, scrimId: "" }))}
              className={`px-2.5 py-1 rounded border ${
                draftFilters.scrimId === ""
                  ? "bg-white/10 border-white/25 text-white font-medium"
                  : "bg-[#08090a] border-white/10 text-slate-400 hover:text-slate-200"
              }`}
            >
              All Scrims
            </button>
            {scrims.map((s) => (
              <div
                key={s.id}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border ${
                  draftFilters.scrimId === s.id
                    ? "bg-prism/15 border-prism/50 text-prism-hi"
                    : "bg-[#08090a] border-white/10 text-slate-300"
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    setDraftFilters((prev) => ({
                      ...prev,
                      scrimId: prev.scrimId === s.id ? "" : s.id,
                    }))
                  }
                >
                  {s.name}
                  {s.teamTag ? ` [${s.teamTag}]` : ""}
                  {s.opponent ? ` · vs ${s.opponent}` : ""}
                  <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                    ({s.wins ?? 0}-{s.losses ?? 0})
                  </span>
                </button>
                {canManageMatches && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEditScrim(s)}
                      aria-label={`Edit scrim ${s.name}`}
                      title="Edit scrim session"
                      className="text-slate-500 hover:text-prism-soft"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await confirm({
                          title: "Delete scrim",
                          message: `Delete scrim "${s.name}"? Matches will be kept and unlinked.`,
                          confirmLabel: "Delete",
                          tone: "danger",
                        });
                        if (!ok) return;
                        await deleteScrim(s.id);
                        invalidateClientCache("all");
                        await refreshAll();
                      }}
                      aria-label={`Delete scrim ${s.name}`}
                      title="Delete scrim session"
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-white/10 bg-[#101214] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1.5">
              <PrismSelect
                aria-label="Filter matches by team"
                value={draftFilters.teamTag}
                onChange={(e) => setDraftFilters((prev) => ({ ...prev, teamTag: e.target.value }))}
                className="rounded border border-white/10 bg-[#08090a] px-2 py-1 text-slate-200"
              >
                <option value="">All Teams</option>
                {(rosters ?? []).length > 0 && (
                  <optgroup label="Combined Rosters">
                    {rosters.map((r) => (
                      <option key={r.id} value={`roster:${r.id}`}>
                        {r.name} ({r.memberIds.length})
                      </option>
                    ))}
                  </optgroup>
                )}
                {(teams ?? []).length > 0 && (
                  <optgroup label="Tags">
                    {teams.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </optgroup>
                )}
              </PrismSelect>
              <button
                type="button"
                onClick={() => setRosterModalOpen(true)}
                className="px-2 py-1 rounded border border-prism/35 bg-prism/10 text-prism-hi hover:bg-prism/20 text-[11px] font-medium whitespace-nowrap"
                title="Set your IGN and combine teammates/subs into a roster"
              >
                {perspective.playerId || rosters.length > 0 ? "Team / IGN" : "+ Set My IGN"}
              </button>
            </div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-prism/40 bg-prism/15 text-prism-hi font-medium">
              Custom Competitive Scrims
            </div>
            {(flaggedCount > 0 || flaggedView !== "clean") && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setFlaggedView((prev) =>
                      prev === "clean" ? "only" : prev === "only" ? "include" : "clean",
                    )
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border font-medium transition-colors ${
                    flaggedView !== "clean"
                      ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                      : "border-white/10 bg-[#08090a] text-slate-400 hover:text-amber-200"
                  }`}
                  title="Cycle between Clean Scrims Only, Flagged Only, and All Including Flagged"
                >
                  <Flag className="w-3 h-3" />
                  {flaggedView === "clean"
                    ? `Show Flagged (${flaggedCount})`
                    : flaggedView === "only"
                      ? `Flagged Only (${flaggedCount})`
                      : `All incl. Flagged (${flaggedCount})`}
                </button>
                {canManageMatches && flaggedView !== "clean" && flaggedVisibleReplays.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setBulkDeleteOpen(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25 font-medium transition-colors"
                  >
                    <Trash2 className="w-3 h-3" />
                    Delete Flagged ({flaggedVisibleReplays.length})
                  </button>
                )}
              </div>
            )}
            <div className="flex items-center gap-1">
              {(
                [
                  ["", "All Modes"],
                  ["hardpoint", "Hardpoint"],
                  ["snd", "S&D"],
                  ["control", "Control"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setDraftFilters((prev) => ({ ...prev, mode: m }))}
                  className={`px-2.5 py-1 rounded border transition-colors ${
                    draftFilters.mode === m
                      ? "bg-white/10 border-white/25 text-white font-medium"
                      : "bg-[#08090a] border-white/10 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6c7382] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Search map, player, scrim..."
                aria-label="Search matches"
                className="w-48 pl-7 pr-2.5 py-1 rounded border border-white/10 bg-[#08090a] text-xs text-[#f4f5f7] placeholder-[#6c7382] focus:outline-none focus:border-prism/60"
              />
            </div>
            {!initialLoading && isRefreshing && <UpdatingBadge />}
            {isFiltersDirty && (
              <span className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-amber-200 font-medium">
                Pending changes
              </span>
            )}
            {isFiltersDirty && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
              >
                Reset
              </button>
            )}
            <button
              type="button"
              onClick={handleApplyFilters}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded font-semibold transition-colors ${
                isFiltersDirty
                  ? "bg-prism text-prism-ink hover:bg-prism-soft"
                  : "border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
              }`}
            >
              Apply Filters
            </button>
          </div>
        </div>

        {/* Mobile card list (< 640px) */}
        <div className={`sm:hidden divide-y divide-white/[0.06] ${!initialLoading && isRefreshing ? "opacity-60" : ""}`}>
          <div className="px-3 py-2 flex items-center justify-between gap-2 bg-[#08090a]/70 text-xs">
            <PrismSelect
              aria-label="Sort matches on mobile"
              sheetTitle="Sort matches"
              value={tableSort.key}
              onChange={(e) =>
                setTableSort((prev) => ({
                  key: e.target.value as typeof prev.key,
                  dir: prev.dir,
                }))
              }
              className="rounded border border-white/10 bg-[#101214] px-2 py-1 text-[11px] text-[#f4f5f7]"
            >
              <option value="date">Sort: Date</option>
              <option value="map">Sort: Map</option>
              <option value="mode">Sort: Mode</option>
              <option value="result">Sort: Result</option>
              <option value="duration">Sort: Duration</option>
            </PrismSelect>
            <button
              type="button"
              onClick={() =>
                setTableSort((prev) => ({ ...prev, dir: prev.dir === "desc" ? "asc" : "desc" }))
              }
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#101214] text-[11px] text-[#a0a6b2]"
            >
              {tableSort.dir === "desc" ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />}
              {tableSort.dir === "desc" ? "Desc" : "Asc"}
            </button>
          </div>
          {initialLoading ? (
            <div className="p-3 space-y-2.5">
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
            </div>
          ) : visibleReplays.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-400">
              {replays.length === 0 ? (
                <>
                  No replays yet. Tap <span className="text-slate-200 font-medium">Import Replays</span> above for upload steps.
                </>
              ) : (
                <>No matches match &ldquo;{tableSearch}&rdquo;.</>
              )}
            </div>
          ) : (
            visibleReplays.map((r) => {
              const { usScore, oppScore } = resolveFocusScores(r);
              const won = usScore > oppScore;
              const lost = oppScore > usScore;
              const resolvedMapName = getTacticalMapById(r.mapId)?.displayName ?? r.mapName;
              const scrimName = scrims.find((s) => s.id === r.scrimId)?.name ?? null;
              const playedLabel = r.recordedAt
                ? new Date(r.recordedAt).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "Match";
              return (
                <div key={r.id} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-sm text-[#f4f5f7]">{resolvedMapName}</span>
                        <span className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/10 font-mono text-[10px] text-[#a0a6b2]">
                          {r.region}
                        </span>
                        {(r.qualityFlags ?? []).map((f) => (
                          <span
                            key={f}
                            className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 font-mono text-[9px] text-amber-200"
                          >
                            {FLAG_BADGE_LABELS[f] ?? f}
                          </span>
                        ))}
                        {r.flagOverride === "keep" && (
                          <span className="px-1.5 py-0.5 rounded bg-prism/15 border border-prism/35 font-mono text-[9px] text-prism-hi">
                            KEPT
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#a0a6b2] mt-0.5 font-mono tabular-nums">
                        {formatModeLabel(r.mode)} · {formatDurationCompact(r.durationMs)} · {playedLabel}
                      </div>
                      <div className="text-[11px] text-[#6c7382] mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span>
                          {r.killsCount} kills{scrimName ? ` · Scrim: ${scrimName}` : ""}
                        </span>
                        {r.uploadedByName && (
                          <span className="px-1.5 py-0 rounded bg-white/[0.04] border border-white/[0.08] text-[10px] text-[#a0a6b2]">
                            by {r.uploadedByName}
                          </span>
                        )}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded font-mono text-[11px] font-semibold tabular-nums ${
                        won
                          ? "bg-prism/15 text-prism-soft"
                          : lost
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-white/10 text-slate-300"
                      }`}
                    >
                      {won ? "WIN" : lost ? "LOSS" : "DRAW"} {usScore}–{oppScore}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenReplay(r.id)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded bg-prism text-slate-950 font-semibold text-xs hover:bg-prism"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Watch
                    </button>
                    {canManageMatches && r.isFlagged && (
                      <button
                        type="button"
                        onClick={() => void handleQuickFlagOverride(r, "keep")}
                        className="px-2.5 py-2 rounded border border-prism/40 bg-prism/15 text-prism-hi text-xs inline-flex items-center gap-1"
                        title="Keep as valid scrim"
                        aria-label={`Keep ${resolvedMapName} as scrim`}
                      >
                        <Check className="w-3.5 h-3.5" />
                        Keep
                      </button>
                    )}
                    {onOpenAnalysis && (
                      <button
                        type="button"
                        onClick={() => onOpenAnalysis(r.id)}
                        className="px-3 py-2 rounded border border-white/10 bg-[#08090a] text-slate-200 text-xs"
                        aria-label={`Analyze ${resolvedMapName}`}
                      >
                        <BarChart2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {canManageMatches && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditMatch(r)}
                          className="px-3 py-2 rounded border border-white/10 bg-[#08090a] text-slate-300"
                          aria-label={`Edit match ${resolvedMapName}`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteReplayConfirm(r)}
                          className="px-3 py-2 rounded border border-white/10 bg-[#08090a] text-slate-400 hover:text-rose-400"
                          aria-label={`Delete replay ${r.filename}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Tablet & Desktop table (>= 640px) */}
        <div className={`hidden sm:block overflow-x-auto transition-opacity ${!initialLoading && isRefreshing ? "opacity-60" : ""}`}>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 bg-[#08090a] text-slate-400">
              <tr>
                <SortableHeader
                  label="Map & Replay"
                  sortKey="map"
                  sort={tableSort}
                  onSort={(k) => setTableSort((prev) => toggleSort(prev, k, "asc"))}
                  align="left"
                  className="px-4"
                />
                <SortableHeader
                  label="Date"
                  sortKey="date"
                  sort={tableSort}
                  onSort={(k) => setTableSort((prev) => toggleSort(prev, k, "desc"))}
                  align="left"
                />
                <SortableHeader
                  label="Mode"
                  sortKey="mode"
                  sort={tableSort}
                  onSort={(k) => setTableSort((prev) => toggleSort(prev, k, "asc"))}
                  align="left"
                />
                <SortableHeader
                  label="Result"
                  sortKey="result"
                  sort={tableSort}
                  onSort={(k) => setTableSort((prev) => toggleSort(prev, k, "desc"))}
                  align="left"
                />
                <SortableHeader
                  label="Duration"
                  sortKey="duration"
                  sort={tableSort}
                  onSort={(k) => setTableSort((prev) => toggleSort(prev, k, "asc"))}
                  align="left"
                />
                <th className="px-4 py-2.5 font-medium text-[#a0a6b2]">Scrim</th>
                <th className="px-4 py-2.5 text-right font-medium text-[#a0a6b2]">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {initialLoading ? (
                <TableSkeletonRows rows={6} cols={7} />
              ) : visibleReplays.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                    {replays.length === 0 ? (
                      <>
                        No replays loaded yet. Tap <span className="text-slate-200 font-medium">Import Replays</span> to choose <code className="font-mono">.bin</code> files (or drag them on desktop).
                      </>
                    ) : (
                      <>No matches match &ldquo;{tableSearch}&rdquo;.</>
                    )}
                  </td>
                </tr>
              ) : (
                visibleReplays.map((r) => {
                  const { usScore, oppScore } = resolveFocusScores(r);
                  const won = usScore > oppScore;
                  const lost = oppScore > usScore;
                  const resolvedMapName = getTacticalMapById(r.mapId)?.displayName ?? r.mapName;
                  const playedLabel = r.recordedAt
                    ? new Date(r.recordedAt).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : "Match";
                  return (
                    <tr key={r.id} className="hover:bg-white/[0.02] transition-colors">
                      <td className="px-4 py-3" title={r.filename}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-slate-100">{resolvedMapName}</span>
                          <span className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/10 font-mono text-[10px] text-[#a0a6b2]">
                            {r.region}
                          </span>
                          {(r.qualityFlags ?? []).map((f) => (
                            <span
                              key={f}
                              className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 font-mono text-[9px] text-amber-200"
                            >
                              {FLAG_BADGE_LABELS[f] ?? f}
                            </span>
                          ))}
                          {r.flagOverride === "keep" && (
                            <span className="px-1.5 py-0.5 rounded bg-prism/15 border border-prism/35 font-mono text-[9px] text-prism-hi">
                              KEPT
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                          <span className="truncate max-w-[200px]">
                            Custom Room · {r.killsCount} kills
                          </span>
                          {r.uploadedByName && (
                            <span className="px-1.5 py-0 rounded bg-white/[0.04] border border-white/[0.08] text-[10px] text-[#a0a6b2]">
                              by {r.uploadedByName}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3 font-mono tabular-nums text-[11px] text-[#a0a6b2] whitespace-nowrap">
                        {playedLabel}
                      </td>
                      <td className="px-4 py-3 text-slate-300">{formatModeLabel(r.mode)}</td>
                      <td className="px-4 py-3 font-mono tabular-nums">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-semibold ${
                            won
                              ? "bg-prism/15 text-prism-soft"
                              : lost
                                ? "bg-rose-500/15 text-rose-300"
                                : "bg-white/10 text-slate-300"
                          }`}
                        >
                          {won ? "WIN" : lost ? "LOSS" : "DRAW"} {usScore}–{oppScore}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                        {formatDurationCompact(r.durationMs)}
                      </td>
                      <td className="px-4 py-3">
                        {canManageMatches ? (
                          <PrismSelect
                            aria-label={`Assign scrim for ${r.filename}`}
                            value={r.scrimId ?? ""}
                            disabled={scrims.length === 0}
                            title={
                              scrims.length === 0
                                ? "Create a scrim session above to group matches"
                                : "Assign match to a scrim session"
                            }
                            onChange={(e) =>
                              patchReplay(r.id, { scrimId: e.target.value || null }).then(() => {
                                invalidateClientCache("all");
                                return refreshAll();
                              })
                            }
                            className="rounded border border-white/10 bg-[#08090a] px-2 py-1 text-xs text-slate-300 disabled:opacity-50"
                          >
                            <option value="">{scrims.length === 0 ? "No scrims yet" : "No scrim"}</option>
                            {scrims.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </PrismSelect>
                        ) : (
                          <span className="text-xs text-[#6c7382]">
                            {scrims.find((s) => s.id === r.scrimId)?.name ?? "—"}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenReplay(r.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-prism text-slate-950 font-semibold text-xs hover:bg-prism"
                          >
                            <Play className="w-3 h-3" />
                            Watch
                          </button>
                          {onOpenAnalysis && (
                            <button
                              type="button"
                              onClick={() => onOpenAnalysis(r.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white text-xs"
                              title="Match Analysis & Debrief"
                            >
                              <BarChart2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canManageMatches && (
                            <>
                              {r.isFlagged && (
                                <button
                                  type="button"
                                  onClick={() => void handleQuickFlagOverride(r, "keep")}
                                  aria-label={`Keep ${r.filename} as scrim`}
                                  title="Keep as valid scrim"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-prism/40 bg-prism/15 text-prism-hi hover:bg-prism/25 text-[11px] font-medium"
                                >
                                  <Check className="w-3 h-3" />
                                  Keep
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditMatch(r)}
                                aria-label={`Edit match ${r.filename}`}
                                title="Edit match metadata"
                                className="p-1.5 rounded border border-white/10 bg-[#08090a] text-slate-400 hover:text-prism-soft"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteReplayConfirm(r)}
                                aria-label={`Delete replay ${r.filename}`}
                                title="Delete match"
                                className="p-1.5 rounded border border-white/10 bg-[#08090a] text-slate-500 hover:text-rose-400"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}

      {editingScrim && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingEdit) setEditingScrim(null);
          }}
        >
          <form
            onSubmit={handleSaveScrimEdit}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[14px] md:rounded-xl border-t border-x md:border border-white/10 bg-[#101214] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:pb-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#f4f5f7]">Edit scrim session</h2>
              <button type="button" onClick={() => setEditingScrim(null)} className="text-[#6c7382] hover:text-[#f4f5f7]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              <label className="block space-y-1">
                <span className="text-[#a0a6b2]">Scrim title</span>
                <input
                  type="text"
                  required
                  value={scrimDraft.name}
                  onChange={(e) => setScrimDraft((d) => ({ ...d, name: e.target.value }))}
                  className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-[#a0a6b2]">Opponent</span>
                  <input
                    type="text"
                    value={scrimDraft.opponent}
                    onChange={(e) => setScrimDraft((d) => ({ ...d, opponent: e.target.value }))}
                    className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[#a0a6b2]">Team tag</span>
                  <input
                    type="text"
                    value={scrimDraft.teamTag}
                    onChange={(e) => setScrimDraft((d) => ({ ...d, teamTag: e.target.value }))}
                    className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[#a0a6b2]">Notes</span>
                <textarea
                  rows={3}
                  value={scrimDraft.notes}
                  onChange={(e) => setScrimDraft((d) => ({ ...d, notes: e.target.value }))}
                  className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setEditingScrim(null)}
                className="px-3 py-1.5 rounded border border-white/10 text-[#a0a6b2] hover:text-[#f4f5f7]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit || !scrimDraft.name.trim()}
                className="px-3.5 py-1.5 rounded bg-[#f4f5f7] text-[#08090a] font-semibold disabled:opacity-50"
              >
                {savingEdit ? "Saving..." : "Save changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {editingMatch && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingEdit) setEditingMatch(null);
          }}
        >
          <form
            onSubmit={handleSaveMatchEdit}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[14px] md:rounded-xl border-t border-x md:border border-white/10 bg-[#101214] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:pb-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#f4f5f7]">Edit match metadata</h2>
              <button type="button" onClick={() => setEditingMatch(null)} className="text-[#6c7382] hover:text-[#f4f5f7]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              <label className="block space-y-1">
                <span className="text-[#a0a6b2]">Scrim session</span>
                <PrismSelect
                  value={matchDraft.scrimId}
                  onChange={(e) => setMatchDraft((d) => ({ ...d, scrimId: e.target.value }))}
                  className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                >
                  <option value="">No scrim</option>
                  {scrims.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </PrismSelect>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-[#a0a6b2]">Map display label</span>
                  <input
                    type="text"
                    value={matchDraft.mapName}
                    onChange={(e) => setMatchDraft((d) => ({ ...d, mapName: e.target.value }))}
                    className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[#a0a6b2]">Team tag</span>
                  <input
                    type="text"
                    value={matchDraft.teamTag}
                    onChange={(e) => setMatchDraft((d) => ({ ...d, teamTag: e.target.value }))}
                    className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[#a0a6b2]">Quality status override</span>
                <PrismSelect
                  aria-label="Quality status override"
                  value={matchDraft.flagOverride}
                  onChange={(e) =>
                    setMatchDraft((d) => ({
                      ...d,
                      flagOverride: e.target.value as "" | ReplayFlagOverride,
                    }))
                  }
                  className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                >
                  <option value="">
                    Auto {(editingMatch.qualityFlags ?? []).length > 0 ? `(flagged: ${(editingMatch.qualityFlags ?? []).map(formatQualityReasonLabel).join(", ")})` : "(clean scrim)"}
                  </option>
                  <option value="keep">Keep as valid scrim (always show in Matches &amp; Stats)</option>
                  <option value="flagged">Flag as non-scrim (hide from default Matches &amp; Stats)</option>
                </PrismSelect>
              </label>
              <label className="block space-y-1">
                <span className="text-[#a0a6b2]">Match notes</span>
                <textarea
                  rows={3}
                  value={matchDraft.notes}
                  onChange={(e) => setMatchDraft((d) => ({ ...d, notes: e.target.value }))}
                  className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
                />
              </label>
              <p className="text-[11px] text-[#6c7382]">
                Scores, kills, and parsed replay stats stay read-only to preserve stat integrity.
              </p>
            </div>
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setEditingMatch(null)}
                className="px-3 py-1.5 rounded border border-white/10 text-[#a0a6b2] hover:text-[#f4f5f7]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-3.5 py-1.5 rounded bg-[#f4f5f7] text-[#08090a] font-semibold disabled:opacity-50"
              >
                {savingEdit ? "Saving..." : "Save changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {bulkDeleteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !bulkDeleting) setBulkDeleteOpen(false);
          }}
        >
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[14px] md:rounded-xl border-t border-x md:border border-rose-500/30 bg-[#101214] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:pb-5 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#f4f5f7]">
                Delete {flaggedVisibleReplays.length} flagged replay(s)?
              </h2>
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => setBulkDeleteOpen(false)}
                className="text-[#6c7382] hover:text-[#f4f5f7]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[#a0a6b2] leading-relaxed">
              This permanently removes all {flaggedVisibleReplays.length} currently shown flagged replays from your team workspace and records each deletion in Import History.
            </p>
            <div className="max-h-40 overflow-y-auto rounded-md border border-white/[0.06] bg-[#08090a] divide-y divide-white/[0.04]">
              {flaggedVisibleReplays.map((r) => (
                <div key={r.id} className="px-3 py-1.5 flex items-center justify-between gap-2">
                  <span className="text-[#f4f5f7] truncate">
                    {getTacticalMapById(r.mapId)?.displayName ?? r.mapName} · {formatModeLabel(r.mode)}
                  </span>
                  <span className="font-mono text-[10px] text-amber-200 shrink-0">
                    {(r.qualityFlags ?? []).map((f) => FLAG_BADGE_LABELS[f] ?? f).join(", ") || "MANUAL FLAG"}
                  </span>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => setBulkDeleteOpen(false)}
                className="px-3 py-1.5 rounded border border-white/10 text-[#a0a6b2] hover:text-[#f4f5f7] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => void handleBulkDeleteFlagged()}
                className="px-3.5 py-1.5 rounded bg-rose-500 hover:bg-rose-400 text-white font-semibold disabled:opacity-50"
              >
                {bulkDeleting ? "Deleting..." : `Delete ${flaggedVisibleReplays.length} flagged`}
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingImportFiles && (
        <PreImportTriageModal
          open={Boolean(pendingImportFiles)}
          files={pendingImportFiles}
          teams={authTeams}
          activeTeamId={activeTeam?.teamId ?? null}
          defaultRegion={uploadRegion}
          authEnabled={authEnabled}
          onClose={() => setPendingImportFiles(null)}
          onConfirm={(selected) => void executeConfirmedUpload(selected)}
        />
      )}

      <TeamRosterModal
        open={rosterModalOpen}
        rosters={rosters}
        perspective={perspective}
        onClose={() => setRosterModalOpen(false)}
        onSaved={() => {
          invalidateClientCache("all");
          void refreshAll();
        }}
      />
    </div>
  );
};
