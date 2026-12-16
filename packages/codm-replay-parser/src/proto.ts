import { ReplayDecodeError } from "./types.js";

export type ProtoValue = bigint | Uint8Array;
export type ProtoFields = Map<number, ProtoValue[]>;

const textDecoder = new TextDecoder("utf-8", { fatal: false });

export function readVarint(buf: Uint8Array, startPos: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  let pos = startPos;
  while (pos < buf.byteLength) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return [result, pos];
    }
    shift += 7n;
    if (shift > 70n) {
      throw new ReplayDecodeError("Malformed protobuf varint", "MALFORMED_VARINT");
    }
  }
  throw new ReplayDecodeError("Truncated protobuf varint", "TRUNCATED_VARINT");
}

export function parseProto(buf: Uint8Array): ProtoFields {
  const fields: ProtoFields = new Map();
  let pos = 0;
  const end = buf.byteLength;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  while (pos < end) {
    const [tagBig, afterTag] = readVarint(buf, pos);
    pos = afterTag;
    const fieldNum = Number(tagBig >> 3n);
    const wireType = Number(tagBig & 0x07n);
    if (fieldNum <= 0) {
      throw new ReplayDecodeError(`Invalid protobuf field number ${fieldNum}`, "INVALID_PROTO_FIELD");
    }

    let val: ProtoValue;
    if (wireType === 0) {
      const [v, nextPos] = readVarint(buf, pos);
      val = v;
      pos = nextPos;
    } else if (wireType === 1) {
      if (pos + 8 > end) {
        throw new ReplayDecodeError("Truncated protobuf fixed64", "TRUNCATED_PROTO");
      }
      val = view.getBigUint64(pos, true);
      pos += 8;
    } else if (wireType === 2) {
      const [lenBig, afterLen] = readVarint(buf, pos);
      pos = afterLen;
      const len = Number(lenBig);
      if (!Number.isSafeInteger(len) || len < 0 || pos + len > end) {
        throw new ReplayDecodeError("Truncated protobuf length-delimited field", "TRUNCATED_PROTO");
      }
      val = buf.subarray(pos, pos + len);
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > end) {
        throw new ReplayDecodeError("Truncated protobuf fixed32", "TRUNCATED_PROTO");
      }
      val = BigInt(view.getUint32(pos, true));
      pos += 4;
    } else {
      throw new ReplayDecodeError(`Unsupported protobuf wire type ${wireType}`, "UNSUPPORTED_WIRE_TYPE");
    }

    let list = fields.get(fieldNum);
    if (!list) {
      list = [];
      fields.set(fieldNum, list);
    }
    list.push(val);
  }

  return fields;
}

export function getProtoVarint(fields: ProtoFields, fieldNum: number, fallback = 0n): bigint {
  const list = fields.get(fieldNum);
  if (!list || list.length === 0) return fallback;
  const v = list[0];
  return typeof v === "bigint" ? v : fallback;
}

export function getProtoNumber(fields: ProtoFields, fieldNum: number, fallback = 0): number {
  const list = fields.get(fieldNum);
  if (!list || list.length === 0) return fallback;
  const v = list[0];
  return typeof v === "bigint" ? Number(v) : fallback;
}

export function getProtoBytes(fields: ProtoFields, fieldNum: number): Uint8Array | undefined {
  const list = fields.get(fieldNum);
  if (!list || list.length === 0) return undefined;
  const v = list[0];
  return v instanceof Uint8Array ? v : undefined;
}

export function getProtoBytesList(fields: ProtoFields, fieldNum: number): Uint8Array[] {
  const list = fields.get(fieldNum);
  if (!list) return [];
  return list.filter((v): v is Uint8Array => v instanceof Uint8Array);
}

export function getProtoString(fields: ProtoFields, fieldNum: number, fallback = ""): string {
  const b = getProtoBytes(fields, fieldNum);
  return b ? textDecoder.decode(b) : fallback;
}
