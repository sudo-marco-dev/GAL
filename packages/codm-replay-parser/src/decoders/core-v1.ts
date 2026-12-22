import {
  getProtoBytes,
  getProtoBytesList,
  getProtoNumber,
  getProtoString,
  getProtoVarint,
  parseProto,
} from "../proto.js";
import {
  classifyUtilityKind,
  lookupMap,
  lookupMode,
  lookupOperatorSkill,
  normalizeIgn,
} from "../registries/index.js";
import { sha256Hex } from "../sha256.js";
import { decodeC3Packet } from "./c3-decoder.js";
import {
  type ControlCaptureEvent,
  type ControlLivesSnapshot,
  type DecodeOptions,
  type DecoderPlugin,
  type EntitySample,
  type HardpointHill,
  type MatchReplayV1,
  type PlayerBindType,
  type PlayerDeviceProfile,
  type PlayerInfo,
  type PlayerLoadoutPreset,
  type PlayerMovementSummary,
  type PlayerStance,
  type PlayerStats,
  type ReplayBounds,
  type ReplayEvent,
  type ReplayForensicsMeta,
  ReplayDecodeError,
  type ReplayRegion,
  type RoundSegment,
  type TeamId,
  type TickSample,
  type UtilityProjectile,
} from "../types.js";

const DEFAULT_SUPPORTED_VERSIONS = [5002];
const DEFAULT_TICK_BUCKET_MS = 50;
const DEFAULT_HARDPOINT_RADIUS_M = 5.5;

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const asciiDecoder = new TextDecoder("ascii", { fatal: false });

export interface CoreDecoderConfig {
  readonly pluginId: string;
  readonly defaultRegion: ReplayRegion;
  readonly defaultSupportedVersions?: number[];
}

export interface ParsedHeaderPreview {
  headerLen: number;
  formatVersion: number;
  voiceUri: string;
  inferredRegion: ReplayRegion;
}

export function isExplicitGlobalVoiceUri(voiceUri: string): boolean {
  const lower = voiceUri.toLowerCase();
  return (
    lower.includes("activision") ||
    lower.includes("global") ||
    lower.includes("us.voice") ||
    lower.includes("eu.voice") ||
    lower.includes("na.voice") ||
    lower.includes("latam.voice") ||
    lower.includes("jp.voice")
  );
}

export function inferRegionFromVoiceUri(
  voiceUri: string,
  fallback: ReplayRegion = "garena",
): ReplayRegion {
  const lower = voiceUri.toLowerCase();
  if (lower.includes("sg.voice") || lower.includes("garena")) {
    return "garena";
  }
  if (isExplicitGlobalVoiceUri(lower)) {
    return "global";
  }
  return fallback;
}

export interface HeaderPrefixInspection extends ParsedHeaderPreview {
  mapId: number;
  mode: MatchReplayV1["meta"]["mode"];
  roomType: "custom" | "ranked" | "training";
  matchSessionId: string;
  recordedAt: number;
  playlistTag: number;
  hasRules: boolean;
  roomFlag: number;
}

function parseReplayHeaderEnvelope(
  buffer: Uint8Array,
  supportedVersions: number[] = DEFAULT_SUPPORTED_VERSIONS,
  allowPrefix = false,
) {
  if (buffer.byteLength < 28) {
    throw new ReplayDecodeError(
      `Replay file too small (${buffer.byteLength} bytes, minimum 28)`,
      "TRUNCATED_HEADER",
    );
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const headerLen = view.getUint32(0, true);
  const maxAllowed = allowPrefix ? buffer.byteLength : buffer.byteLength - 8;
  if (headerLen < 16 || 4 + headerLen > maxAllowed) {
    throw new ReplayDecodeError(
      `Invalid header length ${headerLen} for buffer of ${buffer.byteLength} bytes`,
      "INVALID_HEADER_LEN",
    );
  }
  const headerBytes = buffer.subarray(4, 4 + headerLen);
  const root = parseProto(headerBytes);
  const f1Bytes = getProtoBytes(root, 1);
  const f2Bytes = getProtoBytes(root, 2);
  if (!f1Bytes || !f2Bytes) {
    throw new ReplayDecodeError(
      "Missing required protobuf header sections f1 or f2",
      "MISSING_HEADER_FIELDS",
    );
  }
  const f1 = parseProto(f1Bytes);
  const f2 = parseProto(f2Bytes);
  const formatVersion = getProtoNumber(f1, 1, 0);
  if (!supportedVersions.includes(formatVersion)) {
    throw new ReplayDecodeError(
      `Unsupported replay formatVersion ${formatVersion} (supported: ${supportedVersions.join(", ")})`,
      "UNSUPPORTED_VERSION",
    );
  }
  const voiceUri = getProtoString(f2, 23, "");
  return { headerLen, formatVersion, voiceUri, f1, f2 };
}

function resolveRoomTypeFromHeader(
  mode: MatchReplayV1["meta"]["mode"],
  f41: number,
  playlistTag: number,
  roomFlag: number,
  hasRules: boolean,
  f39: number,
): "custom" | "ranked" | "training" {
  if (
    mode === "training" ||
    f41 === 1 ||
    playlistTag === 106101 ||
    playlistTag === 108001 ||
    roomFlag === 0
  ) {
    return "training";
  }
  if (
    roomFlag === 1 ||
    hasRules ||
    playlistTag === 200101 ||
    playlistTag === 201101 ||
    playlistTag === 210001
  ) {
    return "custom";
  }
  if (
    roomFlag === 2 ||
    f39 === 8 ||
    playlistTag === 400002 ||
    playlistTag === 400008 ||
    playlistTag === 400032
  ) {
    return "ranked";
  }
  return "custom";
}

export function previewReplayHeader(
  buffer: Uint8Array,
  supportedVersions: number[] = DEFAULT_SUPPORTED_VERSIONS,
): ParsedHeaderPreview {
  const { headerLen, formatVersion, voiceUri } = parseReplayHeaderEnvelope(
    buffer,
    supportedVersions,
    false,
  );
  return {
    headerLen,
    formatVersion,
    voiceUri,
    inferredRegion: inferRegionFromVoiceUri(voiceUri, "garena"),
  };
}

/**
 * Inspects just the protobuf header prefix (no trailing chunks needed) to identify
 * match mode and custom/ranked/training room type before pulling a full file.
 */
export function inspectReplayHeaderPrefix(
  buffer: Uint8Array,
  supportedVersions: number[] = DEFAULT_SUPPORTED_VERSIONS,
): HeaderPrefixInspection {
  const { headerLen, formatVersion, voiceUri, f2 } = parseReplayHeaderEnvelope(
    buffer,
    supportedVersions,
    true,
  );
  const mapId = getProtoNumber(f2, 7, 0);
  const matchSessionId = getProtoVarint(f2, 19, 0n).toString();
  const modeEnum = getProtoNumber(f2, 28, 0);
  const recordedAt = Number(getProtoVarint(f2, 30, 0n));
  const rulesBytes = getProtoBytes(f2, 32);
  const hasRules = Boolean(rulesBytes && rulesBytes.byteLength > 0);
  const playlistTag = getProtoNumber(f2, 42, 0);
  const roomFlag = getProtoNumber(f2, 17, -1);
  const f39 = getProtoNumber(f2, 39, 0);
  const f41 = getProtoNumber(f2, 41, 0);
  const mode = lookupMode(playlistTag, modeEnum).mode;
  const roomType = resolveRoomTypeFromHeader(mode, f41, playlistTag, roomFlag, hasRules, f39);
  return {
    headerLen,
    formatVersion,
    voiceUri,
    inferredRegion: inferRegionFromVoiceUri(voiceUri, "garena"),
    mapId,
    mode,
    roomType,
    matchSessionId,
    recordedAt,
    playlistTag,
    hasRules,
    roomFlag,
  };
}

export function unpackSubpackets(pkt: Uint8Array): Uint8Array[] {
  if (pkt.byteLength === 0) return [];
  const op = pkt[0];
  if ((op === 0x2a || op === 0xc5) && pkt.byteLength >= 2) {
    const count = pkt[1];
    let off = 2;
    const slices: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      if (off + 2 > pkt.byteLength) return [pkt];
      const subLen = pkt[off] | (pkt[off + 1] << 8);
      off += 2;
      if (off + subLen > pkt.byteLength) return [pkt];
      slices.push(pkt.subarray(off, off + subLen));
      off += subLen;
    }
    if (off !== pkt.byteLength) return [pkt];
    const out: Uint8Array[] = [];
    for (const s of slices) {
      for (const inner of unpackSubpackets(s)) {
        out.push(inner);
      }
    }
    return out;
  }
  if (op === 0xad && pkt.byteLength >= 3) {
    const subLen = pkt[1] | (pkt[2] << 8);
    if (3 + subLen === pkt.byteLength) {
      return unpackSubpackets(pkt.subarray(3));
    }
  }
  return [pkt];
}

function readCString(buf: Uint8Array, start: number, decoder: TextDecoder): string {
  if (start >= buf.byteLength) return "";
  let end = start;
  while (end < buf.byteLength && buf[end] !== 0) {
    end++;
  }
  return decoder.decode(buf.subarray(start, end));
}

function emptyStats(): PlayerStats {
  return {
    kills: 0,
    deaths: 0,
    assists: 0,
    score: 0,
    damage: 0,
    objectiveTicks: 0,
  };
}

function applyProp(stats: PlayerStats, pid: number, val: number, onlyIfZero = false): void {
  if (pid === 0x0101 && (!onlyIfZero || stats.kills === 0)) {
    stats.kills = val;
  } else if (pid === 0x0102 && (!onlyIfZero || stats.deaths === 0)) {
    stats.deaths = val;
  } else if (pid === 0x0104 && (!onlyIfZero || stats.score === 0)) {
    stats.score = val;
  } else if (pid === 0x0123 && (!onlyIfZero || stats.assists === 0)) {
    stats.assists = val;
  } else if (pid === 0x0124 && (!onlyIfZero || stats.objectiveTicks === 0)) {
    stats.objectiveTicks = val;
  } else if (pid === 0x0129 && (!onlyIfZero || stats.damage === 0)) {
    stats.damage = Math.floor(val / 100);
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toTeamId(protoTeam: number): TeamId {
  return protoTeam === 2 ? 1 : 0;
}

interface RosterEntry {
  uid: string;
  rawTeam: number;
  team: TeamId;
  slot: number;
  ign: string;
  clan: string;
  isSpectator: boolean;
  profile?: PlayerDeviceProfile;
}

interface RawPosUpdate {
  eid: number;
  x: number;
  y: number;
  z: number;
  yawDeg?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  stance?: PlayerStance;
  ammoInMag?: number;
  ammoReserve?: number;
}

interface RawSpawn {
  tMs: number;
  eid: number;
  x: number;
  y: number;
  z: number;
}

interface RawEquipUpdate {
  tMs: number;
  eid: number;
  weaponId: number;
  ammoInMag?: number;
  ammoReserve?: number;
}

interface MovementTracker {
  slides: number;
  jumps: number;
  crouches: number;
  prones: number;
  mantles: number;
  distanceM: number;
  maxSpeedMs: number;
  lastX?: number;
  lastZ?: number;
  lastStance?: PlayerStance;
  lastTransitionAt: Partial<Record<PlayerStance, number>>;
}

function classifyAccountBind(avatarUrl: string): PlayerBindType {
  const clean = avatarUrl.trim();
  if (!clean) return "none";
  if (/garena/i.test(clean)) return "garena";
  if (/facebook\.com/i.test(clean)) return "facebook";
  return "other";
}

function classifyC1Stance(
  stanceByte: number,
  moveFlag: number,
  vx: number,
  vz: number,
): PlayerStance {
  if (stanceByte === 0x0e) return "slide";
  if (stanceByte === 0x01) return "jump";
  if (stanceByte === 0x02) return "crouch";
  if (stanceByte === 0x09) return "prone";
  if (stanceByte === 0x0b) return "mantle";
  const horiz = Math.hypot(vx, vz);
  if (moveFlag === 1 || horiz >= 4.5) return "sprint";
  return "stand";
}

function updateMovementTracker(
  mt: MovementTracker,
  tMs: number,
  xm: number,
  zm: number,
  vx: number,
  vz: number,
  stance: PlayerStance,
): void {
  if (mt.lastX !== undefined && mt.lastZ !== undefined) {
    const stepM = Math.hypot(xm - mt.lastX, zm - mt.lastZ);
    if (stepM <= 12.0) {
      mt.distanceM += stepM;
    }
  }
  mt.lastX = xm;
  mt.lastZ = zm;
  const horizSpeed = Math.hypot(vx, vz);
  if (horizSpeed <= 16.5 && horizSpeed > mt.maxSpeedMs) {
    mt.maxSpeedMs = horizSpeed;
  }
  if (
    mt.lastStance !== stance &&
    (stance === "slide" ||
      stance === "jump" ||
      stance === "crouch" ||
      stance === "prone" ||
      stance === "mantle")
  ) {
    const prevAt = mt.lastTransitionAt[stance] ?? -9999;
    if (tMs - prevAt >= 350) {
      if (stance === "slide") mt.slides++;
      else if (stance === "jump") mt.jumps++;
      else if (stance === "crouch") mt.crouches++;
      else if (stance === "prone") mt.prones++;
      else if (stance === "mantle") mt.mantles++;
      mt.lastTransitionAt[stance] = tMs;
    }
  }
  mt.lastStance = stance;
}

interface RawKill {
  tMs: number;
  killerEid: number;
  victimEid: number;
  weaponId: number;
  x: number;
  y: number;
  z: number;
}

interface RawEntityPropUpdate {
  tMs: number;
  eid: number; // -1 for deferred local POV 0x0e
  pid: number;
  val: number;
}

interface RawUtilityRecord {
  objectId: number;
  itemId: number;
  ownerEid: number;
  spawnMs: number;
  spawnPos: { x: number; y: number; z: number };
  landMs?: number;
  landPos?: { x: number; y: number; z: number };
  detonateMs?: number;
  detonatePos?: { x: number; y: number; z: number };
  path: Array<{ tMs: number; x: number; y: number; z: number }>;
  targetEid?: number;
}

interface RawLoadoutRecord {
  eid: number;
  slot: number;
  name: string;
  primaryId?: number;
  attachmentIds: number[];
  secondaryId?: number;
  lethalId?: number;
  tacticalId?: number;
  perkIds: number[];
}

interface RawSndRound {
  index: number;
  label: string;
  startMs: number;
  endMs: number;
  planted: boolean;
  plantMs?: number;
  plantPos?: { x: number; y: number; z: number };
  carrierEids: number[];
  winnerTeam?: TeamId;
  outcome?: string;
  scoreAfter?: [number, number];
}

interface RawHit {
  tMs: number;
  attackerEid: number;
  targetEid: number;
  weaponId: number;
  damage: number;
  hitFlag: number;
  hitboxZone: number;
  headshot: boolean;
  ax: number;
  ay: number;
  az: number;
  tx: number;
  ty: number;
  tz: number;
  impactPos?: { x: number; y: number; z: number };
  hpAfter?: number;
  maxHp?: number;
  burstIndex?: number;
  shotSeq?: number;
}

interface RawControlRound {
  index: number;
  label: string;
  startMs: number;
  endMs: number;
  winnerTeam?: TeamId;
  outcome?: string;
  scoreAfter?: [number, number];
  livesRemaining: [number, number];
  capturedZones: Set<"A" | "B">;
}

interface RawSndEvent {
  tMs: number;
  type: "round_start" | "round_end" | "bomb_pickup" | "bomb_plant" | "bomb_defuse" | "zone_capture";
  eid?: number;
  team?: TeamId;
  x?: number;
  y?: number;
  z?: number;
  data?: Record<string, unknown>;
}

interface DeferredHpHoldSample {
  hillIdx: number;
  ctrlRawTeam: number;
  eid: number;
  x: number;
  z: number;
}

export function decodeCoreV1(
  buffer: Uint8Array,
  config: CoreDecoderConfig,
  options?: DecodeOptions,
): MatchReplayV1 {
  const supportedVersions = options?.formatVersions ?? config.defaultSupportedVersions ?? DEFAULT_SUPPORTED_VERSIONS;
  const tickBucketMs = Math.max(10, options?.tickBucketMs ?? DEFAULT_TICK_BUCKET_MS);
  const includeBots = options?.includeBots ?? true;
  const includeSpectators = options?.includeSpectators ?? true;

  const preview = previewReplayHeader(buffer, supportedVersions);
  const headerLen = preview.headerLen;
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  const root = parseProto(buffer.subarray(4, 4 + headerLen));
  const f2 = parseProto(getProtoBytes(root, 2)!);

  const mapId = getProtoNumber(f2, 7, 0);
  const serverToken = getProtoString(f2, 9, "").trim() || undefined;
  const headerRecorderUid = getProtoVarint(f2, 12, 0n).toString();
  const tickConfig = getProtoNumber(f2, 13, 0);
  const matchSessionId = getProtoVarint(f2, 19, 0n).toString();
  const voiceUri = preview.voiceUri;
  const region = options?.region ?? inferRegionFromVoiceUri(voiceUri, config.defaultRegion);
  const modeEnum = getProtoNumber(f2, 28, 0);
  const recordedAt = Number(getProtoVarint(f2, 30, 0n));

  const rulesBytes = getProtoBytes(f2, 32);
  const hasRules = Boolean(rulesBytes && rulesBytes.byteLength > 0);
  const rules = rulesBytes ? parseProto(rulesBytes) : undefined;
  const timeLimitSec = rules ? getProtoNumber(rules, 1, 0) : 0;
  const scoreLimitHeader = rules ? getProtoNumber(rules, 2, 0) : 0;
  const playlistTag = getProtoNumber(f2, 42, 0);
  const roomFlag = getProtoNumber(f2, 17, -1);
  const f39 = getProtoNumber(f2, 39, 0);
  const f41 = getProtoNumber(f2, 41, 0);

  const modeEntry = lookupMode(playlistTag, modeEnum);
  const mode = modeEntry.mode;
  const mapEntry = lookupMap(mapId);

  const roomType = resolveRoomTypeFromHeader(mode, f41, playlistTag, roomFlag, hasRules, f39);

  const roster: RosterEntry[] = [];
  const uidToRoster = new Map<string, RosterEntry>();
  for (const entryBytes of getProtoBytesList(f2, 6)) {
    const entry = parseProto(entryBytes);
    const uid = getProtoVarint(entry, 1, 0n).toString();
    const rawTeam = getProtoNumber(entry, 2, 1);
    const slot = getProtoNumber(entry, 3, 0);
    const profBytes = getProtoBytes(entry, 6);
    const prof = profBytes ? parseProto(profBytes) : undefined;
    const ign = prof ? getProtoString(prof, 2, "") : "";
    const clan = prof ? getProtoString(prof, 20, "").trim() : "";

    let profile: PlayerDeviceProfile | undefined;
    if (prof) {
      const avBytes = getProtoBytes(prof, 3);
      const av = avBytes ? parseProto(avBytes) : undefined;
      const avatarId = av ? getProtoNumber(av, 1, 0) || undefined : undefined;
      const frameId = av ? getProtoNumber(av, 2, 0) || undefined : undefined;
      const avatarUrl = av ? getProtoString(av, 3, "") : "";

      const wmBytes = getProtoBytes(prof, 100);
      const wm = wmBytes ? parseProto(wmBytes) : undefined;
      const wmWeaponId = wm ? getProtoNumber(wm, 1, 0) : 0;
      const wmCustomName = wm ? getProtoString(wm, 4, "").trim() : "";

      const rawPings = getProtoBytesList(prof, 125);
      const fallbackPings = rawPings.length > 0 ? rawPings : getProtoBytesList(prof, 38);
      const pingByRegion = new Map<number, number>();
      for (const pBytes of fallbackPings) {
        const pm = parseProto(pBytes);
        const regionId = getProtoNumber(pm, 1, -1);
        const pingMs = getProtoNumber(pm, 2, 0);
        if (regionId >= 0 && pingMs > 0 && pingMs < 5000) {
          pingByRegion.set(regionId, pingMs);
        }
      }
      const regionPings = Array.from(pingByRegion.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([regionId, pingMs]) => ({ regionId, pingMs }));
      const minPingMs =
        regionPings.length > 0 ? Math.min(...regionPings.map((r) => r.pingMs)) : undefined;

      const level = getProtoNumber(prof, 5, 0) || undefined;
      const mpRankPoints = getProtoNumber(prof, 11, 0) || undefined;
      const brRankPoints = getProtoNumber(prof, 12, 0) || undefined;
      const ispCarrier = getProtoString(prof, 35, "").trim() || undefined;
      const networkType = getProtoString(prof, 36, "").trim() || undefined;
      const osVersion = getProtoString(prof, 121, "").trim() || undefined;
      const deviceModel = getProtoString(prof, 122, "").trim() || undefined;
      const gpu = getProtoString(prof, 123, "").trim() || undefined;

      profile = {
        accountBind: classifyAccountBind(avatarUrl),
        ...(level !== undefined ? { level } : {}),
        ...(mpRankPoints !== undefined ? { mpRankPoints } : {}),
        ...(brRankPoints !== undefined ? { brRankPoints } : {}),
        ...(clan ? { clan } : {}),
        ...(deviceModel ? { deviceModel } : {}),
        ...(osVersion ? { osVersion } : {}),
        ...(gpu ? { gpu } : {}),
        ...(ispCarrier ? { ispCarrier } : {}),
        ...(networkType ? { networkType } : {}),
        ...(avatarId !== undefined ? { avatarId } : {}),
        ...(frameId !== undefined ? { frameId } : {}),
        ...(wmWeaponId > 0
          ? { weaponMastery: { weaponId: wmWeaponId, ...(wmCustomName ? { customName: wmCustomName } : {}) } }
          : {}),
        ...(regionPings.length > 0 ? { regionPings, minPingMs } : {}),
      };
    }

    const rec: RosterEntry = {
      uid,
      rawTeam,
      team: toTeamId(rawTeam),
      slot,
      ign,
      clan,
      isSpectator: rawTeam === 3,
      profile,
    };
    roster.push(rec);
    uidToRoster.set(uid, rec);
  }

  const streamEnd = buffer.byteLength - 8;
  let off = 4 + headerLen;
  let lastChunkTsSec = 0;
  let chunkCount = 0;
  let totalSubpackets = 0;
  let nativeSpawnCount = 0;
  let equipmentUpdateCount = 0;
  let sawNative07 = false;
  const opcodeCounts: Record<string, number> = {};

  const eid04 = new Map<number, { rawTeam: number; ign: string }>();
  const eidDb = new Map<number, string>();
  const activeEids = new Set<number>();
  const botEids = new Set<number>();
  const op0fCounts = new Map<number, number>();
  const opC1Counts = new Map<number, number>();
  let saw0e = false;

  const entityStats = new Map<number, PlayerStats>();
  const deferred0eProps: Array<[number, number]> = [];
  const weaponLoadoutsByEid = new Map<number, number[]>();
  const latestWeaponByEid = new Map<number, number>();
  const equippedOperatorSkillByEid = new Map<number, number>();
  const rawOperatorChargeSamplesByEid = new Map<number, Array<{ tMs: number; skillId: number; cur: number }>>();
  const maxOperatorChargeObservedBySkill = new Map<number, number>();
  const scorestreakSlotsByEid = new Map<number, Map<number, number[]>>();
  const activeScorestreaks0x6fByEid = new Map<number, number[]>();
  const rawStreakScoreByEid = new Map<number, Array<[number, number]>>();
  const rawPingByEid = new Map<number, Array<[number, number]>>();
  const rawCombatActionByEid = new Map<number, Array<[number, 0 | 1]>>();
  const lastAmmoStateByEid = new Map<number, { weaponId: number; ammoInMag: number }>();
  const ammoShotsFiredByEid = new Map<number, number>();
  const latestPosM = new Map<number, { x: number; y: number; z: number }>();

  const bucketPosUpdates = new Map<number, Map<number, RawPosUpdate>>();
  const bucketKills = new Map<number, RawKill[]>();
  const bucketEntityProps = new Map<number, RawEntityPropUpdate[]>();
  const bucketSpawns = new Map<number, RawSpawn[]>();
  const bucketHits = new Map<number, RawHit[]>();
  const bucketEquipment = new Map<number, RawEquipUpdate[]>();
  const rawPosTrackByEid = new Map<number, Array<[number, number, number, number]>>();
  const rawViewTrackByEid = new Map<number, Array<[number, number]>>();
  const c3KfHistoryBySlot = new Map<number, Array<{ x: number; y: number; z: number }>>();
  const c3LastSeqBySlot = new Map<number, { seq: number; tMs: number }>();
  const c3SlotToEid = new Map<number, number>();
  const recentPosForSlotMatch: Array<{ eid: number; tMs: number; x: number; z: number }> = [];
  const deadAtMsByEid = new Map<number, number>();
  const movementByEid = new Map<number, MovementTracker>();
  const c3MovementBySlot = new Map<
    number,
    MovementTracker & { lastTMs?: number; lastY?: number; c3Samples: number }
  >();
  const allKills: RawKill[] = [];
  const allHits: RawHit[] = [];
  const rawSndEvents: RawSndEvent[] = [];
  const hpEvents: ReplayEvent[] = [];
  const controlCaptures: ControlCaptureEvent[] = [];
  const controlLives: ControlLivesSnapshot[] = [];
  const rawUtilities = new Map<number, RawUtilityRecord>();
  const standaloneDetonations: Array<{
    tMs: number;
    objectId: number;
    itemId: number;
    ownerEid: number;
    x: number;
    y: number;
    z: number;
  }> = [];
  const rawLoadouts = new Map<string, RawLoadoutRecord>();

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const updateBounds = (xm: number, ym: number, zm: number): void => {
    if (xm < minX) minX = xm;
    if (xm > maxX) maxX = xm;
    if (ym < minY) minY = ym;
    if (ym > maxY) maxY = ym;
    if (zm < minZ) minZ = zm;
    if (zm > maxZ) maxZ = zm;
  };

  const ensureStats = (eid: number): PlayerStats => {
    let st = entityStats.get(eid);
    if (!st) {
      st = emptyStats();
      entityStats.set(eid, st);
    }
    return st;
  };

  const recordWeapon = (eid: number, weaponId: number): void => {
    if (weaponId <= 0) return;
    latestWeaponByEid.set(eid, weaponId);
    let list = weaponLoadoutsByEid.get(eid);
    if (!list) {
      list = [];
      weaponLoadoutsByEid.set(eid, list);
    }
    if (!list.includes(weaponId)) {
      list.push(weaponId);
    }
  };

  const recordAmmoSample = (eid: number, weaponId: number, ammoInMag: number): void => {
    if (weaponId < 10_000_000 || weaponId >= 40_000_000 || ammoInMag > 300) return;
    const prev = lastAmmoStateByEid.get(eid);
    if (prev && prev.weaponId === weaponId && ammoInMag < prev.ammoInMag) {
      const delta = prev.ammoInMag - ammoInMag;
      if (delta > 0 && delta <= 12) {
        ammoShotsFiredByEid.set(eid, (ammoShotsFiredByEid.get(eid) ?? 0) + delta);
      }
    }
    lastAmmoStateByEid.set(eid, { weaponId, ammoInMag });
  };

  const recordPos = (bucketMs: number, upd: RawPosUpdate, lowPriority = false): void => {
    let map = bucketPosUpdates.get(bucketMs);
    if (!map) {
      map = new Map();
      bucketPosUpdates.set(bucketMs, map);
    }
    const prev = map.get(upd.eid);
    if (prev) {
      if (lowPriority) {
        if (prev.yawDeg === undefined && upd.yawDeg !== undefined) {
          prev.yawDeg = upd.yawDeg;
        }
        if (prev.vx === undefined && upd.vx !== undefined) prev.vx = upd.vx;
        if (prev.vy === undefined && upd.vy !== undefined) prev.vy = upd.vy;
        if (prev.vz === undefined && upd.vz !== undefined) prev.vz = upd.vz;
        if (prev.stance === undefined && upd.stance !== undefined) prev.stance = upd.stance;
        return;
      }
      map.set(upd.eid, {
        eid: upd.eid,
        x: upd.x,
        y: upd.y,
        z: upd.z,
        yawDeg: upd.yawDeg ?? prev.yawDeg,
        vx: upd.vx ?? prev.vx,
        vy: upd.vy ?? prev.vy,
        vz: upd.vz ?? prev.vz,
        stance: upd.stance ?? prev.stance,
        ammoInMag: upd.ammoInMag ?? prev.ammoInMag,
        ammoReserve: upd.ammoReserve ?? prev.ammoReserve,
      });
    } else {
      map.set(upd.eid, upd);
    }
  };

  let team1Score = 0;
  let team2Score = 0;
  let propScoreLimit = scoreLimitHeader;
  let liveStartMs: number | undefined;

  // Hardpoint state
  let hpLastKey = "";
  const hpSegments: RoundSegment[] = [];
  const hpHoldSamples = new Map<number, Array<[number, number]>>();
  const deferredHpHoldSamples: DeferredHpHoldSample[] = [];
  let currentHillIdx = 255;
  let currentCtrl = 255;

  // S&D state
  const sndRounds: RawSndRound[] = [];
  let sndActive: RawSndRound | null = null;
  let prevTimer = 0;
  let prevCarrier = 0;
  let bombPlanted = false;
  let plantMs = 0;

  // Control state
  const ctrlRounds: RawControlRound[] = [];
  let ctrlActive: RawControlRound | null = null;
  let ctrlLives1 = 30;
  let ctrlLives2 = 30;
  const lastCtrlCapByZone: Record<0 | 1, string> = { 0: "", 1: "" };

  while (off < streamEnd) {
    if (off + 12 > streamEnd) {
      throw new ReplayDecodeError(`Truncated chunk header at offset ${off}`, "TRUNCATED_CHUNK_HEADER");
    }
    // chunkIndex = view.getInt32(off, true);
    const tsSec = view.getFloat32(off + 4, true);
    if (!Number.isFinite(tsSec) || tsSec < 0) {
      throw new ReplayDecodeError(
        "Invalid non-finite or negative chunk timestamp",
        "INVALID_CHUNK_TIMESTAMP",
      );
    }
    const plen = view.getUint32(off + 8, true);
    off += 12;
    if (off + plen > streamEnd) {
      throw new ReplayDecodeError(`Truncated chunk payload at offset ${off}`, "TRUNCATED_CHUNK_PAYLOAD");
    }
    const payload = buffer.subarray(off, off + plen);
    off += plen;
    chunkCount++;
    lastChunkTsSec = tsSec;

    const rawTMs = Math.round(tsSec * 10_000) / 10;
    const tMs = Math.round(tsSec * 1000);
    const bucketMs = Math.floor(tMs / tickBucketMs) * tickBucketMs;

    const recordRawPos = (
      eid: number,
      xm: number,
      ym: number,
      zm: number,
      minStepMs = 20,
    ): void => {
      let pt = rawPosTrackByEid.get(eid);
      if (!pt) {
        pt = [];
        rawPosTrackByEid.set(eid, pt);
      }
      const rx = round2(xm);
      const rz = round2(zm);
      const ry = round2(ym);
      const last = pt[pt.length - 1];
      if (!last) {
        pt.push([rawTMs, rx, rz, ry]);
        return;
      }
      const dt = rawTMs - last[0];
      if (dt < minStepMs) return;
      const moved =
        minStepMs > 0 &&
        Math.hypot(rx - last[1], rz - last[2]) < 0.05 &&
        Math.abs(ry - last[3]) < 0.05;
      if (moved && dt < 450) return;
      pt.push([rawTMs, rx, rz, ry]);
    };

    const recordRawView = (eid: number, yawDeg: number, minStepMs = 20): void => {
      let vt = rawViewTrackByEid.get(eid);
      if (!vt) {
        vt = [];
        rawViewTrackByEid.set(eid, vt);
      }
      const ry = round2(((yawDeg % 360) + 360) % 360);
      const last = vt[vt.length - 1];
      if (!last) {
        vt.push([rawTMs, ry]);
        return;
      }
      const dt = rawTMs - last[0];
      if (dt < minStepMs) return;
      const diff = Math.abs((((ry - last[1] + 540) % 360) - 180));
      if (minStepMs > 0 && diff < 1.2 && dt < 450) return;
      vt.push([rawTMs, ry]);
    };

    const recordRawTrack = (eid: number, xm: number, ym: number, zm: number, yawDeg: number): void => {
      recordRawPos(eid, xm, ym, zm, 20);
      recordRawView(eid, yawDeg, 20);
    };

    const pushSlotMatchRef = (eid: number, xm: number, zm: number): void => {
      recentPosForSlotMatch.push({ eid, tMs: rawTMs, x: xm, z: zm });
      while (recentPosForSlotMatch.length > 64 && rawTMs - recentPosForSlotMatch[0].tMs > 1000) {
        recentPosForSlotMatch.shift();
      }
    };

    for (const sub of unpackSubpackets(payload)) {
      if (sub.byteLength === 0) continue;
      const op = sub[0];
      totalSubpackets++;
      const opHex = `0x${op.toString(16).padStart(2, "0")}`;
      opcodeCounts[opHex] = (opcodeCounts[opHex] ?? 0) + 1;
      const subView = new DataView(sub.buffer, sub.byteOffset, sub.byteLength);

      if (op === 0x04 && sub.byteLength >= 7) {
        const eid = subView.getUint32(1, true);
        const rawTeam = sub[5];
        const ign = readCString(sub, 6, utf8Decoder);
        eid04.set(eid, { rawTeam, ign });
        if (eid >= 20000) {
          botEids.add(eid);
        } else {
          activeEids.add(eid);
        }
      } else if (op === 0xdb && sub.byteLength >= 11) {
        const eid = subView.getUint32(1, true);
        const uidAscii = readCString(sub, 10, asciiDecoder).trim();
        if (uidAscii) {
          eidDb.set(eid, uidAscii);
        }
        if (eid < 20000) {
          activeEids.add(eid);
        }
      } else if (op === 0xc1 && sub.byteLength === 41) {
        const eid = subView.getUint32(1, true);
        const xm = subView.getInt32(5, true) / 100;
        const ym = subView.getInt32(9, true) / 100;
        const zm = subView.getInt32(13, true) / 100;
        // CODM 0xc1/0x9b yaw byte uses 0 deg = +Z (aligned directly with atan2(dx, dz))
        const yawDeg = (sub[18] * 360) / 256;
        const vx = subView.getInt16(20, true) / 100;
        const vy = subView.getInt16(22, true) / 100;
        const vz = subView.getInt16(24, true) / 100;
        const stance = classifyC1Stance(sub[26], sub[32], vx, vz);

        let mt = movementByEid.get(eid);
        if (!mt) {
          mt = {
            slides: 0,
            jumps: 0,
            crouches: 0,
            prones: 0,
            mantles: 0,
            distanceM: 0,
            maxSpeedMs: 0,
            lastTransitionAt: {},
          };
          movementByEid.set(eid, mt);
        }
        updateMovementTracker(mt, tMs, xm, zm, vx, vz, stance);

        latestPosM.set(eid, { x: xm, y: ym, z: zm });
        updateBounds(xm, ym, zm);
        pushSlotMatchRef(eid, xm, zm);
        recordRawTrack(eid, xm, ym, zm, yawDeg);
        recordPos(bucketMs, { eid, x: xm, y: ym, z: zm, yawDeg, vx, vy, vz, stance });
        if (eid < 20000) {
          activeEids.add(eid);
          opC1Counts.set(eid, (opC1Counts.get(eid) ?? 0) + 1);
        } else {
          botEids.add(eid);
        }
      } else if (op === 0x9b && sub.byteLength === 32) {
        const eid = subView.getUint32(1, true);
        const ammoInMag = sub[7];
        const xm = subView.getInt32(13, true) / 100;
        const ym = subView.getInt32(17, true) / 100;
        const zm = subView.getInt32(21, true) / 100;
        const wid9b = subView.getUint32(25, true);
        const yawDeg = (sub[29] * 360) / 256;
        if (wid9b >= 10_000_000 && wid9b < 70_000_000) {
          recordWeapon(eid, wid9b);
          recordAmmoSample(eid, wid9b, ammoInMag);
        }
        latestPosM.set(eid, { x: xm, y: ym, z: zm });
        updateBounds(xm, ym, zm);
        recordRawTrack(eid, xm, ym, zm, yawDeg);
        recordPos(bucketMs, { eid, x: xm, y: ym, z: zm, yawDeg, ammoInMag });
        if (eid < 20000) {
          activeEids.add(eid);
        } else {
          botEids.add(eid);
        }
      } else if (op === 0xc3) {
        const decodedC3 = decodeC3Packet(sub);
        if (decodedC3) {
          for (const rec of decodedC3.records) {
            const prevSeq = c3LastSeqBySlot.get(rec.slot);
            if (prevSeq !== undefined) {
              if (prevSeq.seq === decodedC3.seq) continue;
              // Reject backwards-seq killcam replay packets unless stream restarted or >5s idle
              const fwdDiff = (decodedC3.seq - prevSeq.seq) & 0xffff;
              if (fwdDiff >= 0x8000 && rawTMs - prevSeq.tMs < 5000) continue;
            }
            c3LastSeqBySlot.set(rec.slot, { seq: decodedC3.seq, tMs: rawTMs });

            const eid =
              c3SlotToEid.get(rec.slot) ??
              (rec.slot >= 1 && rec.slot <= 12 ? 9999 + rec.slot : -1);
            if (eid < 0) continue;

            let xm: number;
            let ym: number;
            let zm: number;
            if (rec.full) {
              if (
                !Number.isFinite(rec.x) ||
                !Number.isFinite(rec.z) ||
                Math.abs(rec.x) > 500 ||
                Math.abs(rec.z) > 500
              ) {
                continue;
              }
              let hist = c3KfHistoryBySlot.get(rec.slot);
              if (!hist) {
                hist = [];
                c3KfHistoryBySlot.set(rec.slot, hist);
              }
              const lastKf = hist[hist.length - 1];
              if (
                !lastKf ||
                Math.hypot(rec.x - lastKf.x, rec.z - lastKf.z) > 0.01 ||
                Math.abs(rec.y - lastKf.y) > 0.01
              ) {
                hist.push({ x: rec.x, y: rec.y, z: rec.z });
                if (hist.length > 8) hist.shift();
              }
              xm = rec.x;
              ym = rec.y;
              zm = rec.z;
              if (!c3SlotToEid.has(rec.slot)) {
                let bestEid: number | null = null;
                let bestDist = 0.35;
                for (let ri = recentPosForSlotMatch.length - 1; ri >= 0; ri--) {
                  const ref = recentPosForSlotMatch[ri];
                  if (Math.abs(rawTMs - ref.tMs) > 300) continue;
                  const d = Math.hypot(xm - ref.x, zm - ref.z);
                  if (d <= bestDist) {
                    bestDist = d;
                    bestEid = ref.eid;
                  }
                }
                if (bestEid !== null) {
                  c3SlotToEid.set(rec.slot, bestEid);
                  const syntheticEid = 9999 + rec.slot;
                  if (syntheticEid !== bestEid) {
                    const synLatest = latestPosM.get(syntheticEid);
                    if (synLatest && !latestPosM.has(bestEid)) {
                      latestPosM.set(bestEid, synLatest);
                    }
                    latestPosM.delete(syntheticEid);
                    deadAtMsByEid.delete(syntheticEid);

                    const synPos = rawPosTrackByEid.get(syntheticEid);
                    if (synPos && synPos.length > 0) {
                      const dest = rawPosTrackByEid.get(bestEid) ?? [];
                      const mergedPos = [...synPos, ...dest].sort((a, b) => a[0] - b[0]);
                      rawPosTrackByEid.set(bestEid, mergedPos);
                      rawPosTrackByEid.delete(syntheticEid);
                    }

                    const synView = rawViewTrackByEid.get(syntheticEid);
                    if (synView && synView.length > 0) {
                      const dest = rawViewTrackByEid.get(bestEid) ?? [];
                      const mergedView = [...synView, ...dest].sort((a, b) => a[0] - b[0]);
                      rawViewTrackByEid.set(bestEid, mergedView);
                      rawViewTrackByEid.delete(syntheticEid);
                    }

                    for (const bucketMap of bucketPosUpdates.values()) {
                      const synUpd = bucketMap.get(syntheticEid);
                      if (synUpd) {
                        if (!bucketMap.has(bestEid)) {
                          bucketMap.set(bestEid, { ...synUpd, eid: bestEid });
                        }
                        bucketMap.delete(syntheticEid);
                      }
                    }
                  }
                }
              }
            } else {
              const hist = c3KfHistoryBySlot.get(rec.slot);
              if (!hist || hist.length === 0) continue;
              const prevPos = latestPosM.get(eid);
              const newest = hist[hist.length - 1];
              if (!prevPos) {
                if (Math.hypot(rec.dx, rec.dz) > 20) continue;
                xm = newest.x + rec.dx;
                ym = newest.y + rec.dy;
                zm = newest.z + rec.dz;
              } else {
                // Match against recent baseline keyframe closest to prevPos to survive unacked spawn deltas
                let bestX = newest.x + rec.dx;
                let bestY = newest.y + rec.dy;
                let bestZ = newest.z + rec.dz;
                let bestDist = Math.hypot(bestX - prevPos.x, bestZ - prevPos.z);
                if (bestDist > 8) {
                  for (let bi = hist.length - 2; bi >= 0; bi--) {
                    const b = hist[bi];
                    const cx = b.x + rec.dx;
                    const cz = b.z + rec.dz;
                    const d = Math.hypot(cx - prevPos.x, cz - prevPos.z);
                    if (d < bestDist) {
                      bestDist = d;
                      bestX = cx;
                      bestY = b.y + rec.dy;
                      bestZ = cz;
                    }
                  }
                }
                if (bestDist > 12) continue;
                xm = bestX;
                ym = bestY;
                zm = bestZ;
              }
            }

            if (!Number.isFinite(xm) || !Number.isFinite(zm) || Math.abs(xm) > 500 || Math.abs(zm) > 500) {
              continue;
            }
            const resolvedEid =
              c3SlotToEid.get(rec.slot) ??
              (rec.slot >= 1 && rec.slot <= 12 ? 9999 + rec.slot : -1);
            if (resolvedEid < 0) continue;

            const deadAt = deadAtMsByEid.get(resolvedEid);
            if (deadAt !== undefined) {
              const deathPt = latestPosM.get(resolvedEid);
              const distFromDeath = deathPt ? Math.hypot(xm - deathPt.x, zm - deathPt.z) : 0;
              if (!(rawTMs - deadAt >= 8000 && distFromDeath > 12)) {
                continue;
              }
              deadAtMsByEid.delete(resolvedEid);
            }

            let c3m = c3MovementBySlot.get(rec.slot);
            if (!c3m) {
              c3m = {
                slides: 0,
                jumps: 0,
                crouches: 0,
                prones: 0,
                mantles: 0,
                distanceM: 0,
                maxSpeedMs: 0,
                lastTransitionAt: {},
                c3Samples: 0,
              };
              c3MovementBySlot.set(rec.slot, c3m);
            }
            c3m.c3Samples += 1;

            let c3Vx = 0;
            let c3Vy = 0;
            let c3Vz = 0;
            let hasVel = false;
            if (c3m.lastX !== undefined && c3m.lastZ !== undefined && c3m.lastTMs !== undefined) {
              const dtMs = rawTMs - c3m.lastTMs;
              const stepM = Math.hypot(xm - c3m.lastX, zm - c3m.lastZ);
              if (dtMs >= 15 && stepM <= 12.0) {
                const dtSec = dtMs / 1000;
                const candVx = (xm - c3m.lastX) / dtSec;
                const candVz = (zm - c3m.lastZ) / dtSec;
                const candVy = c3m.lastY !== undefined ? (ym - c3m.lastY) / dtSec : 0;
                if (Math.hypot(candVx, candVz) <= 16.5) {
                  c3Vx = round2(candVx);
                  c3Vy = round2(candVy);
                  c3Vz = round2(candVz);
                  hasVel = true;
                }
              }
            }
            const c3Spd = hasVel ? Math.hypot(c3Vx, c3Vz) : 0;
            const c3Stance = classifyC1Stance(
              rec.stanceByte ?? 0,
              c3Spd >= 4.5 ? 1 : 0,
              c3Vx,
              c3Vz,
            );
            updateMovementTracker(c3m, tMs, xm, zm, c3Vx, c3Vz, c3Stance);
            c3m.lastTMs = rawTMs;
            c3m.lastY = ym;

            latestPosM.set(resolvedEid, { x: xm, y: ym, z: zm });
            updateBounds(xm, ym, zm);
            recordRawPos(resolvedEid, xm, ym, zm, 50);
            if (rec.yawDeg !== undefined) {
              recordRawView(resolvedEid, rec.yawDeg, 50);
            }
            recordPos(
              bucketMs,
              {
                eid: resolvedEid,
                x: xm,
                y: ym,
                z: zm,
                yawDeg: rec.yawDeg,
                ...(hasVel ? { vx: c3Vx, vy: c3Vy, vz: c3Vz } : {}),
                stance: c3Stance,
              },
              true,
            );
            if (resolvedEid < 20000) {
              activeEids.add(resolvedEid);
            } else {
              botEids.add(resolvedEid);
            }
          }
        }
      } else if (op === 0x07 && sub.byteLength >= 20) {
        const eid = subView.getUint32(1, true);
        const x = round2(subView.getInt32(5, true) / 100);
        const y = round2(subView.getInt32(9, true) / 100);
        const z = round2(subView.getInt32(13, true) / 100);
        sawNative07 = true;
        nativeSpawnCount++;
        deadAtMsByEid.delete(eid);
        pushSlotMatchRef(eid, x, z);
        latestPosM.set(eid, { x, y, z });
        updateBounds(x, y, z);
        let slist = bucketSpawns.get(bucketMs);
        if (!slist) {
          slist = [];
          bucketSpawns.set(bucketMs, slist);
        }
        slist.push({ tMs, eid, x, y, z });
        if (eid < 20000) {
          activeEids.add(eid);
        } else {
          botEids.add(eid);
        }
      } else if (op === 0x13 && sub.byteLength >= 46) {
        const eid = subView.getUint32(1, true);
        const wid = subView.getUint32(5, true);
        const ammoInMagRaw = subView.getUint16(42, true);
        const ammoResRaw = subView.getUint16(44, true);
        equipmentUpdateCount++;
        if (wid >= 10_000_000 && wid < 70_000_000) {
          recordWeapon(eid, wid);
          if (ammoInMagRaw <= 300) {
            recordAmmoSample(eid, wid, ammoInMagRaw);
          }
          let elist = bucketEquipment.get(bucketMs);
          if (!elist) {
            elist = [];
            bucketEquipment.set(bucketMs, elist);
          }
          elist.push({
            tMs,
            eid,
            weaponId: wid,
            ammoInMag: ammoInMagRaw <= 300 ? ammoInMagRaw : undefined,
            ammoReserve: ammoResRaw <= 1500 ? ammoResRaw : undefined,
          });
        }
      } else if (op === 0x06 && sub.byteLength >= 45) {
        const attackerEid = subView.getUint32(1, true);
        const targetEid = subView.getUint32(5, true);
        // CODM 0x06 encodes victim/target coordinates at bytes 11..19 and attacker coordinates at bytes 23..31
        const tx = subView.getInt32(11, true) / 100;
        const ty = subView.getInt32(15, true) / 100;
        const tz = subView.getInt32(19, true) / 100;
        const ax = subView.getInt32(23, true) / 100;
        const ay = subView.getInt32(27, true) / 100;
        const az = subView.getInt32(31, true) / 100;
        const damage = round2(subView.getUint32(35, true) / 100);
        const hitFlag = sub[39];
        const hitboxZone = sub[40];
        const weaponId = subView.getUint32(41, true);
        let impactPos: { x: number; y: number; z: number } | undefined;
        let hpAfter: number | undefined;
        let burstIndex: number | undefined;
        let shotSeq: number | undefined;
        if (sub.byteLength >= 109) {
          impactPos = {
            x: round2(subView.getInt32(45, true) / 100),
            y: round2(subView.getInt32(49, true) / 100),
            z: round2(subView.getInt32(53, true) / 100),
          };
          const rawHpAfter = round2(subView.getUint32(61, true) / 100);
          if (rawHpAfter >= 0 && rawHpAfter <= 250) {
            hpAfter = rawHpAfter;
          }
          burstIndex = subView.getUint32(86, true);
          shotSeq = subView.getUint32(91, true);
        }
        updateBounds(ax, ay, az);
        updateBounds(tx, ty, tz);
        recordWeapon(attackerEid, weaponId);
        // Fuse exact combat-frame coordinates & direct-fire aim yaw into sparse tracks
        const aCoordOk =
          Number.isFinite(ax) && Number.isFinite(az) && Math.abs(ax) <= 500 && Math.abs(az) <= 500;
        const tCoordOk =
          Number.isFinite(tx) && Number.isFinite(tz) && Math.abs(tx) <= 500 && Math.abs(tz) <= 500;
        if (aCoordOk && !deadAtMsByEid.has(attackerEid)) {
          recordRawPos(attackerEid, ax, ay, az, 25);
          if (attackerEid < 20000) {
            recordPos(bucketMs, { eid: attackerEid, x: ax, y: ay, z: az }, true);
          }
        }
        if (tCoordOk && !deadAtMsByEid.has(targetEid)) {
          recordRawPos(targetEid, tx, ty, tz, 25);
          if (targetEid < 20000) {
            recordPos(bucketMs, { eid: targetEid, x: tx, y: ty, z: tz }, true);
          }
        }
        if (
          aCoordOk &&
          tCoordOk &&
          weaponId > 0 &&
          weaponId < 40_000_000 &&
          !deadAtMsByEid.has(attackerEid) &&
          Math.hypot(tx - ax, tz - az) >= 0.8
        ) {
          const aimYaw = ((Math.atan2(tx - ax, tz - az) * 180) / Math.PI + 360) % 360;
          recordRawView(attackerEid, aimYaw, 25);
        }
        const hitRec: RawHit = {
          tMs,
          attackerEid,
          targetEid,
          weaponId,
          damage,
          hitFlag,
          hitboxZone,
          headshot: hitboxZone === 1,
          ax: round2(ax),
          ay: round2(ay),
          az: round2(az),
          tx: round2(tx),
          ty: round2(ty),
          tz: round2(tz),
          ...(impactPos ? { impactPos } : {}),
          ...(hpAfter !== undefined ? { hpAfter } : {}),
          ...(burstIndex !== undefined ? { burstIndex } : {}),
          ...(shotSeq !== undefined ? { shotSeq } : {}),
        };
        allHits.push(hitRec);
        let hlist = bucketHits.get(bucketMs);
        if (!hlist) {
          hlist = [];
          bucketHits.set(bucketMs, hlist);
        }
        hlist.push(hitRec);
      } else if (op === 0x08 && sub.byteLength >= 30) {
        const killerEid = subView.getUint32(1, true);
        const victimEid = subView.getUint32(5, true);
        const weaponId = subView.getUint32(9, true);
        const kx = subView.getInt32(18, true) / 100;
        const ky = subView.getInt32(22, true) / 100;
        const kz = subView.getInt32(26, true) / 100;
        updateBounds(kx, ky, kz);
        recordWeapon(killerEid, weaponId);
        // Record exact kill-site coordinates & attacker aim before marking victim dead
        const kCoordOk =
          Number.isFinite(kx) &&
          Number.isFinite(kz) &&
          Math.abs(kx) <= 500 &&
          Math.abs(kz) <= 500 &&
          (Math.abs(kx) > 0.01 || Math.abs(kz) > 0.01);
        if (kCoordOk) {
          recordRawPos(victimEid, kx, ky, kz, 0);
          if (weaponId > 0 && weaponId < 40_000_000) {
            const ap = latestPosM.get(killerEid);
            if (ap && Math.hypot(kx - ap.x, kz - ap.z) >= 0.8) {
              const aimYaw = ((Math.atan2(kx - ap.x, kz - ap.z) * 180) / Math.PI + 360) % 360;
              recordRawView(killerEid, aimYaw, 0);
            }
          }
        }
        deadAtMsByEid.set(victimEid, rawTMs);
        const k: RawKill = {
          tMs,
          killerEid,
          victimEid,
          weaponId,
          x: round2(kx),
          y: round2(ky),
          z: round2(kz),
        };
        allKills.push(k);
        let list = bucketKills.get(bucketMs);
        if (!list) {
          list = [];
          bucketKills.set(bucketMs, list);
        }
        list.push(k);
      } else if (op === 0x0f && sub.byteLength >= 7) {
        const eid = subView.getUint32(1, true);
        if (eid < 20000) {
          op0fCounts.set(eid, (op0fCounts.get(eid) ?? 0) + 1);
        }
        const cnt = subView.getUint16(5, true);
        if (7 + cnt * 6 <= sub.byteLength) {
          const st = ensureStats(eid);
          for (let i = 0; i < cnt; i++) {
            const pid = subView.getUint16(7 + i * 6, true);
            const val = subView.getUint32(7 + i * 6 + 2, true);
            applyProp(st, pid, val, false);
            if (pid === 0x0103 && val > 0) {
              recordWeapon(eid, val);
            }
            if (pid === 0x013a && val >= 150_000_000 && val < 160_000_000) {
              equippedOperatorSkillByEid.set(eid, val);
            }
            if (pid === 0x0120) {
              let arr = rawStreakScoreByEid.get(eid);
              if (!arr) {
                arr = [];
                rawStreakScoreByEid.set(eid, arr);
              }
              const last = arr[arr.length - 1];
              if (!last || last[1] !== val) {
                arr.push([tMs, val]);
              }
            }
            if (
              pid === 0x0103 ||
              pid === 0x0140 ||
              pid === 0x01d4 ||
              pid === 0x01d6 ||
              pid === 0x01f6
            ) {
              let list = bucketEntityProps.get(bucketMs);
              if (!list) {
                list = [];
                bucketEntityProps.set(bucketMs, list);
              }
              list.push({ tMs, eid, pid, val });
            }
          }
        }
      } else if (op === 0x0e && sub.byteLength >= 3) {
        saw0e = true;
        const cnt = subView.getUint16(1, true);
        if (3 + cnt * 6 <= sub.byteLength) {
          for (let i = 0; i < cnt; i++) {
            const pid = subView.getUint16(3 + i * 6, true);
            const val = subView.getUint32(3 + i * 6 + 2, true);
            deferred0eProps.push([pid, val]);
            if (
              pid === 0x0103 ||
              pid === 0x0140 ||
              pid === 0x01d4 ||
              pid === 0x01d6 ||
              pid === 0x01f6
            ) {
              let list = bucketEntityProps.get(bucketMs);
              if (!list) {
                list = [];
                bucketEntityProps.set(bucketMs, list);
              }
              list.push({ tMs, eid: -1, pid, val });
            }
          }
        }
      } else if (op === 0x10 && sub.byteLength >= 3) {
        const cnt = subView.getUint16(1, true);
        if (3 + cnt * 6 <= sub.byteLength) {
          for (let i = 0; i < cnt; i++) {
            const pid = subView.getUint16(3 + i * 6, true);
            const val = subView.getUint32(3 + i * 6 + 2, true);
            if (pid === 0x010d && val > 0) {
              propScoreLimit = val;
            } else if (pid === 0x010e) {
              if (mode === "snd" && val > team1Score && sndActive !== null) {
                sndActive.endMs = tMs;
                sndActive.winnerTeam = 0;
                sndActive.scoreAfter = [val, team2Score];
                sndActive.outcome =
                  bombPlanted && tMs - plantMs >= 35000 ? "Bomb Detonated" : "Elimination";
                sndRounds.push(sndActive);
                rawSndEvents.push({
                  tMs,
                  type: "round_end",
                  team: 0,
                  data: {
                    roundIndex: sndActive.index,
                    label: sndActive.label,
                    outcome: sndActive.outcome,
                    scoreAfter: sndActive.scoreAfter,
                  },
                });
                sndActive = null;
              } else if (mode === "control" && val > team1Score && ctrlActive !== null) {
                ctrlActive.endMs = tMs;
                ctrlActive.winnerTeam = 0;
                ctrlActive.scoreAfter = [val, team2Score];
                ctrlActive.livesRemaining = [ctrlLives1, ctrlLives2];
                ctrlActive.outcome =
                  ctrlActive.capturedZones.size >= 2
                    ? "Zones Captured"
                    : ctrlLives1 === 0 || ctrlLives2 === 0
                      ? "Lives Depleted"
                      : "Time";
                ctrlRounds.push(ctrlActive);
                rawSndEvents.push({
                  tMs,
                  type: "round_end",
                  team: 0,
                  data: {
                    roundIndex: ctrlActive.index,
                    label: ctrlActive.label,
                    outcome: ctrlActive.outcome,
                    scoreAfter: ctrlActive.scoreAfter,
                    livesRemaining: ctrlActive.livesRemaining,
                  },
                });
                ctrlActive = null;
              }
              team1Score = val;
            } else if (pid === 0x010f) {
              if (mode === "snd" && val > team2Score && sndActive !== null) {
                sndActive.endMs = tMs;
                sndActive.winnerTeam = 1;
                sndActive.scoreAfter = [team1Score, val];
                sndActive.outcome = bombPlanted ? "Bomb Defused" : "Elimination";
                sndRounds.push(sndActive);
                if (bombPlanted) {
                  rawSndEvents.push({
                    tMs,
                    type: "bomb_defuse",
                    team: 1,
                    data: { roundIndex: sndActive.index, label: sndActive.label },
                  });
                }
                rawSndEvents.push({
                  tMs,
                  type: "round_end",
                  team: 1,
                  data: {
                    roundIndex: sndActive.index,
                    label: sndActive.label,
                    outcome: sndActive.outcome,
                    scoreAfter: sndActive.scoreAfter,
                  },
                });
                sndActive = null;
              } else if (mode === "control" && val > team2Score && ctrlActive !== null) {
                ctrlActive.endMs = tMs;
                ctrlActive.winnerTeam = 1;
                ctrlActive.scoreAfter = [team1Score, val];
                ctrlActive.livesRemaining = [ctrlLives1, ctrlLives2];
                ctrlActive.outcome =
                  ctrlActive.capturedZones.size >= 2
                    ? "Zones Captured"
                    : ctrlLives1 === 0 || ctrlLives2 === 0
                      ? "Lives Depleted"
                      : "Time";
                ctrlRounds.push(ctrlActive);
                rawSndEvents.push({
                  tMs,
                  type: "round_end",
                  team: 1,
                  data: {
                    roundIndex: ctrlActive.index,
                    label: ctrlActive.label,
                    outcome: ctrlActive.outcome,
                    scoreAfter: ctrlActive.scoreAfter,
                    livesRemaining: ctrlActive.livesRemaining,
                  },
                });
                ctrlActive = null;
              }
              team2Score = val;
            } else if (pid === 0x0127 && mode === "control") {
              if (val !== ctrlLives1) {
                ctrlLives1 = val;
                if (ctrlActive !== null) {
                  ctrlActive.livesRemaining = [ctrlLives1, ctrlLives2];
                  controlLives.push({
                    tMs,
                    roundIndex: ctrlActive.index,
                    lives: [ctrlLives1, ctrlLives2],
                  });
                }
              }
            } else if (pid === 0x0128 && mode === "control") {
              if (val !== ctrlLives2) {
                ctrlLives2 = val;
                if (ctrlActive !== null) {
                  ctrlActive.livesRemaining = [ctrlLives1, ctrlLives2];
                  controlLives.push({
                    tMs,
                    roundIndex: ctrlActive.index,
                    lives: [ctrlLives1, ctrlLives2],
                  });
                }
              }
            } else if (pid === 0x0101 && (mode === "snd" || mode === "control")) {
              if (mode === "snd" && val > prevTimer + 10 && sndActive === null) {
                if (liveStartMs === undefined) liveStartMs = tMs;
                const rIdx = sndRounds.length + 1;
                const label = `R${rIdx}`;
                sndActive = {
                  index: rIdx,
                  label,
                  startMs: tMs,
                  endMs: tMs,
                  planted: false,
                  carrierEids: [],
                };
                bombPlanted = false;
                plantMs = 0;
                rawSndEvents.push({
                  tMs,
                  type: "round_start",
                  data: { roundIndex: rIdx, label },
                });
              } else if (mode === "control" && val > prevTimer + 10 && ctrlActive === null) {
                if (liveStartMs === undefined) liveStartMs = tMs;
                const rIdx = ctrlRounds.length + 1;
                const label = `R${rIdx}`;
                ctrlActive = {
                  index: rIdx,
                  label,
                  startMs: tMs,
                  endMs: tMs,
                  livesRemaining: [ctrlLives1, ctrlLives2],
                  capturedZones: new Set(),
                };
                lastCtrlCapByZone[0] = "";
                lastCtrlCapByZone[1] = "";
                controlLives.push({
                  tMs,
                  roundIndex: rIdx,
                  lives: [ctrlLives1, ctrlLives2],
                });
                rawSndEvents.push({
                  tMs,
                  type: "round_start",
                  data: { roundIndex: rIdx, label },
                });
              } else if (mode === "snd" && val === 45 && prevTimer > 45 && prevCarrier !== 0 && !bombPlanted) {
                bombPlanted = true;
                plantMs = tMs;
                const carrierPos = latestPosM.get(prevCarrier);
                if (sndActive !== null) {
                  sndActive.planted = true;
                  sndActive.plantMs = tMs;
                  if (carrierPos) {
                    sndActive.plantPos = {
                      x: round2(carrierPos.x),
                      y: round2(carrierPos.y),
                      z: round2(carrierPos.z),
                    };
                  }
                }
                rawSndEvents.push({
                  tMs,
                  type: "bomb_plant",
                  eid: prevCarrier,
                  x: carrierPos ? round2(carrierPos.x) : undefined,
                  y: carrierPos ? round2(carrierPos.y) : undefined,
                  z: carrierPos ? round2(carrierPos.z) : undefined,
                  data: sndActive ? { roundIndex: sndActive.index, label: sndActive.label } : undefined,
                });
              }
              prevTimer = val;
            } else if (pid === 0x0104 && mode === "snd") {
              if (val !== 0) {
                if (sndActive !== null && !sndActive.carrierEids.includes(val)) {
                  sndActive.carrierEids.push(val);
                }
                if (val !== prevCarrier) {
                  const pos = latestPosM.get(val);
                  rawSndEvents.push({
                    tMs,
                    type: "bomb_pickup",
                    eid: val,
                    x: pos ? round2(pos.x) : undefined,
                    y: pos ? round2(pos.y) : undefined,
                    z: pos ? round2(pos.z) : undefined,
                    data: sndActive ? { roundIndex: sndActive.index, label: sndActive.label } : undefined,
                  });
                }
              }
              prevCarrier = val;
            }
          }
        }
      } else if (op === 0x15 && sub.byteLength >= 25) {
        const objectId = subView.getUint32(1, true);
        const itemId = subView.getUint32(5, true);
        const ownerEid = subView.getUint32(9, true);
        const x = round2(subView.getInt32(13, true) / 100);
        const y = round2(subView.getInt32(17, true) / 100);
        const z = round2(subView.getInt32(21, true) / 100);
        if (itemId >= 10_000_000 && !rawUtilities.has(objectId)) {
          rawUtilities.set(objectId, {
            objectId,
            itemId,
            ownerEid,
            spawnMs: tMs,
            spawnPos: { x, y, z },
            path: [],
          });
        }
      } else if (op === 0x3a && sub.byteLength >= 21) {
        const objectId = subView.getUint32(1, true);
        const rec = rawUtilities.get(objectId);
        if (rec) {
          rec.landMs = tMs;
          rec.landPos = {
            x: round2(subView.getInt32(9, true) / 25600),
            y: round2(subView.getInt32(13, true) / 25600),
            z: round2(subView.getInt32(17, true) / 25600),
          };
        }
      } else if (op === 0x81 && sub.byteLength >= 21) {
        const objectId = subView.getUint32(1, true);
        const rec = rawUtilities.get(objectId);
        if (rec) {
          const x = round2(subView.getInt32(9, true) / 100);
          const y = round2(subView.getInt32(13, true) / 100);
          const z = round2(subView.getInt32(17, true) / 100);
          rec.path.push({ tMs, x, y, z });
          if (sub.byteLength >= 37) {
            const candidateTarget = subView.getUint32(33, true);
            if (candidateTarget >= 10000 && candidateTarget < 30000) {
              rec.targetEid = candidateTarget;
            }
          }
        }
      } else if (op === 0x19 && sub.byteLength >= 37) {
        const objectId = subView.getUint32(1, true);
        const itemId = subView.getUint32(5, true);
        const x = round2(subView.getInt32(25, true) / 25600);
        const y = round2(subView.getInt32(29, true) / 25600);
        const z = round2(subView.getInt32(33, true) / 25600);
        const ownerEidWord = sub.byteLength >= 45 ? subView.getUint32(41, true) >>> 16 : 0;
        const rec = rawUtilities.get(objectId);
        if (rec) {
          if (rec.detonateMs === undefined) {
            rec.detonateMs = tMs;
            rec.detonatePos = { x, y, z };
          }
        } else if (itemId >= 10_000_000) {
          standaloneDetonations.push({
            tMs,
            objectId,
            itemId,
            ownerEid: ownerEidWord,
            x,
            y,
            z,
          });
        }
      } else if (op === 0x3e && sub.byteLength >= 176) {
        const eid = subView.getUint32(1, true);
        const slot = sub[6];
        const name = readCString(sub.subarray(0, 40), 8, utf8Decoder).trim();
        const primaryId = subView.getUint32(42, true);
        const attachmentIds: number[] = [];
        for (const aOff of [50, 54, 58, 62, 66]) {
          const aid = subView.getUint32(aOff, true);
          if (aid >= 30_000_000 && aid < 40_000_000) attachmentIds.push(aid);
        }
        const secCandidate1 = subView.getUint32(86, true);
        const secCandidate2 = subView.getUint32(110, true);
        const secondaryId =
          secCandidate1 >= 10_000_000 && secCandidate1 < 20_000_000
            ? secCandidate1
            : secCandidate2 >= 10_000_000 && secCandidate2 < 20_000_000
              ? secCandidate2
              : undefined;
        const lethalId = subView.getUint32(136, true);
        const tacticalId = subView.getUint32(149, true);
        const perkIds: number[] = [];
        for (const pOff of [162, 167, 172]) {
          const pk = subView.getUint32(pOff, true);
          if (pk >= 50_000_000 && pk < 60_000_000) perkIds.push(pk);
        }
        if (primaryId >= 10_000_000 && primaryId < 20_000_000) {
          rawLoadouts.set(`${eid}:${slot}`, {
            eid,
            slot,
            name: name || `Slot ${slot + 1}`,
            primaryId,
            attachmentIds,
            secondaryId,
            lethalId: lethalId >= 40_000_000 ? lethalId : undefined,
            tacticalId: tacticalId >= 40_000_000 ? tacticalId : undefined,
            perkIds,
          });
        }
      } else if (op === 0x7c && sub.byteLength >= 15) {
        const hillIdx = sub[1];
        const ctrl = sub[6];
        const lockTimerMs = subView.getUint32(11, true);
        currentHillIdx = hillIdx;
        currentCtrl = ctrl;
        if (hillIdx < 255) {
          if (mode === "hardpoint" && liveStartMs === undefined) {
            liveStartMs = tMs;
          }
          const key = `${hillIdx}:${ctrl}`;
          if (key !== hpLastKey) {
            if (hpSegments.length === 0 || hpSegments[hpSegments.length - 1].hillIndex !== hillIdx) {
              if (hpSegments.length > 0) {
                hpSegments[hpSegments.length - 1].endMs = tMs;
              }
              hpSegments.push({
                index: hpSegments.length + 1,
                label: `P${hillIdx + 1}`,
                startMs: tMs,
                unlockMs:
                  lockTimerMs > 0 && lockTimerMs <= 30_000
                    ? tMs + lockTimerMs
                    : tMs,
                endMs: tMs,
                hillIndex: hillIdx,
              });
            }
            hpEvents.push({
              tMs,
              type: "hill_change",
              team: ctrl === 1 ? 1 : ctrl === 2 ? 0 : undefined,
              data: {
                hillIndex: hillIdx,
                label: `P${hillIdx + 1}`,
                controlState: ctrl,
                lockTimerMs,
              },
            });
            hpLastKey = key;
          }
        }
      } else if (op === 0xba && sub.byteLength >= 17) {
        const eid = subView.getUint32(1, true);
        const skillId = subView.getUint32(5, true);
        const curCharge = subView.getUint32(9, true);
        if (skillId >= 150_000_000 && skillId < 160_000_000) {
          equippedOperatorSkillByEid.set(eid, skillId);
          const prevMax = maxOperatorChargeObservedBySkill.get(skillId) ?? 0;
          if (curCharge > prevMax) {
            maxOperatorChargeObservedBySkill.set(skillId, curCharge);
          }
          let arr = rawOperatorChargeSamplesByEid.get(eid);
          if (!arr) {
            arr = [];
            rawOperatorChargeSamplesByEid.set(eid, arr);
          }
          arr.push({ tMs, skillId, cur: curCharge });
        }
      } else if (op === 0x65 && sub.byteLength >= 19 && subView.getUint16(5, true) === 0x0062) {
        const eid = subView.getUint32(1, true);
        let slotMap = scorestreakSlotsByEid.get(eid);
        if (!slotMap) {
          slotMap = new Map();
          scorestreakSlotsByEid.set(eid, slotMap);
        }
        // Scan slot entries: `<slotIdx:u8> <cnt:u8 (1..3)> <id0:u32> ...` with scorestreak IDs 60000000..60999999
        for (let p = 10; p + 6 <= sub.byteLength; p++) {
          const slotIdx = sub[p];
          const cnt = sub[p + 1];
          if (slotIdx > 25 || cnt < 1 || cnt > 3 || p + 2 + cnt * 4 > sub.byteLength) continue;
          const ids: number[] = [];
          let valid = true;
          for (let k = 0; k < cnt; k++) {
            const id = subView.getUint32(p + 2 + k * 4, true);
            if (id < 60_000_000 || id >= 61_000_000) {
              valid = false;
              break;
            }
            ids.push(id);
          }
          if (valid) {
            slotMap.set(slotIdx, ids);
            p += 1 + cnt * 4;
          }
        }
      } else if (op === 0x6f && sub.byteLength >= 11) {
        const eid = subView.getUint32(1, true);
        const cnt = Math.min(3, sub[5]);
        if (cnt > 0 && 6 + cnt * 5 <= sub.byteLength) {
          const ids: number[] = [];
          for (let k = 0; k < cnt; k++) {
            const id = subView.getUint32(6 + k * 5, true);
            if (id >= 60_000_000 && id < 61_000_000) {
              ids.push(id);
            }
          }
          if (ids.length > 0) {
            activeScorestreaks0x6fByEid.set(eid, ids);
          }
        }
      } else if (op === 0xb5 && sub.byteLength >= 7) {
        const zoneIdx: 0 | 1 = sub[1] === 1 ? 1 : 0;
        const zone: "A" | "B" = zoneIdx === 0 ? "A" : "B";
        const state = sub[2];
        const progress = subView.getUint16(3, true);
        const rate = subView.getInt16(5, true);
        const capKey = `${state}:${progress}:${rate}`;
        const roundIndex = ctrlActive ? ctrlActive.index : Math.max(1, ctrlRounds.length);
        if (capKey !== lastCtrlCapByZone[zoneIdx] && (state !== 0 || progress > 0 || rate !== 0)) {
          lastCtrlCapByZone[zoneIdx] = capKey;
          controlCaptures.push({
            tMs,
            roundIndex,
            zone,
            zoneIdx,
            state,
            progress,
            rate,
          });
        }
        if (ctrlActive !== null && state === 4 && !ctrlActive.capturedZones.has(zone)) {
          ctrlActive.capturedZones.add(zone);
          rawSndEvents.push({
            tMs,
            type: "zone_capture",
            data: { roundIndex: ctrlActive.index, zone, label: zone, progress, rate },
          });
        }
      } else if (op === 0xf3 && sub.byteLength >= 12) {
        const eid = subView.getUint32(1, true);
        const pingMs = subView.getUint32(5, true);
        if (eid < 20000 && pingMs > 0 && pingMs < 5000) {
          let list = rawPingByEid.get(eid);
          if (!list) {
            list = [];
            rawPingByEid.set(eid, list);
          }
          const last = list[list.length - 1];
          if (!last || Math.abs(last[1] - pingMs) >= 5 || tMs - last[0] >= 5000) {
            list.push([tMs, pingMs]);
          }
        }
      } else if ((op === 0x2e || op === 0x2f) && sub.byteLength >= 5) {
        const eid = subView.getUint32(1, true);
        if (eid < 20000) {
          let list = rawCombatActionByEid.get(eid);
          if (!list) {
            list = [];
            rawCombatActionByEid.set(eid, list);
          }
          list.push([tMs, op === 0x2e ? 1 : 0]);
        }
      }
    }

    if (mode === "hardpoint" && currentHillIdx < 255 && (currentCtrl === 1 || currentCtrl === 2)) {
      // Empirical 0x7c polarity: ctrl === 1 -> Team 2 (rawTeam 2); ctrl === 2 -> Team 1 (rawTeam 1)
      const holdingRawTeam = currentCtrl === 1 ? 2 : 1;
      for (const [eid, pos] of latestPosM.entries()) {
        let rawTeam = eid04.get(eid)?.rawTeam;
        if (rawTeam === undefined) {
          const uid = eidDb.get(eid);
          if (uid) rawTeam = uidToRoster.get(uid)?.rawTeam;
        }
        if (rawTeam === holdingRawTeam) {
          let list = hpHoldSamples.get(currentHillIdx);
          if (!list) {
            list = [];
            hpHoldSamples.set(currentHillIdx, list);
          }
          list.push([pos.x, pos.z]);
        } else if (rawTeam === undefined && eid < 20000) {
          deferredHpHoldSamples.push({
            hillIdx: currentHillIdx,
            ctrlRawTeam: holdingRawTeam,
            eid,
            x: pos.x,
            z: pos.z,
          });
        }
      }
    }
  }

  if (off !== streamEnd) {
    throw new ReplayDecodeError(
      `Chunk stream ended at offset ${off}, expected ${streamEnd}`,
      "CHUNK_STREAM_MISMATCH",
    );
  }

  const footerWord = view.getUint32(streamEnd, true);
  const finalTsSec = view.getFloat32(streamEnd + 4, true);
  if (!Number.isFinite(finalTsSec) || (chunkCount > 0 && finalTsSec < lastChunkTsSec - 1e-3)) {
    throw new ReplayDecodeError(
      `Invalid finalTimestampSec ${finalTsSec} (lastChunk=${lastChunkTsSec})`,
      "INVALID_TRAILER_TIMESTAMP",
    );
  }

  const durationMs = Math.round(Math.max(finalTsSec, lastChunkTsSec) * 1000);
  if (hpSegments.length > 0) {
    hpSegments[hpSegments.length - 1].endMs = durationMs;
  }

  // Determine true device recorder via 0x04 omission signature.
  // Empirical verification across 245+ Garena/Global .bin files proved protobuf f2.12 is NOT
  // the local recorder; the game server emits 0x04 entity binds for every other participant
  // and omits ONLY the recording client's own entity.
  const activePlayerEids = Array.from(op0fCounts.entries())
    .filter(([e, cnt]) => e >= 10000 && e < 20000 && cnt > 10)
    .map(([e]) => e);
  const candidatePool =
    activePlayerEids.length > 0
      ? activePlayerEids
      : Array.from(activeEids).filter((e) => e >= 10000 && e < 20000);

  let omittedPovEid: number | null = null;
  if (eid04.size > 0) {
    const notIn04 = candidatePool.filter((e) => !eid04.has(e));
    if (notIn04.length === 1) {
      omittedPovEid = notIn04[0];
    } else if (notIn04.length > 1) {
      const notInDb = notIn04.filter((e) => !eidDb.has(e));
      const pickPool = notInDb.length > 0 ? notInDb : notIn04;
      omittedPovEid = [...pickPool].sort((a, b) => {
        const ra = (opC1Counts.get(a) ?? 0) / Math.max(1, op0fCounts.get(a) ?? 1);
        const rb = (opC1Counts.get(b) ?? 0) / Math.max(1, op0fCounts.get(b) ?? 1);
        return ra - rb || a - b;
      })[0];
    }
  }

  let trueRecorderUid = headerRecorderUid;
  if (eid04.size > 0) {
    if (omittedPovEid !== null && eidDb.has(omittedPovEid)) {
      trueRecorderUid = eidDb.get(omittedPovEid)!;
    } else {
      const accountedUids = new Set<string>();
      for (const [eid, uid] of eidDb.entries()) {
        if (eid !== omittedPovEid) accountedUids.add(uid);
      }
      for (const [eid, info] of eid04.entries()) {
        if (eid >= 20000 || eid === omittedPovEid) continue;
        const norm = normalizeIgn(info.ign);
        const match =
          roster.find(
            (r) => !accountedUids.has(r.uid) && r.rawTeam === info.rawTeam && normalizeIgn(r.ign) === norm,
          ) ?? roster.find((r) => !accountedUids.has(r.uid) && normalizeIgn(r.ign) === norm);
        if (match) accountedUids.add(match.uid);
      }
      const remainingRoster = roster.filter((r) => !accountedUids.has(r.uid));
      const remainingPlayers = remainingRoster.filter((r) => !r.isSpectator);
      if (omittedPovEid !== null && remainingPlayers.length === 1) {
        trueRecorderUid = remainingPlayers[0].uid;
      } else if (remainingRoster.length === 1) {
        trueRecorderUid = remainingRoster[0].uid;
      } else if (omittedPovEid !== null && remainingPlayers.length > 0 && remainingPlayers.some((r) => r.uid === headerRecorderUid)) {
        trueRecorderUid = headerRecorderUid;
      }
    }
  }

  // 4-Tier Entity ID -> Roster Player Binding
  const eidToRoster = new Map<number, RosterEntry>();
  const matchedUids = new Set<string>();

  // Priority 1: 0xdb eid -> uid (never overwriting f2.6 initial team!)
  for (const [eid, uid] of eidDb.entries()) {
    const rec = uidToRoster.get(uid);
    if (rec) {
      eidToRoster.set(eid, rec);
      matchedUids.add(uid);
    }
  }

  // Priority 2: 0x04 (rawTeam, normalizedIgn)
  for (const [eid, info] of eid04.entries()) {
    if (eidToRoster.has(eid) || eid >= 20000) continue;
    const norm = normalizeIgn(info.ign);
    for (const rec of roster) {
      if (matchedUids.has(rec.uid)) continue;
      if (rec.rawTeam === info.rawTeam && normalizeIgn(rec.ign) === norm) {
        eidToRoster.set(eid, rec);
        matchedUids.add(rec.uid);
        break;
      }
    }
  }

  // Priority 3: Local POV omission fallback (10000..10015) -> unmatched active player
  const unmatchedEids = Array.from(activeEids)
    .filter((e) => e >= 10000 && e <= 10015 && !eidToRoster.has(e))
    .sort((a, b) => {
      const aPov = a === omittedPovEid ? 0 : 1;
      const bPov = b === omittedPovEid ? 0 : 1;
      return aPov - bPov || a - b;
    });
  const unmatchedPlayers = roster
    .filter((r) => !matchedUids.has(r.uid) && (r.rawTeam === 1 || r.rawTeam === 2))
    .sort((a, b) => {
      const aRec = a.uid === trueRecorderUid ? 0 : 1;
      const bRec = b.uid === trueRecorderUid ? 0 : 1;
      if (aRec !== bRec) return aRec - bRec;
      if (a.rawTeam !== b.rawTeam) return a.rawTeam - b.rawTeam;
      return a.slot - b.slot;
    });

  const pairCount = Math.min(unmatchedEids.length, unmatchedPlayers.length);
  for (let i = 0; i < pairCount; i++) {
    const eid = unmatchedEids[i];
    const rec = unmatchedPlayers[i];
    eidToRoster.set(eid, rec);
    matchedUids.add(rec.uid);
  }

  // Determine local POV eid and apply deferred 0x0e stats without overwriting 0x0f
  let povEid: number | null = omittedPovEid;
  for (const [eid, rec] of eidToRoster.entries()) {
    if (rec.uid === trueRecorderUid) {
      povEid = eid;
      break;
    }
  }
  if (povEid === null && saw0e && unmatchedEids.length > 0) {
    povEid = unmatchedEids[0];
  }
  if (povEid !== null) {
    const st = ensureStats(povEid);
    for (const [pid, val] of deferred0eProps) {
      applyProp(st, pid, val, true);
      if (pid === 0x0103 && val > 0) {
        recordWeapon(povEid, val);
      }
      if (pid === 0x013a && val >= 150_000_000 && val < 160_000_000) {
        equippedOperatorSkillByEid.set(povEid, val);
      }
      if (pid === 0x0120) {
        let arr = rawStreakScoreByEid.get(povEid);
        if (!arr) {
          arr = [];
          rawStreakScoreByEid.set(povEid, arr);
        }
        const last = arr[arr.length - 1];
        if (!last || last[1] !== val) {
          arr.push([0, val]);
        }
      }
    }
  }

  // Incorporate deferred Hardpoint hold samples for Priority-3 bound entities
  for (const sample of deferredHpHoldSamples) {
    const rec = eidToRoster.get(sample.eid);
    if (rec && rec.rawTeam === sample.ctrlRawTeam) {
      let list = hpHoldSamples.get(sample.hillIdx);
      if (!list) {
        list = [];
        hpHoldSamples.set(sample.hillIdx, list);
      }
      list.push([sample.x, sample.z]);
    }
  }

  // Build PlayerInfo list & eid -> playerId map
  const eidToC3Slot = new Map<number, number>();
  for (const [slot, mappedEid] of c3SlotToEid.entries()) {
    eidToC3Slot.set(mappedEid, slot);
  }

  const players: PlayerInfo[] = [];
  const eidToPlayer = new Map<number, PlayerInfo>();
  const povPlayerIds: string[] = [];

  for (const [eid, rec] of Array.from(eidToRoster.entries()).sort((a, b) => a[0] - b[0])) {
    if (rec.isSpectator && !includeSpectators) continue;
    const isPov = eid === povEid || rec.uid === trueRecorderUid;
    if (isPov && !povPlayerIds.includes(rec.uid)) {
      povPlayerIds.push(rec.uid);
    }
    const c3Slot = eidToC3Slot.get(eid);
    const c3Mt = c3Slot !== undefined ? c3MovementBySlot.get(c3Slot) : undefined;
    const c1Mt = movementByEid.get(eid);
    // Prefer uniform ~30Hz 0xc3 tracking whenever active (>=20 packets), so POV recorder & teammates use the exact same physics/stance source
    const mt = c3Mt && c3Mt.c3Samples >= 20 ? c3Mt : c1Mt;
    const movement: PlayerMovementSummary | undefined = mt
      ? {
          slides: mt.slides,
          jumps: mt.jumps,
          crouches: mt.crouches,
          prones: mt.prones,
          mantles: mt.mantles,
          distanceM: round2(mt.distanceM),
          maxSpeedMs: round2(mt.maxSpeedMs),
        }
      : undefined;
    const loadouts = weaponLoadoutsByEid.get(eid) ?? [];
    const fallbackOpWeaponId = loadouts.find((w) => w >= 11_000_000 && w < 11_100_000);
    const equippedOperatorSkillId =
      equippedOperatorSkillByEid.get(eid) ?? fallbackOpWeaponId;

    let equippedScorestreaks: number[] | undefined = activeScorestreaks0x6fByEid.get(eid);
    const streakSlots = scorestreakSlotsByEid.get(eid);
    if ((!equippedScorestreaks || equippedScorestreaks.length === 0) && streakSlots && streakSlots.size > 0) {
      // Fallback: match the active primary weapon to its 0x3e loadout slot index
      let matchedSlot: number | undefined;
      const usedPrimary = loadouts.find((w) => w >= 10_100_000 && w < 11_000_000);
      if (usedPrimary !== undefined) {
        for (const lrec of rawLoadouts.values()) {
          if (lrec.eid === eid && lrec.primaryId === usedPrimary && streakSlots.has(lrec.slot)) {
            matchedSlot = lrec.slot;
            break;
          }
        }
      }
      equippedScorestreaks =
        (matchedSlot !== undefined ? streakSlots.get(matchedSlot) : undefined) ??
        streakSlots.get(0) ??
        streakSlots.get(1) ??
        Array.from(streakSlots.values())[0];
    }

    const p: PlayerInfo = {
      id: rec.uid,
      entityId: eid,
      ign: rec.ign,
      team: rec.team,
      slot: rec.slot,
      clan: rec.clan || undefined,
      isSpectator: rec.isSpectator || undefined,
      isBot: false,
      isPov: isPov || undefined,
      weaponLoadouts: loadouts,
      ...(equippedOperatorSkillId !== undefined ? { equippedOperatorSkillId } : {}),
      ...(equippedScorestreaks && equippedScorestreaks.length > 0 ? { equippedScorestreaks } : {}),
      stats: entityStats.get(eid) ?? emptyStats(),
      ...(rec.profile ? { profile: rec.profile } : {}),
      ...(movement ? { movement } : {}),
    };
    players.push(p);
    eidToPlayer.set(eid, p);
  }

  // Ensure trueRecorderUid is always reflected in povPlayerIds (even for spectator-recorded replays)
  if (povPlayerIds.length === 0 && trueRecorderUid && trueRecorderUid !== "0") {
    const rec = uidToRoster.get(trueRecorderUid);
    if (rec && (!rec.isSpectator || includeSpectators)) {
      povPlayerIds.push(rec.uid);
      if (!players.some((pl) => pl.id === rec.uid)) {
        players.push({
          id: rec.uid,
          entityId: -1,
          ign: rec.ign,
          team: rec.team,
          slot: rec.slot,
          clan: rec.clan || undefined,
          isSpectator: rec.isSpectator || undefined,
          isBot: false,
          isPov: true,
          weaponLoadouts: [],
          stats: emptyStats(),
        });
      }
    }
  }

  for (const eid of Array.from(botEids).sort((a, b) => a - b)) {
    const info = eid04.get(eid);
    const rawTeam = info?.rawTeam ?? 2;
    const ign = info?.ign || `Bot#${eid}`;
    const p: PlayerInfo = {
      id: `bot-${eid}`,
      entityId: eid,
      ign,
      team: toTeamId(rawTeam),
      slot: -1,
      isSpectator: false,
      isBot: true,
      isPov: false,
      weaponLoadouts: weaponLoadoutsByEid.get(eid) ?? [],
      stats: entityStats.get(eid) ?? emptyStats(),
    };
    eidToPlayer.set(eid, p);
    if (includeBots) {
      players.push(p);
    }
  }

  // Hardpoint hill centroids
  let hills: HardpointHill[] | undefined;
  if (mode === "hardpoint") {
    const hillsArr: HardpointHill[] = [];
    for (const hillIdx of Array.from(hpHoldSamples.keys()).sort((a, b) => a - b)) {
      const pts = hpHoldSamples.get(hillIdx)!;
      if (pts.length > 0) {
        hillsArr.push({
          index: hillIdx,
          label: `P${hillIdx + 1}`,
          x: round2(median(pts.map((pt) => pt[0]))),
          z: round2(median(pts.map((pt) => pt[1]))),
          radiusM: DEFAULT_HARDPOINT_RADIUS_M,
        });
      }
    }
    hills = hillsArr;
    const hillByIdx = new Map(hillsArr.map((h) => [h.index, h]));
    for (const seg of hpSegments) {
      if (seg.hillIndex !== undefined) {
        const h = hillByIdx.get(seg.hillIndex);
        if (h) {
          seg.hillCentroid = { x: h.x, z: h.z };
        }
      }
    }
  }

  // S&D rounds annotation (atkTeam via bomb carrier initial f2.6 team & scoreLimit - 1 swap)
  let rounds: RoundSegment[] = [];
  if (mode === "snd") {
    if (sndActive !== null && (durationMs > sndActive.startMs || sndActive.carrierEids.length > 0 || sndActive.planted)) {
      sndActive.endMs = Math.max(sndActive.startMs, durationMs);
      if (!sndActive.outcome) {
        sndActive.outcome = sndActive.planted ? "Bomb Planted" : "In Progress";
      }
      sndRounds.push(sndActive);
      sndActive = null;
    }
    const swapAfter = propScoreLimit > 1 ? propScoreLimit - 1 : 8;
    let firstHalfAtkTeam: TeamId = 0;
    for (let otherIdx = 0; otherIdx < sndRounds.length; otherIdx++) {
      let observedTeam: TeamId | undefined;
      for (const ceid of sndRounds[otherIdx].carrierEids) {
        const cp = eidToPlayer.get(ceid);
        if (cp) {
          observedTeam = cp.team;
          break;
        }
      }
      if (observedTeam !== undefined) {
        const isEvenHalf = Math.floor(otherIdx / swapAfter) % 2 === 0;
        firstHalfAtkTeam = isEvenHalf ? observedTeam : observedTeam === 0 ? 1 : 0;
        break;
      }
    }

    rounds = sndRounds.map((rnd, idx) => {
      const isEvenHalf = Math.floor(idx / swapAfter) % 2 === 0;
      let atkTeam: TeamId = isEvenHalf ? firstHalfAtkTeam : firstHalfAtkTeam === 0 ? 1 : 0;
      for (const ceid of rnd.carrierEids) {
        const cp = eidToPlayer.get(ceid);
        if (cp) {
          atkTeam = cp.team;
          break;
        }
      }
      let outcome = rnd.outcome;
      if (rnd.planted && rnd.winnerTeam === atkTeam) {
        const dt = rnd.endMs - (rnd.plantMs ?? rnd.endMs);
        outcome = dt >= 35000 ? "Bomb Detonated" : "Elimination";
      } else if (rnd.planted && rnd.winnerTeam !== undefined && rnd.winnerTeam !== atkTeam) {
        outcome = "Bomb Defused";
      }
      return {
        index: rnd.index,
        label: rnd.label,
        startMs: rnd.startMs,
        endMs: rnd.endMs,
        atkTeam,
        winnerTeam: rnd.winnerTeam,
        outcome,
        scoreAfter: rnd.scoreAfter,
      };
    });
  } else if (mode === "hardpoint") {
    rounds = hpSegments;
  } else if (mode === "control") {
    if (ctrlActive !== null) {
      ctrlActive.endMs = durationMs;
      ctrlRounds.push(ctrlActive);
    }
    rounds = ctrlRounds.map((rnd) => ({
      index: rnd.index,
      label: rnd.label,
      startMs: rnd.startMs,
      endMs: rnd.endMs,
      winnerTeam: rnd.winnerTeam,
      outcome: rnd.outcome,
      scoreAfter: rnd.scoreAfter,
      livesRemaining: rnd.livesRemaining,
    }));
  }

  // Reconstruct bucketed ticks & spawn/kill events
  const sndRoundStartBuckets = new Set<number>();
  for (const ev of rawSndEvents) {
    if (ev.type === "round_start") {
      sndRoundStartBuckets.add(Math.floor(ev.tMs / tickBucketMs) * tickBucketMs);
    }
  }

  const allBucketTimes = new Set<number>();
  for (const b of bucketPosUpdates.keys()) allBucketTimes.add(b);
  for (const b of bucketKills.keys()) allBucketTimes.add(b);
  for (const b of bucketEntityProps.keys()) allBucketTimes.add(b);
  for (const b of bucketSpawns.keys()) allBucketTimes.add(b);
  for (const b of bucketHits.keys()) allBucketTimes.add(b);
  for (const b of bucketEquipment.keys()) allBucketTimes.add(b);
  for (const b of sndRoundStartBuckets) allBucketTimes.add(b);

  const sortedBuckets = Array.from(allBucketTimes).sort((a, b) => a - b);

  interface LiveState {
    x: number;
    y: number;
    z: number;
    yawDeg: number;
    hp: number;
    alive: boolean;
    weaponId?: number;
    activeUtilityId?: number;
    lastSpawnClock?: number;
    lastLifeCount?: number;
    vx?: number;
    vy?: number;
    vz?: number;
    stance?: PlayerStance;
    ammoInMag?: number;
    ammoReserve?: number;
    lastDeathMs?: number;
    lastHitTakenMs?: number;
    needsInitialYaw?: boolean;
    deathX?: number;
    deathZ?: number;
  }

  const liveByEid = new Map<number, LiveState>();
  const lastNativeSpawnMsByEid = new Map<number, number>();
  const events: ReplayEvent[] = [...hpEvents];

  for (const h of allHits) {
    const attacker = eidToPlayer.get(h.attackerEid);
    const target = eidToPlayer.get(h.targetEid);
    events.push({
      tMs: h.tMs,
      type: "damage",
      actorId: attacker?.id ?? `eid-${h.attackerEid}`,
      targetId: target?.id ?? `eid-${h.targetEid}`,
      weaponId: h.weaponId,
      x: h.impactPos?.x ?? h.tx,
      y: h.impactPos?.y ?? h.ty,
      z: h.impactPos?.z ?? h.tz,
      team: attacker?.team,
      data: {
        damage: h.damage,
        hitFlag: h.hitFlag,
        hitboxZone: h.hitboxZone,
        headshot: h.headshot,
        attackerPos: { x: h.ax, y: h.ay, z: h.az },
        ...(h.impactPos ? { impactPos: h.impactPos } : {}),
        ...(h.hpAfter !== undefined ? { hpAfter: h.hpAfter } : {}),
        ...(h.burstIndex !== undefined ? { burstIndex: h.burstIndex } : {}),
        ...(h.shotSeq !== undefined ? { shotSeq: h.shotSeq } : {}),
      },
    });
  }

  for (const rawEv of rawSndEvents) {
    const actor = rawEv.eid !== undefined ? eidToPlayer.get(rawEv.eid) : undefined;
    let team = rawEv.team ?? actor?.team;
    if (rawEv.type === "bomb_plant" && team === undefined) {
      const rndIdx = (rawEv.data?.roundIndex as number | undefined) ?? 0;
      const matchedRound = rounds.find((r) => r.index === rndIdx);
      if (matchedRound?.atkTeam !== undefined) {
        team = matchedRound.atkTeam;
      }
    }
    events.push({
      tMs: rawEv.tMs,
      type: rawEv.type,
      actorId: actor?.id,
      x: rawEv.x,
      y: rawEv.y,
      z: rawEv.z,
      team,
      data: rawEv.data,
    });
  }

  const ticks: TickSample[] = [];
  for (const bMs of sortedBuckets) {
    // 1. S&D round start resets all known combat players to alive
    if (mode === "snd" && sndRoundStartBuckets.has(bMs)) {
      for (const [eid, st] of liveByEid.entries()) {
        const p = eidToPlayer.get(eid);
        if (!p || p.isSpectator) continue;
        st.alive = true;
        st.hp = 100;
        st.stance = "stand";
        st.lastDeathMs = undefined;
        st.lastHitTakenMs = undefined;
        st.needsInitialYaw = true;
      }
    }

    // 1b. Native 0x07 exact spawns: emit spawn event & timestamp ONLY (never move live entity before real 0xc1/0x9b arrives)
    const spawnList = bucketSpawns.get(bMs);
    if (spawnList) {
      for (const sp of spawnList) {
        const p = eidToPlayer.get(sp.eid);
        if (!p || p.isSpectator) continue;
        if (p.isBot && !includeBots) continue;
        lastNativeSpawnMsByEid.set(sp.eid, sp.tMs);
        events.push({
          tMs: sp.tMs,
          type: "spawn",
          actorId: p.id,
          x: sp.x,
          y: sp.y,
          z: sp.z,
          team: p.team,
          data: { native07: true },
        });
      }
    }

    // 1c. Apply equipment & live ammo updates (0x13)
    const equipList = bucketEquipment.get(bMs);
    if (equipList) {
      for (const eq of equipList) {
        const st = liveByEid.get(eq.eid);
        if (!st) continue;
        st.weaponId = eq.weaponId;
        if (eq.ammoInMag !== undefined) st.ammoInMag = eq.ammoInMag;
        if (eq.ammoReserve !== undefined) st.ammoReserve = eq.ammoReserve;
      }
    }

    // 2. Apply entity property deltas (0x0103 held weapon, 0x0140 active utility, 0x01d4/0x01f6 spawn)
    const propList = bucketEntityProps.get(bMs);
    const posMap = bucketPosUpdates.get(bMs);
    if (propList) {
      for (const pr of propList) {
        const targetEid = pr.eid === -1 ? povEid : pr.eid;
        if (targetEid === null || targetEid === undefined) continue;
        const p = eidToPlayer.get(targetEid);
        if (!p || p.isSpectator) continue;
        let st = liveByEid.get(targetEid);
        const posAtBucket = posMap?.get(targetEid);
        if (!st) {
          st = {
            x: posAtBucket?.x ?? 0,
            y: posAtBucket?.y ?? 0,
            z: posAtBucket?.z ?? 0,
            yawDeg: posAtBucket?.yawDeg ?? 0,
            hp: 100,
            alive: true,
            weaponId: p.weaponLoadouts[0],
          };
          liveByEid.set(targetEid, st);
        }
        if (pr.pid === 0x0103 && pr.val > 0) {
          st.weaponId = pr.val;
        } else if (pr.pid === 0x0140) {
          st.activeUtilityId = pr.val > 0 ? pr.val : undefined;
        } else if (pr.pid === 0x01d4 && pr.val > 0) {
          const changed = st.lastSpawnClock !== pr.val;
          st.lastSpawnClock = pr.val;
          if (changed && !sawNative07) {
            st.alive = true;
            st.hp = 100;
            st.lastDeathMs = undefined;
            const sx = posAtBucket?.x ?? st.x;
            const sy = posAtBucket?.y ?? st.y;
            const sz = posAtBucket?.z ?? st.z;
            events.push({
              tMs: pr.tMs,
              type: "spawn",
              actorId: p.id,
              x: round2(sx),
              y: round2(sy),
              z: round2(sz),
              team: p.team,
            });
          }
        } else if (pr.pid === 0x01f6 && pr.val > 0) {
          const prevLife = st.lastLifeCount;
          st.lastLifeCount = pr.val;
          if (!sawNative07 && prevLife !== undefined && pr.val > prevLife && !st.alive) {
            st.alive = true;
            st.hp = 100;
            st.lastDeathMs = undefined;
          }
        } else if (pr.pid === 0x01d6 && pr.val === 1 && !sawNative07) {
          st.alive = true;
          st.hp = 100;
        }
      }
    }

    // 3. Apply position updates (0xc1 / 0x9b)
    if (posMap) {
      for (const upd of posMap.values()) {
        const p = eidToPlayer.get(upd.eid);
        if (!p || p.isSpectator) continue;
        if (p.isBot && !includeBots) continue;

        let st = liveByEid.get(upd.eid);
        if (!st) {
          st = {
            x: upd.x,
            y: upd.y,
            z: upd.z,
            yawDeg: upd.yawDeg ?? 0,
            hp: 100,
            alive: true,
            weaponId: latestWeaponByEid.get(upd.eid) ?? p.weaponLoadouts[0],
            vx: upd.vx,
            vy: upd.vy,
            vz: upd.vz,
            stance: upd.stance ?? "stand",
            ammoInMag: upd.ammoInMag,
            ammoReserve: upd.ammoReserve,
          };
          liveByEid.set(upd.eid, st);
        } else {
          // Detect respawn on first real 0xc1/0x9b packet after death (or native 0x07 timestamp)
          if (mode !== "snd" && !st.alive && st.lastDeathMs !== undefined) {
            const dt = bMs - st.lastDeathMs;
            const dx = upd.x - (st.deathX ?? upd.x);
            const dz = upd.z - (st.deathZ ?? upd.z);
            const dist = Math.hypot(dx, dz);
            const moving = (upd.vx ?? 0) !== 0 || (upd.vz ?? 0) !== 0;
            const lastSpMs = lastNativeSpawnMsByEid.get(upd.eid);
            const reviveNow = sawNative07
              ? (lastSpMs !== undefined && lastSpMs > st.lastDeathMs && bMs >= lastSpMs - 50) ||
                dt >= 6000
              : (dt >= 500 && dist > 5.0) || (dt >= 4500 && moving);
            if (reviveNow) {
              st.alive = true;
              st.hp = 100;
              st.stance = upd.stance ?? "stand";
              st.lastDeathMs = undefined;
              st.lastHitTakenMs = undefined;
              if (!sawNative07) {
                events.push({
                  tMs: bMs,
                  type: "spawn",
                  actorId: p.id,
                  x: round2(upd.x),
                  y: round2(upd.y),
                  z: round2(upd.z),
                  team: p.team,
                });
              }
            } else {
              continue;
            }
          }
          const stepDx = upd.x - st.x;
          const stepDz = upd.z - st.z;
          st.x = upd.x;
          st.y = upd.y;
          st.z = upd.z;
          if (upd.yawDeg !== undefined) {
            st.yawDeg = upd.yawDeg;
            st.needsInitialYaw = false;
          } else if (st.needsInitialYaw && Math.hypot(stepDx, stepDz) > 0.6) {
            st.yawDeg = ((Math.atan2(stepDx, stepDz) * 180) / Math.PI + 360) % 360;
            st.needsInitialYaw = false;
          }
          if (upd.vx !== undefined) st.vx = upd.vx;
          if (upd.vy !== undefined) st.vy = upd.vy;
          if (upd.vz !== undefined) st.vz = upd.vz;
          if (upd.stance !== undefined) st.stance = upd.stance;
          if (upd.ammoInMag !== undefined) st.ammoInMag = upd.ammoInMag;
          if (upd.ammoReserve !== undefined) st.ammoReserve = upd.ammoReserve;
        }
      }
    }

    // 3b. Apply 0x06 live HP updates and natural out-of-combat HP regen (preserve true 0xc1/0x9b yaw)
    const hitList = bucketHits.get(bMs);
    if (hitList) {
      for (const h of hitList) {
        const vst = liveByEid.get(h.targetEid);
        if (vst && vst.alive) {
          if (h.hpAfter !== undefined) {
            vst.hp = Math.max(0, Math.min(100, Math.round(h.hpAfter)));
          } else {
            vst.hp = Math.max(0, Math.round(vst.hp - h.damage));
          }
          vst.lastHitTakenMs = h.tMs;
        }
      }
    }
    for (const st of liveByEid.values()) {
      if (
        st.alive &&
        st.hp > 0 &&
        st.hp < 100 &&
        st.lastHitTakenMs !== undefined &&
        bMs - st.lastHitTakenMs >= 4500
      ) {
        st.hp = Math.min(100, Math.round(st.hp + (tickBucketMs / 1000) * 25));
      }
    }

    // 4. Apply kills (0x08)
    const killsList = bucketKills.get(bMs);
    if (killsList) {
      for (const k of killsList) {
        const killer = eidToPlayer.get(k.killerEid);
        const victim = eidToPlayer.get(k.victimEid);
        let victimHeldWeaponId: number | undefined;
        let victimActiveUtilityId: number | undefined;
        if (victim) {
          const vst = liveByEid.get(k.victimEid);
          if (vst) {
            victimHeldWeaponId = vst.weaponId;
            victimActiveUtilityId = vst.activeUtilityId;
            vst.alive = false;
            vst.hp = 0;
            vst.lastDeathMs = k.tMs;
            vst.deathX = vst.x;
            vst.deathZ = vst.z;
          }
        }
        if (killer) {
          const kst = liveByEid.get(k.killerEid);
          if (kst) {
            kst.weaponId = k.weaponId;
          }
        }
        events.push({
          tMs: k.tMs,
          type: "kill",
          actorId: killer?.id ?? `eid-${k.killerEid}`,
          targetId: victim?.id ?? `eid-${k.victimEid}`,
          weaponId: k.weaponId,
          x: k.x,
          y: k.y,
          z: k.z,
          team: killer?.team,
          ...(victimHeldWeaponId !== undefined || victimActiveUtilityId !== undefined
            ? {
                data: {
                  ...(victimHeldWeaponId !== undefined ? { victimHeldWeaponId } : {}),
                  ...(victimActiveUtilityId !== undefined ? { victimActiveUtilityId } : {}),
                },
              }
            : {}),
        });
      }
    }

    // Emit TickSample snapshot for this bucket if any live entities exist
    if (
      liveByEid.size > 0 &&
      (posMap || killsList || spawnList || hitList || equipList || sndRoundStartBuckets.has(bMs))
    ) {
      const entities: EntitySample[] = [];
      for (const [eid, st] of liveByEid.entries()) {
        const p = eidToPlayer.get(eid);
        if (!p || p.isSpectator) continue;
        if (p.isBot && !includeBots) continue;
        const isCarried = !posMap?.has(eid) && !spawnList?.some((sp) => sp.eid === eid);
        entities.push({
          playerId: p.id,
          x: round2(st.x),
          y: round2(st.y),
          z: round2(st.z),
          yawDeg: round2(st.yawDeg),
          hp: st.hp,
          alive: st.alive,
          weaponId: st.weaponId,
          vx: st.vx !== undefined ? round2(st.vx) : undefined,
          vy: st.vy !== undefined && st.vy !== 0 ? round2(st.vy) : undefined,
          vz: st.vz !== undefined ? round2(st.vz) : undefined,
          ...(st.stance ? { stance: st.stance } : {}),
          ...(st.ammoInMag !== undefined ? { ammoInMag: st.ammoInMag } : {}),
          ...(st.ammoReserve !== undefined ? { ammoReserve: st.ammoReserve } : {}),
          ...(isCarried ? { carried: true } : {}),
        });
      }
      if (entities.length > 0) {
        ticks.push({ tMs: bMs, entities });
      }
    }
  }

  // Assemble utility projectiles, utility_use / utility_detonate events, and loadout presets
  const utilityProjectiles: UtilityProjectile[] = [];
  for (const rec of rawUtilities.values()) {
    const owner = eidToPlayer.get(rec.ownerEid);
    if (owner && (owner.isSpectator || (owner.isBot && !includeBots))) continue;
    const kind = classifyUtilityKind(rec.itemId);
    const target = rec.targetEid !== undefined ? eidToPlayer.get(rec.targetEid) : undefined;
    utilityProjectiles.push({
      objectId: rec.objectId,
      itemId: rec.itemId,
      kind,
      ownerId: owner?.id,
      team: owner?.team,
      spawnMs: rec.spawnMs,
      spawnPos: rec.spawnPos,
      ...(rec.landMs !== undefined && rec.landPos ? { landMs: rec.landMs, landPos: rec.landPos } : {}),
      ...(rec.detonateMs !== undefined && rec.detonatePos
        ? { detonateMs: rec.detonateMs, detonatePos: rec.detonatePos }
        : {}),
      ...(rec.path.length > 0 ? { path: rec.path } : {}),
      ...(target ? { targetId: target.id } : {}),
    });
    events.push({
      tMs: rec.spawnMs,
      type: "utility_use",
      actorId: owner?.id,
      weaponId: rec.itemId,
      x: rec.spawnPos.x,
      y: rec.spawnPos.y,
      z: rec.spawnPos.z,
      team: owner?.team,
      data: { objectId: rec.objectId, kind },
    });
    if (rec.detonateMs !== undefined && rec.detonatePos) {
      events.push({
        tMs: rec.detonateMs,
        type: "utility_detonate",
        actorId: owner?.id,
        weaponId: rec.itemId,
        x: rec.detonatePos.x,
        y: rec.detonatePos.y,
        z: rec.detonatePos.z,
        team: owner?.team,
        data: { objectId: rec.objectId, kind },
      });
    }
  }
  for (const sd of standaloneDetonations) {
    const owner = sd.ownerEid > 0 ? eidToPlayer.get(sd.ownerEid) : undefined;
    events.push({
      tMs: sd.tMs,
      type: "utility_detonate",
      actorId: owner?.id,
      weaponId: sd.itemId,
      x: sd.x,
      y: sd.y,
      z: sd.z,
      team: owner?.team,
      data: { objectId: sd.objectId, kind: classifyUtilityKind(sd.itemId) },
    });
  }
  utilityProjectiles.sort((a, b) => a.spawnMs - b.spawnMs);

  const loadoutPresets: PlayerLoadoutPreset[] = [];
  for (const lrec of rawLoadouts.values()) {
    const owner = eidToPlayer.get(lrec.eid);
    if (!owner || owner.isSpectator || (owner.isBot && !includeBots)) continue;
    loadoutPresets.push({
      playerId: owner.id,
      slot: lrec.slot,
      name: lrec.name,
      primaryId: lrec.primaryId,
      attachmentIds: lrec.attachmentIds,
      secondaryId: lrec.secondaryId,
      lethalId: lrec.lethalId,
      tacticalId: lrec.tacticalId,
      perkIds: lrec.perkIds,
    });
  }
  loadoutPresets.sort((a, b) => a.playerId.localeCompare(b.playerId) || a.slot - b.slot);

  events.sort((a, b) => a.tMs - b.tMs);

  const posTracks: Record<string, Array<[number, number, number, number]>> = {};
  const viewTracks: Record<string, Array<[number, number]>> = {};
  const operatorChargeTracks: Record<string, Array<[number, number]>> = {};
  const streakScoreTracks: Record<string, Array<[number, number]>> = {};
  const pingTracks: Record<string, Array<[number, number]>> = {};
  const combatActionTracks: Record<string, Array<[number, 0 | 1]>> = {};
  const ammoShotsFired: Record<string, number> = {};
  for (const p of players) {
    if (p.isSpectator) continue;
    if (p.isBot && !includeBots) continue;
    const pt = rawPosTrackByEid.get(p.entityId);
    if (pt && pt.length > 0) {
      posTracks[p.id] = pt;
    }
    const vt = rawViewTrackByEid.get(p.entityId);
    if (vt && vt.length > 0) {
      viewTracks[p.id] = vt;
    }
    const rawCharge = rawOperatorChargeSamplesByEid.get(p.entityId);
    if (rawCharge && rawCharge.length > 0) {
      const compressed: Array<[number, number]> = [];
      let prevPct = -1;
      for (const sample of rawCharge) {
        const regMax = lookupOperatorSkill(sample.skillId).maxCharge;
        const obsMax = maxOperatorChargeObservedBySkill.get(sample.skillId) ?? 0;
        const denom = Math.max(regMax, obsMax >= 100_000 ? obsMax : regMax);
        const pct = Math.max(0, Math.min(100, Math.round((sample.cur / denom) * 100)));
        if (pct !== prevPct) {
          compressed.push([sample.tMs, pct]);
          prevPct = pct;
        }
      }
      if (compressed.length > 0) {
        operatorChargeTracks[p.id] = compressed;
      }
    }
    const sst = rawStreakScoreByEid.get(p.entityId);
    if (sst && sst.length > 0) {
      streakScoreTracks[p.id] = sst;
    }
    const ptPing = rawPingByEid.get(p.entityId);
    if (ptPing && ptPing.length > 0) {
      pingTracks[p.id] = ptPing;
      let pingSum = 0;
      let pingMax = 0;
      for (const [, pingMs] of ptPing) {
        pingSum += pingMs;
        if (pingMs > pingMax) pingMax = pingMs;
      }
      const avgPingMs = Math.round(pingSum / ptPing.length);
      const maxPingMs = Math.round(pingMax);
      p.profile = p.profile
        ? { ...p.profile, avgPingMs, maxPingMs }
        : { accountBind: "none", avgPingMs, maxPingMs };
    }
    const cat = rawCombatActionByEid.get(p.entityId);
    if (cat && cat.length > 0) {
      combatActionTracks[p.id] = cat;
    }
    const shots = ammoShotsFiredByEid.get(p.entityId);
    if (shots !== undefined && shots > 0) {
      ammoShotsFired[p.id] = shots;
    }
  }

  const bounds: ReplayBounds =
    minX !== Infinity
      ? {
          minX: round2(minX),
          maxX: round2(maxX),
          minY: round2(minY),
          maxY: round2(maxY),
          minZ: round2(minZ),
          maxZ: round2(maxZ),
        }
      : { ...mapEntry.defaultBounds };

  const replayHash = sha256Hex(buffer);

  const spectatorCount = roster.filter((r) => r.isSpectator).length;
  const botCount = Array.from(botEids).length;
  const maskedPlayerCount = roster.filter(
    (r) => !r.isSpectator && (!r.ign || /\*{2,}|^Player\s*\d+$/i.test(r.ign.trim())),
  ).length;

  const forensics: ReplayForensicsMeta = {
    headerBytes: headerLen,
    chunkCount,
    totalSubpackets,
    ...(serverToken ? { serverToken } : {}),
    opcodeCounts,
    nativeSpawnCount,
    damageHitCount: allHits.length,
    equipmentUpdateCount,
  };

  return {
    schemaVersion: 1,
    parserPlugin: config.pluginId,
    meta: {
      replayHash,
      matchSessionId,
      region,
      recordedAt,
      mapId,
      mapName: mapEntry.displayName,
      mode,
      durationMs,
      finalScore: [team1Score, team2Score],
      povPlayerIds,
      formatVersion: preview.formatVersion,
      bounds,
      voiceUri: voiceUri || undefined,
      playlistTag: playlistTag || undefined,
      modeEnum: modeEnum || undefined,
      timeLimitSec: timeLimitSec || undefined,
      scoreLimit: propScoreLimit || undefined,
      tickConfig: tickConfig || undefined,
      footerWord,
      roomType,
      hasRules,
      spectatorCount,
      botCount,
      maskedPlayerCount,
      liveStartMs: liveStartMs ?? 0,
    },
    players,
    ticks,
    posTracks,
    viewTracks,
    ...(Object.keys(operatorChargeTracks).length > 0 ? { operatorChargeTracks } : {}),
    ...(Object.keys(streakScoreTracks).length > 0 ? { streakScoreTracks } : {}),
    ...(Object.keys(pingTracks).length > 0 ? { pingTracks } : {}),
    ...(Object.keys(combatActionTracks).length > 0 ? { combatActionTracks } : {}),
    ...(Object.keys(ammoShotsFired).length > 0 ? { ammoShotsFired } : {}),
    events,
    rounds,
    ...(hills ? { hills } : {}),
    ...(utilityProjectiles.length > 0 ? { utilityProjectiles } : {}),
    ...(loadoutPresets.length > 0 ? { loadoutPresets } : {}),
    ...(controlCaptures.length > 0 ? { controlCaptures } : {}),
    ...(controlLives.length > 0 ? { controlLives } : {}),
    forensics,
  };
}
