import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getTacticalMapById } from "@codm/maps";
import type { GameMode, ReplayRegion } from "@codm/replay-parser";
import {
  BarChart2,
  Cloud,
  Download,
  ExternalLink,
  FolderOpen,
  Play,
  Plus,
  RefreshCw,
  Smartphone,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  createScrim,
  DEFAULT_CODM_PACKAGE,
  deleteReplay,
  deleteScrim,
  exportBundle,
  fetchAdbStatus,
  fetchDriveStatus,
  fetchReplays,
  fetchScrims,
  importBundle,
  importLocalDriveSamples,
  patchReplay,
  SUPPORTED_CODM_PACKAGES,
  syncAdbReplays,
  syncRemoteDrive,
  uploadReplayFile,
  type AdbStatusResponse,
  type DriveStatusResponse,
  type ExportBundleV1,
  type ReplaySummary,
  type ScrimRecord,
  type SupportedCodmPackage,
} from "../lib/api";
import { formatDurationCompact, formatModeLabel } from "../lib/telemetry";

export interface LibraryPageProps {
  onOpenReplay: (replayId: string) => void;
  onOpenAnalysis?: (replayId: string) => void;
}

export const LibraryPage: React.FC<LibraryPageProps> = ({
  onOpenReplay,
  onOpenAnalysis,
}) => {
  const [replays, setReplays] = useState<ReplaySummary[]>([]);
  const [scrims, setScrims] = useState<ScrimRecord[]>([]);
  const [adbStatus, setAdbStatus] = useState<AdbStatusResponse | null>(null);
  const [driveStatus, setDriveStatus] = useState<DriveStatusResponse | null>(null);

  const [selectedPackage, setSelectedPackage] =
    useState<SupportedCodmPackage>(DEFAULT_CODM_PACKAGE);
  const [uploadRegion, setUploadRegion] = useState<"auto" | ReplayRegion>("auto");
  const [selectedScrimFilter, setSelectedScrimFilter] = useState<string>("");
  const [modeFilter, setModeFilter] = useState<"" | GameMode>("");
  const [roomTypeFilter, setRoomTypeFilter] = useState<"all" | "custom" | "ranked">("all");
  const [uploadScrimId, setUploadScrimId] = useState<string>("");
  const [includeTraining, setIncludeTraining] = useState<boolean>(false);

  const [importDrawerOpen, setImportDrawerOpen] = useState(false);
  const [newScrimName, setNewScrimName] = useState("");
  const [newScrimOpponent, setNewScrimOpponent] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bundleInputRef = useRef<HTMLInputElement | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const [repRes, scrimRes, adbRes, drvRes] = await Promise.all([
        fetchReplays({
          scrimId: selectedScrimFilter || undefined,
          mode: modeFilter || undefined,
          roomType: roomTypeFilter === "all" ? undefined : roomTypeFilter,
          includeTraining,
        }),
        fetchScrims(),
        fetchAdbStatus().catch(() => null),
        fetchDriveStatus().catch(() => null),
      ]);
      setReplays(repRes.replays);
      setScrims(scrimRes.scrims);
      if (adbRes) {
        setAdbStatus(adbRes);
        setSelectedPackage(adbRes.defaultPackage);
      }
      if (drvRes) setDriveStatus(drvRes);
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to load replay library",
      });
    }
  }, [selectedScrimFilter, modeFilter, roomTypeFilter, includeTraining]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const handleFilesUpload = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    setBusyAction("upload");
    setBanner(null);
    let uploaded = 0;
    let duplicates = 0;
    const errors: string[] = [];

    for (const file of arr) {
      try {
        const res = await uploadReplayFile(file, {
          region: uploadRegion === "auto" ? undefined : uploadRegion,
          scrimId: uploadScrimId || null,
        });
        if (res.duplicate) duplicates++;
        else uploaded++;
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    await refreshAll();
    setBusyAction(null);
    if (errors.length > 0) {
      setBanner({ kind: "err", text: errors.join(" | ") });
    } else {
      setBanner({
        kind: "ok",
        text: `Imported ${uploaded} replay(s) (${duplicates} duplicate skipped).`,
      });
      setImportDrawerOpen(false);
    }
  };

  const handleAdbSync = async () => {
    setBusyAction("adb");
    setBanner(null);
    try {
      const res = await syncAdbReplays({
        packageName: selectedPackage,
        scrimId: uploadScrimId || null,
      });
      await refreshAll();
      setBanner({
        kind: "ok",
        text: `ADB sync (${res.packageName}): found ${res.found}, imported ${res.imported}, duplicates ${res.duplicates}.`,
      });
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "ADB sync failed",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDriveImport = async () => {
    setBusyAction("drive");
    setBanner(null);
    try {
      const res = await importLocalDriveSamples({ scrimId: uploadScrimId || null });
      await refreshAll();
      setBanner({
        kind: "ok",
        text: `Drive/Samples import: found ${res.found}, imported ${res.imported}, duplicates ${res.duplicates}.`,
      });
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Drive sample import failed",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoteDriveSync = async () => {
    setBusyAction("drive-sync");
    setBanner(null);
    try {
      const res = await syncRemoteDrive({ scrimId: uploadScrimId || null });
      await refreshAll();
      setBanner({
        kind: "ok",
        text: `Live Drive sync: found ${res.found} .bin, imported ${res.imported}, duplicates ${res.duplicates}.`,
      });
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Live Google Drive sync failed",
      });
    } finally {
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
      });
      setNewScrimName("");
      setNewScrimOpponent("");
      await refreshAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportBundle = async () => {
    setBusyAction("export");
    try {
      const bundle = await exportBundle();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `codm-analytics-bundle-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBanner({ kind: "ok", text: "Exported portable JSON bundle." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportBundle = async (file: File) => {
    setBusyAction("import");
    try {
      const parsed = JSON.parse(await file.text()) as ExportBundleV1;
      const res = await importBundle(parsed);
      await refreshAll();
      setBanner({
        kind: "ok",
        text: `Imported bundle: ${res.imported.replays ?? 0} replays, ${res.imported.scrims ?? 0} scrims.`,
      });
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Import bundle failed",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const summaryStats = useMemo(() => {
    const nonTrain = replays.filter((r) => r.mode !== "training");
    let w = 0;
    let l = 0;
    for (const r of nonTrain) {
      if (r.finalScore[0] > r.finalScore[1]) w++;
      else if (r.finalScore[1] > r.finalScore[0]) l++;
    }
    const wr = nonTrain.length > 0 ? Math.round((w / nonTrain.length) * 100) : 0;
    return { count: replays.length, wins: w, losses: l, winRate: wr };
  }, [replays]);

  return (
    <div
      className="space-y-5"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
        setImportDrawerOpen(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files.length > 0) handleFilesUpload(e.dataTransfer.files);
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
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/10 bg-[#12161d] text-xs text-slate-300 hover:text-white"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setImportDrawerOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-rose-500 text-white text-xs font-medium hover:bg-rose-400"
          >
            {importDrawerOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            Import Replays
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-md border px-4 py-2.5 text-xs flex items-center justify-between ${
            banner.kind === "err"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
              : "border-teal-500/40 bg-teal-500/10 text-teal-200"
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="text-slate-400 hover:text-white ml-4">
            Dismiss
          </button>
        </div>
      )}

      {importDrawerOpen && (
        <div className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="text-sm font-medium text-slate-100">
              Import CODM Replays &amp; Backups
            </span>
            <button
              type="button"
              onClick={() => setImportDrawerOpen(false)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div
              className={`rounded-lg border p-4 transition-colors flex flex-col justify-between ${
                isDragging ? "border-teal-400 bg-teal-500/10" : "border-white/10 bg-[#0b0d11]"
              }`}
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                    <Upload className="w-4 h-4 text-teal-400" />
                    Import .bin Replay
                  </h2>
                  <span className="text-[11px] font-mono text-slate-500">Max 50 MB</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-400">Region</span>
                    <select
                      aria-label="Upload region override"
                      value={uploadRegion}
                      onChange={(e) => setUploadRegion(e.target.value as "auto" | ReplayRegion)}
                      className="w-full rounded border border-white/10 bg-[#12161d] px-2 py-1 text-slate-200"
                    >
                      <option value="auto">Auto-detect</option>
                      <option value="garena">Garena</option>
                      <option value="global">Global</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">Scrim Set</span>
                    <select
                      aria-label="Target scrim for imports"
                      value={uploadScrimId}
                      onChange={(e) => setUploadScrimId(e.target.value)}
                      className="w-full rounded border border-white/10 bg-[#12161d] px-2 py-1 text-slate-200"
                    >
                      <option value="">Unassigned</option>
                      {scrims.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
              <div className="pt-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".bin,application/octet-stream"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) handleFilesUpload(e.target.files);
                  }}
                />
                <button
                  type="button"
                  disabled={busyAction === "upload"}
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full py-2 px-3 rounded bg-teal-500 text-slate-950 font-semibold text-xs hover:bg-teal-400 disabled:opacity-50"
                >
                  {busyAction === "upload" ? "Uploading..." : "Select .bin File(s)"}
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#0b0d11] p-4 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-teal-400" />
                    Android USB ADB Sync
                  </h2>
                  <span className="text-[11px] font-mono text-slate-400">
                    {adbStatus?.available
                      ? `${adbStatus.devices.length} device`
                      : "ADB check"}
                  </span>
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-400">CODM Package</span>
                  <select
                    aria-label="CODM Android package"
                    value={selectedPackage}
                    onChange={(e) => setSelectedPackage(e.target.value as SupportedCodmPackage)}
                    className="w-full rounded border border-white/10 bg-[#12161d] px-2 py-1 font-mono text-xs text-slate-200"
                  >
                    {SUPPORTED_CODM_PACKAGES.map((pkg) => (
                      <option key={pkg} value={pkg}>
                        {pkg} {pkg === DEFAULT_CODM_PACKAGE ? "(Garena)" : "(Global)"}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="pt-3">
                <button
                  type="button"
                  disabled={busyAction === "adb"}
                  onClick={handleAdbSync}
                  className="w-full py-2 px-3 rounded border border-white/10 bg-[#12161d] text-slate-200 font-medium text-xs hover:border-teal-500/60 disabled:opacity-50"
                >
                  {busyAction === "adb" ? "Syncing ADB..." : "Sync from Android (USB)"}
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#0b0d11] p-4 flex flex-col justify-between">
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
                {driveStatus?.folderUrl && (
                  <a
                    href={driveStatus.folderUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-teal-400 hover:text-teal-300"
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
                    className="py-1.5 px-2 rounded border border-white/10 bg-[#12161d] text-slate-200 font-medium text-xs hover:border-amber-400/60 disabled:opacity-50"
                  >
                    {busyAction === "drive-sync" ? "Syncing..." : "Sync Live Drive"}
                  </button>
                </div>
                <div className="flex gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={handleExportBundle}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded border border-white/10 bg-[#12161d] text-slate-300 hover:text-white"
                  >
                    <Download className="w-3 h-3" />
                    Export JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => bundleInputRef.current?.click()}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded border border-white/10 bg-[#12161d] text-slate-300 hover:text-white"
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
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-4 rounded-lg border border-white/10 bg-[#12161d] p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">Matches Shown</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-slate-100 mt-0.5">
              {summaryStats.count}
            </div>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-lg font-semibold text-teal-400">{summaryStats.winRate}% Win Rate</div>
            <div className="text-xs text-slate-400">
              {summaryStats.wins}W – {summaryStats.losses}L
            </div>
          </div>
        </div>

        <div className="lg:col-span-8 rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
              <FolderOpen className="w-4 h-4 text-teal-400" />
              Scrim Sessions
            </div>
            <form onSubmit={handleCreateScrim} className="flex items-center gap-1.5 text-xs">
              <input
                type="text"
                placeholder="Scrim title"
                value={newScrimName}
                onChange={(e) => setNewScrimName(e.target.value)}
                className="rounded border border-white/10 bg-[#0b0d11] px-2.5 py-1 text-slate-200 w-36"
              />
              <input
                type="text"
                placeholder="Opponent"
                value={newScrimOpponent}
                onChange={(e) => setNewScrimOpponent(e.target.value)}
                className="rounded border border-white/10 bg-[#0b0d11] px-2.5 py-1 text-slate-200 w-28"
              />
              <button
                type="submit"
                disabled={busyAction === "scrim" || !newScrimName.trim()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/10 bg-[#0b0d11] text-slate-200 hover:border-teal-500/60 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5 text-teal-400" />
                Add
              </button>
            </form>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setSelectedScrimFilter("")}
              className={`px-2.5 py-1 rounded border ${
                selectedScrimFilter === ""
                  ? "bg-white/10 border-white/25 text-white font-medium"
                  : "bg-[#0b0d11] border-white/10 text-slate-400 hover:text-slate-200"
              }`}
            >
              All Scrims
            </button>
            {scrims.map((s) => (
              <div
                key={s.id}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border ${
                  selectedScrimFilter === s.id
                    ? "bg-teal-500/15 border-teal-500/50 text-teal-200"
                    : "bg-[#0b0d11] border-white/10 text-slate-300"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedScrimFilter((c) => (c === s.id ? "" : s.id))}
                >
                  {s.name}
                  {s.opponent ? ` · vs ${s.opponent}` : ""}
                  <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                    ({s.wins ?? 0}-{s.losses ?? 0})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => deleteScrim(s.id).then(refreshAll)}
                  aria-label={`Delete scrim ${s.name}`}
                  className="text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-white/10 bg-[#12161d] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1">
              {(
                [
                  ["all", "All Rooms"],
                  ["custom", "Custom Rooms"],
                  ["ranked", "Ranked"],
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
                      : "bg-[#0b0d11] border-white/10 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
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
                  onClick={() => setModeFilter(m)}
                  className={`px-2.5 py-1 rounded border transition-colors ${
                    modeFilter === m
                      ? "bg-white/10 border-white/25 text-white font-medium"
                      : "bg-[#0b0d11] border-white/10 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={includeTraining}
              onChange={(e) => setIncludeTraining(e.target.checked)}
              className="accent-teal-400"
            />
            Show Training
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 bg-[#0b0d11] text-slate-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Map &amp; Replay</th>
                <th className="px-4 py-2.5 font-medium">Mode</th>
                <th className="px-4 py-2.5 font-medium">Result</th>
                <th className="px-4 py-2.5 font-medium">Duration</th>
                <th className="px-4 py-2.5 font-medium">Scrim</th>
                <th className="px-4 py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {replays.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                    No replays loaded yet. Click <span className="text-slate-200 font-medium">Import Replays</span> or drag `.bin` files anywhere on this window.
                  </td>
                </tr>
              ) : (
                replays.map((r) => {
                  const won = r.finalScore[0] > r.finalScore[1];
                  const lost = r.finalScore[1] > r.finalScore[0];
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
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-100">{resolvedMapName}</span>
                          {r.roomType === "ranked" ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 font-mono text-[10px] uppercase text-amber-300">
                              RANKED
                            </span>
                          ) : r.roomType !== "training" ? (
                            <span className="px-1.5 py-0.5 rounded bg-teal-500/15 border border-teal-500/30 font-mono text-[10px] uppercase text-teal-300">
                              CUSTOM ROOM
                            </span>
                          ) : null}
                          <span className="px-1.5 py-0.5 rounded bg-white/5 font-mono text-[10px] uppercase text-slate-400">
                            {r.region}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 truncate max-w-[280px] mt-0.5">
                          {playedLabel} · {r.killsCount} kills
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-300">{formatModeLabel(r.mode)}</td>
                      <td className="px-4 py-3 font-mono tabular-nums">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-semibold ${
                            won
                              ? "bg-teal-500/15 text-teal-300"
                              : lost
                                ? "bg-rose-500/15 text-rose-300"
                                : "bg-white/10 text-slate-300"
                          }`}
                        >
                          {won ? "WIN" : lost ? "LOSS" : "DRAW"} {r.finalScore[0]}–{r.finalScore[1]}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                        {formatDurationCompact(r.durationMs)}
                      </td>
                      <td className="px-4 py-3">
                        <select
                          aria-label={`Assign scrim for ${r.filename}`}
                          value={r.scrimId ?? ""}
                          onChange={(e) =>
                            patchReplay(r.id, { scrimId: e.target.value || null }).then(refreshAll)
                          }
                          className="rounded border border-white/10 bg-[#0b0d11] px-2 py-1 text-xs text-slate-300"
                        >
                          <option value="">Unassigned</option>
                          {scrims.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenReplay(r.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-teal-500 text-slate-950 font-semibold text-xs hover:bg-teal-400"
                          >
                            <Play className="w-3 h-3" />
                            Watch
                          </button>
                          {onOpenAnalysis && (
                            <button
                              type="button"
                              onClick={() => onOpenAnalysis(r.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#0b0d11] text-slate-300 hover:text-white text-xs"
                              title="Match Analysis & Debrief"
                            >
                              <BarChart2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => deleteReplay(r.id).then(refreshAll)}
                            aria-label={`Delete replay ${r.filename}`}
                            className="p-1.5 rounded border border-white/10 bg-[#0b0d11] text-slate-500 hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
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
    </div>
  );
};
