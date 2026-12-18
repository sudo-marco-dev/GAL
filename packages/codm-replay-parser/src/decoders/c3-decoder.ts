export interface C3FullRecord {
  full: true;
  slot: number;
  x: number;
  y: number;
  z: number;
  yawDeg: number;
  stanceByte?: number;
}

export interface C3DeltaRecord {
  full: false;
  slot: number;
  dx: number;
  dy: number;
  dz: number;
  yawDeg?: number;
  stanceByte?: number;
}

export type C3Record = C3FullRecord | C3DeltaRecord;

export interface DecodedC3Packet {
  seq: number;
  flag: number;
  records: C3Record[];
}

/**
 * Decodes CODM v5002 `0xc3` high-frequency entity state snapshot packets (~30 Hz).
 * Supports both full 24-bit fixed-point keyframes (`flag` + bit 23 = 0) and
 * compact delta records (`bit 23 = 1`) relative to each slot's latest keyframe.
 * Returns null if the packet flag or framing is unrecognized/truncated.
 */
export function decodeC3Packet(sub: Uint8Array): DecodedC3Packet | null {
  if (sub.byteLength < 6 || sub[0] !== 0xc3) return null;

  const flag = sub[1];
  let p = 0;
  let cnt = 0;
  let seq = 0;

  if (flag === 0x00 || flag === 0x01) {
    seq = sub[2] | (sub[3] << 8);
    cnt = sub[5];
    p = 6;
  } else if (flag === 0x81) {
    if (sub.byteLength < 9) return null;
    seq = sub[5] | (sub[6] << 8);
    cnt = sub[8];
    p = 9;
  } else {
    return null;
  }

  const records: C3Record[] = [];
  for (let i = 0; i < cnt; i++) {
    if (p + 3 > sub.byteLength) return null;

    if ((sub[p + 2] & 0x80) === 0) {
      if (p + 23 > sub.byteLength) return null;
      const flg = sub[p + 21];
      const extra =
        (flg & 0x20 ? 1 : 0) +
        ((flg & 0x50) === 0x40 ? 1 : 0) +
        (flg & 0x80 ? 1 : 0);
      if (p + 23 + extra > sub.byteLength) return null;

      const x = ((sub[p] | (sub[p + 1] << 8) | (sub[p + 2] << 16)) - 0x400000) / 100;
      const y = ((sub[p + 3] | (sub[p + 4] << 8) | (sub[p + 5] << 16)) - 0x400000) / 100;
      const z = ((sub[p + 6] | (sub[p + 7] << 8) | (sub[p + 8] << 16)) - 0x400000) / 100;
      const yawDeg = (sub[p + 15] * 360) / 256;
      const slot = sub[p + 22];
      const stanceByte = (flg & 0x20) !== 0 ? sub[p + 23] : undefined;

      records.push({
        full: true,
        slot,
        x,
        y,
        z,
        yawDeg,
        ...(stanceByte !== undefined ? { stanceByte } : {}),
      });
      p += 23 + extra;
    } else {
      if (p + 12 > sub.byteLength) return null;
      const mask = sub[p + 11];
      const stanceOffset =
        p +
        12 +
        (mask & 1 ? 1 : 0) +
        (mask & 2 ? 1 : 0) +
        (mask & 4 ? 1 : 0) +
        (mask & 8 ? 2 : 0);
      const extra =
        (mask & 1 ? 1 : 0) +
        (mask & 2 ? 1 : 0) +
        (mask & 4 ? 1 : 0) +
        (mask & 8 ? 2 : 0) +
        (mask & 32 ? 1 : 0) +
        ((mask & 0x50) === 0x40 ? 1 : 0) +
        (mask & 128 ? 1 : 0);
      if (p + 12 + extra > sub.byteLength) return null;

      const dx = ((sub[p] | (sub[p + 1] << 8)) - 0xc000) / 100;
      const dz = (((sub[p + 2] << 8) | sub[p + 3]) - 0xc000) / 100;
      const dy = ((sub[p + 4] | ((sub[p + 5] & 0x0f) << 8)) - 0x800) / 100;
      const slot = sub[p + 10];
      const yawDeg = (mask & 1) !== 0 ? (sub[p + 12] * 360) / 256 : undefined;
      const stanceByte = (mask & 32) !== 0 ? sub[stanceOffset] : undefined;

      records.push({
        full: false,
        slot,
        dx,
        dy,
        dz,
        yawDeg,
        ...(stanceByte !== undefined ? { stanceByte } : {}),
      });
      p += 12 + extra;
    }
  }

  if (p !== sub.byteLength) return null;
  return { seq, flag, records };
}
