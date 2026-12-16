import type {
  AffineMatrix,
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
  PixelPoint2D,
  ScoutingAnalysis,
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
  durationMs: number;
  finalScore: [number, number];
  scrimId: string | null;
  notes: string | null;
  povPlayerIds: string[];
  players: ReplayPlayerSummary[];
  roundsCount: number;
  killsCount: number;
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
  notes: string | null;
  createdAt: number;
}

export interface ReplayPovRecord {
  id: string;
  replayId: string;
  sha256: string;
  povPlayerId: string | null;
  rawPath: string;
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
  playedAt: number | null;
  notes: string | null;
  createdAt: number;
  replayCount?: number;
  wins?: number;
  losses?: number;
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
}

export interface MapCalibrationTransform {
  presetSlug?: string | null;
  imageStyle?: "tactical" | "ingame" | "blueprint" | "custom" | null;
  opacity?: number;
  contrast?: number;
  mirrorX?: boolean;
  zoneOverrides?: ZoneOverride[];
}

export interface MapCalibrationRecord {
  mapId: string;
  mode: "svg" | "local_image" | "blueprint" | "tactical" | "ingame";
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
  | { type: "polyline" | "polygon" | "stroke"; points: WorldPoint2D[] }
  | { type: "arrow" | "line"; from: WorldPoint2D; to: WorldPoint2D }
  | { type: "circle"; center: WorldPoint2D; radiusM: number }
  | { type: "pin"; point: WorldPoint2D };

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
  found: number;
  imported: number;
  duplicates: number;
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

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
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
  mode?: GameMode;
  roomType?: "custom" | "ranked" | "training" | "all";
  mapId?: number;
  includeTraining?: boolean;
}): Promise<{ replays: ReplaySummary[] }> {
  const q = buildQuery({
    scrimId: params?.scrimId,
    mode: params?.mode,
    roomType: params?.roomType,
    mapId: params?.mapId,
    includeTraining: params?.includeTraining,
  });
  return requestJson(`/api/replays${q}`);
}

export async function fetchReplayDetail(id: string): Promise<ReplayDetailResponse> {
  return requestJson(`/api/replays/${encodeURIComponent(id)}`);
}

export async function uploadReplayFile(
  file: File,
  opts?: {
    scrimId?: string | null;
    region?: ReplayRegion;
    packageName?: string;
    notes?: string;
  },
): Promise<{ duplicate: boolean; id: string; summary: ReplaySummary; replay?: MatchReplayV1 }> {
  const form = new FormData();
  if (opts?.scrimId) form.append("scrimId", opts.scrimId);
  if (opts?.region) form.append("region", opts.region);
  if (opts?.packageName) form.append("packageName", opts.packageName);
  if (opts?.notes) form.append("notes", opts.notes);
  form.append("file", file, file.name);
  return requestJson("/api/replays/upload", {
    method: "POST",
    body: form,
  });
}

export async function mergeReplayPov(
  primaryReplayId: string,
  input: { secondaryReplayId: string } | { file: File; region?: ReplayRegion },
): Promise<{ id: string; replay: MatchReplayV1; summary: ReplaySummary; povs: ReplayPovRecord[] }> {
  if ("secondaryReplayId" in input) {
    return requestJson(`/api/replays/${encodeURIComponent(primaryReplayId)}/merge-pov`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secondaryReplayId: input.secondaryReplayId }),
    });
  }
  const form = new FormData();
  if (input.region) form.append("region", input.region);
  form.append("file", input.file, input.file.name);
  return requestJson(`/api/replays/${encodeURIComponent(primaryReplayId)}/merge-pov`, {
    method: "POST",
    body: form,
  });
}

export async function patchReplay(
  id: string,
  patch: { scrimId?: string | null; mapName?: string; notes?: string | null },
): Promise<{ metaRow: ReplayRowMeta; summary: ReplaySummary }> {
  return requestJson(`/api/replays/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function deleteReplay(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/replays/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function exportBundle(): Promise<ExportBundleV1> {
  return requestJson("/api/replays/export");
}

export async function importBundle(
  bundle: ExportBundleV1,
): Promise<{ ok: boolean; imported: Record<string, number> }> {
  return requestJson("/api/replays/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(bundle),
  });
}

export async function fetchScrims(): Promise<{ scrims: ScrimRecord[] }> {
  return requestJson("/api/scrims");
}

export async function createScrim(body: {
  name: string;
  opponent?: string | null;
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
  from?: string;
  to?: string;
  includeTraining?: boolean;
  includeBots?: boolean;
}): Promise<OverviewAnalyticsResponse> {
  const q = buildQuery({
    mapId: params?.mapId,
    mode: params?.mode,
    roomType: params?.roomType,
    opponent: params?.opponent,
    scrimId: params?.scrimId,
    from: params?.from,
    to: params?.to,
    includeTraining: params?.includeTraining,
    includeBots: params?.includeBots,
  });
  return requestJson(`/api/analytics/overview${q}`);
}

export async function fetchReplayAnalytics(
  id: string,
  includeBots?: boolean,
): Promise<ReplayAnalyticsResponse> {
  const q = buildQuery({ includeBots });
  return requestJson(`/api/analytics/replay/${encodeURIComponent(id)}${q}`);
}

export async function fetchHeatmap(body: {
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
}): Promise<HeatmapResult> {
  return requestJson("/api/analytics/heatmap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function fetchMaps(): Promise<{
  maps: CatalogMapEntry[];
  calibrations: MapCalibrationRecord[];
}> {
  return requestJson("/api/maps");
}

export async function fetchMapDetail(mapId: string | number): Promise<MapDetailResponse> {
  return requestJson(`/api/maps/${encodeURIComponent(String(mapId))}`);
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
    mode: "svg" | "local_image" | "blueprint" | "tactical" | "ingame";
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

export async function fetchAnnotations(
  replayId: string,
): Promise<{ replayId: string; annotations: AnnotationRecord[] }> {
  return requestJson(`/api/annotations/${encodeURIComponent(replayId)}`);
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

export async function fetchAdbStatus(): Promise<AdbStatusResponse> {
  return requestJson("/api/adb/status");
}

export async function syncAdbReplays(body?: {
  packageName?: SupportedCodmPackage;
  serial?: string;
  scrimId?: string | null;
}): Promise<AdbSyncResponse> {
  return requestJson("/api/adb/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? { packageName: DEFAULT_CODM_PACKAGE }),
  });
}

export async function fetchDriveStatus(): Promise<DriveStatusResponse> {
  return requestJson("/api/drive/status");
}

export async function importLocalDriveSamples(body?: {
  dir?: string;
  scrimId?: string | null;
  region?: ReplayRegion;
  filenames?: string[];
}): Promise<DriveImportResponse> {
  return requestJson("/api/drive/import-local", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

export async function syncRemoteDrive(body?: {
  folderId?: string;
  scrimId?: string | null;
  region?: ReplayRegion;
  filenames?: string[];
  limit?: number;
}): Promise<DriveImportResponse> {
  return requestJson("/api/drive/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

// --- v2 Analytics: Debrief, Utility, Spawns, Scouting ---

export async function fetchReplayDebrief(
  id: string,
  params?: { focusTeam?: TeamId; includeBots?: boolean },
): Promise<{ id: string; debrief: MatchDebrief }> {
  const q = buildQuery({
    focusTeam: params?.focusTeam,
    includeBots: params?.includeBots,
  });
  return requestJson(`/api/analytics/debrief/${encodeURIComponent(id)}${q}`);
}

export async function fetchReplayDebriefMarkdown(
  id: string,
  focusTeam?: TeamId,
): Promise<string> {
  const q = buildQuery({ focusTeam, format: "markdown" });
  const res = await fetch(`/api/analytics/debrief/${encodeURIComponent(id)}${q}`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.text();
}

export async function fetchReplayUtility(
  id: string,
  includeBots?: boolean,
): Promise<{ id: string; utility: UtilityAnalysis }> {
  const q = buildQuery({ includeBots });
  return requestJson(`/api/analytics/utility/${encodeURIComponent(id)}${q}`);
}

export async function fetchUtilityMetaOverview(params?: {
  mapId?: number;
  mode?: GameMode;
  scrimId?: string;
  includeBots?: boolean;
}): Promise<MultiMatchUtilitySummary> {
  const q = buildQuery(params ?? {});
  return requestJson(`/api/analytics/utility${q}`);
}

export async function fetchHardpointSpawns(body?: {
  replayIds?: string[];
  mapId?: number;
  hillIndex?: number;
  timing?: SpawnTimingBucket;
  team?: TeamId | "all";
  includeBots?: boolean;
}): Promise<HardpointSpawnAnalysis> {
  return requestJson("/api/analytics/spawns", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

export async function fetchScouting(params?: {
  opponentKey?: string;
  mapId?: number;
  focusTeam?: TeamId;
  focusClanTag?: string;
  includeBots?: boolean;
}): Promise<ScoutingAnalysis> {
  const q = buildQuery(params ?? {});
  return requestJson(`/api/analytics/scouting${q}`);
}

// --- v3 Development: Objectives, Playbook Strats & Callouts, Mental Check-in ---

export type ObjectiveMetricKey =
  | "untraded_isolated_pct"
  | "utility_pressure_pct"
  | "no_gun_deaths"
  | "hp_3rd_arrival_sec"
  | "snd_first_blood_win_pct"
  | "match_rating"
  | "kd";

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

export async function fetchObjectives(): Promise<{ objectives: EvaluatedObjective[] }> {
  return requestJson("/api/objectives");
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
}): Promise<{ strats: StratRecord[] }> {
  const q = buildQuery(params ?? {});
  return requestJson(`/api/strats${q}`);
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

export async function deleteStrat(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/strats/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function fetchCallouts(mapId?: string): Promise<{ callouts: CalloutRecord[] }> {
  const q = buildQuery({ mapId });
  return requestJson(`/api/callouts${q}`);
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

export async function deleteCallout(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/callouts/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function fetchMentalDashboard(): Promise<MentalDashboardResponse> {
  return requestJson("/api/mental");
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
