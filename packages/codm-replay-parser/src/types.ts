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

export type PlayerStance =
  | "stand"
  | "sprint"
  | "slide"
  | "jump"
  | "crouch"
  | "prone"
  | "mantle";

export type PlayerBindType = "garena" | "facebook" | "other" | "none";

export interface PlayerDeviceProfile {
  level?: number;
  mpRankPoints?: number;
  brRankPoints?: number;
  clan?: string;
  deviceModel?: string;
  osVersion?: string;
  gpu?: string;
  ispCarrier?: string;
  networkType?: string;
  accountBind: PlayerBindType;
  avatarId?: number;
  frameId?: number;
  weaponMastery?: {
    weaponId: number;
    customName?: string;
  };
  regionPings?: Array<{ regionId: number; pingMs: number }>;
  minPingMs?: number;
  avgPingMs?: number;
  maxPingMs?: number;
}

export interface PlayerMovementSummary {
  slides: number;
  jumps: number;
  crouches: number;
  prones: number;
  mantles: number;
  distanceM: number;
  maxSpeedMs: number;
}

export interface ReplayForensicsMeta {
  headerBytes: number;
  chunkCount: number;
  totalSubpackets: number;
  serverToken?: string;
  opcodeCounts: Record<string, number>;
  nativeSpawnCount: number;
  damageHitCount: number;
  equipmentUpdateCount: number;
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
  equippedOperatorSkillId?: number;
  equippedScorestreaks?: number[];
  stats: PlayerStats;
  profile?: PlayerDeviceProfile;
  movement?: PlayerMovementSummary;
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
  vy?: number;
  vz?: number;
  stance?: PlayerStance;
  ammoInMag?: number;
  ammoReserve?: number;
  /** True when this tick bucket carries forward the player's previous known coordinates (no position packet decoded in this bucket). */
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
  posTracks?: Record<string, Array<[number, number, number, number]>>;
  viewTracks?: Record<string, Array<[number, number]>>;
  operatorChargeTracks?: Record<string, Array<[number, number]>>;
  streakScoreTracks?: Record<string, Array<[number, number]>>;
  pingTracks?: Record<string, Array<[number, number]>>;
  combatActionTracks?: Record<string, Array<[number, 0 | 1]>>;
  ammoShotsFired?: Record<string, number>;
  events: ReplayEvent[];
  rounds: RoundSegment[];
  hills?: HardpointHill[];
  utilityProjectiles?: UtilityProjectile[];
  loadoutPresets?: PlayerLoadoutPreset[];
  controlCaptures?: ControlCaptureEvent[];
  controlLives?: ControlLivesSnapshot[];
  forensics?: ReplayForensicsMeta;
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
  public readonly reasons?: string[];

  constructor(message: string, code = "REPLAY_DECODE_ERROR", reasons?: string[]) {
    super(message);
    this.name = "ReplayDecodeError";
    this.code = code;
    if (reasons && reasons.length > 0) {
      this.reasons = reasons;
    }
  }
}
