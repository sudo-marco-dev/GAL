import type {
  AffineMatrix,
  CoachingAnalysis,
  ControlAnalysis,
  GunfightAnalysis,
  HardpointAnalysis,
  HardpointSpawnAnalysis,
  HeatmapKind,
  HeatmapResult,
  MapControlAnalysis,
  MatchDebrief,
  MatchRatingAnalysis,
  MultiMatchUtilitySummary,
  ObjectiveMetricKey,
  PixelPoint2D,
  PlayerProfileAnalysis,
  ScoutingAnalysis,
  SessionDebriefResult,
  SmoothWarpAnchor,
  SnDAnalysis,
  SpawnRelayAnalysis,
  SpawnTimingBucket,
  UtilityAnalysis,
  WorldPoint2D,
} from "@codm/analytics";
import type { TacticalMapMeta } from "@codm/maps";
import type {
  GameMode,
  MatchReplayV1,
  ReplayRegion,
  TeamId,
} from "@codm/replay-parser";

export const DEFAULT_CODM_PACKAGE = "com.garena.game.codm" as const;
export const SUPPORTED_CODM_PACKAGES = [
  "com.garena.game.codm",
  "com.activision.callofduty.shooter",
] as const;

export type SupportedCodmPackage = (typeof SUPPORTED_CODM_PACKAGES)[number];

export interface ReplayPlayerSummary {
  id: string;
  ign: string;
  team: TeamId;
  isBot: boolean;
  isSpectator: boolean;
  isPov: boolean;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  damage: number;
}

export interface ReplaySummary {
  id: string;
  sha256: string;
  filename: string;
  region: ReplayRegion;
  packageName: string | null;
  matchSessionId: string;
  recordedAt: number;
  mapId: number;
  mapName: string;
  mode: GameMode;
  roomType?: "custom" | "ranked" | "training";
  hasRules?: boolean;
  liveStartMs?: number;
  scoreLimit?: number;
  timeLimitSec?: number;
  durationMs: number;
  finalScore: [number, number];
  scrimId: string | null;
  teamTag?: string | null;
  focusTeam?: TeamId;
  focusSource?: "roster" | "player" | "pov";
  notes: string | null;
  povPlayerIds: string[];
  players: ReplayPlayerSummary[];
  roundsCount: number;
  killsCount: number;
  qualityFlags?: Array<"zero_zero_draw" | "non_comp_map" | "small_lobby" | "unfinished">;
  flagOverride?: "keep" | "flagged" | null;
  isFlagged?: boolean;
  uploadedByUserId?: string | null;
  uploadedByName?: string | null;
  createdAt: number;
}

export interface ReplayRowMeta {
  id: string;
  sha256: string;
  filename: string;
  rawPath: string;
  region: ReplayRegion;
  packageName: string | null;
  matchSessionId: string;
  recordedAt: number;
  mapId: number;
  mapName: string;
  mode: GameMode;
  roomType?: "custom" | "ranked" | "training";
  durationMs: number;
  scoreTeam0: number;
  scoreTeam1: number;
  scrimId: string | null;
  teamTag?: string | null;
  notes: string | null;
  qualityFlags?: Array<"zero_zero_draw" | "non_comp_map" | "small_lobby" | "unfinished">;
  flagOverride?: "keep" | "flagged" | null;
  isFlagged?: boolean;
  uploadedByUserId?: string | null;
  uploadedByName?: string | null;
  createdAt: number;
}

export interface ReplayPovRecord {
  id: string;
  replayId: string;
  sha256: string;
  filename?: string;
  povPlayerId: string | null;
  rawPath: string;
  uploadedByUserId?: string | null;
  uploadedByName?: string | null;
  createdAt: number;
}

export interface ReplayDetailResponse {
  replay: MatchReplayV1;
  metaRow: ReplayRowMeta;
  summary: ReplaySummary;
  povs: ReplayPovRecord[];
}

export interface ScrimRecord {
  id: string;
  name: string;
  opponent: string | null;
  teamTag?: string | null;
  playedAt: number | null;
  notes: string | null;
  createdAt: number;
  replayCount?: number;
  wins?: number;
  losses?: number;
}

export interface TeamRosterRecord {
  id: string;
  name: string;
  anchorPlayerId: string | null;
  memberIds: string[];
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface KnownPlayerRecord {
  id: string;
  ign: string;
  latestIgn?: string;
  canonicalName?: string | null;
  aliasOverride?: boolean;
  notes?: string | null;
  allIgns: string[];
  matchesCount: number;
  customCount: number;
  lastSeenAt: number;
}

export interface PerspectiveSettings {
  playerId: string | null;
  rosterId: string | null;
}

export interface ZoneOverride {
  id: string;
  label: string;
  x: number;
  z: number;
  widthM: number;
  depthM: number;
  shape?: "circle" | "rect" | "polygon";
  polygon?: WorldPoint2D[];
  pixelPolygon?: PixelPoint2D[];
}

export interface MapCalibrationTransform {
  presetSlug?: string | null;
  imageStyle?: "tactical" | "ingame" | "blueprint" | "v1" | "v2" | "custom" | null;
  opacity?: number;
  contrast?: number;
  mirrorX?: boolean;
  mirrorY?: boolean;
  mirrorReplayX?: boolean;
  flipReplayY?: boolean;
  useLocalWarp?: boolean;
  smoothWarpAnchors?: SmoothWarpAnchor[];
  zoneOverrides?: ZoneOverride[];
}

export interface PointGeometryShape {
  id: string;
  label: string;
  kind: "hardpoint" | "bomb_site" | "control_zone" | "spawn";
  shape: "polygon" | "circle" | "rect";
  polygon: WorldPoint2D[];
  pixelPolygon?: PixelPoint2D[];
  center?: WorldPoint2D;
  pixelCenter?: PixelPoint2D;
  radiusM?: number;
  widthM?: number;
  depthM?: number;
}

export interface PointPinRecord {
  label: string;
  kind: "hardpoint" | "bomb_site" | "control_zone" | "spawn";
  pixel: PixelPoint2D;
}

export interface MapPointGeometryRecord {
  slug: string;
  shapes: PointGeometryShape[];
  pins?: PointPinRecord[];
  fittedMatrix?: AffineMatrix | null;
  smoothWarpAnchors?: SmoothWarpAnchor[];
  useLocalWarp?: boolean;
  externalDrawnFilename?: string | null;
  notes?: string | null;
  updatedAt: number;
}

export interface MapGuideAnchor {
  label: string;
  kind: "hardpoint" | "bomb_site" | "control_zone" | "spawn";
  x: number;
  z: number;
  polygon?: Array<[number, number]>;
}

export interface MapGuideCloud {
  slug: string;
  hasTelemetry: boolean;
  pts: Array<[number, number]>;
  hills: Array<{ label: string; x: number; z: number; polygon?: Array<[number, number]> }>;
  plants: Array<{ site: string; x: number; z: number }>;
  spawns: Array<{ team: string; x: number; z: number }>;
  anchors?: MapGuideAnchor[];
  steppingSamples?: Record<
    string,
    {
      center?: [number, number];
      inSolo: Array<[number, number]>;
      outEmpty: Array<[number, number]>;
    }
  >;
}

export interface MapCalibrationRecord {
  mapId: string;
  mode: "svg" | "local_image" | "blueprint" | "tactical" | "ingame" | "v1" | "v2";
  worldToPixel: AffineMatrix;
  reflectZ: boolean;
  p1: PixelPoint2D | null;
  p2: PixelPoint2D | null;
  w1: WorldPoint2D | null;
  w2: WorldPoint2D | null;
  imageFilename: string | null;
  notes: string | null;
  transform?: MapCalibrationTransform | null;
  updatedAt: number;
}

export type AnnotationGeometry =
  | { type: "polyline" | "polygon" | "stroke"; points: WorldPoint2D[]; color?: string }
  | { type: "arrow" | "line"; from: WorldPoint2D; to: WorldPoint2D; color?: string }
  | { type: "circle"; center: WorldPoint2D; radiusM: number; color?: string }
  | { type: "pin"; point: WorldPoint2D; color?: string };

export interface AnnotationRecord {
  id: string;
  replayId: string;
  roundLabel: string | null;
  tMs: number | null;
  kind: string;
  geometry: AnnotationGeometry | Record<string, unknown>;
  label: string | null;
  color: string | null;
  createdAt: number;
}

export interface PlayerAggregateStats {
  playerId: string;
  ign: string;
  matches: number;
  wins: number;
  kills: number;
  deaths: number;
  assists: number;
  kd: number;
  damage: number;
  weaponDamage?: number;
  shotsHit?: number;
  headshots?: number;
  headshotPct?: number;
  weakEscapes?: number;
  adr: number;
  trades: number;
  tradedDeaths: number;
  untradedIsolatedDeaths: number;
  spawnKills: number;
  noGunDeaths: number;
  objectiveTicks: number;
  hillTimeMs?: number;
  avgRating?: number;
  avgMapControlPct?: number;
}

export interface ZoneWinBreakdownEntry {
  mapId: number;
  mapName: string;
  mode: GameMode;
  zoneLabel: string;
  played: number;
  wins: number;
  losses: number;
  winRate: number;
}

export interface OverviewAnalyticsResponse {
  matchCount: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  includeTraining: boolean;
  includeBots: boolean;
  roomType?: "custom" | "ranked" | "training" | "all";
  roomCounts?: { custom: number; ranked: number; training: number };
  modeBreakdown: Array<{ mode: GameMode; matches: number; wins: number; winRate: number }>;
  mapBreakdown: Array<{
    mapId: number;
    mapName: string;
    matches: number;
    wins: number;
    winRate: number;
  }>;
  zoneBreakdown?: ZoneWinBreakdownEntry[];
  players: PlayerAggregateStats[];
}

export interface ReplayAnalyticsResponse {
  id: string;
  mode: GameMode;
  roomType?: "custom" | "ranked" | "training";
  gunfights: GunfightAnalysis;
  coaching?: CoachingAnalysis;
  mapControl?: MapControlAnalysis;
  spawnRelay?: SpawnRelayAnalysis;
  rating?: MatchRatingAnalysis;
  utility?: UtilityAnalysis;
  modeAnalytics: HardpointAnalysis | SnDAnalysis | ControlAnalysis | null;
  hardpoint?: HardpointAnalysis;
  snd?: SnDAnalysis;
  control?: ControlAnalysis;
}

export interface CatalogMapEntry extends TacticalMapMeta {
  calibration: MapCalibrationRecord | null;
  userImageUrl: string | null;
}

export interface MapDetailResponse {
  map: TacticalMapMeta | null;
  calibration: MapCalibrationRecord | null;
  userImageUrl: string | null;
}

export interface AdbDevice {
  serial: string;
  state: string;
  model?: string;
}

export interface AdbStatusResponse {
  available: boolean;
  devices: AdbDevice[];
  error?: string;
  defaultPackage: SupportedCodmPackage;
  supportedPackages: SupportedCodmPackage[];
  replaySubdir: string;
}

export interface AdbSyncResponse {
  packageName: string;
  serial: string | null;
  remoteDir: string;
  readOnly?: boolean;
  customOnly?: boolean;
  found: number;
  imported: number;
  duplicates: number;
  skippedRanked?: number;
  skippedTraining?: number;
  skippedOther?: number;
  skippedNonCustom?: number;
  errors: Array<{ file: string; error: string }>;
  replays: ReplaySummary[];
}

export interface DriveStatusResponse {
  folderId: string;
  folderUrl: string;
  localSamplesDir: string;
  exists: boolean;
  availableFiles: Array<{ filename: string; sizeBytes: number }>;
}

export interface DriveImportResponse {
  folderId: string;
  folderUrl: string;
  dir: string;
  found: number;
  imported: number;
  duplicates: number;
  errors: Array<{ file: string; error: string }>;
  replays: ReplaySummary[];
}

export interface ExportBundleV1 {
  version: 1;
  exportedAt: number;
  scrims: ScrimRecord[];
  replays: Array<{
    meta: ReplayRowMeta;
    summary: ReplaySummary;
    replay: MatchReplayV1;
  }>;
  replayPovs: ReplayPovRecord[];
  playerAliases: unknown[];
  mapCalibrations: MapCalibrationRecord[];
  annotations: AnnotationRecord[];
}

import { getPrismAuthHeaders, refreshPrismAuthToken } from "../context/AuthContext";

function mergeAuthHeaders(headers?: HeadersInit): Headers {
  const merged = new Headers(headers);
  const authHeaders = getPrismAuthHeaders();
  for (const [k, v] of Object.entries(authHeaders)) {
    if (!merged.has(k)) merged.set(k, v);
  }
  return merged;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res = await fetch(url, {
    ...init,
    headers: mergeAuthHeaders(init?.headers),
  });
  if (res.status === 401) {
    const freshToken = await refreshPrismAuthToken();
    if (freshToken) {
      const retryHeaders = mergeAuthHeaders(init?.headers);
      retryHeaders.set("Authorization", `Bearer ${freshToken}`);
      res = await fetch(url, { ...init, headers: retryHeaders });
    }
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const errMsg =
      typeof data === "object" && data !== null && "error" in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status} ${res.statusText}`;
    throw new Error(errMsg);
  }
  return data as T;
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      sp.set(k, String(v));
    }
  }
  const str = sp.toString();
  return str ? `?${str}` : "";
}

export async function fetchReplays(params?: {
  scrimId?: string;
  teamTag?: string;
  mode?: GameMode;
  roomType?: "custom" | "ranked" | "training" | "all";
  mapId?: number;
  includeTraining?: boolean;
  includeFlagged?: boolean;
  onlyFlagged?: boolean;
  signal?: AbortSignal;
}): Promise<{ replays: ReplaySummary[]; flaggedCount?: number }> {
  const q = buildQuery({
    scrimId: params?.scrimId,
    teamTag: params?.teamTag,
    mode: params?.mode,
    roomType: params?.roomType,
    mapId: params?.mapId,
    includeTraining: params?.includeTraining,
    includeFlagged: params?.includeFlagged,
    onlyFlagged: params?.onlyFlagged,
  });
  return requestJson(`/api/replays${q}`, params?.signal ? { signal: params.signal } : undefined);
}

export async function fetchReplayDetail(
  id: string,
  opts?: { signal?: AbortSignal },
): Promise<ReplayDetailResponse> {
  return requestJson(
    `/api/replays/${encodeURIComponent(id)}`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
}

export interface BulkUploadResponse {
  total: number;
  imported: number;
  duplicates: number;
  errors: Array<{ file: string; error: string }>;
  replays: ReplaySummary[];
}

export async function uploadReplayFile(
  file: File,
  opts?: {
    scrimId?: string | null;
    teamTag?: string | null;
    region?: ReplayRegion;
    packageName?: string;
    notes?: string;
    signal?: AbortSignal;
  },
): Promise<{ duplicate: boolean; id: string; summary: ReplaySummary; replay?: MatchReplayV1 }> {
  const form = new FormData();
  if (opts?.scrimId) form.append("scrimId", opts.scrimId);
  if (opts?.teamTag) form.append("teamTag", opts.teamTag);
  if (opts?.region) form.append("region", opts.region);
  if (opts?.packageName) form.append("packageName", opts.packageName);
  if (opts?.notes) form.append("notes", opts.notes);
  form.append("file", file, file.name);
  return requestJson("/api/replays/upload", {
    method: "POST",
    body: form,
    signal: opts?.signal,
  });
}

export async function uploadReplayFilesBulk(
  files: File[],
  opts?: {
    scrimId?: string | null;
    teamTag?: string | null;
    region?: ReplayRegion;
    packageName?: string;
    notes?: string;
    signal?: AbortSignal;
    onProgress?: (processed: number, total: number) => void;
  },
): Promise<BulkUploadResponse> {
  const MAX_BATCH_FILES = 10;
  const MAX_BATCH_BYTES = 45 * 1024 * 1024;

  const batches: File[][] = [];
  let current: File[] = [];
  let currentBytes = 0;

  for (const file of files) {
    if (
      current.length > 0 &&
      (current.length >= MAX_BATCH_FILES || currentBytes + file.size > MAX_BATCH_BYTES)
    ) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(file);
    currentBytes += file.size;
  }
  if (current.length > 0) {
    batches.push(current);
  }

  let imported = 0;
  let duplicates = 0;
  const replays: ReplaySummary[] = [];
  const errors: Array<{ file: string; error: string }> = [];
  let processed = 0;

  for (const batch of batches) {
    if (opts?.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const form = new FormData();
    if (opts?.scrimId) form.append("scrimId", opts.scrimId);
    if (opts?.teamTag) form.append("teamTag", opts.teamTag);
    if (opts?.region) form.append("region", opts.region);
    if (opts?.packageName) form.append("packageName", opts.packageName);
    if (opts?.notes) form.append("notes", opts.notes);
    for (const file of batch) {
      form.append("file", file, file.name);
    }

    const res = await requestJson<BulkUploadResponse>("/api/replays/upload-bulk", {
      method: "POST",
      body: form,
      signal: opts?.signal,
    });
    imported += res.imported;
    duplicates += res.duplicates;
    replays.push(...res.replays);
    errors.push(...res.errors);
    processed += batch.length;
    opts?.onProgress?.(processed, files.length);
  }

  return {
    total: files.length,
    imported,
    duplicates,
    errors,
    replays,
  };
}

export async function mergeReplayPov(
  primaryReplayId: string,
  input: { secondaryReplayId: string } | { file: File; region?: ReplayRegion },
  opts?: { signal?: AbortSignal },
): Promise<{ id: string; replay: MatchReplayV1; summary: ReplaySummary; povs: ReplayPovRecord[] }> {
  if ("secondaryReplayId" in input) {
    return requestJson(`/api/replays/${encodeURIComponent(primaryReplayId)}/merge-pov`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secondaryReplayId: input.secondaryReplayId }),
      signal: opts?.signal,
    });
  }
  const form = new FormData();
  if (input.region) form.append("region", input.region);
  form.append("file", input.file, input.file.name);
  return requestJson(`/api/replays/${encodeURIComponent(primaryReplayId)}/merge-pov`, {
    method: "POST",
    body: form,
    signal: opts?.signal,
  });
}

export async function patchReplay(
  id: string,
  patch: {
    scrimId?: string | null;
    teamTag?: string | null;
    mapName?: string;
    notes?: string | null;
    flagOverride?: "keep" | "flagged" | null;
  },
): Promise<{ metaRow: ReplayRowMeta; summary: ReplaySummary }> {
  return requestJson(`/api/replays/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function bulkDeleteReplays(
  ids: string[],
): Promise<{ deletedCount: number; deletedIds: string[]; batchId?: string }> {
  return requestJson("/api/replays/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
}

export async function deleteReplay(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/replays/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function exportBundle(opts?: { signal?: AbortSignal }): Promise<ExportBundleV1> {
  return requestJson("/api/replays/export", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function importBundle(
  bundle: ExportBundleV1,
  opts?: { signal?: AbortSignal },
): Promise<{ ok: boolean; imported: Record<string, number> }> {
  return requestJson("/api/replays/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(bundle),
    signal: opts?.signal,
  });
}

export async function fetchTeams(opts?: { signal?: AbortSignal }): Promise<{
  teams: string[];
  rosters?: TeamRosterRecord[];
  perspective?: PerspectiveSettings;
}> {
  return requestJson("/api/teams", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function fetchKnownPlayers(opts?: {
  signal?: AbortSignal;
}): Promise<{ players: KnownPlayerRecord[] }> {
  return requestJson("/api/players", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function fetchRosters(opts?: {
  signal?: AbortSignal;
}): Promise<{ rosters: TeamRosterRecord[]; perspective: PerspectiveSettings }> {
  return requestJson("/api/rosters", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function createRoster(body: {
  name: string;
  anchorPlayerId?: string | null;
  memberIds: string[];
  isDefault?: boolean;
}): Promise<{ roster: TeamRosterRecord }> {
  return requestJson("/api/rosters", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updateRoster(
  id: string,
  body: {
    name?: string;
    anchorPlayerId?: string | null;
    memberIds?: string[];
    isDefault?: boolean;
  },
): Promise<{ roster: TeamRosterRecord }> {
  return requestJson(`/api/rosters/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function deleteRoster(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/rosters/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function setPerspective(body: {
  playerId?: string | null;
  rosterId?: string | null;
}): Promise<{ perspective: PerspectiveSettings }> {
  return requestJson("/api/perspective", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updateMapDisplayName(
  mapId: number,
  displayName: string | null,
): Promise<{ mapId: number; displayName: string }> {
  return requestJson(`/api/maps/${mapId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ displayName }),
  });
}

export async function fetchScrims(opts?: {
  teamTag?: string;
  signal?: AbortSignal;
}): Promise<{ scrims: ScrimRecord[] }> {
  const q = buildQuery({ teamTag: opts?.teamTag });
  return requestJson(`/api/scrims${q}`, opts?.signal ? { signal: opts.signal } : undefined);
}

export async function createScrim(body: {
  name: string;
  opponent?: string | null;
  teamTag?: string | null;
  playedAt?: number | null;
  notes?: string | null;
}): Promise<{ scrim: ScrimRecord }> {
  return requestJson("/api/scrims", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updateScrim(
  id: string,
  patch: {
    name?: string;
    opponent?: string | null;
    teamTag?: string | null;
    playedAt?: number | null;
    notes?: string | null;
  },
): Promise<{ scrim: ScrimRecord }> {
  return requestJson(`/api/scrims/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function deleteScrim(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/scrims/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function fetchOverviewAnalytics(params?: {
  mapId?: number;
  mode?: GameMode;
  roomType?: "custom" | "ranked" | "training" | "all";
  opponent?: string;
  scrimId?: string;
  teamTag?: string;
  from?: string;
  to?: string;
  includeTraining?: boolean;
  includeBots?: boolean;
  signal?: AbortSignal;
}): Promise<OverviewAnalyticsResponse> {
  const q = buildQuery({
    mapId: params?.mapId,
    mode: params?.mode,
    roomType: params?.roomType,
    opponent: params?.opponent,
    scrimId: params?.scrimId,
    teamTag: params?.teamTag,
    from: params?.from,
    to: params?.to,
    includeTraining: params?.includeTraining,
    includeBots: params?.includeBots,
  });
  return requestJson(
    `/api/analytics/overview${q}`,
    params?.signal ? { signal: params.signal } : undefined,
  );
}

export async function fetchReplayAnalytics(
  id: string,
  includeBots?: boolean,
  opts?: { signal?: AbortSignal },
): Promise<ReplayAnalyticsResponse> {
  const q = buildQuery({ includeBots });
  return requestJson(
    `/api/analytics/replay/${encodeURIComponent(id)}${q}`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
}

export async function fetchHeatmap(
  body: {
    replayIds?: string[];
    kind: HeatmapKind;
    playerIds?: string[];
    team?: TeamId;
    roundLabels?: string[];
    excludeTraining?: boolean;
    excludeBots?: boolean;
    epsM?: number;
    cellSizeM?: number;
    minPoints?: number;
  },
  opts?: { signal?: AbortSignal },
): Promise<HeatmapResult> {
  return requestJson("/api/analytics/heatmap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: opts?.signal,
  });
}

export async function fetchMaps(opts?: { signal?: AbortSignal }): Promise<{
  maps: CatalogMapEntry[];
  calibrations: MapCalibrationRecord[];
}> {
  return requestJson("/api/maps", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function fetchMapDetail(
  mapId: string | number,
  opts?: { signal?: AbortSignal },
): Promise<MapDetailResponse> {
  return requestJson(
    `/api/maps/${encodeURIComponent(String(mapId))}`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
}

export async function uploadMapImage(
  mapId: string | number,
  file: File,
): Promise<{
  mapId: string;
  imageFilename: string;
  imageUrl: string;
  mimeType: string;
  bytes: number;
  calibration: MapCalibrationRecord;
}> {
  const form = new FormData();
  form.append("file", file, file.name);
  return requestJson(`/api/maps/${encodeURIComponent(String(mapId))}/image`, {
    method: "POST",
    body: form,
  });
}

export async function saveMapCalibration(
  mapId: string | number,
  body: {
    mode: "svg" | "local_image" | "blueprint" | "tactical" | "ingame" | "v1" | "v2";
    worldToPixel?: AffineMatrix;
    reflectZ?: boolean;
    p1?: PixelPoint2D | null;
    p2?: PixelPoint2D | null;
    w1?: WorldPoint2D | null;
    w2?: WorldPoint2D | null;
    imageFilename?: string | null;
    notes?: string | null;
    transform?: MapCalibrationTransform | null;
  },
): Promise<{ calibration: MapCalibrationRecord }> {
  return requestJson(`/api/maps/${encodeURIComponent(String(mapId))}/calibration`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function fetchPointGeometries(opts?: { signal?: AbortSignal }): Promise<{
  records: Record<string, MapPointGeometryRecord>;
}> {
  return requestJson("/api/maps/point-geometry", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function fetchMapPointGeometry(
  slug: string,
  opts?: { signal?: AbortSignal },
): Promise<{ record: MapPointGeometryRecord }> {
  return requestJson(
    `/api/maps/${encodeURIComponent(slug)}/point-geometry`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
}

export async function saveMapPointGeometry(
  slug: string,
  shapes: PointGeometryShape[],
  opts?: {
    pins?: PointPinRecord[];
    notes?: string | null;
    fittedMatrix?: AffineMatrix | null;
    smoothWarpAnchors?: SmoothWarpAnchor[];
    useLocalWarp?: boolean;
    applyToReplays?: boolean;
    syncCatalog?: boolean;
  },
): Promise<{
  record: MapPointGeometryRecord;
  updatedCalibrations?: number;
  clearedAnalyticsCache?: number;
  catalogSynced?: boolean;
}> {
  return requestJson(`/api/maps/${encodeURIComponent(slug)}/point-geometry`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      shapes,
      pins: opts?.pins ?? undefined,
      notes: opts?.notes ?? null,
      fittedMatrix: opts?.fittedMatrix ?? undefined,
      smoothWarpAnchors: opts?.smoothWarpAnchors ?? undefined,
      useLocalWarp: opts?.useLocalWarp ?? undefined,
      applyToReplays: opts?.applyToReplays ?? undefined,
      syncCatalog: opts?.syncCatalog ?? undefined,
    }),
  });
}

export async function uploadExternalDrawnV1(
  slug: string,
  file: File,
): Promise<{ slug: string; imageUrl: string; record: MapPointGeometryRecord }> {
  const form = new FormData();
  form.append("file", file, file.name);
  return requestJson(`/api/maps/${encodeURIComponent(slug)}/v1-drawn`, {
    method: "POST",
    body: form,
  });
}

export async function fetchMapGuideCloud(
  slug: string,
  opts?: { signal?: AbortSignal },
): Promise<MapGuideCloud> {
  return requestJson(
    `/api/maps/${encodeURIComponent(slug)}/guide-cloud`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
}

export async function rebuildMapGuideClouds(): Promise<{
  ok: boolean;
  mapsUpdated: number;
  durationMs: number;
  skipped?: boolean;
  error?: string;
}> {
  return requestJson("/api/maps/rebuild-clouds", { method: "POST" });
}

export function getV1ZipExportUrl(): string {
  return "/api/maps/v1/export.zip";
}

export async function fetchAnnotations(
  replayId: string,
  opts?: { signal?: AbortSignal },
): Promise<{ replayId: string; annotations: AnnotationRecord[] }> {
  return requestJson(
    `/api/annotations/${encodeURIComponent(replayId)}`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
}

export async function createAnnotation(
  replayId: string,
  body: {
    roundLabel?: string | null;
    tMs?: number | null;
    kind?: string;
    geometry: AnnotationGeometry;
    label?: string | null;
    color?: string | null;
  },
): Promise<{ annotation: AnnotationRecord }> {
  return requestJson(`/api/annotations/${encodeURIComponent(replayId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updateAnnotation(
  replayId: string,
  annotationId: string,
  patch: { label?: string | null; color?: string | null; roundLabel?: string | null; tMs?: number | null },
): Promise<{ annotation: AnnotationRecord }> {
  return requestJson(
    `/api/annotations/${encodeURIComponent(replayId)}/${encodeURIComponent(annotationId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
}

export async function deleteAnnotation(
  replayId: string,
  annotationId: string,
): Promise<{ deleted: boolean; id: string }> {
  return requestJson(
    `/api/annotations/${encodeURIComponent(replayId)}/${encodeURIComponent(annotationId)}`,
    {
      method: "DELETE",
    },
  );
}

export async function fetchAdbStatus(opts?: { signal?: AbortSignal }): Promise<AdbStatusResponse> {
  return requestJson("/api/adb/status", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function syncAdbReplays(
  body?: {
    packageName?: SupportedCodmPackage;
    serial?: string;
    scrimId?: string | null;
    customOnly?: boolean;
  },
  opts?: { signal?: AbortSignal },
): Promise<AdbSyncResponse> {
  return requestJson("/api/adb/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ customOnly: true, ...(body ?? { packageName: DEFAULT_CODM_PACKAGE }) }),
    signal: opts?.signal,
  });
}

export async function fetchDriveStatus(opts?: { signal?: AbortSignal }): Promise<DriveStatusResponse> {
  return requestJson("/api/drive/status", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function importLocalDriveSamples(
  body?: {
    dir?: string;
    scrimId?: string | null;
    teamTag?: string | null;
    region?: ReplayRegion;
    filenames?: string[];
    recursive?: boolean;
  },
  opts?: { signal?: AbortSignal },
): Promise<DriveImportResponse> {
  return requestJson("/api/drive/import-local", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: opts?.signal,
  });
}

export async function syncRemoteDrive(
  body?: {
    folderId?: string;
    scrimId?: string | null;
    teamTag?: string | null;
    region?: ReplayRegion;
    filenames?: string[];
    limit?: number;
  },
  opts?: { signal?: AbortSignal },
): Promise<DriveImportResponse> {
  return requestJson("/api/drive/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: opts?.signal,
  });
}

// --- v2 Analytics: Debrief, Utility, Spawns, Scouting ---

export async function fetchReplayDebrief(
  id: string,
  params?: {
    focusTeam?: TeamId;
    focusSide?: "us" | "opponent";
    teamTag?: string;
    rosterId?: string;
    includeBots?: boolean;
    signal?: AbortSignal;
  },
): Promise<{ id: string; debrief: MatchDebrief }> {
  const q = buildQuery({
    focusTeam: params?.focusTeam,
    focusSide: params?.focusSide,
    teamTag: params?.teamTag,
    rosterId: params?.rosterId,
    includeBots: params?.includeBots,
  });
  return requestJson(
    `/api/analytics/debrief/${encodeURIComponent(id)}${q}`,
    params?.signal ? { signal: params.signal } : undefined,
  );
}

export async function fetchReplayDebriefMarkdown(
  id: string,
  focusTeam?: TeamId,
  focusSide?: "us" | "opponent",
): Promise<string> {
  const q = buildQuery({ focusTeam, focusSide, format: "markdown" });
  const res = await fetch(`/api/analytics/debrief/${encodeURIComponent(id)}${q}`, {
    headers: mergeAuthHeaders(),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.text();
}

export async function fetchReplayUtility(
  id: string,
  includeBots?: boolean,
  opts?: { signal?: AbortSignal },
): Promise<{ id: string; utility: UtilityAnalysis }> {
  const q = buildQuery({ includeBots });
  return requestJson(
    `/api/analytics/utility/${encodeURIComponent(id)}${q}`,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
}

export async function fetchUtilityMetaOverview(params?: {
  mapId?: number;
  mode?: GameMode;
  roomType?: "custom" | "ranked" | "training" | "all";
  scrimId?: string;
  teamTag?: string;
  opponent?: string;
  from?: string;
  to?: string;
  includeBots?: boolean;
  signal?: AbortSignal;
}): Promise<MultiMatchUtilitySummary> {
  const { signal, ...rest } = params ?? {};
  const q = buildQuery(rest);
  return requestJson(`/api/analytics/utility${q}`, signal ? { signal } : undefined);
}

export async function fetchHardpointSpawns(
  body?: {
    replayIds?: string[];
    mapId?: number;
    hillIndex?: number;
    timing?: SpawnTimingBucket;
    team?: TeamId | "all";
    teamTag?: string;
    opponent?: string;
    scrimId?: string;
    from?: string;
    to?: string;
    roomType?: "custom" | "ranked" | "training" | "all";
    includeBots?: boolean;
  },
  opts?: { signal?: AbortSignal },
): Promise<HardpointSpawnAnalysis> {
  return requestJson("/api/analytics/spawns", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: opts?.signal,
  });
}

export async function fetchScouting(params?: {
  opponentKey?: string;
  opponent?: string;
  mapId?: number;
  mode?: GameMode;
  scrimId?: string;
  from?: string;
  to?: string;
  focusTeam?: TeamId;
  focusClanTag?: string;
  teamTag?: string;
  roomType?: "custom" | "ranked" | "training" | "all";
  includeBots?: boolean;
  signal?: AbortSignal;
}): Promise<ScoutingAnalysis> {
  const { signal, ...rest } = params ?? {};
  const q = buildQuery(rest);
  return requestJson(`/api/analytics/scouting${q}`, signal ? { signal } : undefined);
}

// --- v3 Development: Objectives, Playbook Strats & Callouts, Mental Check-in ---

export type { ObjectiveMetricKey };

export interface ObjectiveEvaluationPoint {
  replayId: string;
  mapName: string;
  mode: string;
  recordedAt: number;
  value: number;
  met: boolean;
}

export interface EvaluatedObjective {
  id: string;
  title: string;
  metricKey: ObjectiveMetricKey;
  targetValue: number;
  comparator: "lte" | "gte";
  scopeMode: "all" | "hardpoint" | "snd" | "control";
  notes: string | null;
  active: boolean;
  createdAt: number;
  points: ObjectiveEvaluationPoint[];
  metCount: number;
  evaluatedMaps: number;
  currentAvg: number | null;
}

export interface StratRecord {
  id: string;
  mapId: string;
  mode: string;
  title: string;
  side: string | null;
  tags: string[];
  strokes: AnnotationGeometry[];
  notes: string | null;
  updatedAt: number;
}

export interface CalloutRecord {
  id: string;
  mapId: string;
  name: string;
  x: number;
  z: number;
  color: string | null;
  createdAt: number;
}

export interface MentalLogRecord {
  id: string;
  loggedDate: string;
  energy: number;
  sleep: number;
  stress: number;
  mood: number;
  notes: string | null;
  createdAt: number;
}

export interface MentalDashboardResponse {
  logs: MentalLogRecord[];
  rolling7d: {
    daysLogged: number;
    avgEnergy: number;
    avgSleep: number;
    avgStress: number;
    avgMood: number;
    avgReadiness: number;
  } | null;
  correlationR: number | null;
  correlationSeries: Array<{
    loggedDate: string;
    readiness: number;
    energy: number;
    sleep: number;
    stress: number;
    mood: number;
    matchCount: number;
    avgMatchRating: number | null;
  }>;
}

export async function fetchObjectives(opts?: { signal?: AbortSignal }): Promise<{ objectives: EvaluatedObjective[] }> {
  return requestJson("/api/objectives", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function createObjective(body: {
  title: string;
  metricKey: ObjectiveMetricKey;
  targetValue: number;
  comparator: "lte" | "gte";
  scopeMode?: "all" | "hardpoint" | "snd" | "control";
  notes?: string | null;
}): Promise<{ objective: EvaluatedObjective }> {
  return requestJson("/api/objectives", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updateObjective(
  id: string,
  body: { active?: boolean; targetValue?: number; title?: string; notes?: string | null },
): Promise<{ objective: EvaluatedObjective }> {
  return requestJson(`/api/objectives/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function deleteObjective(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/objectives/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function fetchStrats(params?: {
  mapId?: string;
  mode?: string;
  signal?: AbortSignal;
}): Promise<{ strats: StratRecord[] }> {
  const { signal, ...rest } = params ?? {};
  const q = buildQuery(rest);
  return requestJson(`/api/strats${q}`, signal ? { signal } : undefined);
}

export async function saveStrat(body: {
  id?: string;
  mapId: string;
  mode?: "hardpoint" | "snd" | "control" | "general";
  title: string;
  side?: string | null;
  tags?: string[];
  strokes?: AnnotationGeometry[];
  notes?: string | null;
}): Promise<{ strat: StratRecord }> {
  return requestJson("/api/strats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updateStrat(
  id: string,
  patch: {
    title?: string;
    mode?: "hardpoint" | "snd" | "control" | "general";
    side?: string | null;
    tags?: string[];
    strokes?: AnnotationGeometry[];
    notes?: string | null;
  },
): Promise<{ strat: StratRecord }> {
  return requestJson(`/api/strats/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function deleteStrat(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/strats/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function fetchCallouts(
  mapId?: string,
  opts?: { signal?: AbortSignal },
): Promise<{ callouts: CalloutRecord[] }> {
  const q = buildQuery({ mapId });
  return requestJson(`/api/callouts${q}`, opts?.signal ? { signal: opts.signal } : undefined);
}

export async function createCallout(body: {
  mapId: string;
  name: string;
  x: number;
  z: number;
  color?: string | null;
}): Promise<{ callout: CalloutRecord }> {
  return requestJson("/api/callouts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updateCallout(
  id: string,
  patch: { name?: string; x?: number; z?: number; color?: string | null },
): Promise<{ callout: CalloutRecord }> {
  return requestJson(`/api/callouts/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function deleteCallout(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/callouts/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function fetchMentalDashboard(opts?: { signal?: AbortSignal }): Promise<MentalDashboardResponse> {
  return requestJson("/api/mental", opts?.signal ? { signal: opts.signal } : undefined);
}

export async function saveMentalLog(body: {
  loggedDate?: string;
  energy: number;
  sleep: number;
  stress: number;
  mood: number;
  notes?: string | null;
}): Promise<{ log: MentalLogRecord }> {
  return requestJson("/api/mental", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function deleteMentalLog(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/mental/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// --- v4 GSN Parity: Session Debrief, My Stats & Post-Session Reviews ---

export interface SessionReviewRecord {
  id: string;
  sessionKey: string;
  scrimId: string | null;
  reviewerName: string;
  focusPlayerId: string | null;
  stars: number;
  comms: number;
  teamwork: number;
  mental: number;
  aim: number;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DebriefSessionItem {
  sessionKey: string;
  label: string;
  date: string;
  scrimId: string | null;
  roomType: "custom" | "ranked" | "training";
  opponent: string | null;
  mapCount: number;
  wins: number;
  losses: number;
  draws: number;
  modes: GameMode[];
  replayIds: string[];
  latestAt: number;
}

export interface DebriefSessionResponse {
  sessionKey: string | null;
  session: {
    sessionKey: string;
    label: string;
    date: string;
    scrimId: string | null;
    roomType: "custom" | "ranked" | "training";
    opponent: string | null;
    mapCount: number;
    latestAt: number;
  } | null;
  debrief: SessionDebriefResult;
  reviews: SessionReviewRecord[];
}

export interface MyStatsResponse {
  roomType: "custom" | "ranked" | "training" | "all";
  profile: PlayerProfileAnalysis;
}

export async function fetchDebriefSessions(params?: {
  roomType?: "custom" | "ranked" | "training" | "all";
  teamTag?: string;
  rosterId?: string;
  focusPlayerId?: string;
  includeTraining?: boolean;
  signal?: AbortSignal;
}): Promise<{ sessions: DebriefSessionItem[] }> {
  const { signal, ...rest } = params ?? {};
  const q = buildQuery(rest);
  return requestJson(`/api/analytics/debrief/sessions${q}`, signal ? { signal } : undefined);
}

export async function fetchSessionDebrief(params?: {
  sessionKey?: string;
  roomType?: "custom" | "ranked" | "training" | "all";
  teamTag?: string;
  rosterId?: string;
  focusPlayerId?: string;
  focusTeam?: TeamId;
  focusSide?: "us" | "opponent";
  includeBots?: boolean;
  signal?: AbortSignal;
}): Promise<DebriefSessionResponse> {
  const { signal, ...rest } = params ?? {};
  const q = buildQuery(rest);
  return requestJson(`/api/analytics/debrief/session${q}`, signal ? { signal } : undefined);
}

export async function fetchMyStats(params?: {
  playerId?: string;
  roomType?: "custom" | "ranked" | "training" | "all";
  mapId?: number;
  mode?: GameMode;
  teamTag?: string;
  rosterId?: string;
  lastN?: number;
  from?: string;
  to?: string;
  progressionMetric?: ObjectiveMetricKey;
  includeBots?: boolean;
  signal?: AbortSignal;
}): Promise<MyStatsResponse> {
  const { signal, ...rest } = params ?? {};
  const q = buildQuery(rest);
  return requestJson(`/api/analytics/my-stats${q}`, signal ? { signal } : undefined);
}

export async function fetchSessionReviews(
  sessionKey?: string,
  opts?: { signal?: AbortSignal },
): Promise<{ reviews: SessionReviewRecord[] }> {
  const q = buildQuery({ sessionKey });
  return requestJson(`/api/reviews${q}`, opts?.signal ? { signal: opts.signal } : undefined);
}

export async function saveSessionReview(body: {
  id?: string;
  sessionKey: string;
  scrimId?: string | null;
  reviewerName: string;
  focusPlayerId?: string | null;
  stars: number;
  comms: number;
  teamwork: number;
  mental: number;
  aim: number;
  notes?: string | null;
}): Promise<{ review: SessionReviewRecord }> {
  return requestJson("/api/reviews", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function deleteSessionReview(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/reviews/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface DebriefPdfRequest {
  kind: "session" | "match";
  preset: "one_page" | "full";
  format?: "pdf" | "png";
  replayId?: string;
  sessionKey?: string;
  roomType?: "custom" | "ranked" | "training" | "all";
  teamTag?: string;
  rosterId?: string;
  focusPlayerId?: string;
  focusTeam?: number;
  focusSide?: "us" | "opponent";
  includeBots?: boolean;
}

export class DebriefPdfUnavailableError extends Error {
  code: string;

  constructor(message: string, code = "PDF_BROWSER_NOT_FOUND") {
    super(message);
    this.code = code;
  }
}

export async function downloadDebriefPdf(
  body: DebriefPdfRequest,
): Promise<{ blob: Blob; filename: string }> {
  const fmt = body.format === "png" ? "png" : "pdf";
  const endpoint = fmt === "png" ? "/api/analytics/debrief/png" : "/api/analytics/debrief/pdf";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: mergeAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ ...body, format: fmt }),
  });
  if (!res.ok) {
    let errCode = "";
    let errMsg = `HTTP ${res.status} ${res.statusText}`;
    try {
      const json = (await res.json()) as { error?: string; code?: string };
      if (json?.error) errMsg = json.error;
      if (json?.code) errCode = json.code;
    } catch {
      // ignore non-json error response
    }
    if (res.status === 501 || errCode === "PDF_BROWSER_NOT_FOUND") {
      throw new DebriefPdfUnavailableError(errMsg, errCode || "PDF_BROWSER_NOT_FOUND");
    }
    throw new Error(errMsg);
  }
  const disp = res.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disp);
  const filename =
    match?.[1] ??
    `codm-${body.kind}-${body.preset === "one_page" ? "1page" : "full"}-debrief.${fmt}`;
  const blob = await res.blob();
  return { blob, filename };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface DebriefPngChunk {
  index: number;
  total: number;
  title: string;
  filename: string;
  width: number;
  height: number;
  mimeType: "image/png";
  base64: string;
}

export interface DebriefPngChunksResponse {
  total: number;
  chunks: DebriefPngChunk[];
}

export function base64PngToBlob(base64: string): Blob {
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i);
  }
  return new Blob([bytes], { type: "image/png" });
}

export async function downloadDebriefPngChunks(
  body: Omit<DebriefPdfRequest, "format">,
): Promise<DebriefPngChunksResponse> {
  const res = await fetch("/api/analytics/debrief/png-chunks", {
    method: "POST",
    headers: mergeAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let errCode = "";
    let errMsg = `HTTP ${res.status} ${res.statusText}`;
    try {
      const json = (await res.json()) as { error?: string; code?: string };
      if (json?.error) errMsg = json.error;
      if (json?.code) errCode = json.code;
    } catch {
      // ignore non-json error response
    }
    if (res.status === 501 || errCode === "PDF_BROWSER_NOT_FOUND") {
      throw new DebriefPdfUnavailableError(errMsg, errCode || "PDF_BROWSER_NOT_FOUND");
    }
    throw new Error(errMsg);
  }
  return (await res.json()) as DebriefPngChunksResponse;
}
