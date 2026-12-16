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
import { listTacticalMaps } from "@codm/maps";
import type { GameMode, TeamId } from "@codm/replay-parser";
import { BarChart3, Compass, Flame, Filter, RefreshCw, Shield, Target } from "lucide-react";
import {
  fetchHardpointSpawns,
  fetchHeatmap,
  fetchMaps,
  fetchOverviewAnalytics,
  fetchReplays,
  fetchScouting,
  fetchScrims,
  fetchUtilityMetaOverview,
  type CatalogMapEntry,
  type OverviewAnalyticsResponse,
  type ReplaySummary,
  type ScrimRecord,
} from "../lib/api";
import { formatModeLabel } from "../lib/telemetry";

export type StatsSubTab = "overview" | "utility" | "spawns" | "scouting";

export const StatsPage: React.FC = () => {
  const [subTab, setSubTab] = useState<StatsSubTab>("overview");
  const [overview, setOverview] = useState<OverviewAnalyticsResponse | null>(null);
  const [scrims, setScrims] = useState<ScrimRecord[]>([]);
  const [replays, setReplays] = useState<ReplaySummary[]>([]);
  const [catalogMaps, setCatalogMaps] = useState<CatalogMapEntry[]>([]);

  // Filters
  const [roomTypeFilter, setRoomTypeFilter] = useState<"custom" | "ranked" | "all">("custom");
  const [mapIdFilter, setMapIdFilter] = useState<string>("");
  const [modeFilter, setModeFilter] = useState<string>("");
  const [opponentFilter, setOpponentFilter] = useState<string>("");
  const [scrimFilter, setScrimFilter] = useState<string>("");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [includeTraining, setIncludeTraining] = useState<boolean>(false);
  const [includeBots, setIncludeBots] = useState<boolean>(false);

  // Heatmap Explorer state
  const [heatmapKind, setHeatmapKind] = useState<HeatmapKind>("deaths");
  const [heatmapMapId, setHeatmapMapId] = useState<string>("");
  const [heatmapTeam, setHeatmapTeam] = useState<"" | "0" | "1">("");
  const [heatmapResult, setHeatmapResult] = useState<HeatmapResult | null>(null);
  const [loadingHeatmap, setLoadingHeatmap] = useState(false);

  const heatmapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const spawnCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scoutCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [bgImg, setBgImg] = useState<HTMLImageElement | null>(null);
  const [bgDims, setBgDims] = useState<{ w: number; h: number }>({ w: 2000, h: 2000 });

  // v2 Analytics sub-tabs state
  const [utilityMeta, setUtilityMeta] = useState<MultiMatchUtilitySummary | null>(null);
  const [spawnAnalysis, setSpawnAnalysis] = useState<HardpointSpawnAnalysis | null>(null);
  const [spawnHillFilter, setSpawnHillFilter] = useState<string>("");
  const [spawnTiming, setSpawnTiming] = useState<SpawnTimingBucket>("all");
  const [scouting, setScouting] = useState<ScoutingAnalysis | null>(null);
  const [selectedOpponentKey, setSelectedOpponentKey] = useState<string>("");

  const staticCatalog = useMemo(() => listTacticalMaps(), []);

  const loadMetadata = useCallback(async () => {
    try {
      const [scrimRes, repRes, mapsRes] = await Promise.all([
        fetchScrims(),
        fetchReplays({ includeTraining: true }),
        fetchMaps().catch(() => ({ maps: [], calibrations: [] })),
      ]);
      setScrims(scrimRes.scrims);
      setReplays(repRes.replays);
      setCatalogMaps(mapsRes.maps);
    } catch {
      // handled gracefully
    }
  }, []);

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata]);

  const loadOverview = useCallback(async () => {
    try {
      const res = await fetchOverviewAnalytics({
        mapId: mapIdFilter ? Number(mapIdFilter) : undefined,
        mode: (modeFilter as GameMode) || undefined,
        roomType: roomTypeFilter,
        opponent: opponentFilter.trim() || undefined,
        scrimId: scrimFilter || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        includeTraining,
        includeBots: includeBots || undefined,
      });
      setOverview(res);
    } catch {
      // ignore transient error
    }
  }, [
    roomTypeFilter,
    mapIdFilter,
    modeFilter,
    opponentFilter,
    scrimFilter,
    fromDate,
    toDate,
    includeTraining,
    includeBots,
  ]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  // Determine available maps from replays + catalog
  const mapOptions = useMemo(() => {
    const map = new Map<number, string>();
    for (const m of staticCatalog) {
      map.set(m.mapId, m.displayName);
    }
    for (const r of replays) {
      if (!map.has(r.mapId)) map.set(r.mapId, r.mapName);
    }
    return Array.from(map.entries()).map(([mapId, mapName]) => ({ mapId, mapName }));
  }, [staticCatalog, replays]);

  // Auto-select first map with replays for heatmap if none selected
  useEffect(() => {
    if (!heatmapMapId) {
      const firstReplay = replays.find((r) => includeTraining || r.mode !== "training") ?? replays[0];
      if (firstReplay) {
        setHeatmapMapId(String(firstReplay.mapId));
      } else if (mapOptions[0]) {
        setHeatmapMapId(String(mapOptions[0].mapId));
      }
    }
  }, [heatmapMapId, replays, includeTraining, mapOptions]);

  const runHeatmap = useCallback(async () => {
    setLoadingHeatmap(true);
    try {
      const targetMapId = heatmapMapId ? Number(heatmapMapId) : undefined;
      const matchingReplayIds = replays
        .filter((r) => {
          if (!includeTraining && r.mode === "training") return false;
          if (targetMapId !== undefined && r.mapId !== targetMapId) return false;
          if (modeFilter && r.mode !== modeFilter) return false;
          if (scrimFilter && r.scrimId !== scrimFilter) return false;
          return true;
        })
        .map((r) => r.id);

      if (matchingReplayIds.length === 0) {
        setHeatmapResult({
          kind: heatmapKind,
          totalPoints: 0,
          clusteredPoints: 0,
          noisePoints: 0,
          clusters: [],
        });
        return;
      }

      const res = await fetchHeatmap({
        replayIds: matchingReplayIds,
        kind: heatmapKind,
        team: heatmapTeam === "" ? undefined : (Number(heatmapTeam) as TeamId),
        excludeTraining: !includeTraining,
        excludeBots: !includeBots,
        minPoints: 1,
        epsM: 5,
      });
      setHeatmapResult(res);
    } catch {
      setHeatmapResult(null);
    } finally {
      setLoadingHeatmap(false);
    }
  }, [
    heatmapMapId,
    heatmapKind,
    heatmapTeam,
    replays,
    includeTraining,
    includeBots,
    modeFilter,
    scrimFilter,
  ]);

  useEffect(() => {
    runHeatmap();
  }, [runHeatmap]);

  // Load v2 sub-tabs cleanly on demand
  useEffect(() => {
    if (subTab === "utility") {
      fetchUtilityMetaOverview({
        mapId: mapIdFilter ? Number(mapIdFilter) : undefined,
        mode: (modeFilter as GameMode) || undefined,
        scrimId: scrimFilter || undefined,
        includeBots: includeBots || undefined,
      })
        .then(setUtilityMeta)
        .catch(() => setUtilityMeta(null));
    } else if (subTab === "spawns") {
      fetchHardpointSpawns({
        mapId: heatmapMapId ? Number(heatmapMapId) : undefined,
        hillIndex: spawnHillFilter ? Number(spawnHillFilter) : undefined,
        timing: spawnTiming,
        includeBots: includeBots || undefined,
      })
        .then(setSpawnAnalysis)
        .catch(() => setSpawnAnalysis(null));
    } else if (subTab === "scouting") {
      fetchScouting({
        mapId: mapIdFilter ? Number(mapIdFilter) : undefined,
        includeBots: includeBots || undefined,
      })
        .then((res) => {
          setScouting(res);
          if (!selectedOpponentKey && res.opponents[0]) {
            setSelectedOpponentKey(res.opponents[0].opponentKey);
          }
        })
        .catch(() => setScouting(null));
    }
  }, [
    subTab,
    mapIdFilter,
    modeFilter,
    scrimFilter,
    includeBots,
    heatmapMapId,
    spawnHillFilter,
    spawnTiming,
    selectedOpponentKey,
  ]);

  const activeCatalogMap = useMemo(() => {
    const idNum = Number(heatmapMapId);
    const fromServer = catalogMaps.find((m) => m.mapId === idNum);
    if (fromServer) return fromServer;
    const fromStatic = staticCatalog.find((m) => m.mapId === idNum);
    return fromStatic ? { ...fromStatic, calibration: null, userImageUrl: null } : null;
  }, [heatmapMapId, catalogMaps, staticCatalog]);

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
          heatmapKind === "kills"
            ? "rgba(20, 184, 166, 0.24)"
            : heatmapKind === "positions"
              ? "rgba(16, 185, 129, 0.22)"
              : "rgba(239, 68, 68, 0.26)";
        ctx.fill();
        ctx.strokeStyle =
          heatmapKind === "kills"
            ? "#14b8a6"
            : heatmapKind === "positions"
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
  }, [bgImg, bgDims, activeMapMatrix, heatmapResult, heatmapKind]);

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

    for (const c of spawnAnalysis?.clusters ?? []) {
      const pt = toCanvas(c.x, c.z);
      const r = Math.max(16, Math.min(44, 12 + c.totalPct * 0.8));
      ctx.beginPath();
      ctx.arc(pt.cx, pt.cy, r, 0, Math.PI * 2);
      ctx.fillStyle = c.team0Count >= c.team1Count ? "rgba(20, 184, 166, 0.25)" : "rgba(239, 68, 68, 0.25)";
      ctx.fill();
      ctx.strokeStyle = c.team0Count >= c.team1Count ? "#14b8a6" : "#ef4444";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = "#f8fafc";
      ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillText(`#${c.rank} · ${c.totalPct}%`, pt.cx, pt.cy + 4);
    }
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
      (rt) => !heatmapMapId || rt.mapId === Number(heatmapMapId),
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
  }, [subTab, activeOpponent, bgImg, bgDims, activeMapMatrix, heatmapMapId]);

  return (
    <div className="space-y-6">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.08] bg-[#12161d] p-2 text-xs font-medium">
        {(
          [
            { id: "overview", label: "Overview & Heatmaps", Icon: BarChart3 },
            { id: "utility", label: "Utility & Loadout Meta", Icon: Flame },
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
      </div>

      {subTab === "overview" && (
        <>
      {/* Filters Bar */}
      <div className="rounded-lg border border-white/[0.08] bg-[#12161d] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Filter className="w-4 h-4 text-teal-400" />
              Multi-Match Filters
            </h2>
            <div className="flex items-center gap-1 text-xs">
              {(
                [
                  ["custom", `Custom Rooms (Scrims)${overview?.roomCounts ? ` · ${overview.roomCounts.custom}` : ""}`],
                  ["ranked", `Ranked${overview?.roomCounts ? ` · ${overview.roomCounts.ranked}` : ""}`],
                  ["all", "All"],
                ] as const
              ).map(([rt, label]) => (
                <button
                  key={rt}
                  type="button"
                  onClick={() => setRoomTypeFilter(rt)}
                  className={`px-2.5 py-1 rounded border transition-colors ${
                    roomTypeFilter === rt
                      ? rt === "custom"
                        ? "bg-teal-500/20 border-teal-500/50 text-teal-200 font-medium"
                        : rt === "ranked"
                          ? "bg-amber-500/20 border-amber-500/50 text-amber-200 font-medium"
                          : "bg-white/10 border-white/25 text-white font-medium"
                      : "bg-[#0b0d11] border-white/[0.08] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-4 text-xs">
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={includeTraining}
                onChange={(e) => setIncludeTraining(e.target.checked)}
              />
              Include Training
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={includeBots}
                onChange={(e) => setIncludeBots(e.target.checked)}
              />
              Include Bots
            </label>
            <button
              type="button"
              onClick={loadOverview}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/[0.08] bg-[#171c25] text-slate-300 hover:text-white"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Apply
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-6 gap-2 text-xs">
          <label className="space-y-1">
            <span className="text-slate-400">Map</span>
            <select
              aria-label="Filter by map"
              value={mapIdFilter}
              onChange={(e) => setMapIdFilter(e.target.value)}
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
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Modes</option>
              <option value="hardpoint">Hardpoint</option>
              <option value="snd">Search &amp; Destroy</option>
              <option value="control">Control</option>
              <option value="training">Training</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">Scrim</span>
            <select
              aria-label="Filter by scrim"
              value={scrimFilter}
              onChange={(e) => setScrimFilter(e.target.value)}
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
              value={opponentFilter}
              onChange={(e) => setOpponentFilter(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200"
            />
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">From Date</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200 font-mono"
            />
          </label>

          <label className="space-y-1">
            <span className="text-slate-400">To Date</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1.5 text-slate-200 font-mono"
            />
          </label>
        </div>
      </div>

      {/* KPI Summary & Mode/Map Breakdowns */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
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
            <div className="text-lg font-bold font-mono tabular-nums text-slate-200 mt-2">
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
      </div>

      {/* Gunfight Player Table */}
      <div className="rounded-lg border border-white/[0.08] bg-[#12161d] overflow-hidden">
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
              {(overview?.players ?? []).length === 0 ? (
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
              value={heatmapMapId}
              onChange={(e) => setHeatmapMapId(e.target.value)}
              className="rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1 text-slate-200"
            >
              {mapOptions.map((m) => (
                <option key={m.mapId} value={m.mapId}>
                  {m.mapName}
                </option>
              ))}
            </select>

            <div className="flex rounded border border-white/[0.08] bg-[#0b0d11] p-0.5">
              {(["deaths", "kills", "positions"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setHeatmapKind(k)}
                  className={`px-2.5 py-1 rounded capitalize ${
                    heatmapKind === k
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
              value={heatmapTeam}
              onChange={(e) => setHeatmapTeam(e.target.value as "" | "0" | "1")}
              className="rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1 text-slate-200"
            >
              <option value="">All Teams</option>
              <option value="0">Us (Teal)</option>
              <option value="1">Opponent (Coral)</option>
            </select>

            <button
              type="button"
              disabled={loadingHeatmap}
              onClick={runHeatmap}
              className="px-3 py-1 rounded bg-teal-500 text-slate-950 font-semibold hover:bg-teal-400 disabled:opacity-50"
            >
              {loadingHeatmap ? "Computing..." : "Update Heatmap"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-8 rounded border border-white/[0.08] bg-[#0b0d11] overflow-hidden">
            <canvas
              ref={heatmapCanvasRef}
              width={680}
              height={500}
              data-testid="stats-heatmap-canvas"
              className="w-full h-auto block"
            />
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

      {subTab === "utility" && (
        <div className="space-y-4">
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
                value={heatmapMapId}
                onChange={(e) => setHeatmapMapId(e.target.value)}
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
                value={spawnHillFilter}
                onChange={(e) => setSpawnHillFilter(e.target.value)}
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
                value={spawnTiming}
                onChange={(e) => setSpawnTiming(e.target.value as SpawnTimingBucket)}
                className="rounded border border-white/[0.08] bg-[#0b0d11] px-2 py-1 text-slate-200"
              >
                <option value="all">Full Hill</option>
                <option value="first_15s">First 15s</option>
                <option value="mid">Mid Hill</option>
                <option value="last_15s">Last 15s (Anchor Window)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-8 rounded border border-white/[0.08] bg-[#0b0d11] overflow-hidden">
              <canvas
                ref={spawnCanvasRef}
                width={680}
                height={500}
                data-testid="stats-spawns-canvas"
                className="w-full h-auto block"
              />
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

          {!activeOpponent ? (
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
                      <div className="font-sans font-semibold text-amber-300">{sp.ign}</div>
                      <div className="text-[11px] text-slate-300">
                        Avg Rating: {sp.avgRating.toFixed(2)} · K/D: {sp.kd.toFixed(2)} ({sp.kills}/{sp.deaths})
                      </div>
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
    </div>
  );
};
