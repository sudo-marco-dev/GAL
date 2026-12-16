export type GameMode = "hardpoint" | "snd" | "control" | "training" | "unknown";

export type TeamId = 0 | 1;

export type ReplayRegion = "garena" | "global";

export interface ReplayBounds {
  minX: number;
  maxX: number;
  minY?: number;
  maxY?: number;
  minZ: number;
  maxZ: number;
}

export interface PlayerStats {
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  damage: number;
  objectiveTicks: number;
}

export interface PlayerInfo {
  id: string;
  entityId: number;
  ign: string;
  team: TeamId;
  slot: number;
  clan?: string;
  isSpectator?: boolean;
  isBot?: boolean;
  isPov?: boolean;
  weaponLoadouts: number[];
  stats: PlayerStats;
}

export interface EntitySample {
  playerId: string;
  x: number;
  y: number;
  z: number;
  yawDeg: number;
  hp: number;
  alive: boolean;
  weaponId?: number;
  vx?: number;
  vz?: number;
  /** True when this 100ms bucket carries forward the player's previous known coordinates (no position packet decoded in this bucket). */
  carried?: boolean;
}

export interface TickSample {
  tMs: number;
  entities: EntitySample[];
}

export type ReplayEventType =
  | "kill"
  | "death"
  | "damage"
  | "spawn"
  | "hill_change"
  | "bomb_pickup"
  | "bomb_plant"
  | "bomb_defuse"
  | "zone_capture"
  | "round_start"
  | "round_end"
  | "utility_use"
  | "utility_detonate";

export type UtilityKind =
  | "lethal"
  | "smoke"
  | "tactical"
  | "trophy"
  | "scorestreak"
  | "operator"
  | "launcher"
  | "unknown";

export interface UtilityProjectile {
  objectId: number;
  itemId: number;
  kind: UtilityKind;
  ownerId?: string;
  team?: TeamId;
  spawnMs: number;
  spawnPos: { x: number; y: number; z: number };
  landMs?: number;
  landPos?: { x: number; y: number; z: number };
  detonateMs?: number;
  detonatePos?: { x: number; y: number; z: number };
  path?: Array<{ tMs: number; x: number; y: number; z: number }>;
  targetId?: string;
}

export interface PlayerLoadoutPreset {
  playerId: string;
  slot: number;
  name: string;
  primaryId?: number;
  attachmentIds: number[];
  secondaryId?: number;
  lethalId?: number;
  tacticalId?: number;
  perkIds: number[];
}

export interface ReplayEvent {
  tMs: number;
  type: ReplayEventType;
  actorId?: string;
  targetId?: string;
  weaponId?: number;
  x?: number;
  y?: number;
  z?: number;
  team?: TeamId;
  data?: Record<string, unknown>;
}

export interface RoundSegment {
  index: number;
  label: string;
  startMs: number;
  unlockMs?: number;
  endMs: number;
  hillIndex?: number;
  hillCentroid?: { x: number; z: number };
  atkTeam?: TeamId;
  winnerTeam?: TeamId;
  outcome?: string;
  scoreAfter?: [number, number];
  livesRemaining?: [number, number];
}

export interface ControlCaptureEvent {
  tMs: number;
  roundIndex: number;
  zone: "A" | "B";
  zoneIdx: 0 | 1;
  state: number;
  progress: number;
  rate: number;
}

export interface ControlLivesSnapshot {
  tMs: number;
  roundIndex: number;
  lives: [number, number];
}

export interface HardpointHill {
  index: number;
  label: string;
  x: number;
  z: number;
  radiusM: number;
}

export interface ReplayMeta {
  replayHash: string;
  matchSessionId: string;
  region: ReplayRegion;
  recordedAt: number;
  mapId: number;
  mapName: string;
  mode: GameMode;
  durationMs: number;
  finalScore: [number, number];
  povPlayerIds: string[];
  formatVersion: number;
  bounds: ReplayBounds;
  voiceUri?: string;
  playlistTag?: number;
  modeEnum?: number;
  timeLimitSec?: number;
  scoreLimit?: number;
  tickConfig?: number;
  footerWord?: number;
  roomType?: "custom" | "ranked" | "training";
  hasRules?: boolean;
  spectatorCount?: number;
  botCount?: number;
  maskedPlayerCount?: number;
  liveStartMs?: number;
}

export interface MatchReplayV1 {
  schemaVersion: 1;
  parserPlugin: string;
  meta: ReplayMeta;
  players: PlayerInfo[];
  ticks: TickSample[];
  events: ReplayEvent[];
  rounds: RoundSegment[];
  hills?: HardpointHill[];
  utilityProjectiles?: UtilityProjectile[];
  loadoutPresets?: PlayerLoadoutPreset[];
  controlCaptures?: ControlCaptureEvent[];
  controlLives?: ControlLivesSnapshot[];
}

export interface DecodeOptions {
  region?: ReplayRegion;
  formatVersions?: number[];
  tickBucketMs?: number;
  includeBots?: boolean;
  includeSpectators?: boolean;
}

export interface DecoderPlugin {
  readonly id: string;
  canDecode(buffer: Uint8Array, options?: DecodeOptions): boolean;
  decode(buffer: Uint8Array, options?: DecodeOptions): MatchReplayV1;
}

export class ReplayDecodeError extends Error {
  public readonly code: string;

  constructor(message: string, code = "REPLAY_DECODE_ERROR") {
    super(message);
    this.name = "ReplayDecodeError";
    this.code = code;
  }
}
