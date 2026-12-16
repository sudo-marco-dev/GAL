import type { AffineMatrix, PixelPoint2D, WorldPoint2D } from "@codm/analytics";
import type { GameMode, MatchReplayV1, ReplayRegion, TeamId } from "@codm/replay-parser";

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

export interface PlayerAliasRecord {
  id: string;
  playerKey: string;
  alias: string;
  canonicalName: string | null;
  teamTag: string | null;
  notes: string | null;
  createdAt: number;
}

export interface ZoneOverride {
  id: string;
  label: string;
  x: number;
  z: number;
  widthM: number;
  depthM: number;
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

export type ObjectiveMetricKey =
  | "untraded_isolated_pct"
  | "utility_pressure_pct"
  | "no_gun_deaths"
  | "hp_3rd_arrival_sec"
  | "snd_first_blood_win_pct"
  | "match_rating"
  | "kd";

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
}
