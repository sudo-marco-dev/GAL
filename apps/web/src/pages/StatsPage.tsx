import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyAffine,
  type AffineMatrix,
  type HardpointSpawnAnalysis,
  type HeatmapKind,
  type HeatmapResult,
  type MultiMatchUtilitySummary,
  type ScoutingAnalysis,
  type SpawnTimingBucket,
} from "@codm/analytics";
import { getEquivalentMapIds, getTacticalMapById, listTacticalMaps } from "@codm/maps";
import type { GameMode, TeamId } from "@codm/replay-parser";
import { Award, BarChart3, Compass, Flame, Filter, Loader2, RefreshCw, Shield, Target } from "lucide-react";
import { PlayerProfilePanel } from "../components/PlayerProfilePanel";
import {
  InlineErrorBanner,
  isAbortError,
  SkeletonBlock,
  TableSkeletonRows,
  UpdatingBadge,
  useGlobalLoadingIndicator,
} from "../components/LoadingUI";
import { TeamRosterModal } from "../components/TeamRosterModal";
import {
  fetchHardpointSpawns,
  fetchHeatmap,
  fetchMaps,
  fetchOverviewAnalytics,
  fetchReplays,
  fetchScouting,
  fetchScrims,
  fetchTeams,
  fetchUtilityMetaOverview,
  updateMapDisplayName,
  type CatalogMapEntry,
  type OverviewAnalyticsResponse,
  type PerspectiveSettings,
  type ReplaySummary,
  type ScrimRecord,
  type TeamRosterRecord,
} from "../lib/api";
import {
  getLocalSnapshot,
  getMemoryCache,
  invalidateClientCache,
  setLocalSnapshot,
  setMemoryCache,
} from "../lib/clientCache";
import { formatModeLabel } from "../lib/telemetry";

export type StatsSubTab = "overview" | "heatmaps" | "profile" | "utility" | "spawns" | "scouting";

interface StatsFilterState {
  roomType: "custom" | "ranked" | "all";
  mapId: string;
  mode: string;
  opponent: string;
  scrimId: string;
  teamTag: string;
  fromDate: string;
  toDate: string;
  includeTraining: boolean;
  includeBots: boolean;
}

const DEFAULT_STATS_FILTERS: StatsFilterState = {
  roomType: "custom",
  mapId: "",
  mode: "",
  opponent: "",
  scrimId: "",
  teamTag: "",
  fromDate: "",
  toDate: "",
  includeTraining: false,
  includeBots: false,
};

function filtersEqual<T>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const StatsPage: React.FC = () => {
  const [subTab, setSubTab] = useState<StatsSubTab>("overview");
  const initialSavedFilters = useMemo(
    () => getLocalSnapshot<StatsFilterState>("stats:appliedFilters") ?? DEFAULT_STATS_FILTERS,
    [],
  );
  const [draftFilters, setDraftFilters] = useState<StatsFilterState>(initialSavedFilters);
  const [appliedFilters, setAppliedFilters] = useState<StatsFilterState>(initialSavedFilters);

  const initialOverviewKey = useMemo(
    () => `overview:${JSON.stringify(initialSavedFilters)}`,
    [initialSavedFilters],
  );
  const [overview, setOverview] = useState<OverviewAnalyticsResponse | null>(
    () =>
      getMemoryCache<OverviewAnalyticsResponse>(initialOverviewKey) ??
      getLocalSnapshot<OverviewAnalyticsResponse>(initialOverviewKey),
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
  const [renameMapInput, setRenameMapInput] = useState("");
  const [savingMapName, setSavingMapName] = useState(false);
  const [replays, setReplays] = useState<ReplaySummary[]>(
    () =>
      getMemoryCache<ReplaySummary[]>("replays:all") ??
      getLocalSnapshot<ReplaySummary[]>("replays:all") ??
      [],
  );
  const [catalogMaps, setCatalogMaps] = useState<CatalogMapEntry[]>(
    () => getMemoryCache<CatalogMapEntry[]>("maps:catalog") ?? [],
  );

  // Staged Heatmap Explorer state (Apply via Update Heatmap)
  const [draftHeatmap, setDraftHeatmap] = useState<{
    kind: HeatmapKind;
    mapId: string;
    team: "" | "0" | "1";
  }>({ kind: "deaths", mapId: "", team: "" });
  const [appliedHeatmap, setAppliedHeatmap] = useState<{
    kind: HeatmapKind;
    mapId: string;
    team: "" | "0" | "1";
  }>({ kind: "deaths", mapId: "", team: "" });
  const [heatmapResult, setHeatmapResult] = useState<HeatmapResult | null>(null);
  const [loadingHeatmap, setLoadingHeatmap] = useState(false);

  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const spawnCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scoutCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [bgImg, setBgImg] = useState<HTMLImageElement | null>(null);
  const [bgDims, setBgDims] = useState<{ w: number; h: number }>({ w: 2000, h: 2000 });

  // v2 Analytics sub-tabs state (with staged Spawn filters)
  const [utilityMeta, setUtilityMeta] = useState<MultiMatchUtilitySummary | null>(null);
  const [spawnAnalysis, setSpawnAnalysis] = useState<HardpointSpawnAnalysis | null>(null);
  const [draftSpawn, setDraftSpawn] = useState<{ hillFilter: string; timing: SpawnTimingBucket }>({
    hillFilter: "",
    timing: "all",
  });
  const [appliedSpawn, setAppliedSpawn] = useState<{
    hillFilter: string;
    timing: SpawnTimingBucket;
  }>({ hillFilter: "", timing: "all" });
  const [scouting, setScouting] = useState<ScoutingAnalysis | null>(null);
  const [selectedOpponentKey, setSelectedOpponentKey] = useState<string>("");
  const [loadingOverview, setLoadingOverview] = useState(() => overview === null);
  const [loadingSubTab, setLoadingSubTab] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const overviewAbortRef = useRef<AbortController | null>(null);
  const heatmapAbortRef = useRef<AbortController | null>(null);
  const subTabAbortRef = useRef<AbortController | null>(null);

  const isFiltersDirty = !filtersEqual(draftFilters, appliedFilters);
  const isHeatmapDirty = !filtersEqual(draftHeatmap, appliedHeatmap);
  const isSpawnDirty =
    !filtersEqual(draftSpawn, appliedSpawn) || draftHeatmap.mapId !== appliedHeatmap.mapId;

  useGlobalLoadingIndicator("stats-fetch", loadingOverview || loadingHeatmap || loadingSubTab);

  const staticCatalog = useMemo(() => listTacticalMaps(), []);

  const loadMetadata = useCallback(async (signal?: AbortSignal) => {
    try {
      const [scrimRes, repRes, mapsRes, teamsRes] = await Promise.all([
        fetchScrims({ signal }),
        fetchReplays({ includeTraining: true, signal }),
        fetchMaps({ signal }).catch(() => ({ maps: [], calibrations: [] })),
        fetchTeams({ signal }).catch(() => ({
          teams: [],
          rosters: [],
          perspective: { playerId: null, rosterId: null },
        })),
      ]);
      if (signal?.aborted) return;
      const nextScrims = scrimRes?.scrims ?? [];
      const nextReplays = repRes?.replays ?? [];
      const nextMaps = mapsRes?.maps ?? [];
      const nextTeams = teamsRes?.teams ?? [];
      const nextRosters = teamsRes?.rosters ?? [];
      const nextPerspective = teamsRes?.perspective ?? { playerId: null, rosterId: null };
      setScrims(nextScrims);
      setReplays(nextReplays);
      setCatalogMaps(nextMaps);
      setTeams(nextTeams);
      setRosters(nextRosters);
      setPerspective(nextPerspective);
      setMemoryCache("scrims:all", nextScrims);
      setLocalSnapshot("scrims:all", nextScrims);
      setMemoryCache("replays:all", nextReplays);
      setLocalSnapshot("replays:all", nextReplays);
      setMemoryCache("maps:catalog", nextMaps);
      setMemoryCache("teams", nextTeams);
      setLocalSnapshot("teams", nextTeams);
      setMemoryCache("rosters", nextRosters);
      setLocalSnapshot("rosters", nextRosters);
      setMemoryCache("perspective", nextPerspective);
      setLocalSnapshot("perspective", nextPerspective);
    } catch {
      // handled gracefully
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadMetadata(controller.signal);
    return () => controller.abort();
  }, [loadMetadata]);

  const loadOverview = useCallback(async () => {
    overviewAbortRef.current?.abort();
    const controller = new AbortController();
    overviewAbortRef.current = controller;

    const cacheKey = `overview:${JSON.stringify(appliedFilters)}`;
    const cached =
      getMemoryCache<OverviewAnalyticsResponse>(cacheKey) ??
      getLocalSnapshot<OverviewAnalyticsResponse>(cacheKey);
    if (cached) {
      setOverview(cached);
    }

    setLoadingOverview(true);
    setLoadError(null);
    try {
      const res = await fetchOverviewAnalytics({
        mapId: appliedFilters.mapId ? Number(appliedFilters.mapId) : undefined,
        mode: (appliedFilters.mode as GameMode) || undefined,
        roomType: appliedFilters.roomType,
        opponent: appliedFilters.opponent.trim() || undefined,
        scrimId: appliedFilters.scrimId || undefined,
        teamTag: appliedFilters.teamTag || undefined,
        from: appliedFilters.fromDate || undefined,
        to: appliedFilters.toDate || undefined,
        includeTraining: appliedFilters.includeTraining,
        includeBots: appliedFilters.includeBots || undefined,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setOverview(res);
      setMemoryCache(cacheKey, res);
      setLocalSnapshot(cacheKey, res);
    } catch (err) {
      if (isAbortError(err)) return;
      setLoadError(err instanceof Error ? err.message : "Failed to load analytics overview");
    } finally {
      if (overviewAbortRef.current === controller) {
        setLoadingOverview(false);
      }
    }
  }, [appliedFilters]);

  useEffect(() => {
    loadOverview();
    return () => overviewAbortRef.current?.abort();
  }, [loadOverview]);

  const handleApplyFilters = () => {
    setLocalSnapshot("stats:appliedFilters", draftFilters);
    if (filtersEqual(draftFilters, appliedFilters)) {
      loadOverview();
    } else {
      setAppliedFilters(draftFilters);
    }
  };

  const handleResetFilters = () => {
    setDraftFilters(appliedFilters);
  };

  // Determine canonical deduplicated maps from catalog + replays
  const mapOptions = useMemo(() => {
    const byKey = new Map<string, { mapId: number; mapName: string }>();
    for (const m of staticCatalog) {
      const key = m.slug || m.displayName.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, { mapId: m.mapId, mapName: m.displayName });
    }
    for (const r of replays) {
      const tac = getTacticalMapById(r.mapId);
      const mapId = tac?.mapId ?? r.mapId;
      const mapName = tac?.displayName ?? r.mapName;
      const key = tac?.slug ?? `name:${mapName.trim().toLowerCase()}`;
      if (!byKey.has(key)) byKey.set(key, { mapId, mapName });
    }
    return Array.from(byKey.values()).sort((a, b) => a.mapName.localeCompare(b.mapName));
  }, [staticCatalog, replays]);

  // Auto-select first map with replays for heatmap once replays have loaded
  useEffect(() => {
    if (!appliedHeatmap.mapId && !draftHeatmap.mapId && replays.length > 0) {
      const firstReplay =
        replays.find((r) => appliedFilters.includeTraining || r.mode !== "training") ?? replays[0];
      const canonicalFirstMapId = firstReplay
        ? (getTacticalMapById(firstReplay.mapId)?.mapId ?? firstReplay.mapId)
        : null;
      const nextMapId = canonicalFirstMapId
        ? String(canonicalFirstMapId)
        : mapOptions[0]
          ? String(mapOptions[0].mapId)
          : "";
      if (nextMapId) {
        setDraftHeatmap((prev) => ({ ...prev, mapId: nextMapId }));
        setAppliedHeatmap((prev) => ({ ...prev, mapId: nextMapId }));
      }
    }
  }, [appliedHeatmap.mapId, draftHeatmap.mapId, replays, appliedFilters.includeTraining, mapOptions]);

  const runHeatmap = useCallback(async () => {
    heatmapAbortRef.current?.abort();
    const controller = new AbortController();
    heatmapAbortRef.current = controller;

    const hmKey = `heatmap:${JSON.stringify({ appliedHeatmap, appliedFilters })}`;
    const cachedHm = getMemoryCache<HeatmapResult>(hmKey);
    if (cachedHm) {
      setHeatmapResult(cachedHm);
    }

    setLoadingHeatmap(true);
    try {
      const targetMapId = appliedHeatmap.mapId ? Number(appliedHeatmap.mapId) : undefined;
      const equivalentIds = targetMapId !== undefined ? new Set(getEquivalentMapIds(targetMapId)) : null;
      const activeRosterFilter = appliedFilters.teamTag.startsWith("roster:")
        ? rosters.find((ro) => ro.id === appliedFilters.teamTag.slice("roster:".length))
        : null;
      const rosterMembers = activeRosterFilter
        ? new Set([activeRosterFilter.anchorPlayerId, ...activeRosterFilter.memberIds].filter(Boolean))
        : null;
      const matchingReplayIds = replays
        .filter((r) => {
          if (!appliedFilters.includeTraining && r.mode === "training") return false;
          if (appliedFilters.roomType !== "all" && (r.roomType ?? "custom") !== appliedFilters.roomType) {
            return false;
          }
          if (rosterMembers) {
            if (!(r.players ?? []).some((p) => !p.isSpectator && !p.isBot && rosterMembers.has(p.id))) {
              return false;
            }
          } else if (appliedFilters.teamTag && r.teamTag !== appliedFilters.teamTag) {
            return false;
          }
          if (equivalentIds && !equivalentIds.has(r.mapId)) return false;
          if (appliedFilters.mode && r.mode !== appliedFilters.mode) return false;
          if (appliedFilters.scrimId && r.scrimId !== appliedFilters.scrimId) return false;
          if (appliedFilters.opponent.trim()) {
            const qOpp = appliedFilters.opponent.trim().toLowerCase();
            const scrim = scrims.find((s) => s.id === r.scrimId);
            if (!scrim?.opponent || !scrim.opponent.toLowerCase().includes(qOpp)) {
              return false;
            }
          }
          if (appliedFilters.fromDate) {
            const fromMs = new Date(`${appliedFilters.fromDate}T00:00:00`).getTime();
            if (Number.isFinite(fromMs) && r.recordedAt < fromMs) return false;
          }
          if (appliedFilters.toDate) {
            const toMs = new Date(`${appliedFilters.toDate}T23:59:59.999`).getTime();
            if (Number.isFinite(toMs) && r.recordedAt > toMs) return false;
          }
          return true;
        })
        .map((r) => r.id);

      if (matchingReplayIds.length === 0) {
        if (!controller.signal.aborted) {
          setHeatmapResult({
            kind: appliedHeatmap.kind,
            totalPoints: 0,
            clusteredPoints: 0,
            noisePoints: 0,
            clusters: [],
          });
        }
        return;
      }

      const res = await fetchHeatmap(
        {
          replayIds: matchingReplayIds,
          kind: appliedHeatmap.kind,
          team: appliedHeatmap.team === "" ? undefined : (Number(appliedHeatmap.team) as TeamId),
          excludeTraining: !appliedFilters.includeTraining,
          excludeBots: !appliedFilters.includeBots,
          minPoints: 1,
          epsM: 5,
        },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setHeatmapResult(res);
        setMemoryCache(hmKey, res);
      }
    } catch (err) {
      if (isAbortError(err)) return;
      setHeatmapResult(null);
    } finally {
      if (heatmapAbortRef.current === controller) {
        setLoadingHeatmap(false);
      }
    }
  }, [appliedHeatmap, replays, appliedFilters, scrims]);

  useEffect(() => {
    if (subTab !== "heatmaps") {
      setLoadingHeatmap(false);
      return;
    }
    runHeatmap();
    return () => heatmapAbortRef.current?.abort();
  }, [subTab, runHeatmap]);

  const selectedOpponentKeyRef = useRef(selectedOpponentKey);
  selectedOpponentKeyRef.current = selectedOpponentKey;

  // Load v2 sub-tabs cleanly on demand with L1 cache
  useEffect(() => {
    if (subTab === "overview" || subTab === "heatmaps" || subTab === "profile") {
      setLoadingSubTab(false);
      return;
    }

    subTabAbortRef.current?.abort();
    const controller = new AbortController();
    subTabAbortRef.current = controller;
    setLoadingSubTab(true);
    setLoadError(null);

    const finish = () => {
      if (subTabAbortRef.current === controller) {
        setLoadingSubTab(false);
      }
    };

    if (subTab === "utility") {
      const utilKey = `utility:${JSON.stringify(appliedFilters)}`;
      const cached = getMemoryCache<MultiMatchUtilitySummary>(utilKey);
      if (cached) setUtilityMeta(cached);

      fetchUtilityMetaOverview({
        mapId: appliedFilters.mapId ? Number(appliedFilters.mapId) : undefined,
        mode: (appliedFilters.mode as GameMode) || undefined,
        roomType: appliedFilters.roomType,
        scrimId: appliedFilters.scrimId || undefined,
        teamTag: appliedFilters.teamTag || undefined,
        opponent: appliedFilters.opponent.trim() || undefined,
        from: appliedFilters.fromDate || undefined,
        to: appliedFilters.toDate || undefined,
        includeBots: appliedFilters.includeBots || undefined,
        signal: controller.signal,
      })
        .then((res) => {
          if (!controller.signal.aborted) {
            setUtilityMeta(res);
            setMemoryCache(utilKey, res);
          }
        })
        .catch((err) => {
          if (!isAbortError(err)) {
            setUtilityMeta(null);
            setLoadError(err instanceof Error ? err.message : "Failed to load utility meta");
          }
        })
        .finally(finish);
    } else if (subTab === "spawns") {
      const spawnKey = `spawns:${JSON.stringify({ mapId: appliedHeatmap.mapId, appliedSpawn, appliedFilters })}`;
      const cached = getMemoryCache<HardpointSpawnAnalysis>(spawnKey);
      if (cached) setSpawnAnalysis(cached);

      fetchHardpointSpawns(
        {
          mapId: appliedHeatmap.mapId ? Number(appliedHeatmap.mapId) : undefined,
          hillIndex: appliedSpawn.hillFilter ? Number(appliedSpawn.hillFilter) : undefined,
          timing: appliedSpawn.timing,
          teamTag: appliedFilters.teamTag || undefined,
          opponent: appliedFilters.opponent.trim() || undefined,
          scrimId: appliedFilters.scrimId || undefined,
          from: appliedFilters.fromDate || undefined,
          to: appliedFilters.toDate || undefined,
          roomType: appliedFilters.roomType,
          includeBots: appliedFilters.includeBots || undefined,
        },
        { signal: controller.signal },
      )
        .then((res) => {
          if (!controller.signal.aborted) {
            setSpawnAnalysis(res);
            setMemoryCache(spawnKey, res);
          }
        })
        .catch((err) => {
          if (!isAbortError(err)) {
            setSpawnAnalysis(null);
            setLoadError(err instanceof Error ? err.message : "Failed to load spawn clusters");
          }
        })
        .finally(finish);
    } else if (subTab === "scouting") {
      const scoutKey = `scouting:${JSON.stringify(appliedFilters)}`;
      const cached = getMemoryCache<ScoutingAnalysis>(scoutKey);
      if (cached) {
        setScouting(cached);
        if (!selectedOpponentKeyRef.current && cached.opponents[0]) {
          setSelectedOpponentKey(cached.opponents[0].opponentKey);
        }
      }

      fetchScouting({
        mapId: appliedFilters.mapId ? Number(appliedFilters.mapId) : undefined,
        mode: (appliedFilters.mode as GameMode) || undefined,
        scrimId: appliedFilters.scrimId || undefined,
        opponent: appliedFilters.opponent.trim() || undefined,
        from: appliedFilters.fromDate || undefined,
        to: appliedFilters.toDate || undefined,
        teamTag: appliedFilters.teamTag || undefined,
        roomType: appliedFilters.roomType,
        includeBots: appliedFilters.includeBots || undefined,
        signal: controller.signal,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setScouting(res);
          setMemoryCache(scoutKey, res);
          if (!selectedOpponentKeyRef.current && res.opponents[0]) {
            setSelectedOpponentKey(res.opponents[0].opponentKey);
          }
        })
        .catch((err) => {
          if (!isAbortError(err)) {
            setScouting(null);
            setLoadError(err instanceof Error ? err.message : "Failed to load opponent scouting");
          }
        })
        .finally(finish);
    }

    return () => controller.abort();
  }, [subTab, appliedFilters, appliedHeatmap.mapId, appliedSpawn]);

  const activeCatalogMap = useMemo(() => {
    const idNum = Number(appliedHeatmap.mapId || draftHeatmap.mapId);
    const fromServer = catalogMaps.find((m) => m.mapId === idNum);
    if (fromServer) return fromServer;
    const fromStatic = staticCatalog.find((m) => m.mapId === idNum);
    return fromStatic ? { ...fromStatic, calibration: null, userImageUrl: null } : null;
  }, [appliedHeatmap.mapId, draftHeatmap.mapId, catalogMaps, staticCatalog]);

  const activeMapMatrix = useMemo<AffineMatrix>(() => {
    if (activeCatalogMap?.calibration?.mode === "local_image" && activeCatalogMap.calibration.worldToPixel) {
      return activeCatalogMap.calibration.worldToPixel;
    }
    if (
      activeCatalogMap?.calibration?.worldToPixel &&
      (activeCatalogMap.calibration.mode === "blueprint" ||
        activeCatalogMap.calibration.mode === "tactical" ||
        activeCatalogMap.calibration.mode === "ingame")
    ) {
      return activeCatalogMap.calibration.worldToPixel;
    }
    if (activeCatalogMap?.tacticalMapUrl && activeCatalogMap.tacticalMapMatrix) {
      return activeCatalogMap.tacticalMapMatrix;
    }
    if (activeCatalogMap?.blueprintUrl || activeCatalogMap?.ingameMapUrl) {
      const m = activeCatalogMap.blueprintMatrix ?? activeCatalogMap.worldToSvgMatrix;
      return activeCatalogMap.blueprintMatrix
        ? m
        : [m[0] * 2, m[1] * 2, m[2] * 2, m[3] * 2, m[4] * 2, m[5] * 2];
    }
    return activeCatalogMap?.worldToSvgMatrix ?? [5, 0, 500, 0, -5, 500];
  }, [activeCatalogMap]);

  // Load Gamecoach tactical floorplan, in-game minimap, blueprint PNG, local calibrated image, or SVG fallback
  useEffect(() => {
    if (!activeCatalogMap) {
      setBgImg(null);
      return;
    }
    let cancelled = false;
    let objUrl: string | null = null;

    if (activeCatalogMap.calibration?.mode === "local_image" && activeCatalogMap.userImageUrl) {
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        setBgImg(img);
        setBgDims({ w: img.naturalWidth || 2000, h: img.naturalHeight || 2000 });
      };
      img.src = activeCatalogMap.userImageUrl;
      return () => {
        cancelled = true;
      };
    }

    const preferredUrl =
      activeCatalogMap.tacticalMapUrl ??
      activeCatalogMap.ingameMapUrl ??
      activeCatalogMap.blueprintUrl;
    if (preferredUrl) {
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        setBgImg(img);
        setBgDims({ w: img.naturalWidth || 2000, h: img.naturalHeight || 2000 });
      };
      img.onerror = () => {
        if (!cancelled) {
          setBgImg(null);
          setBgDims({ w: 2000, h: 2000 });
        }
      };
      img.src = preferredUrl;
      return () => {
        cancelled = true;
      };
    }

    const svg = activeCatalogMap.svg;
    if (!svg) {
      setBgImg(null);
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setBgImg(img);
      setBgDims({
        w: activeCatalogMap.width || img.naturalWidth || 1000,
        h: activeCatalogMap.height || img.naturalHeight || 1000,
      });
    };
    try {
      if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        objUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
        img.src = objUrl;
      } else {
        img.src = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
      }
    } catch {
      setBgImg(null);
    }

    return () => {
      cancelled = true;
      if (objUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(objUrl);
      }
    };
  }, [activeCatalogMap]);

  // Draw Heatmap Canvas
  useEffect(() => {
    if (subTab !== "heatmaps") return;
    const canvas = heatmapCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cw = canvas.width || 680;
    const ch = canvas.height || 520;
    const mapW = Math.max(1, bgDims.w);
    const mapH = Math.max(1, bgDims.h);
    const scale = Math.min(cw / mapW, ch / mapH);
    const ox = (cw - mapW * scale) / 2;
    const oy = (ch - mapH * scale) / 2;

    const toCanvas = (wx: number, wz: number) => {
      const p = applyAffine(activeMapMatrix, wx, wz);
      return { cx: p.x * scale + ox, cy: p.y * scale + oy };
    };

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#0b0d11";
    ctx.fillRect(0, 0, cw, ch);

    if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
      ctx.drawImage(bgImg, ox, oy, mapW * scale, mapH * scale);
    } else {
      ctx.strokeStyle = "#18202c";
      ctx.lineWidth = 1;
      for (let gx = 0; gx <= cw; gx += 44) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, ch);
        ctx.stroke();
      }
      for (let gy = 0; gy <= ch; gy += 44) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(cw, gy);
        ctx.stroke();
      }
    }

    if (heatmapResult) {
      const maxCount = Math.max(1, ...heatmapResult.clusters.map((c) => c.count));
      for (const cl of heatmapResult.clusters) {
        const pt = toCanvas(cl.cx, cl.cz);
        const r = Math.max(14, Math.min(46, 12 + (cl.count / maxCount) * 32));
        ctx.beginPath();
        ctx.arc(pt.cx, pt.cy, r, 0, Math.PI * 2);
        ctx.fillStyle =
          appliedHeatmap.kind === "kills"
            ? "rgba(20, 184, 166, 0.24)"
            : appliedHeatmap.kind === "positions"
              ? "rgba(16, 185, 129, 0.22)"
              : "rgba(239, 68, 68, 0.26)";
        ctx.fill();
        ctx.strokeStyle =
          appliedHeatmap.kind === "kills"
            ? "#14b8a6"
            : appliedHeatmap.kind === "positions"
              ? "#10b981"
              : "#ef4444";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = "#f8fafc";
        ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "center";
        ctx.fillText(`${cl.count} (${cl.totalSharePct}%)`, pt.cx, pt.cy + 3);

        for (const vec of cl.killerVectors) {
          const f = toCanvas(vec.fromX, vec.fromZ);
          const t = toCanvas(vec.toX, vec.toZ);
          ctx.strokeStyle = "rgba(234, 179, 8, 0.72)";
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(f.cx, f.cy);
          ctx.lineTo(t.cx, t.cy);
          ctx.stroke();
        }
      }
    }
  }, [subTab, bgImg, bgDims, activeMapMatrix, heatmapResult, appliedHeatmap.kind]);

  // Draw Hardpoint Spawn Probability Clusters
  useEffect(() => {
    if (subTab !== "spawns") return;
    const canvas = spawnCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    const mapW = Math.max(1, bgDims.w);
    const mapH = Math.max(1, bgDims.h);
    const scale = Math.min(cw / mapW, ch / mapH);
    const ox = (cw - mapW * scale) / 2;
    const oy = (ch - mapH * scale) / 2;

    const toCanvas = (wx: number, wz: number) => {
      const p = applyAffine(activeMapMatrix, wx, wz);
      return { cx: p.x * scale + ox, cy: p.y * scale + oy };
    };

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#0b0d11";
    ctx.fillRect(0, 0, cw, ch);
    if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
      ctx.drawImage(bgImg, ox, oy, mapW * scale, mapH * scale);
    }

    const clusters = [...(spawnAnalysis?.clusters ?? [])];
    // Draw smaller/lower-rank pads first so top spawn pads stay crisp on top
    const drawOrder = [...clusters].sort((a, b) => b.rank - a.rank);
    for (const c of drawOrder) {
      const pt = toCanvas(c.x, c.z);
      const r = Math.max(11, Math.min(38, 9 + c.totalPct * 0.85));
      const isT0 = c.team0Count >= c.team1Count;
      ctx.beginPath();
      ctx.arc(pt.cx, pt.cy, r, 0, Math.PI * 2);
      ctx.fillStyle = isT0 ? "rgba(20, 184, 166, 0.22)" : "rgba(239, 68, 68, 0.22)";
      ctx.fill();
      ctx.strokeStyle = isT0 ? "#14b8a6" : "#ef4444";
      ctx.lineWidth = c.rank <= 5 ? 2 : 1.25;
      ctx.stroke();
    }

    // Pill labels with collision avoidance prioritized by highest rank (#1 first)
    const placedBoxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    const overlaps = (b: { x0: number; y0: number; x1: number; y1: number }) =>
      placedBoxes.some((p) => b.x0 < p.x1 + 3 && b.x1 + 3 > p.x0 && b.y0 < p.y1 + 2 && b.y1 + 2 > p.y0);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const c of clusters) {
      if (c.rank > 12 && c.totalPct < 2) continue;
      const pt = toCanvas(c.x, c.z);
      const label = c.rank <= 8 || c.totalPct >= 4 ? `#${c.rank} · ${c.totalPct}%` : `#${c.rank}`;
      ctx.font =
        c.rank <= 5
          ? "700 10px ui-monospace, SFMono-Regular, Menlo, monospace"
          : "600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(label).width;
      const pw = tw + 8;
      const ph = 15;
      const offsets = [0, -17, 17, -32, 32];
      let chosen: { x0: number; y0: number; x1: number; y1: number; cx: number; cy: number } | null = null;
      for (const dy of offsets) {
        const cx = Math.max(pw / 2 + 2, Math.min(cw - pw / 2 - 2, pt.cx));
        const cy = Math.max(ph / 2 + 2, Math.min(ch - ph / 2 - 2, pt.cy + dy));
        const box = { x0: cx - pw / 2, y0: cy - ph / 2, x1: cx + pw / 2, y1: cy + ph / 2 };
        if (!overlaps(box)) {
          chosen = { ...box, cx, cy };
          break;
        }
      }
      if (!chosen) continue;
      placedBoxes.push(chosen);
      const isT0 = c.team0Count >= c.team1Count;
      ctx.fillStyle = "rgba(11, 13, 17, 0.88)";
      ctx.strokeStyle = isT0 ? "rgba(20, 184, 166, 0.65)" : "rgba(239, 68, 68, 0.65)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(chosen.x0, chosen.y0, pw, ph, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(label, chosen.cx, chosen.cy + 0.5);
    }
    ctx.textBaseline = "alphabetic";
  }, [subTab, bgImg, bgDims, activeMapMatrix, spawnAnalysis]);

  const activeOpponent = useMemo(() => {
    if (!scouting || scouting.opponents.length === 0) return null;
    return (
      scouting.opponents.find((o) => o.opponentKey === selectedOpponentKey) ?? scouting.opponents[0]
    );
  }, [scouting, selectedOpponentKey]);

  // Draw Opponent Opening 25s Routes on Scouting Canvas
  useEffect(() => {
    if (subTab !== "scouting" || !activeOpponent) return;
    const canvas = scoutCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    const mapW = Math.max(1, bgDims.w);
    const mapH = Math.max(1, bgDims.h);
    const scale = Math.min(cw / mapW, ch / mapH);
    const ox = (cw - mapW * scale) / 2;
    const oy = (ch - mapH * scale) / 2;
    const toCanvas = (wx: number, wz: number) => {
      const p = applyAffine(activeMapMatrix, wx, wz);
      return { cx: p.x * scale + ox, cy: p.y * scale + oy };
    };

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#0b0d11";
    ctx.fillRect(0, 0, cw, ch);
    if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
      ctx.drawImage(bgImg, ox, oy, mapW * scale, mapH * scale);
    }

    const routes = activeOpponent.opening25sRoutes.filter(
      (rt) => !appliedHeatmap.mapId || rt.mapId === Number(appliedHeatmap.mapId),
    );
    routes.forEach((rt, idx) => {
      if (rt.points.length < 2) return;
      ctx.strokeStyle = idx % 2 === 0 ? "rgba(239, 68, 68, 0.85)" : "rgba(234, 179, 8, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      rt.points.forEach((pt, i) => {
        const c = toCanvas(pt.x, pt.z);
        if (i === 0) ctx.moveTo(c.cx, c.cy);
        else ctx.lineTo(c.cx, c.cy);
      });
      ctx.stroke();
      const end = toCanvas(rt.points[rt.points.length - 1].x, rt.points[rt.points.length - 1].z);
      ctx.fillStyle = "#eab308";
      ctx.beginPath();
      ctx.arc(end.cx, end.cy, 4, 0, Math.PI * 2);
      ctx.fill();
    });
  }, [subTab, activeOpponent, bgImg, bgDims, activeMapMatrix, appliedHeatmap.mapId]);

  return (
    <div className="space-y-6">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.08] bg-[#12161d] p-2 text-xs font-medium">
        {(
          [
            { id: "overview", label: "Team Overview", Icon: BarChart3 },
            { id: "heatmaps", label: "Team Heatmaps", Icon: Flame },
            { id: "profile", label: "Player Profile", Icon: Award },
            { id: "utility", label: "Utility Meta", Icon: Shield },
            { id: "spawns", label: "HP Spawns", Icon: Target },
            { id: "scouting", label: "Opponent Scouting", Icon: Compass },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded border transition-colors ${
              subTab === id
                ? "bg-teal-500/15 border-teal-500/60 text-teal-300"
                : "bg-[#171c25] border-white/[0.08] text-slate-300 hover:text-white"
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
        {(loadingOverview || loadingSubTab) && (
          <div className="ml-auto">
            <UpdatingBadge />
          </div>
        )}
      </div>

      {loadError && (
        <InlineErrorBanner
          message={loadError}
          onRetry={loadOverview}
          onDismiss={() => setLoadError(null)}
        />
      )}

      {subTab === "profile" && (
        <PlayerProfilePanel
          mapOptions={mapOptions}
          catalogMaps={catalogMaps}
          staticCatalog={staticCatalog}
          teams={teams}
          rosters={rosters}
          defaultRoomType={appliedFilters.roomType}
        />
      )}

      {(subTab === "overview" || subTab === "heatmaps") && (
        <>
      {/* Filters Bar */}
      <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Filter className="w-4 h-4 text-teal-400" />
              Multi-Match Filters
            </h2>
            <span className="px-2.5 py-1 rounded border bg-teal-500/20 border-teal-500/50 text-teal-200 font-medium text-xs">
              Custom Rooms (Scrims){overview?.roomCounts ? ` · ${overview.roomCounts.custom}` : ""}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={draftFilters.includeBots}
                onChange={(e) =>
                  setDraftFilters((prev) => ({ ...prev, includeBots: e.target.checked }))
                }
              />
              Include Bots
            </label>
            {isFiltersDirty && (
              <span className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-amber-200 font-medium">
                Pending changes
              </span>
            )}
            {isFiltersDirty && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-2.5 py-1 rounded border border-white/[0.08] bg-[#0b0d11] text-slate-300 hover:text-white"
              >
                Reset
              </button>
            )}
            <button
              type="button"
              onClick={handleApplyFilters}
              className={`inline-flex items-center gap-1 px-3 py-1 rounded font-semibold transition-colors ${
                isFiltersDirty
                  ? "bg-teal-500 text-slate-950 hover:bg-teal-400"
                  : "border border-white/[0.08] bg-[#171c25] text-slate-300 hover:text-white"
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {isFiltersDirty ? "Apply Filters" : "Apply"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-7 gap-2 text-xs">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-slate-400">Team</span>
              <button
                type="button"
                onClick={() => setRosterModalOpen(true)}
                className="text-[10px] text-teal-300 hover:text-teal-200 underline"
              >
                {perspective.playerId || rosters.length > 0 ? "Edit IGN/Roster" : "Set My IGN"}
              </button>
            </div>
            <select
              aria-label="Filter by team"
              value={draftFilters.teamTag}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, teamTag: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200"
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
            </select>
          </div>

          <label className="space-y-1">
            <span className="text-slate-400">Map</span>
            <select
              aria-label="Filter by map"
              value={draftFilters.mapId}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, mapId: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Maps</option>
              {mapOptions.map((m) => (
                <option key={m.mapId} value={m.mapId}>
                  {m.mapName}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">Mode</span>
            <select
              aria-label="Filter by mode"
              value={draftFilters.mode}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, mode: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Modes</option>
              <option value="hardpoint">Hardpoint</option>
              <option value="snd">Search &amp; Destroy</option>
              <option value="control">Control</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">Scrim</span>
            <select
              aria-label="Filter by scrim"
              value={draftFilters.scrimId}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, scrimId: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Scrims</option>
              {scrims.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">Opponent</span>
            <input
              type="text"
              placeholder="Team tag..."
              value={draftFilters.opponent}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, opponent: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200"
            />
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">From Date</span>
            <input
              type="date"
              value={draftFilters.fromDate}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, fromDate: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200 font-mono"
            />
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">To Date</span>
            <input
              type="date"
              value={draftFilters.toDate}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, toDate: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200 font-mono"
            />
          </label>
        </div>
      </div>

      {subTab === "overview" && (
      <>
      {/* KPI Summary & Mode/Map Breakdowns */}
      <div className={`grid grid-cols-1 lg:grid-cols-12 gap-4 transition-opacity ${overview && loadingOverview ? "opacity-60" : ""}`}>
        {!overview && loadingOverview ? (
          <>
            <div className="lg:col-span-4 grid grid-cols-3 gap-3">
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
            </div>
            <SkeletonBlock className="lg:col-span-4 h-24 w-full" />
            <SkeletonBlock className="lg:col-span-4 h-24 w-full" />
          </>
        ) : (
          <>
        <div className="lg:col-span-4 grid grid-cols-3 gap-3">
          <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4">
            <div className="text-xs text-slate-400 font-mono uppercase">Matches</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-slate-100 mt-1">
              {overview?.matchCount ?? 0}
            </div>
          </div>
          <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4">
            <div className="text-xs text-slate-400 font-mono uppercase">Win Rate</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-teal-400 mt-1">
              {overview?.winRate ?? 0}%
            </div>
          </div>
          <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4">
            <div className="text-xs text-slate-400 font-mono uppercase">W - L - D</div>
            <div className="text-base font-bold font-mono tabular-nums whitespace-nowrap text-slate-200 mt-2">
              {overview?.wins ?? 0}-{overview?.losses ?? 0}-{overview?.draws ?? 0}
            </div>
          </div>
        </div>

        <div className="lg:col-span-4 rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-2">
          <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-teal-400" />
            Mode Breakdown
          </div>
          {(overview?.modeBreakdown ?? []).length === 0 ? (
            <div className="text-xs text-slate-500">No matches in filter</div>
          ) : (
            <div className="space-y-1.5 text-xs">
              {overview!.modeBreakdown.map((m) => (
                <div key={m.mode} className="flex items-center justify-between font-mono tabular-nums">
                  <span className="text-slate-300">{formatModeLabel(m.mode)}</span>
                  <span className="text-slate-400">
                    {m.wins}/{m.matches} ({m.winRate}%)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-4 rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-2">
          <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-amber-400" />
            Map Breakdown
          </div>
          {(overview?.mapBreakdown ?? []).length === 0 ? (
            <div className="text-xs text-slate-500">No maps in filter</div>
          ) : (
            <div className="space-y-1.5 text-xs">
              {overview!.mapBreakdown.map((m) => (
                <div key={m.mapId} className="flex items-center justify-between font-mono tabular-nums">
                  <span className="text-slate-300 truncate max-w-[160px]">{m.mapName}</span>
                  <span className="text-slate-400">
                    {m.wins}/{m.matches} ({m.winRate}%)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
          </>
        )}
      </div>

      {/* Gunfight Player Table */}
      <div className={`rounded-lg border border-white/[0.08] bg-[#12161d] overflow-hidden transition-opacity ${overview && loadingOverview ? "opacity-60" : ""}`}>
        <div className="border-b border-white/[0.08] bg-[#171c25] px-4 py-2.5 text-sm font-semibold text-slate-100">
          Player Gunfight Telemetry ({overview?.players.length ?? 0})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.08] bg-[#0b0d11] text-slate-400 font-mono uppercase">
              <tr>
                <th className="px-4 py-2.5">Player</th>
                <th className="px-3 py-2.5 text-right">Matches</th>
                <th className="px-3 py-2.5 text-right">Rating</th>
                <th className="px-3 py-2.5 text-right">K / D / A</th>
                <th className="px-3 py-2.5 text-right">K/D</th>
                <th className="px-3 py-2.5 text-right">ADR</th>
                <th className="px-3 py-2.5 text-right">Shots / HS%</th>
                <th className="px-3 py-2.5 text-right">Hill Min</th>
                <th className="px-3 py-2.5 text-right">Ctrl %</th>
                <th className="px-3 py-2.5 text-right">Trades</th>
                <th className="px-3 py-2.5 text-right">Untraded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.08]">
              {!overview && loadingOverview ? (
                <TableSkeletonRows rows={5} cols={11} />
              ) : (overview?.players ?? []).length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-6 text-center text-slate-400">
                    No player gunfight stats for the active filters.
                  </td>
                </tr>
              ) : (
                overview!.players.map((p) => (
                  <tr key={p.playerId} className="hover:bg-[#171c25]/60">
                    <td className="px-4 py-2 font-medium text-slate-100">{p.ign}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-300">
                      {p.matches}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-amber-300 font-semibold">
                      {(p.avgRating ?? 0).toFixed(2)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-200">
                      {p.kills} / {p.deaths} / {p.assists}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-teal-300">
                      {p.kd.toFixed(2)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-200">
                      {p.adr.toFixed(1)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-300">
                      {p.shotsHit ?? 0} ({(p.headshotPct ?? 0).toFixed(0)}%)
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-300">
                      {((p.hillTimeMs ?? 0) / 60000).toFixed(1)}m
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-300">
                      {(p.avgMapControlPct ?? 0).toFixed(0)}%
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-300">
                      {p.trades}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-rose-300">
                      {p.untradedIsolatedDeaths}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}

      {subTab === "heatmaps" && (
      <>
      {/* Zone W-L % Breakdown (Hardpoint P1-P4 / Control Zone A-B) */}
      {(overview?.zoneBreakdown ?? []).length > 0 && (
        <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-100">
            Zone Win Rate by Map ({overview!.zoneBreakdown!.length} zones)
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2 text-xs font-mono">
            {overview!.zoneBreakdown!.map((z) => (
              <div key={`${z.mapId}-${z.mode}-${z.zoneLabel}`} className="rounded border border-white/[0.08] bg-[#0b0d11] p-2.5">
                <div className="text-[11px] font-sans text-slate-400 truncate">{z.mapName}</div>
                <div className="flex items-center justify-between mt-1">
                  <span className="font-semibold text-slate-100">{z.zoneLabel}</span>
                  <span className={z.winRate >= 50 ? "text-teal-400" : "text-rose-400"}>{z.winRate}%</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">{z.wins}W–{z.losses}L</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Multi-Match Heatmap Explorer */}
      <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
          <div className="flex items-center gap-2">
            <Flame className="w-4 h-4 text-rose-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Multi-Match Spatial Heatmap &amp; Killer-Origin Vectors
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              aria-label="Heatmap map"
              value={draftHeatmap.mapId}
              onChange={(e) => setDraftHeatmap((prev) => ({ ...prev, mapId: e.target.value }))}
              className="rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1 text-slate-200"
            >
              {mapOptions.map((m) => (
                <option key={m.mapId} value={m.mapId}>
                  {m.mapName}
                </option>
              ))}
            </select>
            {Number(draftHeatmap.mapId) > 0 &&
              (mapOptions.find((m) => String(m.mapId) === draftHeatmap.mapId)?.mapName.startsWith("Map #") ??
                false) && (
                <div className="inline-flex items-center gap-1">
                  <input
                    type="text"
                    placeholder="Name this map..."
                    value={renameMapInput}
                    onChange={(e) => setRenameMapInput(e.target.value)}
                    className="rounded border border-white/[0.1] bg-[#0b0d11] px-2 py-1 text-slate-200 w-32"
                  />
                  <button
                    type="button"
                    disabled={savingMapName || !renameMapInput.trim()}
                    onClick={async () => {
                      const mapIdNum = Number(draftHeatmap.mapId);
                      if (!mapIdNum || !renameMapInput.trim()) return;
                      setSavingMapName(true);
                      try {
                        await updateMapDisplayName(mapIdNum, renameMapInput.trim());
                        setRenameMapInput("");
                        invalidateClientCache("all");
                        await loadMetadata();
                        await loadOverview();
                      } finally {
                        setSavingMapName(false);
                      }
                    }}
                    className="px-2 py-1 rounded bg-teal-500/20 text-teal-200 border border-teal-500/40 hover:bg-teal-500/30 disabled:opacity-40"
                  >
                    Save Name
                  </button>
                </div>
              )}

            <div className="flex rounded border border-white/[0.08] bg-[#0b0d11] p-0.5">
              {(["deaths", "kills", "positions"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setDraftHeatmap((prev) => ({ ...prev, kind: k }))}
                  className={`px-2.5 py-1 rounded capitalize ${
                    draftHeatmap.kind === k
                      ? "bg-teal-500/20 text-teal-300 font-semibold"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>

            <select
              aria-label="Heatmap team filter"
              value={draftHeatmap.team}
              onChange={(e) =>
                setDraftHeatmap((prev) => ({ ...prev, team: e.target.value as "" | "0" | "1" }))
              }
              className="rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1 text-slate-200"
            >
              <option value="">All Teams</option>
              <option value="0">Us (Teal)</option>
              <option value="1">Opponent (Coral)</option>
            </select>

            {isHeatmapDirty && (
              <span className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-amber-200">
                Pending
              </span>
            )}

            <button
              type="button"
              disabled={loadingHeatmap}
              onClick={() => {
                if (filtersEqual(draftHeatmap, appliedHeatmap)) {
                  runHeatmap();
                } else {
                  setAppliedHeatmap(draftHeatmap);
                }
              }}
              className="px-3 py-1 rounded bg-teal-500 text-slate-950 font-semibold hover:bg-teal-400 disabled:opacity-50"
            >
              {loadingHeatmap ? "Computing..." : "Update Heatmap"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="relative lg:col-span-8 rounded border border-white/[0.08] bg-[#0b0d11] overflow-hidden">
            <canvas
              ref={heatmapCanvasRef}
              width={680}
              height={500}
              data-testid="stats-heatmap-canvas"
              className="w-full h-auto block"
            />
            {loadingHeatmap && (
              <div className="absolute inset-0 bg-[#0b0d11]/60 backdrop-blur-xs flex items-center justify-center">
                <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#12161d] px-3.5 py-2 text-xs font-medium text-teal-300 shadow-lg">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Computing spatial clusters...
                </div>
              </div>
            )}
          </div>

          <div className="lg:col-span-4 space-y-2 text-xs">
            <div className="rounded border border-white/[0.08] bg-[#171c25] p-3 font-mono tabular-nums space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Total Samples:</span>
                <span className="text-slate-100">{heatmapResult?.totalPoints ?? 0}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Clustered:</span>
                <span className="text-teal-300">{heatmapResult?.clusteredPoints ?? 0}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Hotspot Clusters:</span>
                <span className="text-amber-300">{heatmapResult?.clusters.length ?? 0}</span>
              </div>
            </div>

            <div className="space-y-1.5 max-h-[380px] overflow-y-auto">
              {(heatmapResult?.clusters ?? []).map((c) => (
                <div
                  key={c.id}
                  className="rounded border border-white/[0.08] bg-[#171c25] px-3 py-2 flex items-center justify-between font-mono tabular-nums"
                >
                  <div>
                    <div className="text-slate-200 font-semibold">Cluster #{c.id}</div>
                    <div className="text-[11px] text-slate-400">
                      ({c.cx}, {c.cz}) · {c.killerVectors.length} vectors
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-teal-300 font-semibold">{c.count} pts</div>
                    <div className="text-[11px] text-slate-400">{c.totalSharePct}%</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      </>
      )}
        </>
      )}

      {subTab === "utility" && (
        <div className={`space-y-4 transition-opacity ${utilityMeta && loadingSubTab ? "opacity-60" : ""}`}>
          {!utilityMeta && loadingSubTab ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <SkeletonBlock className="h-20 w-full" />
                <SkeletonBlock className="h-20 w-full" />
                <SkeletonBlock className="h-20 w-full" />
                <SkeletonBlock className="h-20 w-full" />
                <SkeletonBlock className="h-20 w-full" />
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <SkeletonBlock className="lg:col-span-6 h-48 w-full" />
                <SkeletonBlock className="lg:col-span-6 h-48 w-full" />
              </div>
            </div>
          ) : (
            <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">Replays Analyzed</div>
              <div className="text-xl font-bold font-mono text-slate-100 mt-1">
                {utilityMeta?.replaysAnalyzed ?? 0}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">Total Throws</div>
              <div className="text-xl font-bold font-mono text-teal-300 mt-1">
                {utilityMeta?.totalProjectiles ?? 0}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">Pressure %</div>
              <div className="text-xl font-bold font-mono text-emerald-300 mt-1">
                {utilityMeta?.pressurePct ?? 0}%
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">Trophy Denials</div>
              <div className="text-xl font-bold font-mono text-amber-300 mt-1">
                {utilityMeta?.trophyInterceptsTotal ?? 0}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-3">
              <div className="text-[11px] font-mono uppercase text-slate-400">Wasted Utility</div>
              <div className="text-xl font-bold font-mono text-rose-300 mt-1">
                {utilityMeta?.wastedTotal ?? 0}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-6 rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-2 text-xs">
              <div className="font-semibold text-slate-100">Primary Weapon Meta</div>
              <div className="space-y-1.5">
                {(utilityMeta?.loadoutMeta.primaryWeapons ?? []).slice(0, 10).map((w) => (
                  <div key={w.itemId} className="flex justify-between font-mono border-b border-white/[0.08]/60 pb-1">
                    <span className="text-slate-200">{w.name}</span>
                    <span className="text-slate-400">
                      {w.kills} kills · {w.picks} picks ({w.sharePct}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-6 rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-2 text-xs">
              <div className="font-semibold text-slate-100">Top Utility Specialists</div>
              <div className="space-y-1.5">
                {(utilityMeta?.topThrowers ?? []).slice(0, 10).map((p) => (
                  <div key={p.playerId} className="flex justify-between font-mono border-b border-white/[0.08]/60 pb-1">
                    <span className="text-slate-200">{p.ign}</span>
                    <span className="text-slate-400">
                      {p.direct} Direct · {p.pressure} Press · {p.pressurePct}% eff · {p.trophyIntercepts} Trophy
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
            </>
          )}
        </div>
      )}

      {subTab === "spawns" && (
        <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-semibold text-slate-100 flex items-center gap-2">
              <Target className="w-4 h-4 text-teal-400" />
              Hardpoint Spawn Probability Map
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Spawn map"
                value={draftHeatmap.mapId}
                onChange={(e) => setDraftHeatmap((prev) => ({ ...prev, mapId: e.target.value }))}
                className="rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1 text-slate-200"
              >
                {mapOptions.map((m) => (
                  <option key={m.mapId} value={m.mapId}>
                    {m.mapName}
                  </option>
                ))}
              </select>
              <select
                aria-label="Spawn hill filter"
                value={draftSpawn.hillFilter}
                onChange={(e) => setDraftSpawn((prev) => ({ ...prev, hillFilter: e.target.value }))}
                className="rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1 text-slate-200"
              >
                <option value="">All Hills</option>
                {(spawnAnalysis?.availableHills ?? [1, 2, 3, 4]).map((h) => (
                  <option key={h} value={String(h)}>
                    P{h}
                  </option>
                ))}
              </select>
              <select
                aria-label="Spawn timing filter"
                value={draftSpawn.timing}
                onChange={(e) =>
                  setDraftSpawn((prev) => ({ ...prev, timing: e.target.value as SpawnTimingBucket }))
                }
                className="rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1 text-slate-200"
              >
                <option value="all">Full Hill</option>
                <option value="first_15s">First 15s</option>
                <option value="mid">Mid Hill</option>
                <option value="last_15s">Last 15s (Anchor Window)</option>
              </select>
              {isSpawnDirty && (
                <span className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-amber-200">
                  Pending
                </span>
              )}
              <button
                type="button"
                disabled={loadingSubTab}
                onClick={() => {
                  setAppliedHeatmap((prev) => ({ ...prev, mapId: draftHeatmap.mapId }));
                  setAppliedSpawn(draftSpawn);
                }}
                className="px-2.5 py-1 rounded bg-teal-500 text-slate-950 font-semibold hover:bg-teal-400 disabled:opacity-50"
              >
                Apply Spawns
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="relative lg:col-span-8 rounded border border-white/[0.08] bg-[#0b0d11] overflow-hidden">
              <canvas
                ref={spawnCanvasRef}
                width={680}
                height={500}
                data-testid="stats-spawns-canvas"
                className="w-full h-auto block"
              />
              {loadingSubTab && (
                <div className="absolute inset-0 bg-[#0b0d11]/60 backdrop-blur-xs flex items-center justify-center">
                  <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#12161d] px-3.5 py-2 text-xs font-medium text-teal-300 shadow-lg">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Loading spawn clusters...
                  </div>
                </div>
              )}
            </div>
            <div className="lg:col-span-4 space-y-2 text-xs">
              <div className="rounded border border-white/[0.08] bg-[#171c25] p-3 font-mono tabular-nums">
                <div>HP Replays: {spawnAnalysis?.replayCount ?? 0}</div>
                <div>Filtered Spawns: {spawnAnalysis?.totalSpawns ?? 0}</div>
              </div>
              <div className="space-y-1.5 max-h-[380px] overflow-y-auto">
                {(spawnAnalysis?.clusters ?? []).map((c) => (
                  <div
                    key={c.rank}
                    className="rounded border border-white/[0.08] bg-[#171c25] px-3 py-2 flex justify-between font-mono tabular-nums"
                  >
                    <div>
                      <div className="text-slate-100 font-semibold">Spawn Pad #{c.rank}</div>
                      <div className="text-[11px] text-slate-400">
                        T1 {c.team0Pct}% / T2 {c.team1Pct}% · 1st 15s {c.first15sPct}%
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-teal-300 font-semibold">{c.totalPct}%</div>
                      <div className="text-[11px] text-slate-400">{c.count} spawns</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === "scouting" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#12161d] p-4 text-xs">
            <div className="font-semibold text-slate-100 flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-400" />
              Opponent Scouting Engine
            </div>
            <select
              aria-label="Select opponent squad"
              value={activeOpponent?.opponentKey ?? ""}
              onChange={(e) => setSelectedOpponentKey(e.target.value)}
              className="rounded border border-white/[0.08] bg-[#0b0d11] px-2.5 py-1.5 text-slate-200"
            >
              {(scouting?.opponents ?? []).map((o) => (
                <option key={o.opponentKey} value={o.opponentKey}>
                  {o.displayName} ({o.matchesAnalyzed} maps)
                </option>
              ))}
            </select>
          </div>

          {!scouting && loadingSubTab ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <SkeletonBlock className="lg:col-span-6 h-56 w-full" />
                <SkeletonBlock className="lg:col-span-6 h-56 w-full" />
              </div>
              <SkeletonBlock className="h-28 w-full" />
            </div>
          ) : !activeOpponent ? (
            <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-6 text-center text-xs text-slate-400">
              No non-training opponent matches analyzed yet.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-6 rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-semibold text-slate-100">
                      {activeOpponent.displayName} · {activeOpponent.focusWins}-{activeOpponent.focusLosses} ({activeOpponent.focusWinRatePct}% WR)
                    </div>
                    <span className="px-2 py-0.5 rounded bg-teal-500/15 text-teal-300 font-mono uppercase text-[10px]">
                      {activeOpponent.confidence.replace("_", " ")}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-mono uppercase text-amber-300">
                      3-Line Game Plan
                    </div>
                    {activeOpponent.threeLineGamePlan.map((line, idx) => (
                      <div key={idx} className="rounded border border-white/[0.08] bg-[#171c25] p-2 text-slate-200">
                        {idx + 1}. {line}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-6 rounded-lg border border-white/[0.08] bg-[#12161d] p-3 space-y-2 text-xs">
                  <div className="font-semibold text-slate-200">
                    Opening 25s Opponent Routes ({activeOpponent.opening25sRoutes.length})
                  </div>
                  <canvas
                    ref={scoutCanvasRef}
                    width={680}
                    height={360}
                    data-testid="stats-scouting-canvas"
                    className="w-full h-auto block rounded border border-white/[0.08]"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-2 text-xs">
                <div className="font-semibold text-slate-100">Standout Enemy Players &amp; Loadouts</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {activeOpponent.standoutPlayers.map((sp) => (
                    <div key={sp.playerId} className="rounded border border-white/[0.08] bg-[#171c25] p-2.5 font-mono">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-sans font-semibold text-amber-300 truncate">{sp.ign}</div>
                        <div className="flex items-center gap-1 shrink-0 text-[9px]">
                          {sp.accountBind && sp.accountBind !== "none" && (
                            <span className="px-1 rounded bg-white/10 uppercase text-slate-300">
                              {sp.accountBind === "facebook" ? "FB" : sp.accountBind}
                            </span>
                          )}
                          {sp.mpRankPoints !== undefined && (
                            <span className="text-teal-300">{sp.mpRankPoints} RP</span>
                          )}
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-300">
                        Avg Rating: {sp.avgRating.toFixed(2)} · K/D: {sp.kd.toFixed(2)} ({sp.kills}/{sp.deaths})
                      </div>
                      {(sp.deviceModel || sp.minPingMs !== undefined || sp.clan) && (
                        <div className="text-[10px] text-slate-400 mt-0.5 truncate">
                          {[sp.clan ? `[${sp.clan}]` : null, sp.deviceModel, sp.osVersion, sp.minPingMs !== undefined ? `${sp.minPingMs}ms` : null]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      )}
                      {sp.primaryWeapons.length > 0 && (
                        <div className="text-[10px] text-slate-400 mt-1">
                          Weapons: {sp.primaryWeapons.join(", ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      <TeamRosterModal
        open={rosterModalOpen}
        rosters={rosters}
        perspective={perspective}
        onClose={() => setRosterModalOpen(false)}
        onSaved={() => {
          invalidateClientCache("all");
          void loadMetadata();
          void loadOverview();
        }}
      />
    </div>
  );
};
