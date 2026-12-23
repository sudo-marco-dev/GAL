import type {
  AffineMatrix,
  CoachingAnalysis,
  ControlAnalysis,
  GunfightAnalysis,
  HardpointAnalysis,
  MapControlAnalysis,
  MatchDebrief,
  MatchRatingAnalysis,
  ObjectiveMetricKey,
  PixelPoint2D,
  SmoothWarpAnchor,
  SnDAnalysis,
  SpawnRelayAnalysis,
  UtilityAnalysis,
  WorldPoint2D,
} from "@codm/analytics";
import type {
  GameMode,
  MatchReplayV1,
  PlayerMovementSummary,
  ReplayFlagOverride,
  ReplayQualityFlag,
  ReplayRegion,
  TeamId,
} from "@codm/replay-parser";

export const DEFAULT_CODM_PACKAGE = "com.garena.game.codm" as const;
export const SUPPORTED_CODM_PACKAGES = [
  "com.garena.game.codm",
  "com.activision.callofduty.shooter",
] as const;

export type SupportedCodmPackage = (typeof SUPPORTED_CODM_PACKAGES)[number];

export const REPLAY_SUBDIR = "files/RecordFiles/HistoryFiles";

export interface AdbDevice {
  serial: string;
  state: string;
  model?: string;
}

export interface AdbRunner {
  devices(): Promise<AdbDevice[]>;
  listReplayFiles(packageName: string, serial?: string): Promise<string[]>;
  pullReplayHeader?(remotePath: string, maxBytes?: number, serial?: string): Promise<Uint8Array>;
  pullReplayFile(remotePath: string, serial?: string): Promise<Uint8Array>;
}

export interface DriveRemoteFile {
  id: string;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
}

export interface DriveRunner {
  listBinFiles(folderId: string): Promise<DriveRemoteFile[]>;
  downloadFile(fileId: string): Promise<Uint8Array>;
}

export interface ServerOptions {
  dbPath?: string;
  dataDir?: string;
  samplesDir?: string;
  adbRunner?: AdbRunner;
  driveRunner?: DriveRunner;
}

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
  objectiveTicks?: number;
  deviceModel?: string;
  accountBind?: string;
  mpRankPoints?: number;
  clan?: string;
  movement?: PlayerMovementSummary;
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
  qualityFlags?: ReplayQualityFlag[];
  flagOverride?: ReplayFlagOverride | null;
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
  crepPath?: string | null;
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
  qualityFlags?: ReplayQualityFlag[];
  flagOverride?: ReplayFlagOverride | null;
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

export interface PlayerAliasRecord {
  id: string;
  playerKey: string;
  alias: string;
  canonicalName: string | null;
  teamTag: string | null;
  notes: string | null;
  createdAt: number;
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
  /** World (x, z) coordinates mapped via fittedMatrix */
  polygon: WorldPoint2D[];
  /** Fixed pixel coordinates in 2000x2000 Gamecoach tactical image space */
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

export interface AnnotationRecord {
  id: string;
  replayId: string;
  roundLabel: string | null;
  tMs: number | null;
  kind: string;
  geometry: unknown;
  label: string | null;
  color: string | null;
  createdAt: number;
}

export type { ObjectiveMetricKey };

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

export interface ObjectiveRecord {
  id: string;
  title: string;
  metricKey: ObjectiveMetricKey;
  targetValue: number;
  comparator: "lte" | "gte";
  scopeMode: "all" | "hardpoint" | "snd" | "control";
  notes: string | null;
  active: boolean;
  createdAt: number;
}

export interface StratRecord {
  id: string;
  mapId: string;
  mode: string;
  title: string;
  side: string | null;
  tags: string[];
  strokes: unknown[];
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

export interface CachedReplayAnalyticsV1 {
  schemaVersion: number;
  hasHuman: boolean;
  includeBots?: boolean;
  focusTeam: TeamId;
  objectiveTicksByPlayer?: Record<string, number>;
  gunfights: GunfightAnalysis;
  rating: MatchRatingAnalysis;
  mapControl: MapControlAnalysis;
  utility: UtilityAnalysis;
  spawnRelay?: SpawnRelayAnalysis;
  hardpoint?: HardpointAnalysis;
  snd?: SnDAnalysis;
  control?: ControlAnalysis;
  coaching?: CoachingAnalysis;
  debrief: MatchDebrief;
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
  playerAliases: PlayerAliasRecord[];
  mapCalibrations: MapCalibrationRecord[];
  annotations: AnnotationRecord[];
  objectives?: ObjectiveRecord[];
  strats?: StratRecord[];
  callouts?: CalloutRecord[];
  mentalLogs?: MentalLogRecord[];
  sessionReviews?: SessionReviewRecord[];
}
