import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  OBJECTIVE_METRIC_DEFS,
  applyAffine,
  projectWithSmoothWarp,
  type AffineMatrix,
  type ObjectiveMetricKey,
  type PlayerProfileAnalysis,
} from "@codm/analytics";
import type { TacticalMapMeta } from "@codm/maps";
import type { GameMode } from "@codm/replay-parser";
import {
  Activity,
  Award,
  CheckCircle2,
  Crosshair,
  Download,
  Flame,
  MapPin,
  Shield,
  Target,
  TrendingUp,
} from "lucide-react";
import {
  InlineErrorBanner,
  isAbortError,
  SkeletonBlock,
  UpdatingBadge,
  useGlobalLoadingIndicator,
} from "./LoadingUI";
import {
  createObjective,
  fetchMyStats,
  type CatalogMapEntry,
  type TeamRosterRecord,
} from "../lib/api";
import { useAuth } from "../context/AuthContext";
import { PlayerAliasModal } from "./PlayerAliasModal";
import { fetchKnownPlayers, type KnownPlayerRecord } from "../lib/api";
import { formatClockMs } from "../lib/telemetry";
import { downloadPlayerStatsXlsx } from "../lib/xlsxExport";
import { PrismSelect } from "./PrismSelect";
import { PrismDatePicker } from "./PrismDatePicker";

export interface PlayerProfilePanelProps {
  mapOptions: Array<{ mapId: number; mapName: string }>;
  catalogMaps: CatalogMapEntry[];
  staticCatalog: TacticalMapMeta[];
  teams: string[];
  rosters: TeamRosterRecord[];
  defaultRoomType?: "custom" | "ranked" | "all";
  onOpenReplay?: (replayId: string, tMs?: number) => void;
}

export const PlayerProfilePanel: React.FC<PlayerProfilePanelProps> = ({
  mapOptions,
  catalogMaps,
  staticCatalog,
  teams,
  rosters,
  defaultRoomType = "custom",
}) => {
  const { authEnabled, profile: authProfile, activeTeam } = useAuth();
  const canEditAnyAlias =
    !authEnabled ||
    Boolean(authProfile?.isPlatformAdmin) ||
    activeTeam?.role === "captain" ||
    activeTeam?.role === "coach";
  const [playerId, setPlayerId] = useState<string>(() => authProfile?.codmPlayerUid ?? "");
  const [knownPlayers, setKnownPlayers] = useState<KnownPlayerRecord[]>([]);
  const [aliasModalOpen, setAliasModalOpen] = useState(false);
  const [roomType, setRoomType] = useState<"custom" | "ranked" | "all">(defaultRoomType);
  const [teamTag, setTeamTag] = useState<string>("");
  const [mapId, setMapId] = useState<string>("");
  const [mode, setMode] = useState<string>("");
  const [lastN, setLastN] = useState<string>("");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [progressionMetric, setProgressionMetric] = useState<ObjectiveMetricKey>("match_rating");

  const [profile, setProfile] = useState<PlayerProfileAnalysis | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [savedObjMetrics, setSavedObjMetrics] = useState<Record<string, boolean>>({});
  const [spotFilter, setSpotFilter] = useState<"both" | "kills" | "deaths">("both");
  const [showSpotVectors, setShowSpotVectors] = useState(true);

  useEffect(() => {
    void fetchKnownPlayers()
      .then((res) => setKnownPlayers(res.players ?? []))
      .catch(() => {});
  }, []);

  const focusKnownPlayer = useMemo(
    () => knownPlayers.find((p) => p.id === (profile?.focusPlayerId ?? playerId)) ?? null,
    [knownPlayers, profile?.focusPlayerId, playerId],
  );
  const canEditFocusedAlias =
    Boolean(profile?.focusPlayerId) &&
    (canEditAnyAlias ||
      Boolean(authProfile?.codmPlayerUid && authProfile.codmPlayerUid === profile?.focusPlayerId));

  const spotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [spotBgImg, setSpotBgImg] = useState<HTMLImageElement | null>(null);
  const [spotBgDims, setSpotBgDims] = useState<{ w: number; h: number }>({ w: 2000, h: 2000 });

  const abortRef = useRef<AbortController | null>(null);
  const skipNextPlayerFetchRef = useRef<string | null>(null);
  useGlobalLoadingIndicator("my-stats-fetch", loading || refreshing);

  const loadStats = useCallback(async () => {
    if (skipNextPlayerFetchRef.current && skipNextPlayerFetchRef.current === playerId) {
      skipNextPlayerFetchRef.current = null;
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRefreshing(true);
    setErrorMsg(null);
    try {
      const isRoster = teamTag.startsWith("roster:");
      const res = await fetchMyStats({
        playerId: playerId || undefined,
        roomType,
        rosterId: isRoster ? teamTag.slice("roster:".length) : undefined,
        teamTag: !isRoster && teamTag ? teamTag : undefined,
        mapId: mapId ? Number(mapId) : undefined,
        mode: (mode as GameMode) || undefined,
        lastN: lastN ? Number(lastN) : undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        progressionMetric,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setProfile(res.profile);
      if (!playerId && res.profile.focusPlayerId) {
        skipNextPlayerFetchRef.current = res.profile.focusPlayerId;
        setPlayerId(res.profile.focusPlayerId);
      }
    } catch (err) {
      if (isAbortError(err)) return;
      setErrorMsg(err instanceof Error ? err.message : "Failed to load player stats");
    } finally {
      if (abortRef.current === controller) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [playerId, roomType, teamTag, mapId, mode, lastN, fromDate, toDate, progressionMetric]);

  useEffect(() => {
    loadStats();
    return () => abortRef.current?.abort();
  }, [loadStats]);

  const spotCatalogMap = useMemo(() => {
    if (!profile?.spotMap) return null;
    const idNum = profile.spotMap.mapId;
    const fromServer = catalogMaps.find((m) => m.mapId === idNum);
    if (fromServer) return fromServer;
    const fromStatic = staticCatalog.find((m) => m.mapId === idNum);
    return fromStatic ? { ...fromStatic, calibration: null, userImageUrl: null } : null;
  }, [profile?.spotMap, catalogMaps, staticCatalog]);

  const spotMatrix = useMemo<AffineMatrix>(() => {
    if (spotCatalogMap?.calibration?.mode === "local_image" && spotCatalogMap.calibration.worldToPixel) {
      return spotCatalogMap.calibration.worldToPixel;
    }
    if (
      spotCatalogMap?.calibration?.worldToPixel &&
      (spotCatalogMap.calibration.mode === "blueprint" ||
        spotCatalogMap.calibration.mode === "tactical" ||
        spotCatalogMap.calibration.mode === "ingame")
    ) {
      return spotCatalogMap.calibration.worldToPixel;
    }
    if (spotCatalogMap?.tacticalMapUrl && spotCatalogMap.tacticalMapMatrix) {
      return spotCatalogMap.tacticalMapMatrix;
    }
    if (spotCatalogMap?.blueprintUrl || spotCatalogMap?.ingameMapUrl) {
      const m = spotCatalogMap.blueprintMatrix ?? spotCatalogMap.worldToSvgMatrix;
      return spotCatalogMap.blueprintMatrix
        ? m
        : [m[0] * 2, m[1] * 2, m[2] * 2, m[3] * 2, m[4] * 2, m[5] * 2];
    }
    return spotCatalogMap?.worldToSvgMatrix ?? [5, 0, 500, 0, -5, 500];
  }, [spotCatalogMap]);

  useEffect(() => {
    if (!spotCatalogMap) {
      setSpotBgImg(null);
      return;
    }
    let cancelled = false;
    let objUrl: string | null = null;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      setSpotBgImg(img);
      setSpotBgDims({
        w: img.naturalWidth || spotCatalogMap.width || 2000,
        h: img.naturalHeight || spotCatalogMap.height || 2000,
      });
    };
    img.onerror = () => {
      if (!cancelled) setSpotBgImg(null);
    };

    if (spotCatalogMap.calibration?.mode === "local_image" && spotCatalogMap.userImageUrl) {
      img.src = spotCatalogMap.userImageUrl;
    } else if (
      spotCatalogMap.tacticalMapUrl ??
      spotCatalogMap.ingameMapUrl ??
      spotCatalogMap.blueprintUrl
    ) {
      img.src =
        spotCatalogMap.tacticalMapUrl ??
        spotCatalogMap.ingameMapUrl ??
        spotCatalogMap.blueprintUrl!;
    } else if (spotCatalogMap.svg) {
      if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        objUrl = URL.createObjectURL(
          new Blob([spotCatalogMap.svg], { type: "image/svg+xml;charset=utf-8" }),
        );
        img.src = objUrl;
      } else {
        img.src = `data:image/svg+xml;utf8,${encodeURIComponent(spotCatalogMap.svg)}`;
      }
    }

    return () => {
      cancelled = true;
      if (objUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(objUrl);
      }
    };
  }, [spotCatalogMap]);

  useEffect(() => {
    const spot = profile?.spotMap;
    const canvas = spotCanvasRef.current;
    if (!spot || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    const mapW = Math.max(1, spotBgDims.w);
    const mapH = Math.max(1, spotBgDims.h);
    const scale = Math.min(cw / mapW, ch / mapH);
    const ox = (cw - mapW * scale) / 2;
    const oy = (ch - mapH * scale) / 2;
    const spotWarpAnchors = spotCatalogMap?.calibration?.transform?.useLocalWarp
      ? spotCatalogMap.calibration.transform.smoothWarpAnchors
      : undefined;
    const toCanvas = (wx: number, wz: number) => {
      const p =
        spotWarpAnchors && spotWarpAnchors.length > 0
          ? projectWithSmoothWarp(spotMatrix, spotWarpAnchors, wx, wz)
          : applyAffine(spotMatrix, wx, wz);
      return { cx: p.x * scale + ox, cy: p.y * scale + oy };
    };

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#08090a";
    ctx.fillRect(0, 0, cw, ch);
    if (spotBgImg && spotBgImg.complete && spotBgImg.naturalWidth > 0) {
      ctx.drawImage(spotBgImg, ox, oy, mapW * scale, mapH * scale);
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

    if (spotFilter !== "deaths") {
      for (const k of spot.kills) {
        const pt = toCanvas(k.x, k.z);
        if (showSpotVectors && k.otherX !== undefined && k.otherZ !== undefined) {
          const to = toCanvas(k.otherX, k.otherZ);
          ctx.strokeStyle = "rgba(212, 255, 59, 0.35)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(pt.cx, pt.cy);
          ctx.lineTo(to.cx, to.cy);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(pt.cx, pt.cy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(212, 255, 59, 0.85)";
        ctx.fill();
        ctx.strokeStyle = "#0f172a";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    if (spotFilter !== "kills") {
      for (const d of spot.deaths) {
        const pt = toCanvas(d.x, d.z);
        if (showSpotVectors && d.otherX !== undefined && d.otherZ !== undefined) {
          const from = toCanvas(d.otherX, d.otherZ);
          ctx.strokeStyle = "rgba(244, 63, 94, 0.35)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(from.cx, from.cy);
          ctx.lineTo(pt.cx, pt.cy);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(pt.cx, pt.cy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(244, 63, 94, 0.85)";
        ctx.fill();
        ctx.strokeStyle = "#0f172a";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }, [profile?.spotMap, spotBgImg, spotBgDims, spotMatrix, spotFilter, showSpotVectors]);

  const handleMakeObjective = async (metricKey: ObjectiveMetricKey, customTitle?: string) => {
    const def = OBJECTIVE_METRIC_DEFS[metricKey];
    if (!def) return;
    try {
      await createObjective({
        title: customTitle ?? `${def.shortLabel} goal`,
        metricKey: def.key,
        targetValue: def.defaultTarget,
        comparator: def.comparator,
        scopeMode: def.scopeMode,
      });
      setSavedObjMetrics((prev) => ({ ...prev, [metricKey]: true }));
      setToastMsg(`Objective created: ${def.label} (${def.comparator === "lte" ? "<=" : ">="} ${def.defaultTarget}${def.unit})`);
      setTimeout(() => setToastMsg(null), 3500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create objective");
    }
  };

  const t = profile?.totals;
  const kdRank = profile?.teamRanks["kd"];
  const ratingRank = profile?.teamRanks["rating"];

  return (
    <div className="space-y-5">
      {/* Controls & Filters */}
      <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Award className="w-4 h-4 text-prism" />
              My Stats · {profile?.focusIgn ?? "Player Profile"}
              {profile?.focusPlayerId && (
                <span
                  className="text-[11px] font-mono font-normal text-[#6c7382] px-1.5 py-0.5 rounded bg-[#08090a] border border-white/[0.08]"
                  title={`Permanent CODM UID: ${profile.focusPlayerId}`}
                >
                  UID …{profile.focusPlayerId.slice(-6)}
                </span>
              )}
              {canEditFocusedAlias && profile?.focusPlayerId && (
                <button
                  type="button"
                  onClick={() => setAliasModalOpen(true)}
                  className="text-[11px] font-normal px-2 py-0.5 rounded border border-white/10 bg-[#171a1f] text-[#a0a6b2] hover:text-[#f4f5f7] transition-colors"
                >
                  Edit IGN
                </button>
              )}
            </h1>
            <p className="text-xs text-slate-400">
              Multi-match personal profile, lobby percentile gaps, Hardpoint &amp; S&amp;D funnels, and stat progression
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            {refreshing && !loading && <UpdatingBadge />}
            {profile && profile.totals.maps > 0 && (
              <button
                type="button"
                onClick={() => downloadPlayerStatsXlsx(profile)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-prism/40 bg-prism/15 text-prism-hi hover:bg-prism/25 font-medium"
              >
                <Download className="w-3.5 h-3.5" />
                Export Excel (.xlsx)
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2 text-xs">
          <div className="lg:col-span-2">
            <label className="block text-[11px] text-slate-400 mb-1">Focus Player</label>
            <PrismSelect
              aria-label="Focus Player"
              value={playerId}
              onChange={(e) => setPlayerId(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
            >
              {(profile?.availablePlayers ?? []).length === 0 ? (
                <option value="">Auto (Top POV)</option>
              ) : (
                (profile?.availablePlayers ?? []).map((p) => (
                  <option key={p.playerId} value={p.playerId}>
                    {p.ign} ({p.matches} maps{p.povMatches > 0 ? ` · ${p.povMatches} POV` : ""})
                  </option>
                ))
              )}
            </PrismSelect>
          </div>

          <div className="flex items-end">
            <span className="inline-flex items-center px-2.5 py-1.5 rounded border border-prism/35 bg-prism/10 text-prism-hi font-medium text-[11px]">
              Custom Scrims Only
            </span>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Map</label>
            <PrismSelect
              aria-label="Filter by map"
              value={mapId}
              onChange={(e) => setMapId(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Maps</option>
              {mapOptions.map((m) => (
                <option key={m.mapId} value={String(m.mapId)}>
                  {m.mapName}
                </option>
              ))}
            </PrismSelect>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Mode</label>
            <PrismSelect
              aria-label="Filter by mode"
              value={mode}
              onChange={(e) => setMode(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Modes</option>
              <option value="hardpoint">Hardpoint</option>
              <option value="snd">S&amp;D</option>
              <option value="control">Control</option>
            </PrismSelect>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Last N Maps</label>
            <PrismSelect
              aria-label="Last N maps"
              value={lastN}
              onChange={(e) => setLastN(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
            >
              <option value="">All History</option>
              <option value="5">Last 5</option>
              <option value="10">Last 10</option>
              <option value="15">Last 15</option>
              <option value="30">Last 30</option>
            </PrismSelect>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Team / Roster</label>
            <PrismSelect
              aria-label="Team or roster"
              value={teamTag}
              onChange={(e) => setTeamTag(e.target.value)}
              className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
            >
              <option value="">All Rosters</option>
              {rosters.map((r) => (
                <option key={r.id} value={`roster:${r.id}`}>
                  Roster: {r.name}
                </option>
              ))}
              {teams.map((tm) => (
                <option key={tm} value={tm}>
                  {tm}
                </option>
              ))}
            </PrismSelect>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
          <label className="inline-flex items-center gap-1.5">
            Stats from
            <PrismDatePicker
              value={fromDate}
              sheetTitle="Stats from"
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-slate-200 min-w-[126px]"
            />
          </label>
          <label className="inline-flex items-center gap-1.5">
            to
            <PrismDatePicker
              value={toDate}
              sheetTitle="Stats to"
              onChange={(e) => setToDate(e.target.value)}
              className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-slate-200 min-w-[126px]"
            />
          </label>
          {(mapId || mode || lastN || teamTag || fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setMapId("");
                setMode("");
                setLastN("");
                setTeamTag("");
                setFromDate("");
                setToDate("");
              }}
              className="px-2 py-1 rounded border border-white/[0.08] bg-[#08090a] text-slate-300 hover:text-white"
            >
              Clear filters
            </button>
          )}
        </div>
      </div>

      {toastMsg && (
        <div className="rounded-md border border-prism/40 bg-prism/15 px-3 py-2 text-xs text-prism-hi flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <InlineErrorBanner message={errorMsg} onRetry={loadStats} onDismiss={() => setErrorMsg(null)} />
      )}

      {loading && !profile ? (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-20 rounded-lg" />
          ))}
        </div>
      ) : !profile || !t || t.maps === 0 ? (
        <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-8 text-center text-xs text-slate-400">
          No match telemetry found for the selected filters.
        </div>
      ) : (
        <>
          {/* Strengths vs Habits to Fix executive summary */}
          <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#f4f5f7]">Strengths to keep</h2>
                <span className="text-[11px] font-mono text-prism">vs team avg</span>
              </div>
              {profile.standouts.strengths.length === 0 ? (
                <div className="rounded-md border border-white/[0.06] bg-[#08090a] px-3 py-2.5 text-xs text-[#6c7382]">
                  Play at least {profile.standouts.minMaps} shared maps to surface standout strengths.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {profile.standouts.strengths.slice(0, 3).map((s) => (
                    <div
                      key={s.id}
                      className="rounded-md border border-prism/20 bg-[#08090a] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[#f4f5f7] truncate">{s.label}</div>
                        <div className="text-[11px] text-[#6c7382]">
                          Rank #{s.rank}/{s.totalPeers} · team {s.teamMeanFormatted}
                        </div>
                      </div>
                      <span className="font-mono tabular-nums font-semibold text-prism-soft shrink-0">
                        {s.formatted}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#f4f5f7]">Habits to fix</h2>
                <span className="text-[11px] font-mono text-amber-300">top priorities</span>
              </div>
              {profile.standouts.toWorkOn.length === 0 ? (
                <div className="rounded-md border border-white/[0.06] bg-[#08090a] px-3 py-2.5 text-xs text-[#6c7382]">
                  No major trailing outliers against your teammates right now.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {profile.standouts.toWorkOn.slice(0, 3).map((w) => (
                    <div
                      key={w.id}
                      className="rounded-md border border-amber-500/20 bg-[#08090a] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[#f4f5f7] truncate">{w.label}</div>
                        <div className="text-[11px] text-[#6c7382]">
                          Rank #{w.rank}/{w.totalPeers} · team {w.teamMeanFormatted}
                        </div>
                      </div>
                      <span className="font-mono tabular-nums font-semibold text-amber-300 shrink-0">
                        {w.formatted}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 6 KPI Tiles */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              {
                label: "Win Rate",
                value: `${t.winRatePct.toFixed(0)}%`,
                sub: `${t.wins}W – ${t.losses}L (${t.maps} maps)`,
                rank: null,
              },
              {
                label: "K / D",
                value: t.kd.toFixed(2),
                sub: `${t.kills}K / ${t.deaths}D / ${t.assists}A`,
                rank: kdRank,
              },
              {
                label: "Match Rating",
                value: t.rating.toFixed(2),
                sub: `${t.teamKillSharePct.toFixed(0)}% team kill share`,
                rank: ratingRank,
              },
              {
                label: "Dmg / Map",
                value: `${Math.round(t.dmgPerMap)}`,
                sub: `${t.shareOfTeamDamagePct.toFixed(0)}% of team dmg · ${Math.round(t.dmgPerKill)} / kill`,
                rank: profile.teamRanks["dmgPerMap"],
              },
              {
                label: "Shots Hit / Map",
                value: t.shotsHitPerMap.toFixed(1),
                sub: `${t.headshotPct.toFixed(1)}% headshots (of hits)`,
                rank: profile.teamRanks["headshotPct"],
              },
              {
                label: "Avg Alive / Life",
                value: `${t.avgAliveSecPerLife.toFixed(1)}s`,
                sub: `${t.tradesPerMap.toFixed(1)} trades/map`,
                rank: profile.teamRanks["tradesPerMap"],
              },
            ].map((k) => (
              <div key={k.label} className="rounded-lg border border-white/[0.08] bg-[#101214] p-3">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>{k.label}</span>
                  {k.rank && k.rank.totalPeers > 1 && (
                    <span className="px-1.5 py-0.5 rounded bg-prism/15 text-prism-soft font-mono text-[10px]">
                      #{k.rank.rank}/{k.rank.totalPeers}
                    </span>
                  )}
                </div>
                <div className="text-xl font-bold tabular-nums text-slate-100 mt-0.5">{k.value}</div>
                <div className="text-[11px] text-slate-500 mt-0.5 truncate">{k.sub}</div>
              </div>
            ))}
          </div>

          {profile.mechanics && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              {[
                { label: "Slides / Map", value: profile.mechanics.slidesPerMap.toFixed(1) },
                { label: "Jumps / Map", value: profile.mechanics.jumpsPerMap.toFixed(1) },
                { label: "Prones / Map", value: profile.mechanics.pronesPerMap.toFixed(1) },
                {
                  label: "Avg Bullets / Kill",
                  value:
                    profile.mechanics.avgBulletsToKill !== null
                      ? profile.mechanics.avgBulletsToKill.toFixed(2)
                      : "—",
                },
                {
                  label: "Avg TTK",
                  value:
                    profile.mechanics.avgTtkMs !== null
                      ? `${Math.round(profile.mechanics.avgTtkMs)} ms`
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

          {/* Strengths / To Work On + You Against Your Lobbies */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-prism" />
                  Team Role Comparison ({profile.standouts.strengths.length + profile.standouts.toWorkOn.length} metrics)
                </h2>
              </div>
              <p className="text-[11px] text-slate-400">{profile.standouts.note}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-prism-soft">Strengths vs Team</div>
                  {profile.standouts.strengths.length === 0 ? (
                    <div className="text-[11px] text-slate-500">Need &ge;{profile.standouts.minMaps} shared maps</div>
                  ) : (
                    profile.standouts.strengths.map((s) => (
                      <div key={s.id} className="rounded bg-[#08090a] border border-prism/25 p-2 text-[11px]">
                        <div className="flex justify-between font-medium text-slate-100">
                          <span>{s.label}</span>
                          <span className="font-mono text-prism-soft">{s.formatted}</span>
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          Rank #{s.rank}/{s.totalPeers} · team {s.teamMeanFormatted}
                        </div>
                      </div>
                    ))
                  )}
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-amber-300">To Work On</div>
                  {profile.standouts.toWorkOn.length === 0 ? (
                    <div className="text-[11px] text-slate-500">No trailing peer outliers</div>
                  ) : (
                    profile.standouts.toWorkOn.map((w) => (
                      <div key={w.id} className="rounded bg-[#08090a] border border-amber-500/25 p-2 text-[11px]">
                        <div className="flex justify-between font-medium text-slate-100">
                          <span>{w.label}</span>
                          <span className="font-mono text-amber-300">{w.formatted}</span>
                        </div>
                        <div className="text-slate-500 mt-0.5">
                          Rank #{w.rank}/{w.totalPeers} · team {w.teamMeanFormatted}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div className="lg:col-span-7 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                  <Target className="w-4 h-4 text-amber-400" />
                  You Against Your Lobbies ({profile.youVsLobbies.mapsCompared} maps)
                </h2>
              </div>

              {(profile.youVsLobbies.biggestGap || profile.youVsLobbies.ahead) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  {profile.youVsLobbies.biggestGap && (
                    <div className="rounded border border-rose-500/30 bg-rose-500/[0.06] p-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-rose-300 font-semibold">
                          Biggest Gap
                        </div>
                        <div className="font-medium text-slate-100 mt-0.5">
                          {profile.youVsLobbies.biggestGap.label}:{" "}
                          <span className="font-mono">
                            {profile.youVsLobbies.biggestGap.mine.toFixed(1)}
                            {profile.youVsLobbies.biggestGap.unit}
                          </span>{" "}
                          <span className="text-slate-400 text-[11px]">
                            vs {profile.youVsLobbies.biggestGap.lobby.toFixed(1)}
                            {profile.youVsLobbies.biggestGap.unit}
                          </span>
                        </div>
                      </div>
                      {profile.youVsLobbies.biggestGap.metricKey && (
                        <button
                          type="button"
                          disabled={Boolean(savedObjMetrics[profile.youVsLobbies.biggestGap.metricKey])}
                          onClick={() =>
                            handleMakeObjective(
                              profile.youVsLobbies.biggestGap!.metricKey!,
                              `Close ${profile.youVsLobbies.biggestGap!.label} gap`,
                            )
                          }
                          className="shrink-0 px-2 py-1 rounded border border-rose-400/50 bg-rose-500/20 text-[11px] text-rose-100 hover:bg-rose-500/30 disabled:opacity-50"
                        >
                          {savedObjMetrics[profile.youVsLobbies.biggestGap.metricKey]
                            ? "Added ✓"
                            : "Make it an objective"}
                        </button>
                      )}
                    </div>
                  )}
                  {profile.youVsLobbies.ahead && (
                    <div className="rounded border border-prism/30 bg-prism/[0.06] p-2.5">
                      <div className="text-[10px] uppercase tracking-wide text-prism-soft font-semibold">
                        Where You Are Ahead
                      </div>
                      <div className="font-medium text-slate-100 mt-0.5">
                        {profile.youVsLobbies.ahead.label}:{" "}
                        <span className="font-mono text-prism-soft">
                          {profile.youVsLobbies.ahead.mine.toFixed(1)}
                          {profile.youVsLobbies.ahead.unit}
                        </span>{" "}
                        <span className="text-slate-400 text-[11px]">
                          vs {profile.youVsLobbies.ahead.lobby.toFixed(1)}
                          {profile.youVsLobbies.ahead.unit}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="sm:hidden divide-y divide-white/[0.06] text-[11px]">
                {profile.youVsLobbies.rows.map((r) => {
                  const diff = r.rawDiff ?? Math.round((r.mine - r.lobby) * 100) / 100;
                  const favorable = r.hiBetter ? diff >= 0 : diff <= 0;
                  return (
                    <div key={r.key} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-slate-200 font-medium">{r.label}</div>
                        <div className="font-mono tabular-nums text-slate-400">
                          You {r.mine.toFixed(1)}{r.unit} · Avg {r.lobby.toFixed(1)}{r.unit}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`font-mono tabular-nums ${favorable ? "text-prism-soft" : "text-rose-300"}`}>
                          {diff >= 0 ? "+" : ""}{diff.toFixed(1)}{r.unit}
                        </span>
                        {r.metricKey && (
                          <button
                            type="button"
                            onClick={() => handleMakeObjective(r.metricKey!)}
                            className="h-8 px-2 rounded border border-white/[0.1] bg-[#08090a] text-[11px] text-slate-300"
                          >
                            Goal
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-[11px] text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/[0.08] text-slate-400">
                      <th className="py-1.5 pr-2">Metric</th>
                      <th className="py-1.5 px-2 text-right">Yours</th>
                      <th className="py-1.5 px-2 text-right">Lobby Avg</th>
                      <th className="py-1.5 px-2 text-right">Edge</th>
                      <th className="py-1.5 pl-2 text-right">Goal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.youVsLobbies.rows.map((r) => {
                      const diff = r.rawDiff ?? Math.round((r.mine - r.lobby) * 100) / 100;
                      const favorable = r.hiBetter ? diff >= 0 : diff <= 0;
                      return (
                        <tr key={r.key} className="border-b border-white/[0.05]">
                          <td className="py-1.5 pr-2 text-slate-200 font-medium">{r.label}</td>
                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-slate-100">
                            {r.mine.toFixed(1)}
                            {r.unit}
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-slate-400">
                            {r.lobby.toFixed(1)}
                            {r.unit}
                          </td>
                          <td
                            className={`py-1.5 px-2 text-right font-mono tabular-nums ${
                              favorable ? "text-prism-soft" : "text-rose-300"
                            }`}
                          >
                            {diff >= 0 ? "+" : ""}
                            {diff.toFixed(1)}
                            {r.unit}
                          </td>
                          <td className="py-1.5 pl-2 text-right">
                            {r.metricKey && (
                              <button
                                type="button"
                                onClick={() => handleMakeObjective(r.metricKey!)}
                                className="px-1.5 py-0.5 rounded border border-white/[0.1] bg-[#08090a] text-[10px] text-slate-300 hover:border-prism hover:text-prism-hi"
                              >
                                {savedObjMetrics[r.metricKey] ? "Saved" : "+ Goal"}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Hardpoint Funnel & Round Modes Funnel */}
          {(profile.hardpointFunnel || profile.roundModesFunnel) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {profile.hardpointFunnel && (
                <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
                  <h2 className="text-xs font-semibold text-sky-300 flex items-center gap-1.5">
                    <Target className="w-4 h-4" />
                    Hardpoint Objective &amp; Rotation Funnel ({profile.hardpointFunnel.maps} HP maps)
                  </h2>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    {[
                      ["Hill Time / Map", `${profile.hardpointFunnel.hillTimeSecPerMap.toFixed(0)}s`],
                      ["Team Hill Share", `${profile.hardpointFunnel.teamHillSharePct.toFixed(1)}%`],
                      ["Late Rotations", `${profile.hardpointFunnel.lateRotationsPct.toFixed(1)}%`],
                      ["Died Rotating", `${profile.hardpointFunnel.diedRotatingPct.toFixed(1)}%`],
                      ["Obj Kills / Map", profile.hardpointFunnel.objKillsPerMap.toFixed(1)],
                      ["Spawn Deaths / Map", profile.hardpointFunnel.spawnKilledPerMap.toFixed(1)],
                      ["On / Edge 8m", `${profile.hardpointFunnel.onPct.toFixed(0)}% / ${profile.hardpointFunnel.edgePct.toFixed(0)}%`],
                      ["Contested / Map", `${profile.hardpointFunnel.contestedSecPerMap.toFixed(1)}s`],
                    ].map(([lbl, val]) => (
                      <div key={lbl} className="rounded bg-[#08090a] p-2">
                        <div className="text-[10px] text-slate-400">{lbl}</div>
                        <div className="font-mono font-semibold text-slate-100 mt-0.5 tabular-nums">{val}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {profile.roundModesFunnel && (
                <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
                  <h2 className="text-xs font-semibold text-purple-300 flex items-center gap-1.5">
                    <Shield className="w-4 h-4" />
                    S&amp;D &amp; Control Round Funnel ({profile.roundModesFunnel.sndMaps} S&amp;D · {profile.roundModesFunnel.ctrlMaps} Ctrl)
                  </h2>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    {[
                      ["Opening Duel W–L", `${profile.roundModesFunnel.firstKills}–${profile.roundModesFunnel.firstDeaths} (${profile.roundModesFunnel.firstDuelWinPct.toFixed(0)}%)`],
                      ["Round Survival", `${profile.roundModesFunnel.survivalPct.toFixed(1)}%`],
                      ["S&D ADR", profile.roundModesFunnel.sndAdr !== null ? Math.round(profile.roundModesFunnel.sndAdr) : "—"],
                      ["Plants / Defuses", `${profile.roundModesFunnel.plants} / ${profile.roundModesFunnel.defuses}`],
                      ["Clutches Won", `${profile.roundModesFunnel.clutchesWon}/${profile.roundModesFunnel.clutchesTotal}`],
                      ["Control Caps", `${profile.roundModesFunnel.controlZoneCaps}`],
                      ["Ctrl Lives / Map", profile.roundModesFunnel.controlLivesUsedPerMap !== null ? profile.roundModesFunnel.controlLivesUsedPerMap.toFixed(1) : "—"],
                      ["Rounds Logged", `${profile.roundModesFunnel.rounds}`],
                    ].map(([lbl, val]) => (
                      <div key={lbl} className="rounded bg-[#08090a] p-2">
                        <div className="text-[10px] text-slate-400">{lbl}</div>
                        <div className="font-mono font-semibold text-slate-100 mt-0.5 tabular-nums">{val}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* K/D Map After Map SVG Line Chart */}
          {profile.mapSeries.length > 0 && (
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-prism" />
                  K/D Map After Map ({profile.mapSeries.length} maps)
                </h2>
                <span className="text-[11px] text-slate-400">Dashed line = 1.00 K/D · Teal dot = Win · Rose dot = Loss</span>
              </div>
              {(() => {
                const pts = profile.mapSeries;
                const W = 760;
                const H = 160;
                const padL = 34;
                const padR = 16;
                const padT = 14;
                const padB = 26;
                const maxKd = Math.max(2, ...pts.map((p) => p.kd));
                const xFor = (i: number) =>
                  pts.length === 1
                    ? (W - padL - padR) / 2 + padL
                    : padL + (i / (pts.length - 1)) * (W - padL - padR);
                const yFor = (val: number) =>
                  padT + (1 - Math.min(maxKd, Math.max(0, val)) / maxKd) * (H - padT - padB);
                const pathD = pts
                  .map((p, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(p.kd).toFixed(1)}`)
                  .join(" ");
                const yOne = yFor(1);

                return (
                  <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-40">
                    <line
                      x1={padL}
                      y1={yOne}
                      x2={W - padR}
                      y2={yOne}
                      stroke="rgba(148,163,184,0.35)"
                      strokeDasharray="4 3"
                    />
                    <text x={4} y={yOne + 3} fontSize="10" fill="#94a3b8">
                      1.0
                    </text>
                    <text x={4} y={padT + 8} fontSize="10" fill="#64748b">
                      {maxKd.toFixed(1)}
                    </text>
                    <path d={pathD} fill="none" stroke="#d4ff3b" strokeWidth={2} />
                    {pts.map((p, i) => {
                      const cx = xFor(i);
                      const cy = yFor(p.kd);
                      return (
                        <g key={`${p.replayId}-${i}`}>
                          <circle
                            cx={cx}
                            cy={cy}
                            r={4}
                            fill={p.won ? "#d4ff3b" : "#f43f5e"}
                            stroke="#08090a"
                            strokeWidth={1.5}
                          >
                            <title>{`${p.dateLabel} ${p.mapName} (${p.mode}) vs ${p.opponent}: ${p.kills}/${p.deaths} (${p.kd.toFixed(2)} K/D) · Rating ${p.rating.toFixed(2)}`}</title>
                          </circle>
                          {(pts.length <= 16 || i % Math.ceil(pts.length / 12) === 0) && (
                            <text x={cx} y={H - 6} textAnchor="middle" fontSize="9" fill="#64748b">
                              {p.dateLabel}
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </svg>
                );
              })()}
            </div>
          )}

          {/* By Mode & By Map Breakdowns */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2.5">
              <h2 className="text-xs font-semibold text-slate-100">By Mode</h2>
              <div className="sm:hidden divide-y divide-white/[0.06] text-[11px]">
                {profile.byMode.map((m) => (
                  <div key={m.mode} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-100">{m.modeLabel}</div>
                      <div className="text-slate-400 font-mono tabular-nums">
                        {m.matches}m · FK–FD {m.firstKills}–{m.firstDeaths}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-prism-soft">{m.winRatePct.toFixed(0)}% W</div>
                      <div className="text-slate-200">{m.kd.toFixed(2)} K/D</div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/[0.08] text-slate-400 text-[11px]">
                      <th className="py-1.5 pr-2">Mode</th>
                      <th className="py-1.5 px-2 text-right">Maps</th>
                      <th className="py-1.5 px-2 text-right">Win%</th>
                      <th className="py-1.5 px-2 text-right">K/D</th>
                      <th className="py-1.5 px-2 text-right">K/Map</th>
                      <th className="py-1.5 pl-2 text-right">FK–FD</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.byMode.map((m) => (
                      <tr key={m.mode} className="border-b border-white/[0.05]">
                        <td className="py-1.5 pr-2 font-medium text-slate-100">{m.modeLabel}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">{m.matches}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums text-prism-soft">
                          {m.winRatePct.toFixed(0)}%
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">{m.kd.toFixed(2)}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">{m.killsPerMap.toFixed(1)}</td>
                        <td className="py-1.5 pl-2 text-right font-mono tabular-nums text-slate-400">
                          {m.firstKills}–{m.firstDeaths}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-2.5">
              <h2 className="text-xs font-semibold text-slate-100">By Map (Tap row to filter Spot Map)</h2>
              <div className="sm:hidden divide-y divide-white/[0.06] max-h-64 overflow-y-auto text-[11px]">
                {profile.byMap.map((m) => (
                  <button
                    key={`${m.mapId}-${m.mode}`}
                    type="button"
                    onClick={() => setMapId(String(m.mapId))}
                    className="w-full py-2 flex items-center justify-between gap-2 text-left active:bg-white/[0.04]"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-prism-hi truncate">{m.mapName}</div>
                      <div className="text-slate-400">{m.mode} · {m.matches}m · {m.trades} trd</div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-slate-100">{m.winRatePct.toFixed(0)}% W</div>
                      <div className="text-slate-300">{m.kd.toFixed(2)} K/D</div>
                    </div>
                  </button>
                ))}
              </div>
              <div className="hidden sm:block overflow-x-auto max-h-64 overflow-y-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/[0.08] text-slate-400 text-[11px]">
                      <th className="py-1.5 pr-2">Map</th>
                      <th className="py-1.5 px-2">Mode</th>
                      <th className="py-1.5 px-2 text-right">Maps</th>
                      <th className="py-1.5 px-2 text-right">Win%</th>
                      <th className="py-1.5 px-2 text-right">K/D</th>
                      <th className="py-1.5 pl-2 text-right">Trades</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.byMap.map((m) => (
                      <tr
                        key={`${m.mapId}-${m.mode}`}
                        onClick={() => setMapId(String(m.mapId))}
                        className="border-b border-white/[0.05] hover:bg-white/[0.04] cursor-pointer"
                      >
                        <td className="py-1.5 pr-2 font-medium text-prism-hi">{m.mapName}</td>
                        <td className="py-1.5 px-2 text-slate-400">{m.mode}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">{m.matches}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">{m.winRatePct.toFixed(0)}%</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">{m.kd.toFixed(2)}</td>
                        <td className="py-1.5 pl-2 text-right font-mono tabular-nums">{m.trades}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Weapons, Utility & Operator Skills / Streaks */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                  <Crosshair className="w-4 h-4 text-prism" />
                  Weapons &amp; Equipment (0x06 Shots Hit + HS %)
                </h2>
                <span className="text-[11px] text-slate-400">
                  Trophy intercepts: <strong className="text-prism-soft">{profile.weaponsAndEquipment.trophyStopsTotal}</strong>
                </span>
              </div>
              {profile.weaponsAndEquipment.categoryBars.length > 0 && (
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {profile.weaponsAndEquipment.categoryBars.map((c) => (
                    <span key={c.category} className="px-2 py-0.5 rounded bg-[#08090a] border border-white/[0.06] text-slate-300">
                      {c.category}: <strong className="text-slate-100">{c.kills}K</strong> ({c.sharePct.toFixed(0)}%)
                    </span>
                  ))}
                </div>
              )}
              <div className="sm:hidden divide-y divide-white/[0.06] max-h-56 overflow-y-auto text-[11px]">
                {profile.weaponsAndEquipment.perWeaponTable.slice(0, 14).map((w) => (
                  <div key={w.weaponId} className="py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-100 truncate">{w.name}</div>
                      <div className="text-slate-400">{w.category} · {w.shotsHit} hits · {w.headshotPct.toFixed(1)}% HS</div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-prism-soft">{w.kills}K / <span className="text-rose-300">{w.deathsFromWeapon}D</span></div>
                      <div className="text-slate-400">{Math.round(w.weaponDamage)} dmg</div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden sm:block overflow-x-auto max-h-56 overflow-y-auto">
                <table className="w-full text-[11px] text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/[0.08] text-slate-400">
                      <th className="py-1.5 pr-2">Weapon</th>
                      <th className="py-1.5 px-2">Type</th>
                      <th className="py-1.5 px-2 text-right">Kills</th>
                      <th className="py-1.5 px-2 text-right">Killed By</th>
                      <th className="py-1.5 px-2 text-right">Shots Hit</th>
                      <th className="py-1.5 px-2 text-right">HS %</th>
                      <th className="py-1.5 pl-2 text-right">Dmg</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.weaponsAndEquipment.perWeaponTable.slice(0, 14).map((w) => (
                      <tr key={w.weaponId} className="border-b border-white/[0.05]">
                        <td className="py-1.5 pr-2 font-medium text-slate-100">{w.name}</td>
                        <td className="py-1.5 px-2 text-slate-400">{w.category}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums text-prism-soft">{w.kills}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums text-rose-300">{w.deathsFromWeapon}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">{w.shotsHit}</td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums">{w.headshotPct.toFixed(1)}%</td>
                        <td className="py-1.5 pl-2 text-right font-mono tabular-nums">{Math.round(w.weaponDamage)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px] pt-1">
                <div className="rounded bg-[#08090a] p-2">
                  <div className="text-slate-400 font-medium">Lethals ({profile.weaponsAndEquipment.lethalSummary.throwsPerMap.toFixed(1)}/map)</div>
                  <div className="text-slate-200 font-mono mt-0.5">
                    {profile.weaponsAndEquipment.lethalSummary.directPct.toFixed(0)}% direct ·{" "}
                    {profile.weaponsAndEquipment.lethalSummary.pressurePct.toFixed(0)}% pressure ·{" "}
                    {profile.weaponsAndEquipment.lethalSummary.voidPct.toFixed(0)}% void ({profile.weaponsAndEquipment.lethalSummary.kills}K)
                  </div>
                </div>
                <div className="rounded bg-[#08090a] p-2">
                  <div className="text-slate-400 font-medium">Tacticals ({profile.weaponsAndEquipment.tacticalSummary.throwsPerMap.toFixed(1)}/map)</div>
                  <div className="text-slate-200 font-mono mt-0.5">
                    {profile.weaponsAndEquipment.tacticalSummary.directPct.toFixed(0)}% direct ·{" "}
                    {profile.weaponsAndEquipment.tacticalSummary.pressurePct.toFixed(0)}% pressure ·{" "}
                    {profile.weaponsAndEquipment.tacticalSummary.voidPct.toFixed(0)}% void
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
              <h2 className="text-xs font-semibold text-slate-100">Operator Skills, Streaks &amp; Fights</h2>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {[
                  ["Skills Used / Map", `${profile.skillsAndStreaks.skillUsesPerMap.toFixed(2)} (${profile.skillsAndStreaks.skillActivations})`],
                  ["Kills / Skill Use", `${profile.skillsAndStreaks.killsPerSkillUse.toFixed(2)} (${profile.skillsAndStreaks.usefulSkillPct.toFixed(0)}% value)`],
                  ["Streaks Used / Map", `${profile.skillsAndStreaks.streaksPerMap.toFixed(2)} (${profile.skillsAndStreaks.streakKills}K)`],
                  ["No-Gun Deaths", `${profile.skillsAndStreaks.noGunCount} (${profile.skillsAndStreaks.noGunDeathPct.toFixed(1)}%)`],
                ].map(([lbl, val]) => (
                  <div key={lbl} className="rounded bg-[#08090a] p-2">
                    <div className="text-[10px] text-slate-400">{lbl}</div>
                    <div className="font-mono font-semibold text-slate-100 mt-0.5 tabular-nums">{val}</div>
                  </div>
                ))}
              </div>
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] font-medium text-slate-300">Gunfight Distance W–L</div>
                {(
                  [
                    ["Close <10m", profile.fights.duels["<10m"]],
                    ["Mid 10–25m", profile.fights.duels["10-25m"]],
                    ["Long >25m", profile.fights.duels[">25m"]],
                  ] as const
                ).map(([lbl, rec]) => {
                  const tot = rec.wins + rec.losses;
                  const pct = tot > 0 ? Math.round((rec.wins / tot) * 100) : 0;
                  return (
                    <div key={lbl} className="flex items-center justify-between text-[11px] font-mono bg-[#08090a] px-2.5 py-1.5 rounded">
                      <span className="text-slate-300 font-sans">{lbl}</span>
                      <span>
                        {rec.wins}W – {rec.losses}L{" "}
                        <strong className={pct >= 52 ? "text-prism-soft" : "text-amber-300"}>
                          ({tot > 0 ? `${pct}%` : "—"})
                        </strong>
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="text-[11px] text-slate-400 flex flex-wrap gap-3 pt-1">
                <span>
                  Caught sprinting: <strong className="text-slate-200">{profile.fights.caughtSprintingPct.toFixed(1)}%</strong>
                  {profile.fights.lobbySprintPct !== null ? ` (lobby ${profile.fights.lobbySprintPct.toFixed(1)}%)` : ""}
                </span>
                <span>
                  Died alone: <strong className="text-slate-200">{profile.fights.diedAlonePct.toFixed(1)}%</strong>
                  {profile.fights.lobbyIsoPct !== null ? ` (lobby ${profile.fights.lobbyIsoPct.toFixed(1)}%)` : ""}
                </span>
              </div>
            </div>
          </div>

          {/* Progression on One Stat + Form Over Time */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-prism" />
                  Progression on One Stat
                </h2>
                <PrismSelect
                  aria-label="Progression stat"
                  value={progressionMetric}
                  onChange={(e) => setProgressionMetric(e.target.value as ObjectiveMetricKey)}
                  className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-[11px] text-slate-200"
                >
                  {Object.values(OBJECTIVE_METRIC_DEFS).map((def) => (
                    <option key={def.key} value={def.key}>
                      {def.label}
                    </option>
                  ))}
                </PrismSelect>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="px-2 py-0.5 rounded bg-[#08090a] border border-white/[0.08] text-slate-300">
                  Confidence:{" "}
                  <strong className="text-prism-soft">
                    {profile.progression.confidence === "solid"
                      ? "Solid"
                      : profile.progression.confidence === "to_confirm"
                        ? "To Confirm"
                        : "First Lead"}
                  </strong>
                </span>
                {profile.progression.beforeAvg !== null && (
                  <span className="text-slate-400">
                    Before: <strong className="text-slate-200 font-mono">{profile.progression.beforeAvg}{profile.progression.unit}</strong> ({profile.progression.beforeCount})
                  </span>
                )}
                {profile.progression.afterAvg !== null && (
                  <span className="text-slate-400">
                    After: <strong className="text-prism-soft font-mono">{profile.progression.afterAvg}{profile.progression.unit}</strong> ({profile.progression.afterCount})
                  </span>
                )}
                {profile.progression.targetValue !== null && (
                  <span className="text-amber-300 font-mono">
                    Target {profile.progression.comparator === "lte" ? "<=" : ">="} {profile.progression.targetValue}{profile.progression.unit}
                  </span>
                )}
              </div>
              {profile.progression.points.length > 0 && (() => {
                const pts = profile.progression.points;
                const W = 480;
                const H = 120;
                const maxV = Math.max(1, profile.progression.targetValue ?? 0, ...pts.map((p) => p.value));
                const xFor = (i: number) =>
                  pts.length === 1 ? W / 2 : 24 + (i / (pts.length - 1)) * (W - 48);
                const yFor = (v: number) => 12 + (1 - Math.max(0, v) / maxV) * (H - 28);
                const pathD = pts
                  .map((p, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(p.value).toFixed(1)}`)
                  .join(" ");
                return (
                  <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-32">
                    {profile.progression.targetValue !== null && (
                      <line
                        x1={20}
                        y1={yFor(profile.progression.targetValue)}
                        x2={W - 12}
                        y2={yFor(profile.progression.targetValue)}
                        stroke="#f59e0b"
                        strokeDasharray="4 3"
                      />
                    )}
                    <path d={pathD} fill="none" stroke="#38bdf8" strokeWidth={2} />
                    {pts.map((p, i) => (
                      <circle
                        key={`${p.replayId}-${i}`}
                        cx={xFor(i)}
                        cy={yFor(p.value)}
                        r={3.5}
                        fill={p.isAfterObjective ? "#d4ff3b" : "#94a3b8"}
                      >
                        <title>{`${p.dateLabel} ${p.mapName}: ${p.value}${profile.progression.unit}`}</title>
                      </circle>
                    ))}
                  </svg>
                );
              })()}
            </div>

            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
              <h2 className="text-xs font-semibold text-slate-100">Form Over Time (Performance × Mental)</h2>
              {profile.formOverTime.sessions.length === 0 ? (
                <div className="text-xs text-slate-500">Not enough session dates yet.</div>
              ) : (
                <div className="space-y-2">
                  <div className="sm:hidden divide-y divide-white/[0.06] max-h-40 overflow-y-auto text-[11px]">
                    {profile.formOverTime.sessions.slice(-10).map((s) => (
                      <div key={s.date} className="py-1.5 flex items-center justify-between gap-2 font-mono tabular-nums">
                        <span className="font-sans text-slate-200">{s.dateLabel} · {s.maps}m</span>
                        <span className="text-prism-soft">{s.kd.toFixed(2)} K/D</span>
                        <span className="text-amber-300">{s.readiness !== null ? `${s.readiness.toFixed(1)}/10` : "—"}</span>
                      </div>
                    ))}
                  </div>
                  <div className="hidden sm:block overflow-x-auto max-h-40 overflow-y-auto">
                    <table className="w-full text-[11px] text-left border-collapse">
                      <thead>
                        <tr className="border-b border-white/[0.08] text-slate-400">
                          <th className="py-1 pr-2">Date</th>
                          <th className="py-1 px-2 text-right">Maps</th>
                          <th className="py-1 px-2 text-right">K/D</th>
                          <th className="py-1 px-2 text-right">Late%</th>
                          <th className="py-1 pl-2 text-right">Readiness</th>
                        </tr>
                      </thead>
                      <tbody>
                        {profile.formOverTime.sessions.slice(-10).map((s) => (
                          <tr key={s.date} className="border-b border-white/[0.05]">
                            <td className="py-1 pr-2 text-slate-200">{s.dateLabel}</td>
                            <td className="py-1 px-2 text-right font-mono">{s.maps}</td>
                            <td className="py-1 px-2 text-right font-mono text-prism-soft">{s.kd.toFixed(2)}</td>
                            <td className="py-1 px-2 text-right font-mono">{s.latePct !== null ? `${s.latePct.toFixed(0)}%` : "—"}</td>
                            <td className="py-1 pl-2 text-right font-mono text-amber-300">
                              {s.readiness !== null ? `${s.readiness.toFixed(1)}/10` : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {profile.formOverTime.mentalSplits.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      {profile.formOverTime.mentalSplits.map((sp) => (
                        <div key={sp.label} className="rounded bg-[#08090a] p-2">
                          <div className="text-slate-400 font-medium">{sp.label}</div>
                          <div className="font-mono text-slate-200 mt-0.5">
                            High: <strong className="text-prism-soft">{sp.goodKd.toFixed(2)}</strong> ({sp.goodN}) · Low:{" "}
                            <strong className="text-rose-300">{sp.badKd.toFixed(2)}</strong> ({sp.badN})
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Calibrated Spot Map (when single map is selected) */}
          {profile.spotMap && (
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                  <MapPin className="w-4 h-4 text-prism" />
                  Spot Map · {profile.spotMap.mapName} ({profile.spotMap.kills.length} kills · {profile.spotMap.deaths.length} deaths)
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  {(["both", "kills", "deaths"] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setSpotFilter(f)}
                      className={`px-2 py-0.5 rounded border capitalize ${
                        spotFilter === f
                          ? "bg-prism/20 border-prism/50 text-prism-hi"
                          : "bg-[#08090a] border-white/[0.08] text-slate-400"
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                  <label className="inline-flex items-center gap-1 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showSpotVectors}
                      onChange={(e) => setShowSpotVectors(e.target.checked)}
                    />
                    Line of fire
                  </label>
                </div>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-7 flex justify-center bg-[#08090a] rounded border border-white/[0.06] p-2">
                  <canvas
                    ref={spotCanvasRef}
                    width={640}
                    height={480}
                    className="max-w-full h-auto rounded"
                  />
                </div>
                <div className="lg:col-span-5 space-y-1.5 max-h-[480px] overflow-y-auto text-[11px]">
                  <div className="text-slate-400 font-medium mb-1">
                    Recent engagements ({profile.spotMap.kills.length + profile.spotMap.deaths.length})
                  </div>
                  {[
                    ...profile.spotMap.kills.map((e) => ({ ...e, kind: "kill" as const })),
                    ...profile.spotMap.deaths.map((e) => ({ ...e, kind: "death" as const })),
                  ]
                    .sort((a, b) => a.tMs - b.tMs)
                    .slice(0, 30)
                    .map((ev, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2 rounded bg-[#08090a] px-2.5 py-1.5 border border-white/[0.05]"
                      >
                        <span className={ev.kind === "kill" ? "text-prism-soft font-medium" : "text-rose-300 font-medium"}>
                          {ev.kind === "kill" ? `Killed ${ev.otherIgn}` : `Died to ${ev.otherIgn}`}
                        </span>
                        <span className="text-slate-400 truncate">
                          {ev.weaponName} · {formatClockMs(ev.tMs)}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          )}
        </>
      )}
      {profile?.focusPlayerId && (
        <PlayerAliasModal
          open={aliasModalOpen}
          playerUid={profile.focusPlayerId}
          currentIgn={profile.focusIgn}
          latestIgn={focusKnownPlayer?.latestIgn}
          allIgns={focusKnownPlayer?.allIgns ?? [profile.focusIgn]}
          aliasOverride={focusKnownPlayer?.aliasOverride}
          onClose={() => setAliasModalOpen(false)}
          onSaved={() => {
            void fetchKnownPlayers().then((res) => setKnownPlayers(res.players ?? []));
            void loadStats();
          }}
        />
      )}
    </div>
  );
};
