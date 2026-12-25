import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { TACTICAL_EASE } from "../components/MotionPrimitives";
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
import {
  ArrowDown,
  ArrowUp,
  Award,
  BarChart3,
  Check,
  Compass,
  Copy,
  Flame,
  Filter,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Shield,
  Target,
} from "lucide-react";
import { PlayerAliasModal } from "../components/PlayerAliasModal";
import { PlayerProfilePanel } from "../components/PlayerProfilePanel";
import { SortableHeader, toggleSort, type SortState } from "../components/SortableHeader";
import { STAT_HELP } from "../components/StatTooltip";
import { useAuth } from "../context/AuthContext";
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
  fetchKnownPlayers,
  fetchMaps,
  fetchOverviewAnalytics,
  fetchReplays,
  fetchScouting,
  fetchScrims,
  fetchTeams,
  fetchUtilityMetaOverview,
  updateMapDisplayName,
  type CatalogMapEntry,
  type KnownPlayerRecord,
  type OverviewAnalyticsResponse,
  type PerspectiveSettings,
  type ReplaySummary,
  type ScrimRecord,
  type TeamRosterRecord,
} from "../lib/api";
import { formatOverviewDiscordBrief } from "../lib/discordBrief";
import {
  getLocalSnapshot,
  getMemoryCache,
  invalidateClientCache,
  setLocalSnapshot,
  setMemoryCache,
} from "../lib/clientCache";
import { formatModeLabel } from "../lib/telemetry";
import { PrismSelect } from "../components/PrismSelect";
import { PrismDatePicker } from "../components/PrismDatePicker";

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

type PlayerSortKey =
  | "ign"
  | "matches"
  | "rating"
  | "kills"
  | "kd"
  | "adr"
  | "hs"
  | "hill"
  | "ctrl"
  | "trades"
  | "untraded";

type UtilSortKey = "ign" | "throws" | "direct" | "pressure" | "pressurePct" | "wasted" | "trophy";
type ScoutSortKey = "avgRating" | "matches" | "kd" | "kills" | "deaths";

export const StatsPage: React.FC = () => {
  const { authEnabled, activeTeam, profile: authProfile } = useAuth();
  const isStaff =
    !authEnabled ||
    Boolean(authProfile?.isPlatformAdmin) ||
    activeTeam?.role === "captain" ||
    activeTeam?.role === "coach";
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
  const [knownPlayers, setKnownPlayers] = useState<KnownPlayerRecord[]>([]);
  const [playerSearch, setPlayerSearch] = useState("");
  const [rosterOnly, setRosterOnly] = useState(false);
  const [playerSort, setPlayerSort] = useState<SortState<PlayerSortKey>>({
    key: "rating",
    dir: "desc",
  });
  const [utilSearch, setUtilSearch] = useState("");
  const [utilSort, setUtilSort] = useState<SortState<UtilSortKey>>({
    key: "pressurePct",
    dir: "desc",
  });
  const [scoutSearch, setScoutSearch] = useState("");
  const [scoutSort, setScoutSort] = useState<SortState<ScoutSortKey>>({
    key: "avgRating",
    dir: "desc",
  });
  const [aliasTarget, setAliasTarget] = useState<{
    playerUid: string;
    currentIgn: string;
    latestIgn?: string;
    allIgns: string[];
    aliasOverride?: boolean;
  } | null>(null);
  const [copiedBrief, setCopiedBrief] = useState(false);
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
      const [scrimRes, repRes, mapsRes, teamsRes, playersRes] = await Promise.all([
        fetchScrims({ signal }),
        fetchReplays({ includeTraining: true, signal }),
        fetchMaps({ signal }).catch(() => ({ maps: [], calibrations: [] })),
        fetchTeams({ signal }).catch(() => ({
          teams: [],
          rosters: [],
          perspective: { playerId: null, rosterId: null },
        })),
        fetchKnownPlayers({ signal }).catch(() => ({ players: [] })),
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
      setKnownPlayers(playersRes?.players ?? []);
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
    ctx.fillStyle = "#08090a";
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
            ? "rgba(212, 255, 59, 0.24)"
            : appliedHeatmap.kind === "positions"
              ? "rgba(16, 185, 129, 0.22)"
              : "rgba(239, 68, 68, 0.26)";
        ctx.fill();
        ctx.strokeStyle =
          appliedHeatmap.kind === "kills"
            ? "#d4ff3b"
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
    ctx.fillStyle = "#08090a";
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
      ctx.fillStyle = isT0 ? "rgba(212, 255, 59, 0.22)" : "rgba(239, 68, 68, 0.22)";
      ctx.fill();
      ctx.strokeStyle = isT0 ? "#d4ff3b" : "#ef4444";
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
      ctx.strokeStyle = isT0 ? "rgba(212, 255, 59, 0.65)" : "rgba(239, 68, 68, 0.65)";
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

  const knownPlayerById = useMemo(() => {
    const map = new Map<string, KnownPlayerRecord>();
    for (const kp of knownPlayers) map.set(kp.id, kp);
    return map;
  }, [knownPlayers]);

  const rosterPlayerIdSet = useMemo(() => {
    const ids = new Set<string>();
    const activeRoster =
      (perspective.rosterId ? rosters.find((r) => r.id === perspective.rosterId) : undefined) ??
      rosters.find((r) => r.isDefault) ??
      rosters[0];
    if (activeRoster) {
      for (const id of activeRoster.memberIds) ids.add(id);
    }
    if (perspective.playerId) ids.add(perspective.playerId);
    if (authProfile?.codmPlayerUid) ids.add(authProfile.codmPlayerUid);
    return ids;
  }, [rosters, perspective, authProfile?.codmPlayerUid]);

  const canEditPlayerUid = useCallback(
    (uid: string) =>
      authEnabled &&
      Boolean(activeTeam) &&
      (isStaff || (Boolean(authProfile?.codmPlayerUid) && authProfile?.codmPlayerUid === uid)),
    [authEnabled, activeTeam, isStaff, authProfile?.codmPlayerUid],
  );

  const visiblePlayers = useMemo(() => {
    const list = overview?.players ?? [];
    const q = playerSearch.trim().toLowerCase();
    const filtered = list.filter((p) => {
      if (rosterOnly && rosterPlayerIdSet.size > 0 && !rosterPlayerIdSet.has(p.playerId)) {
        return false;
      }
      if (!q) return true;
      const kp = knownPlayerById.get(p.playerId);
      const allIgnsHit = kp?.allIgns.some((name) => name.toLowerCase().includes(q)) ?? false;
      return (
        p.ign.toLowerCase().includes(q) ||
        p.playerId.toLowerCase().includes(q) ||
        allIgnsHit
      );
    });
    const dir = playerSort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (playerSort.key) {
        case "ign":
          return a.ign.localeCompare(b.ign) * dir;
        case "matches":
          return (a.matches - b.matches) * dir;
        case "kills":
          return (a.kills - b.kills) * dir;
        case "kd":
          return (a.kd - b.kd) * dir;
        case "adr":
          return (a.adr - b.adr) * dir;
        case "hs":
          return ((a.headshotPct ?? 0) - (b.headshotPct ?? 0)) * dir;
        case "hill":
          return ((a.hillTimeMs ?? 0) - (b.hillTimeMs ?? 0)) * dir;
        case "ctrl":
          return ((a.avgMapControlPct ?? 0) - (b.avgMapControlPct ?? 0)) * dir;
        case "trades":
          return (a.trades - b.trades) * dir;
        case "untraded":
          return (a.untradedIsolatedDeaths - b.untradedIsolatedDeaths) * dir;
        case "rating":
        default:
          return ((a.avgRating ?? 0) - (b.avgRating ?? 0)) * dir;
      }
    });
  }, [overview?.players, playerSearch, rosterOnly, rosterPlayerIdSet, knownPlayerById, playerSort]);

  const visibleThrowers = useMemo(() => {
    const list = utilityMeta?.topThrowers ?? [];
    const q = utilSearch.trim().toLowerCase();
    const filtered = q
      ? list.filter((p) => p.ign.toLowerCase().includes(q) || p.playerId.toLowerCase().includes(q))
      : list;
    const dir = utilSort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (utilSort.key) {
        case "ign":
          return a.ign.localeCompare(b.ign) * dir;
        case "throws":
          return (a.throws - b.throws) * dir;
        case "direct":
          return (a.direct - b.direct) * dir;
        case "pressure":
          return (a.pressure - b.pressure) * dir;
        case "wasted":
          return (a.wasted - b.wasted) * dir;
        case "trophy":
          return (a.trophyIntercepts - b.trophyIntercepts) * dir;
        case "pressurePct":
        default:
          return (a.pressurePct - b.pressurePct) * dir;
      }
    });
  }, [utilityMeta?.topThrowers, utilSearch, utilSort]);

  const visibleStandouts = useMemo(() => {
    const list = activeOpponent?.standoutPlayers ?? [];
    const q = scoutSearch.trim().toLowerCase();
    const filtered = q
      ? list.filter(
          (sp) =>
            sp.ign.toLowerCase().includes(q) ||
            sp.playerId.toLowerCase().includes(q) ||
            sp.primaryWeapons.some((w) => w.toLowerCase().includes(q)),
        )
      : list;
    const dir = scoutSort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (scoutSort.key) {
        case "matches":
          return (a.matches - b.matches) * dir;
        case "kd":
          return (a.kd - b.kd) * dir;
        case "kills":
          return (a.kills - b.kills) * dir;
        case "deaths":
          return (a.deaths - b.deaths) * dir;
        case "avgRating":
        default:
          return (a.avgRating - b.avgRating) * dir;
      }
    });
  }, [activeOpponent?.standoutPlayers, scoutSearch, scoutSort]);

  const handleCopyOverviewBrief = useCallback(async () => {
    if (!overview) return;
    const parts: string[] = [];
    if (appliedFilters.roomType !== "all") parts.push(appliedFilters.roomType === "custom" ? "Custom Scrims" : "Ranked");
    if (appliedFilters.mode) parts.push(formatModeLabel(appliedFilters.mode as GameMode));
    if (appliedFilters.opponent) parts.push(`vs ${appliedFilters.opponent}`);
    const text = formatOverviewDiscordBrief(overview, {
      filterLabel: parts.join(" · ") || undefined,
      rosterOnly,
      topPlayers: visiblePlayers,
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBrief(true);
      window.setTimeout(() => setCopiedBrief(false), 2000);
    } catch {
      // clipboard blocked
    }
  }, [overview, appliedFilters, rosterOnly, visiblePlayers]);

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
    ctx.fillStyle = "#08090a";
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
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.08] bg-[#101214] p-2 text-xs font-medium">
        {(
          [
            { id: "overview", label: "Team Overview", Icon: BarChart3 },
            { id: "heatmaps", label: "Team Heatmaps", Icon: Flame },
            { id: "profile", label: "Player Profile", Icon: Award },
            { id: "utility", label: "Utility Meta", Icon: Shield },
            { id: "spawns", label: "HP Spawns", Icon: Target },
            { id: "scouting", label: "Opponent Scouting", Icon: Compass },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] border transition-colors ${
                active
                  ? "border-transparent text-prism-soft"
                  : "bg-raised border-white/[0.08] text-ink-2 hover:text-bone hover:border-white/[0.16]"
              }`}
            >
              {active && (
                <motion.span
                  layoutId="prism-stats-subtab"
                  transition={{ duration: 0.2, ease: TACTICAL_EASE }}
                  className="absolute inset-0 rounded-[6px] bg-prism/12 border border-prism/50 pointer-events-none"
                />
              )}
              <Icon className="relative z-10 w-3.5 h-3.5" />
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}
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
      <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Filter className="w-4 h-4 text-prism" />
              Multi-Match Filters
            </h2>
            <span className="px-2.5 py-1 rounded border bg-prism/20 border-prism/50 text-prism-hi font-medium text-xs">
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
                className="px-2.5 py-1 rounded border border-white/[0.08] bg-[#08090a] text-slate-300 hover:text-white"
              >
                Reset
              </button>
            )}
            <button
              type="button"
              onClick={handleApplyFilters}
              className={`inline-flex items-center gap-1 px-3 py-1 rounded font-semibold transition-colors ${
                isFiltersDirty
                  ? "bg-prism text-prism-ink hover:bg-prism-soft"
                  : "border border-white/[0.08] bg-[#171a1f] text-slate-300 hover:text-white"
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {isFiltersDirty ? "Apply Filters" : "Apply"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2 text-xs">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-slate-400">Team</span>
              <button
                type="button"
                onClick={() => setRosterModalOpen(true)}
                className="text-[10px] text-prism-soft hover:text-prism-hi underline"
              >
                {perspective.playerId || rosters.length > 0 ? "Edit IGN/Roster" : "Set My IGN"}
              </button>
            </div>
            <PrismSelect
              aria-label="Filter by team"
              value={draftFilters.teamTag}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, teamTag: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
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
          </div>

          <label className="space-y-1">
            <span className="text-slate-400">Map</span>
            <PrismSelect
              aria-label="Filter by map"
              value={draftFilters.mapId}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, mapId: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Maps</option>
              {mapOptions.map((m) => (
                <option key={m.mapId} value={m.mapId}>
                  {m.mapName}
                </option>
              ))}
            </PrismSelect>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">Mode</span>
            <PrismSelect
              aria-label="Filter by mode"
              value={draftFilters.mode}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, mode: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Modes</option>
              <option value="hardpoint">Hardpoint</option>
              <option value="snd">Search &amp; Destroy</option>
              <option value="control">Control</option>
            </PrismSelect>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">Scrim</span>
            <PrismSelect
              aria-label="Filter by scrim"
              value={draftFilters.scrimId}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, scrimId: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Scrims</option>
              {scrims.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </PrismSelect>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">Opponent</span>
            <input
              type="text"
              placeholder="Team tag..."
              value={draftFilters.opponent}
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, opponent: e.target.value }))}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
            />
          </label>

          <label className="space-y-1 min-w-0 block">
            <span className="text-slate-400">From Date</span>
            <PrismDatePicker
              value={draftFilters.fromDate}
              sheetTitle="From Date"
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, fromDate: e.target.value }))}
              className="w-full min-w-0 rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-[11px] text-slate-200 font-mono"
            />
          </label>

          <label className="space-y-1 min-w-0 block">
            <span className="text-slate-400">To Date</span>
            <PrismDatePicker
              value={draftFilters.toDate}
              sheetTitle="To Date"
              onChange={(e) => setDraftFilters((prev) => ({ ...prev, toDate: e.target.value }))}
              className="w-full min-w-0 rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-[11px] text-slate-200 font-mono"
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
            <div className="lg:col-span-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
            </div>
            <SkeletonBlock className="lg:col-span-4 h-24 w-full" />
            <SkeletonBlock className="lg:col-span-4 h-24 w-full" />
          </>
        ) : (
          <>
        <div className="lg:col-span-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4">
            <div className="text-xs text-[#a0a6b2]">Matches</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-[#f4f5f7] mt-1">
              {overview?.matchCount ?? 0}
            </div>
          </div>
          <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4">
            <div className="text-xs text-[#a0a6b2]">Win rate</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-prism mt-1">
              {(overview?.winRate ?? 0).toFixed(1)}%
            </div>
          </div>
          <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4">
            <div className="text-xs text-[#a0a6b2]">W – L – D</div>
            <div className="text-base font-bold font-mono tabular-nums whitespace-nowrap text-[#f4f5f7] mt-2">
              {overview?.wins ?? 0}–{overview?.losses ?? 0}–{overview?.draws ?? 0}
            </div>
          </div>
        </div>

        <div className="lg:col-span-4 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2">
          <div className="text-xs font-semibold text-[#f4f5f7] flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-prism" />
            Mode breakdown
          </div>
          {(overview?.modeBreakdown ?? []).length === 0 ? (
            <div className="text-xs text-[#6c7382]">No matches in filter</div>
          ) : (
            <div className="space-y-1.5 text-xs">
              {overview!.modeBreakdown.map((m) => (
                <div key={m.mode} className="flex items-center justify-between font-mono tabular-nums">
                  <span className="text-[#f4f5f7]">{formatModeLabel(m.mode)}</span>
                  <span className="text-[#a0a6b2]">
                    {m.wins}/{m.matches} ({m.winRate.toFixed(1)}%)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-4 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2">
          <div className="text-xs font-semibold text-[#f4f5f7] flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-amber-400" />
            Map breakdown
          </div>
          {(overview?.mapBreakdown ?? []).length === 0 ? (
            <div className="text-xs text-[#6c7382]">No maps in filter</div>
          ) : (
            <div className="space-y-1.5 text-xs">
              {overview!.mapBreakdown.map((m) => (
                <div key={m.mapId} className="flex items-center justify-between font-mono tabular-nums">
                  <span className="text-[#f4f5f7] truncate max-w-[160px]">{m.mapName}</span>
                  <span className="text-[#a0a6b2]">
                    {m.wins}/{m.matches} ({m.winRate.toFixed(1)}%)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
          </>
        )}
      </div>

      {/* Player Stats Table */}
      <div className={`rounded-lg border border-white/[0.08] bg-[#101214] overflow-hidden transition-opacity ${overview && loadingOverview ? "opacity-60" : ""}`}>
        <div className="border-b border-white/[0.08] bg-[#171a1f] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="text-sm font-semibold text-[#f4f5f7]">
            Player Stats{" "}
            <span className="font-mono text-xs font-normal text-[#6c7382]">
              ({visiblePlayers.length}
              {visiblePlayers.length !== (overview?.players.length ?? 0)
                ? ` of ${overview?.players.length ?? 0}`
                : ""}
              )
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6c7382] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={playerSearch}
                onChange={(e) => setPlayerSearch(e.target.value)}
                placeholder="Search player or UID..."
                aria-label="Search player stats"
                className="w-48 pl-7 pr-2.5 py-1 rounded border border-white/10 bg-[#08090a] text-xs text-[#f4f5f7] placeholder-[#6c7382] focus:outline-none focus:border-prism/60"
              />
            </div>
            {rosterPlayerIdSet.size > 0 && (
              <div className="inline-flex rounded border border-white/10 bg-[#08090a] p-0.5">
                <button
                  type="button"
                  onClick={() => setRosterOnly(false)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                    !rosterOnly ? "bg-white/10 text-[#f4f5f7]" : "text-[#6c7382] hover:text-[#f4f5f7]"
                  }`}
                >
                  All Lobby
                </button>
                <button
                  type="button"
                  onClick={() => setRosterOnly(true)}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                    rosterOnly ? "bg-prism/20 text-prism-soft" : "text-[#6c7382] hover:text-[#f4f5f7]"
                  }`}
                >
                  My Roster
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={handleCopyOverviewBrief}
              disabled={!overview || overview.players.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-white/10 bg-[#08090a] text-[#f4f5f7] hover:bg-white/[0.06] disabled:opacity-40 transition-colors"
              title="Copy formatted stats summary for Discord"
            >
              {copiedBrief ? (
                <>
                  <Check className="w-3.5 h-3.5 text-prism" />
                  <span className="text-prism-soft">Copied brief</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-[#a0a6b2]" />
                  <span>Copy Discord brief</span>
                </>
              )}
            </button>
          </div>
        </div>
        {/* Mobile player cards (< 640px) */}
        <div className="sm:hidden divide-y divide-white/[0.06]">
          <div className="px-3 py-2 flex items-center justify-between gap-2 bg-[#0c0e11] text-xs">
            <PrismSelect
              aria-label="Sort player stats on mobile"
              sheetTitle="Sort player stats"
              value={playerSort.key}
              onChange={(e) =>
                setPlayerSort((prev) => ({ key: e.target.value as PlayerSortKey, dir: prev.dir }))
              }
              className="rounded border border-white/10 bg-[#101214] px-2 py-1 text-[11px] text-[#f4f5f7]"
            >
              <option value="rating">Sort: Rating</option>
              <option value="matches">Sort: Matches</option>
              <option value="kd">Sort: K/D</option>
              <option value="kills">Sort: Kills</option>
              <option value="adr">Sort: ADR</option>
              <option value="hs">Sort: HS%</option>
              <option value="hill">Sort: Hill min</option>
              <option value="ctrl">Sort: Ctrl %</option>
              <option value="trades">Sort: Trades</option>
              <option value="untraded">Sort: Untraded</option>
              <option value="ign">Sort: Player</option>
            </PrismSelect>
            <button
              type="button"
              onClick={() =>
                setPlayerSort((prev) => ({ ...prev, dir: prev.dir === "desc" ? "asc" : "desc" }))
              }
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#101214] text-[11px] text-[#a0a6b2]"
            >
              {playerSort.dir === "desc" ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />}
              {playerSort.dir === "desc" ? "Desc" : "Asc"}
            </button>
          </div>
          {!overview && loadingOverview ? (
            <div className="p-3 space-y-2.5">
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
            </div>
          ) : visiblePlayers.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-[#6c7382]">
              {(overview?.players ?? []).length === 0
                ? "No player stats for the active filters."
                : `No players match "${playerSearch}"${rosterOnly ? " in My Roster" : ""}.`}
            </div>
          ) : (
            visiblePlayers.map((p) => {
              const kp = knownPlayerById.get(p.playerId);
              const editable = canEditPlayerUid(p.playerId);
              const hasMultipleIgns = (kp?.allIgns.length ?? 0) > 1;
              return (
                <div key={p.playerId} className="p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-sm text-[#f4f5f7] truncate">{p.ign}</span>
                        {hasMultipleIgns && (
                          <span className="px-1 py-0.5 rounded bg-white/[0.06] font-mono text-[10px] text-[#6c7382]">
                            {kp!.allIgns.length} IGNs
                          </span>
                        )}
                        {editable && (
                          <button
                            type="button"
                            onClick={() =>
                              setAliasTarget({
                                playerUid: p.playerId,
                                currentIgn: p.ign,
                                latestIgn: kp?.latestIgn,
                                allIgns: kp?.allIgns ?? [p.ign],
                                aliasOverride: kp?.aliasOverride,
                              })
                            }
                            aria-label={`Edit IGN for ${p.ign}`}
                            className="p-0.5 text-[#6c7382] hover:text-prism-soft"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-[#6c7382]">
                        {p.matches} maps · {p.kills}/{p.deaths}/{p.assists}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-sm font-semibold text-amber-300">{(p.avgRating ?? 0).toFixed(2)}</div>
                      <div className="text-[10px] text-[#6c7382]">Rating</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono tabular-nums">
                    <div className="rounded bg-[#08090a] px-2 py-1">
                      <div className="text-[9px] font-sans text-[#6c7382]">K/D</div>
                      <div className="text-prism-soft">{p.kd.toFixed(2)}</div>
                    </div>
                    <div className="rounded bg-[#08090a] px-2 py-1">
                      <div className="text-[9px] font-sans text-[#6c7382]">ADR</div>
                      <div className="text-[#f4f5f7]">{Math.round(p.adr)}</div>
                    </div>
                    <div className="rounded bg-[#08090a] px-2 py-1">
                      <div className="text-[9px] font-sans text-[#6c7382]">HS%</div>
                      <div className="text-[#f4f5f7]">{(p.headshotPct ?? 0).toFixed(1)}%</div>
                    </div>
                    <div className="rounded bg-[#08090a] px-2 py-1">
                      <div className="text-[9px] font-sans text-[#6c7382]">Hill / Ctrl</div>
                      <div className="text-[#a0a6b2]">
                        {((p.hillTimeMs ?? 0) / 60000).toFixed(1)}m · {(p.avgMapControlPct ?? 0).toFixed(1)}%
                      </div>
                    </div>
                    <div className="rounded bg-[#08090a] px-2 py-1">
                      <div className="text-[9px] font-sans text-[#6c7382]">Trades</div>
                      <div className="text-emerald-300">{p.trades}</div>
                    </div>
                    <div className="rounded bg-[#08090a] px-2 py-1">
                      <div className="text-[9px] font-sans text-[#6c7382]">Untraded</div>
                      <div className="text-rose-300">{p.untradedIsolatedDeaths}</div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Tablet & Desktop player table (>= 640px) */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.08] bg-[#0c0e11]">
              <tr>
                <SortableHeader
                  label="Player"
                  sortKey="ign"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "asc"))}
                  align="left"
                  className="px-4"
                />
                <SortableHeader
                  label="Matches"
                  sortKey="matches"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.matches}
                />
                <SortableHeader
                  label="Rating"
                  sortKey="rating"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.rating}
                />
                <SortableHeader
                  label="K / D / A"
                  sortKey="kills"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.kda}
                />
                <SortableHeader
                  label="K/D"
                  sortKey="kd"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.kd}
                />
                <SortableHeader
                  label="ADR"
                  sortKey="adr"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.adr}
                />
                <SortableHeader
                  label="Shots / HS%"
                  sortKey="hs"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.hs}
                />
                <SortableHeader
                  label="Hill min"
                  sortKey="hill"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.hill}
                />
                <SortableHeader
                  label="Ctrl %"
                  sortKey="ctrl"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.ctrl}
                />
                <SortableHeader
                  label="Trades"
                  sortKey="trades"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "desc"))}
                  tip={STAT_HELP.trades}
                />
                <SortableHeader
                  label="Untraded"
                  sortKey="untraded"
                  sort={playerSort}
                  onSort={(k) => setPlayerSort((prev) => toggleSort(prev, k, "asc"))}
                  tip={STAT_HELP.untraded}
                />
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {!overview && loadingOverview ? (
                <TableSkeletonRows rows={5} cols={11} />
              ) : visiblePlayers.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-6 text-center text-[#6c7382]">
                    {(overview?.players ?? []).length === 0
                      ? "No player stats for the active filters."
                      : `No players match "${playerSearch}"${rosterOnly ? " in My Roster" : ""}.`}
                  </td>
                </tr>
              ) : (
                visiblePlayers.map((p) => {
                  const kp = knownPlayerById.get(p.playerId);
                  const editable = canEditPlayerUid(p.playerId);
                  const hasMultipleIgns = (kp?.allIgns.length ?? 0) > 1;
                  return (
                    <tr key={p.playerId} className="group hover:bg-white/[0.03] transition-colors">
                      <td className="px-4 py-2 font-medium text-[#f4f5f7] whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <span title={`UID ${p.playerId}`}>{p.ign}</span>
                          {hasMultipleIgns && (
                            <span
                              className="px-1 py-0.5 rounded bg-white/[0.06] font-mono text-[10px] text-[#6c7382]"
                              title={`Seen IGNs: ${kp!.allIgns.join(", ")}`}
                            >
                              {kp!.allIgns.length} IGNs
                            </span>
                          )}
                          {editable && (
                            <button
                              type="button"
                              onClick={() =>
                                setAliasTarget({
                                  playerUid: p.playerId,
                                  currentIgn: p.ign,
                                  latestIgn: kp?.latestIgn,
                                  allIgns: kp?.allIgns ?? [p.ign],
                                  aliasOverride: kp?.aliasOverride,
                                })
                              }
                              aria-label={`Edit IGN for ${p.ign}`}
                              title="Edit player display IGN"
                              className="opacity-60 group-hover:opacity-100 p-0.5 rounded text-[#6c7382] hover:text-prism-soft transition-opacity"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[#a0a6b2]">
                        {p.matches}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-amber-300 font-semibold">
                        {(p.avgRating ?? 0).toFixed(2)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[#f4f5f7]">
                        {p.kills} / {p.deaths} / {p.assists}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-prism-soft">
                        {p.kd.toFixed(2)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[#f4f5f7]">
                        {Math.round(p.adr)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[#a0a6b2]">
                        {p.shotsHit ?? 0} ({(p.headshotPct ?? 0).toFixed(1)}%)
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[#a0a6b2]">
                        {((p.hillTimeMs ?? 0) / 60000).toFixed(1)}m
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[#a0a6b2]">
                        {(p.avgMapControlPct ?? 0).toFixed(1)}%
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-300">
                        {p.trades}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-rose-300">
                        {p.untradedIsolatedDeaths}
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

      {subTab === "heatmaps" && (
      <>
      {/* Zone W-L % Breakdown (Hardpoint P1-P4 / Control Zone A-B) */}
      {(overview?.zoneBreakdown ?? []).length > 0 && (
        <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-100">
            Zone Win Rate by Map ({overview!.zoneBreakdown!.length} zones)
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2 text-xs font-mono">
            {overview!.zoneBreakdown!.map((z) => (
              <div key={`${z.mapId}-${z.mode}-${z.zoneLabel}`} className="rounded border border-white/[0.08] bg-[#08090a] p-2.5">
                <div className="text-[11px] font-sans text-slate-400 truncate">{z.mapName}</div>
                <div className="flex items-center justify-between mt-1">
                  <span className="font-semibold text-slate-100">{z.zoneLabel}</span>
                  <span className={z.winRate >= 50 ? "text-prism" : "text-rose-400"}>{z.winRate}%</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">{z.wins}W–{z.losses}L</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Multi-Match Heatmap Explorer */}
      <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
          <div className="flex items-center gap-2">
            <Flame className="w-4 h-4 text-rose-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Multi-Match Spatial Heatmap &amp; Killer-Origin Vectors
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <PrismSelect
              aria-label="Heatmap map"
              value={draftHeatmap.mapId}
              onChange={(e) => setDraftHeatmap((prev) => ({ ...prev, mapId: e.target.value }))}
              className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-slate-200"
            >
              {mapOptions.map((m) => (
                <option key={m.mapId} value={m.mapId}>
                  {m.mapName}
                </option>
              ))}
            </PrismSelect>
            {Number(draftHeatmap.mapId) > 0 &&
              (mapOptions.find((m) => String(m.mapId) === draftHeatmap.mapId)?.mapName.startsWith("Map #") ??
                false) && (
                <div className="inline-flex items-center gap-1">
                  <input
                    type="text"
                    placeholder="Name this map..."
                    value={renameMapInput}
                    onChange={(e) => setRenameMapInput(e.target.value)}
                    className="rounded border border-white/[0.1] bg-[#08090a] px-2 py-1 text-slate-200 w-32"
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
                    className="px-2 py-1 rounded bg-prism/20 text-prism-hi border border-prism/40 hover:bg-prism/30 disabled:opacity-40"
                  >
                    Save Name
                  </button>
                </div>
              )}

            <div className="flex rounded border border-white/[0.08] bg-[#08090a] p-0.5">
              {(["deaths", "kills", "positions"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setDraftHeatmap((prev) => ({ ...prev, kind: k }))}
                  className={`px-2.5 py-1 rounded capitalize ${
                    draftHeatmap.kind === k
                      ? "bg-prism/20 text-prism-soft font-semibold"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>

            <PrismSelect
              aria-label="Heatmap team filter"
              value={draftHeatmap.team}
              onChange={(e) =>
                setDraftHeatmap((prev) => ({ ...prev, team: e.target.value as "" | "0" | "1" }))
              }
              className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-slate-200"
            >
              <option value="">All Teams</option>
              <option value="0">Us (Teal)</option>
              <option value="1">Opponent (Coral)</option>
            </PrismSelect>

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
              className="px-3 py-1 rounded bg-prism text-slate-950 font-semibold hover:bg-prism disabled:opacity-50"
            >
              {loadingHeatmap ? "Computing..." : "Update Heatmap"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="relative lg:col-span-8 rounded border border-white/[0.08] bg-[#08090a] overflow-hidden">
            <canvas
              ref={heatmapCanvasRef}
              width={680}
              height={500}
              data-testid="stats-heatmap-canvas"
              className="w-full h-auto block"
            />
            {loadingHeatmap && (
              <div className="absolute inset-0 bg-[#08090a]/60 backdrop-blur-xs flex items-center justify-center">
                <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#101214] px-3.5 py-2 text-xs font-medium text-prism-soft shadow-lg">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Computing spatial clusters...
                </div>
              </div>
            )}
          </div>

          <div className="lg:col-span-4 space-y-2 text-xs">
            <div className="rounded border border-white/[0.08] bg-[#171a1f] p-3 font-mono tabular-nums space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-400">Total Samples:</span>
                <span className="text-slate-100">{heatmapResult?.totalPoints ?? 0}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Clustered:</span>
                <span className="text-prism-soft">{heatmapResult?.clusteredPoints ?? 0}</span>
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
                  className="rounded border border-white/[0.08] bg-[#171a1f] px-3 py-2 flex items-center justify-between font-mono tabular-nums"
                >
                  <div>
                    <div className="text-slate-200 font-semibold">Cluster #{c.id}</div>
                    <div className="text-[11px] text-slate-400">
                      ({c.cx}, {c.cz}) · {c.killerVectors.length} vectors
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-prism-soft font-semibold">{c.count} pts</div>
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
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-3">
              <div className="text-[11px] text-[#a0a6b2]">Replays analyzed</div>
              <div className="text-xl font-bold font-mono tabular-nums text-[#f4f5f7] mt-1">
                {utilityMeta?.replaysAnalyzed ?? 0}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-3">
              <div className="text-[11px] text-[#a0a6b2]">Total throws</div>
              <div className="text-xl font-bold font-mono tabular-nums text-prism-soft mt-1">
                {utilityMeta?.totalProjectiles ?? 0}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-3">
              <div className="text-[11px] text-[#a0a6b2]">Pressure %</div>
              <div className="text-xl font-bold font-mono tabular-nums text-emerald-300 mt-1">
                {(utilityMeta?.pressurePct ?? 0).toFixed(1)}%
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-3">
              <div className="text-[11px] text-[#a0a6b2]">Trophy denials</div>
              <div className="text-xl font-bold font-mono tabular-nums text-amber-300 mt-1">
                {utilityMeta?.trophyInterceptsTotal ?? 0}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-3">
              <div className="text-[11px] text-[#a0a6b2]">Wasted utility</div>
              <div className="text-xl font-bold font-mono tabular-nums text-rose-300 mt-1">
                {utilityMeta?.wastedTotal ?? 0}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2 text-xs">
              <div className="font-semibold text-[#f4f5f7]">Primary Weapon Meta</div>
              <div className="space-y-1.5">
                {(utilityMeta?.loadoutMeta.primaryWeapons ?? []).slice(0, 10).map((w) => (
                  <div key={w.itemId} className="flex justify-between font-mono tabular-nums border-b border-white/[0.06] pb-1">
                    <span className="text-[#f4f5f7]">{w.name}</span>
                    <span className="text-[#a0a6b2]">
                      {w.kills} kills · {w.picks} picks ({w.sharePct.toFixed(1)}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-7 rounded-lg border border-white/[0.08] bg-[#101214] overflow-hidden text-xs">
              <div className="border-b border-white/[0.08] bg-[#171a1f] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[#f4f5f7]">
                  Utility Specialists ({visibleThrowers.length})
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#6c7382] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={utilSearch}
                    onChange={(e) => setUtilSearch(e.target.value)}
                    placeholder="Search player..."
                    aria-label="Search utility specialists"
                    className="w-40 pl-7 pr-2 py-1 rounded border border-white/10 bg-[#08090a] text-xs text-[#f4f5f7] placeholder-[#6c7382] focus:outline-none focus:border-prism/60"
                  />
                </div>
              </div>
        {/* Mobile utility cards (< 640px) */}
        <div className="sm:hidden divide-y divide-white/[0.06]">
          <div className="px-3 py-2 flex items-center justify-between gap-2 bg-[#0c0e11] text-xs">
            <PrismSelect
              aria-label="Sort utility specialists on mobile"
              sheetTitle="Sort utility specialists"
              value={utilSort.key}
              onChange={(e) =>
                setUtilSort((prev) => ({ key: e.target.value as UtilSortKey, dir: prev.dir }))
              }
              className="rounded border border-white/10 bg-[#101214] px-2 py-1 text-[11px] text-[#f4f5f7]"
            >
              <option value="pressurePct">Sort: Eff %</option>
              <option value="throws">Sort: Throws</option>
              <option value="direct">Sort: Direct</option>
              <option value="pressure">Sort: Pressure</option>
              <option value="wasted">Sort: Wasted</option>
              <option value="trophy">Sort: Trophies</option>
              <option value="ign">Sort: Player</option>
            </PrismSelect>
            <button
              type="button"
              onClick={() =>
                setUtilSort((prev) => ({ ...prev, dir: prev.dir === "desc" ? "asc" : "desc" }))
              }
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#101214] text-[11px] text-[#a0a6b2]"
            >
              {utilSort.dir === "desc" ? <ArrowDown className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />}
              {utilSort.dir === "desc" ? "Desc" : "Asc"}
            </button>
          </div>
          {visibleThrowers.length === 0 ? (
            <div className="px-3 py-5 text-center text-[#6c7382]">No utility specialists match.</div>
          ) : (
            visibleThrowers.map((p) => (
              <div key={p.playerId} className="p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#f4f5f7] truncate">{p.ign}</span>
                  <span className="font-mono tabular-nums text-emerald-300 font-medium">
                    {p.pressurePct.toFixed(1)}% eff
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono tabular-nums text-[11px] text-[#a0a6b2]">
                  <span>{p.throws} throws</span>
                  <span className="text-prism-soft">{p.direct} direct</span>
                  <span>{p.pressure} press</span>
                  <span className="text-rose-300">{p.wasted} wasted</span>
                  <span className="text-amber-300">{p.trophyIntercepts} trophy</span>
                </div>
              </div>
            ))
          )}
        </div>

              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/[0.08] bg-[#0c0e11]">
                    <tr>
                      <SortableHeader
                        label="Player"
                        sortKey="ign"
                        sort={utilSort}
                        onSort={(k) => setUtilSort((prev) => toggleSort(prev, k, "asc"))}
                        align="left"
                        className="px-3"
                      />
                      <SortableHeader
                        label="Throws"
                        sortKey="throws"
                        sort={utilSort}
                        onSort={(k) => setUtilSort((prev) => toggleSort(prev, k, "desc"))}
                        tip={STAT_HELP.throws}
                      />
                      <SortableHeader
                        label="Direct"
                        sortKey="direct"
                        sort={utilSort}
                        onSort={(k) => setUtilSort((prev) => toggleSort(prev, k, "desc"))}
                      />
                      <SortableHeader
                        label="Pressure"
                        sortKey="pressure"
                        sort={utilSort}
                        onSort={(k) => setUtilSort((prev) => toggleSort(prev, k, "desc"))}
                      />
                      <SortableHeader
                        label="Eff %"
                        sortKey="pressurePct"
                        sort={utilSort}
                        onSort={(k) => setUtilSort((prev) => toggleSort(prev, k, "desc"))}
                        tip={STAT_HELP.pressure}
                      />
                      <SortableHeader
                        label="Wasted"
                        sortKey="wasted"
                        sort={utilSort}
                        onSort={(k) => setUtilSort((prev) => toggleSort(prev, k, "asc"))}
                        tip={STAT_HELP.wasted}
                      />
                      <SortableHeader
                        label="Trophies"
                        sortKey="trophy"
                        sort={utilSort}
                        onSort={(k) => setUtilSort((prev) => toggleSort(prev, k, "desc"))}
                      />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {visibleThrowers.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-3 py-5 text-center text-[#6c7382]">
                          No utility specialists match.
                        </td>
                      </tr>
                    ) : (
                      visibleThrowers.map((p) => (
                        <tr key={p.playerId} className="hover:bg-white/[0.03] transition-colors">
                          <td className="px-3 py-2 font-medium text-[#f4f5f7] whitespace-nowrap">{p.ign}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-[#a0a6b2]">{p.throws}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-prism-soft">{p.direct}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-[#f4f5f7]">{p.pressure}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-300">{p.pressurePct.toFixed(1)}%</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-rose-300">{p.wasted}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-amber-300">{p.trophyIntercepts}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
            </>
          )}
        </div>
      )}

      {subTab === "spawns" && (
        <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-semibold text-slate-100 flex items-center gap-2">
              <Target className="w-4 h-4 text-prism" />
              Hardpoint Spawn Probability Map
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <PrismSelect
                aria-label="Spawn map"
                value={draftHeatmap.mapId}
                onChange={(e) => setDraftHeatmap((prev) => ({ ...prev, mapId: e.target.value }))}
                className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-slate-200"
              >
                {mapOptions.map((m) => (
                  <option key={m.mapId} value={m.mapId}>
                    {m.mapName}
                  </option>
                ))}
              </PrismSelect>
              <PrismSelect
                aria-label="Spawn hill filter"
                value={draftSpawn.hillFilter}
                onChange={(e) => setDraftSpawn((prev) => ({ ...prev, hillFilter: e.target.value }))}
                className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-slate-200"
              >
                <option value="">All Hills</option>
                {(spawnAnalysis?.availableHills ?? [1, 2, 3, 4]).map((h) => (
                  <option key={h} value={String(h)}>
                    P{h}
                  </option>
                ))}
              </PrismSelect>
              <PrismSelect
                aria-label="Spawn timing filter"
                value={draftSpawn.timing}
                onChange={(e) =>
                  setDraftSpawn((prev) => ({ ...prev, timing: e.target.value as SpawnTimingBucket }))
                }
                className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-slate-200"
              >
                <option value="all">Full Hill</option>
                <option value="first_15s">First 15s</option>
                <option value="mid">Mid Hill</option>
                <option value="last_15s">Last 15s (Anchor Window)</option>
              </PrismSelect>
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
                className="px-2.5 py-1 rounded bg-prism text-slate-950 font-semibold hover:bg-prism disabled:opacity-50"
              >
                Apply Spawns
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="relative lg:col-span-8 rounded border border-white/[0.08] bg-[#08090a] overflow-hidden">
              <canvas
                ref={spawnCanvasRef}
                width={680}
                height={500}
                data-testid="stats-spawns-canvas"
                className="w-full h-auto block"
              />
              {loadingSubTab && (
                <div className="absolute inset-0 bg-[#08090a]/60 backdrop-blur-xs flex items-center justify-center">
                  <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#101214] px-3.5 py-2 text-xs font-medium text-prism-soft shadow-lg">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Loading spawn clusters...
                  </div>
                </div>
              )}
            </div>
            <div className="lg:col-span-4 space-y-2 text-xs">
              <div className="rounded border border-white/[0.08] bg-[#171a1f] p-3 font-mono tabular-nums">
                <div>HP Replays: {spawnAnalysis?.replayCount ?? 0}</div>
                <div>Filtered Spawns: {spawnAnalysis?.totalSpawns ?? 0}</div>
              </div>
              <div className="space-y-1.5 max-h-[380px] overflow-y-auto">
                {(spawnAnalysis?.clusters ?? []).map((c) => (
                  <div
                    key={c.rank}
                    className="rounded border border-white/[0.08] bg-[#171a1f] px-3 py-2 flex justify-between font-mono tabular-nums"
                  >
                    <div>
                      <div className="text-slate-100 font-semibold">Spawn Pad #{c.rank}</div>
                      <div className="text-[11px] text-slate-400">
                        T1 {c.team0Pct}% / T2 {c.team1Pct}% · 1st 15s {c.first15sPct}%
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-prism-soft font-semibold">{c.totalPct}%</div>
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
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#101214] p-4 text-xs">
            <div className="font-semibold text-slate-100 flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-400" />
              Opponent Scouting Engine
            </div>
            <PrismSelect
              aria-label="Select opponent squad"
              value={activeOpponent?.opponentKey ?? ""}
              onChange={(e) => setSelectedOpponentKey(e.target.value)}
              className="rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
            >
              {(scouting?.opponents ?? []).map((o) => (
                <option key={o.opponentKey} value={o.opponentKey}>
                  {o.displayName} ({o.matchesAnalyzed} maps)
                </option>
              ))}
            </PrismSelect>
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
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-6 text-center text-xs text-slate-400">
              No non-training opponent matches analyzed yet.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-6 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-semibold text-slate-100">
                      {activeOpponent.displayName} · {activeOpponent.focusWins}-{activeOpponent.focusLosses} ({activeOpponent.focusWinRatePct}% WR)
                    </div>
                    <span className="px-2 py-0.5 rounded bg-prism/15 text-prism-soft font-mono text-[10px]">
                      {activeOpponent.confidence.replace("_", " ")}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-amber-300">
                      3-line game plan
                    </div>
                    {activeOpponent.threeLineGamePlan.map((line, idx) => (
                      <div key={idx} className="rounded border border-white/[0.08] bg-[#171a1f] p-2 text-slate-200">
                        {idx + 1}. {line}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-6 rounded-lg border border-white/[0.08] bg-[#101214] p-3 space-y-2 text-xs">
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

              <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[#f4f5f7]">
                    Standout Enemy Players &amp; Loadouts ({visibleStandouts.length})
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[#6c7382] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={scoutSearch}
                        onChange={(e) => setScoutSearch(e.target.value)}
                        placeholder="Search player or weapon..."
                        aria-label="Search standout enemy players"
                        className="w-44 pl-7 pr-2 py-1 rounded border border-white/10 bg-[#08090a] text-xs text-[#f4f5f7] placeholder-[#6c7382] focus:outline-none focus:border-prism/60"
                      />
                    </div>
                    <PrismSelect
                      aria-label="Sort standout enemy players"
                      value={scoutSort.key}
                      onChange={(e) =>
                        setScoutSort((prev) => ({
                          key: e.target.value as ScoutSortKey,
                          dir: prev.dir,
                        }))
                      }
                      className="rounded border border-white/10 bg-[#08090a] px-2 py-1 text-xs text-[#f4f5f7]"
                    >
                      <option value="avgRating">Sort: Rating</option>
                      <option value="matches">Sort: Matches</option>
                      <option value="kd">Sort: K/D</option>
                      <option value="kills">Sort: Kills</option>
                      <option value="deaths">Sort: Deaths</option>
                    </PrismSelect>
                    <button
                      type="button"
                      onClick={() =>
                        setScoutSort((prev) => ({
                          ...prev,
                          dir: prev.dir === "desc" ? "asc" : "desc",
                        }))
                      }
                      aria-label={scoutSort.dir === "desc" ? "Sort ascending" : "Sort descending"}
                      title={scoutSort.dir === "desc" ? "Highest first (click for lowest)" : "Lowest first (click for highest)"}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-[#a0a6b2] hover:text-[#f4f5f7]"
                    >
                      {scoutSort.dir === "desc" ? (
                        <ArrowDown className="w-3.5 h-3.5" />
                      ) : (
                        <ArrowUp className="w-3.5 h-3.5" />
                      )}
                      <span className="text-[11px]">{scoutSort.dir === "desc" ? "Desc" : "Asc"}</span>
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {visibleStandouts.map((sp) => (
                    <div key={sp.playerId} className="rounded border border-white/[0.08] bg-[#171a1f] p-2.5 font-mono">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-sans font-semibold text-amber-300 truncate">{sp.ign}</div>
                        <div className="flex items-center gap-1 shrink-0 text-[9px]">
                          {sp.accountBind && sp.accountBind !== "none" && (
                            <span className="px-1 rounded bg-white/10 text-[#a0a6b2]">
                              {sp.accountBind === "facebook" ? "FB" : sp.accountBind}
                            </span>
                          )}
                          {sp.mpRankPoints !== undefined && (
                            <span className="text-prism-soft">{sp.mpRankPoints} RP</span>
                          )}
                        </div>
                      </div>
                      <div className="text-[11px] text-[#f4f5f7] tabular-nums">
                        Rating {sp.avgRating.toFixed(2)} · K/D {sp.kd.toFixed(2)} ({sp.kills}/{sp.deaths}) · {sp.matches}m
                      </div>
                      {(sp.deviceModel || sp.minPingMs !== undefined || sp.clan) && (
                        <div className="text-[10px] text-[#6c7382] mt-0.5 truncate">
                          {[sp.clan ? `[${sp.clan}]` : null, sp.deviceModel, sp.osVersion, sp.minPingMs !== undefined ? `${sp.minPingMs}ms` : null]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      )}
                      {sp.primaryWeapons.length > 0 && (
                        <div className="text-[10px] text-[#a0a6b2] mt-1">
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

      {aliasTarget && (
        <PlayerAliasModal
          open={Boolean(aliasTarget)}
          playerUid={aliasTarget.playerUid}
          currentIgn={aliasTarget.currentIgn}
          latestIgn={aliasTarget.latestIgn}
          allIgns={aliasTarget.allIgns}
          aliasOverride={aliasTarget.aliasOverride}
          onClose={() => setAliasTarget(null)}
          onSaved={() => {
            invalidateClientCache("all");
            void loadMetadata();
            void loadOverview();
          }}
        />
      )}
    </div>
  );
};
