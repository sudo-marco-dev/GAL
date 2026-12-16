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
  normalizeIgn,
} from "../registries/index.js";
import { sha256Hex } from "../sha256.js";
import {
  type ControlCaptureEvent,
  type ControlLivesSnapshot,
  type DecodeOptions,
  type DecoderPlugin,
  type EntitySample,
  type HardpointHill,
  type MatchReplayV1,
  type PlayerInfo,
  type PlayerLoadoutPreset,
  type PlayerStats,
  type ReplayBounds,
  type ReplayEvent,
  ReplayDecodeError,
  type ReplayRegion,
  type RoundSegment,
  type TeamId,
  type TickSample,
  type UtilityProjectile,
} from "../types.js";

const DEFAULT_SUPPORTED_VERSIONS = [5002];
const DEFAULT_TICK_BUCKET_MS = 100;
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

export function previewReplayHeader(
  buffer: Uint8Array,
  supportedVersions: number[] = DEFAULT_SUPPORTED_VERSIONS,
): ParsedHeaderPreview {
  if (buffer.byteLength < 28) {
    throw new ReplayDecodeError(
      `Replay file too small (${buffer.byteLength} bytes, minimum 28)`,
      "TRUNCATED_HEADER",
    );
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const headerLen = view.getUint32(0, true);
  if (headerLen < 16 || 4 + headerLen > buffer.byteLength - 8) {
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
  return {
    headerLen,
    formatVersion,
    voiceUri,
    inferredRegion: inferRegionFromVoiceUri(voiceUri, "garena"),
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
}

interface RawPosUpdate {
  eid: number;
  x: number;
  y: number;
  z: number;
  yawDeg?: number;
  vx?: number;
  vz?: number;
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
  const recorderUid = getProtoVarint(f2, 12, 0n).toString();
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

  const roomType: "custom" | "ranked" | "training" =
    mode === "training" || f41 === 1 || playlistTag === 106101 || roomFlag === 0
      ? "training"
      : roomFlag === 1 || hasRules || playlistTag === 200101 || playlistTag === 201101 || playlistTag === 210001
        ? "custom"
        : roomFlag === 2 || f39 === 8 || playlistTag === 400002 || playlistTag === 400008 || playlistTag === 400032
          ? "ranked"
          : "custom";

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
    const clan = prof ? getProtoString(prof, 20, "") : "";
    const rec: RosterEntry = {
      uid,
      rawTeam,
      team: toTeamId(rawTeam),
      slot,
      ign,
      clan,
      isSpectator: rawTeam === 3,
    };
    roster.push(rec);
    uidToRoster.set(uid, rec);
  }

  const streamEnd = buffer.byteLength - 8;
  let off = 4 + headerLen;
  let lastChunkTsSec = 0;
  let chunkCount = 0;

  const eid04 = new Map<number, { rawTeam: number; ign: string }>();
  const eidDb = new Map<number, string>();
  const activeEids = new Set<number>();
  const botEids = new Set<number>();
  let saw0e = false;

  const entityStats = new Map<number, PlayerStats>();
  const deferred0eProps: Array<[number, number]> = [];
  const weaponLoadoutsByEid = new Map<number, number[]>();
  const latestWeaponByEid = new Map<number, number>();
  const latestPosM = new Map<number, { x: number; y: number; z: number }>();

  const bucketPosUpdates = new Map<number, Map<number, RawPosUpdate>>();
  const bucketKills = new Map<number, RawKill[]>();
  const bucketEntityProps = new Map<number, RawEntityPropUpdate[]>();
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

  const recordPos = (bucketMs: number, upd: RawPosUpdate): void => {
    let map = bucketPosUpdates.get(bucketMs);
    if (!map) {
      map = new Map();
      bucketPosUpdates.set(bucketMs, map);
    }
    const prev = map.get(upd.eid);
    if (prev) {
      map.set(upd.eid, {
        eid: upd.eid,
        x: upd.x,
        y: upd.y,
        z: upd.z,
        yawDeg: upd.yawDeg ?? prev.yawDeg,
        vx: upd.vx ?? prev.vx,
        vz: upd.vz ?? prev.vz,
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

    const tMs = Math.round(tsSec * 1000);
    const bucketMs = Math.floor(tMs / tickBucketMs) * tickBucketMs;

    for (const sub of unpackSubpackets(payload)) {
      if (sub.byteLength === 0) continue;
      const op = sub[0];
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
        const yawDeg = (sub[18] * 360) / 256;
        const vx = subView.getInt16(20, true) / 100;
        const vz = subView.getInt16(24, true) / 100;
        latestPosM.set(eid, { x: xm, y: ym, z: zm });
        updateBounds(xm, ym, zm);
        recordPos(bucketMs, { eid, x: xm, y: ym, z: zm, yawDeg, vx, vz });
        if (eid < 20000) {
          activeEids.add(eid);
        } else {
          botEids.add(eid);
        }
      } else if (op === 0x9b && sub.byteLength === 32) {
        const eid = subView.getUint32(1, true);
        const xm = subView.getInt32(13, true) / 100;
        const ym = subView.getInt32(17, true) / 100;
        const zm = subView.getInt32(21, true) / 100;
        latestPosM.set(eid, { x: xm, y: ym, z: zm });
        updateBounds(xm, ym, zm);
        recordPos(bucketMs, { eid, x: xm, y: ym, z: zm });
        if (eid < 20000) {
          activeEids.add(eid);
        } else {
          botEids.add(eid);
        }
      } else if (op === 0x06 && sub.byteLength >= 45) {
        const attackerEid = subView.getUint32(1, true);
        const targetEid = subView.getUint32(5, true);
        const ax = subView.getInt32(11, true) / 100;
        const ay = subView.getInt32(15, true) / 100;
        const az = subView.getInt32(19, true) / 100;
        const tx = subView.getInt32(23, true) / 100;
        const ty = subView.getInt32(27, true) / 100;
        const tz = subView.getInt32(31, true) / 100;
        const damage = round2(subView.getUint32(35, true) / 100);
        const hitFlag = sub[39];
        const hitboxZone = sub[40];
        const weaponId = subView.getUint32(41, true);
        updateBounds(ax, ay, az);
        updateBounds(tx, ty, tz);
        recordWeapon(attackerEid, weaponId);
        allHits.push({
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
        });
      } else if (op === 0x08 && sub.byteLength >= 30) {
        const killerEid = subView.getUint32(1, true);
        const victimEid = subView.getUint32(5, true);
        const weaponId = subView.getUint32(9, true);
        const kx = subView.getInt32(18, true) / 100;
        const ky = subView.getInt32(22, true) / 100;
        const kz = subView.getInt32(26, true) / 100;
        updateBounds(kx, ky, kz);
        recordWeapon(killerEid, weaponId);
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
    .sort((a, b) => a - b);
  const unmatchedPlayers = roster
    .filter((r) => !matchedUids.has(r.uid) && (r.rawTeam === 1 || r.rawTeam === 2))
    .sort((a, b) => {
      const aRec = a.uid === recorderUid ? 0 : 1;
      const bRec = b.uid === recorderUid ? 0 : 1;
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
  let povEid: number | null = null;
  for (const [eid, rec] of eidToRoster.entries()) {
    if (rec.uid === recorderUid) {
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
  const players: PlayerInfo[] = [];
  const eidToPlayer = new Map<number, PlayerInfo>();
  const povPlayerIds: string[] = [];

  for (const [eid, rec] of Array.from(eidToRoster.entries()).sort((a, b) => a[0] - b[0])) {
    if (rec.isSpectator && !includeSpectators) continue;
    const isPov = eid === povEid || rec.uid === recorderUid;
    if (isPov && !povPlayerIds.includes(rec.uid)) {
      povPlayerIds.push(rec.uid);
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
      weaponLoadouts: weaponLoadoutsByEid.get(eid) ?? [],
      stats: entityStats.get(eid) ?? emptyStats(),
    };
    players.push(p);
    eidToPlayer.set(eid, p);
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
    vz?: number;
    lastDeathMs?: number;
    deathX?: number;
    deathZ?: number;
  }

  const liveByEid = new Map<number, LiveState>();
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
      x: h.tx,
      y: h.ty,
      z: h.tz,
      team: attacker?.team,
      data: {
        damage: h.damage,
        hitFlag: h.hitFlag,
        hitboxZone: h.hitboxZone,
        headshot: h.headshot,
        attackerPos: { x: h.ax, y: h.ay, z: h.az },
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
        st.lastDeathMs = undefined;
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
          if (changed) {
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
          if (prevLife !== undefined && pr.val > prevLife && !st.alive) {
            st.alive = true;
            st.hp = 100;
            st.lastDeathMs = undefined;
          }
        } else if (pr.pid === 0x01d6 && pr.val === 1) {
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
            vz: upd.vz,
          };
          liveByEid.set(upd.eid, st);
        } else {
          // Detect non-S&D respawn after kill
          if (mode !== "snd" && !st.alive && st.lastDeathMs !== undefined) {
            const dt = bMs - st.lastDeathMs;
            const dx = upd.x - (st.deathX ?? upd.x);
            const dz = upd.z - (st.deathZ ?? upd.z);
            const dist = Math.hypot(dx, dz);
            const moving = (upd.vx ?? 0) !== 0 || (upd.vz ?? 0) !== 0;
            if ((dt >= 500 && dist > 5.0) || (dt >= 4500 && moving)) {
              st.alive = true;
              st.hp = 100;
              st.lastDeathMs = undefined;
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
          }
          st.x = upd.x;
          st.y = upd.y;
          st.z = upd.z;
          if (upd.yawDeg !== undefined) st.yawDeg = upd.yawDeg;
          if (upd.vx !== undefined) st.vx = upd.vx;
          if (upd.vz !== undefined) st.vz = upd.vz;
        }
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
    if (liveByEid.size > 0 && (posMap || killsList || sndRoundStartBuckets.has(bMs))) {
      const entities: EntitySample[] = [];
      for (const [eid, st] of liveByEid.entries()) {
        const p = eidToPlayer.get(eid);
        if (!p || p.isSpectator) continue;
        if (p.isBot && !includeBots) continue;
        const isCarried = !posMap?.has(eid);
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
          vz: st.vz !== undefined ? round2(st.vz) : undefined,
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
    events,
    rounds,
    ...(hills ? { hills } : {}),
    ...(utilityProjectiles.length > 0 ? { utilityProjectiles } : {}),
    ...(loadoutPresets.length > 0 ? { loadoutPresets } : {}),
    ...(controlCaptures.length > 0 ? { controlCaptures } : {}),
    ...(controlLives.length > 0 ? { controlLives } : {}),
  };
}
