import { ReplayDecodeError, type EntitySample, type MatchReplayV1, type PlayerStance, type TickSample } from "./types.js";

const CREP_MAGIC = [0x43, 0x52, 0x45, 0x50] as const; // "CREP"
const CREP_VERSION = 1;
const FLAG_GZIP = 1;

const STANCE_TO_CODE: Record<PlayerStance, number> = {
  stand: 0,
  sprint: 1,
  slide: 2,
  jump: 3,
  crouch: 4,
  prone: 5,
  mantle: 6,
};

const CODE_TO_STANCE: Array<PlayerStance | undefined> = [
  "stand",
  "sprint",
  "slide",
  "jump",
  "crouch",
  "prone",
  "mantle",
  undefined,
];

interface CrepHeaderJson {
  v: 1;
  replay: Omit<MatchReplayV1, "ticks">;
  playerIdTable: string[];
  tickCount: number;
  entityCount: number;
}

/**
 * Encodes a MatchReplayV1 into a compact, gzip-compressed columnar binary (.crep) buffer.
 * Keeps full 20 Hz motion fidelity at ~15-25x smaller disk footprint than JSON.
 */
export function encodeCrepV1(
  replay: MatchReplayV1,
  compress?: (raw: Uint8Array) => Uint8Array,
): Uint8Array {
  const playerIdToIdx = new Map<string, number>();
  const playerIdTable: string[] = [];
  const ensurePlayerIdx = (id: string): number => {
    let idx = playerIdToIdx.get(id);
    if (idx === undefined) {
      idx = playerIdTable.length;
      playerIdToIdx.set(id, idx);
      playerIdTable.push(id);
    }
    return idx;
  };
  for (const p of replay.players) {
    ensurePlayerIdx(p.id);
  }

  let entityCount = 0;
  for (const tk of replay.ticks) {
    entityCount += tk.entities.length;
    for (const ent of tk.entities) {
      ensurePlayerIdx(ent.playerId);
    }
  }

  const { ticks, ...replayWithoutTicks } = replay;
  const headerObj: CrepHeaderJson = {
    v: 1,
    replay: replayWithoutTicks,
    playerIdTable,
    tickCount: ticks.length,
    entityCount,
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(headerObj));
  // Binary layout sizes inside compressed stream:
  // 4B jsonLen
  // jsonLen
  // tickTimes: tickCount * 4B (Uint32LE)
  // tickCounts: tickCount * 2B (Uint16LE)
  // Per entity (stride 32B):
  //   0..1: playerIdx Uint16LE
  //   2..5: xCm Int32LE
  //   6..9: yCm Int32LE
  //  10..13: zCm Int32LE
  //  14..15: yawCenti Uint16LE (0..36000)
  //  16: hp Uint8
  //  17: flags Uint8 (bit0=alive, bit1=carried, bits2..4=stance 0..7, bit5=hasVel, bit6=hasAmmo, bit7=hasStance)
  //  18..21: weaponId Uint32LE
  //  22..23: vxCm Int16LE
  //  24..25: vyCm Int16LE
  //  26..27: vzCm Int16LE
  //  28..29: ammoInMag Uint16LE
  //  30..31: ammoReserve Uint16LE
  const ENTITY_STRIDE = 32;
  const rawSize = 4 + jsonBytes.byteLength + ticks.length * 6 + entityCount * ENTITY_STRIDE;
  const raw = new Uint8Array(rawSize);
  const view = new DataView(raw.buffer);

  view.setUint32(0, jsonBytes.byteLength, true);
  raw.set(jsonBytes, 4);

  let pos = 4 + jsonBytes.byteLength;
  for (let i = 0; i < ticks.length; i++) {
    view.setUint32(pos, Math.max(0, Math.round(ticks[i].tMs)), true);
    pos += 4;
    view.setUint16(pos, Math.min(65535, ticks[i].entities.length), true);
    pos += 2;
  }

  for (let i = 0; i < ticks.length; i++) {
    const ents = ticks[i].entities;
    for (let j = 0; j < ents.length; j++) {
      const e = ents[j];
      const pIdx = ensurePlayerIdx(e.playerId);
      const yawNorm = (((e.yawDeg % 360) + 360) % 360);
      const stanceCode = e.stance !== undefined ? (STANCE_TO_CODE[e.stance] ?? 7) : 7;
      const hasStance = e.stance !== undefined;
      const hasVel = e.vx !== undefined || e.vy !== undefined || e.vz !== undefined;
      const hasAmmo = e.ammoInMag !== undefined || e.ammoReserve !== undefined;

      let flags = 0;
      if (e.alive) flags |= 1 << 0;
      if (e.carried) flags |= 1 << 1;
      flags |= (stanceCode & 0x07) << 2;
      if (hasVel) flags |= 1 << 5;
      if (hasAmmo) flags |= 1 << 6;
      if (hasStance) flags |= 1 << 7;

      view.setUint16(pos, pIdx, true);
      view.setInt32(pos + 2, Math.round(e.x * 100), true);
      view.setInt32(pos + 6, Math.round(e.y * 100), true);
      view.setInt32(pos + 10, Math.round(e.z * 100), true);
      view.setUint16(pos + 14, Math.min(36000, Math.round(yawNorm * 100)), true);
      raw[pos + 16] = Math.max(0, Math.min(255, Math.round(e.hp)));
      raw[pos + 17] = flags;
      view.setUint32(pos + 18, e.weaponId ?? 0, true);
      view.setInt16(pos + 22, clampInt16(Math.round((e.vx ?? 0) * 100)), true);
      view.setInt16(pos + 24, clampInt16(Math.round((e.vy ?? 0) * 100)), true);
      view.setInt16(pos + 26, clampInt16(Math.round((e.vz ?? 0) * 100)), true);
      view.setUint16(pos + 28, e.ammoInMag !== undefined ? Math.min(65534, Math.max(0, e.ammoInMag)) : 65535, true);
      view.setUint16(pos + 30, e.ammoReserve !== undefined ? Math.min(65534, Math.max(0, e.ammoReserve)) : 65535, true);
      pos += ENTITY_STRIDE;
    }
  }

  const compressed = compress ? compress(raw) : raw;
  const out = new Uint8Array(8 + compressed.byteLength);
  out[0] = CREP_MAGIC[0];
  out[1] = CREP_MAGIC[1];
  out[2] = CREP_MAGIC[2];
  out[3] = CREP_MAGIC[3];
  const outView = new DataView(out.buffer);
  outView.setUint16(4, CREP_VERSION, true);
  outView.setUint16(6, compress ? FLAG_GZIP : 0, true);
  out.set(compressed, 8);
  return out;
}

function clampInt16(n: number): number {
  return Math.max(-32768, Math.min(32767, n));
}

export function decodeCrepV1(
  buf: Uint8Array,
  decompress?: (compressed: Uint8Array) => Uint8Array,
): MatchReplayV1 {
  if (buf.byteLength < 12) {
    throw new Error("Invalid .crep file: truncated header");
  }
  if (
    buf[0] !== CREP_MAGIC[0] ||
    buf[1] !== CREP_MAGIC[1] ||
    buf[2] !== CREP_MAGIC[2] ||
    buf[3] !== CREP_MAGIC[3]
  ) {
    throw new Error("Invalid .crep file: bad magic");
  }
  const hdrView = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = hdrView.getUint16(4, true);
  if (version !== CREP_VERSION) {
    throw new Error(`Unsupported .crep version: ${version}`);
  }
  const flagsHdr = hdrView.getUint16(6, true);
  let raw: Uint8Array;
  if ((flagsHdr & FLAG_GZIP) !== 0) {
    if (!decompress) {
      throw new Error("Compressed .crep requires a decompress callback");
    }
    raw = decompress(buf.subarray(8));
  } else {
    raw = buf.subarray(8);
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw.byteLength < 4) {
    throw new ReplayDecodeError("Invalid .crep payload: missing JSON header length", "TRUNCATED_CREP");
  }

  const jsonLen = view.getUint32(0, true);
  if (!Number.isFinite(jsonLen) || jsonLen < 2 || 4 + jsonLen > raw.byteLength) {
    throw new ReplayDecodeError(`Invalid .crep JSON header length (${jsonLen})`, "CORRUPT_CREP");
  }
  const headerObj = JSON.parse(
    new TextDecoder().decode(raw.subarray(4, 4 + jsonLen)),
  ) as CrepHeaderJson;

  let tickMetaPos = 4 + jsonLen;
  const tickCount = headerObj.tickCount;
  if (!Number.isInteger(tickCount) || tickCount < 0 || tickMetaPos + tickCount * 6 > raw.byteLength) {
    throw new ReplayDecodeError(`Invalid .crep tickCount (${tickCount})`, "CORRUPT_CREP");
  }
  const tickTimes = new Uint32Array(tickCount);
  const tickEntityCounts = new Uint16Array(tickCount);
  let totalEntities = 0;
  for (let i = 0; i < tickCount; i++) {
    tickTimes[i] = view.getUint32(tickMetaPos, true);
    const cnt = view.getUint16(tickMetaPos + 4, true);
    tickEntityCounts[i] = cnt;
    totalEntities += cnt;
    tickMetaPos += 6;
  }

  let entPos = tickMetaPos;
  const ENTITY_STRIDE = 32;
  if (entPos + totalEntities * ENTITY_STRIDE > raw.byteLength) {
    throw new ReplayDecodeError(
      `Truncated .crep entity stream (needed ${entPos + totalEntities * ENTITY_STRIDE}B, got ${raw.byteLength}B)`,
      "TRUNCATED_CREP",
    );
  }
  const ticks: TickSample[] = new Array(tickCount);

  for (let i = 0; i < tickCount; i++) {
    const cnt = tickEntityCounts[i];
    const entities: EntitySample[] = new Array(cnt);
    for (let j = 0; j < cnt; j++) {
      const pIdx = view.getUint16(entPos, true);
      const x = view.getInt32(entPos + 2, true) / 100;
      const y = view.getInt32(entPos + 6, true) / 100;
      const z = view.getInt32(entPos + 10, true) / 100;
      const yawDeg = view.getUint16(entPos + 14, true) / 100;
      const hp = raw[entPos + 16];
      const flags = raw[entPos + 17];
      const weaponIdRaw = view.getUint32(entPos + 18, true);

      const ent: EntitySample = {
        playerId: headerObj.playerIdTable[pIdx] ?? `unknown-${pIdx}`,
        x,
        y,
        z,
        yawDeg,
        hp,
        alive: (flags & 1) !== 0,
      };
      if ((flags & (1 << 1)) !== 0) ent.carried = true;
      if (weaponIdRaw > 0) ent.weaponId = weaponIdRaw;
      if ((flags & (1 << 5)) !== 0) {
        ent.vx = view.getInt16(entPos + 22, true) / 100;
        const vy = view.getInt16(entPos + 24, true) / 100;
        if (vy !== 0) ent.vy = vy;
        ent.vz = view.getInt16(entPos + 26, true) / 100;
      }
      if ((flags & (1 << 7)) !== 0) {
        const st = CODE_TO_STANCE[(flags >> 2) & 0x07];
        if (st) ent.stance = st;
      }
      if ((flags & (1 << 6)) !== 0) {
        const mag = view.getUint16(entPos + 28, true);
        const res = view.getUint16(entPos + 30, true);
        if (mag !== 65535) ent.ammoInMag = mag;
        if (res !== 65535) ent.ammoReserve = res;
      }
      entities[j] = ent;
      entPos += ENTITY_STRIDE;
    }
    ticks[i] = { tMs: tickTimes[i], entities };
  }

  return {
    ...headerObj.replay,
    ticks,
  };
}
