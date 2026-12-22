import type { MatchReplayV1 } from "@codm/replay-parser";
import { decodeCrepV1 } from "@codm/replay-parser/crep";

const CREP_IDB_NAME = "prism-crep-cache";
const CREP_IDB_STORE = "crep_blobs";
const CREP_IDB_VERSION = 1;
const CREP_IDB_MAX_ENTRIES = 16;

interface StoredCrepEntry {
  cacheKey: string;
  teamId: string;
  matchId: string;
  crepVersion: number;
  bytes: ArrayBuffer;
  updatedAt: number;
}

function openCrepIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CREP_IDB_NAME, CREP_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CREP_IDB_STORE)) {
          db.createObjectStore(CREP_IDB_STORE, { keyPath: "cacheKey" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readCachedCrepBytes(cacheKey: string): Promise<Uint8Array | null> {
  const db = await openCrepIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CREP_IDB_STORE, "readonly");
      const req = tx.objectStore(CREP_IDB_STORE).get(cacheKey);
      req.onsuccess = () => {
        const entry = req.result as StoredCrepEntry | undefined;
        resolve(entry?.bytes ? new Uint8Array(entry.bytes) : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeCachedCrepBytes(
  teamId: string,
  matchId: string,
  crepVersion: number,
  bytes: Uint8Array,
): Promise<void> {
  const db = await openCrepIdb();
  if (!db) return;
  const cacheKey = `${teamId}:${matchId}:v${crepVersion}`;
  const copied = bytes.slice().buffer;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CREP_IDB_STORE, "readwrite");
      const store = tx.objectStore(CREP_IDB_STORE);
      const entry: StoredCrepEntry = {
        cacheKey,
        teamId,
        matchId,
        crepVersion,
        bytes: copied,
        updatedAt: Date.now(),
      };
      store.put(entry);

      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const items = (allReq.result as StoredCrepEntry[]) ?? [];
        // Remove older versions of the same match immediately
        for (const old of items) {
          if (old.teamId === teamId && old.matchId === matchId && old.crepVersion !== crepVersion) {
            store.delete(old.cacheKey);
          }
        }
        const remaining = items.filter(
          (i) => !(i.teamId === teamId && i.matchId === matchId && i.crepVersion !== crepVersion),
        );
        if (remaining.length > CREP_IDB_MAX_ENTRIES) {
          remaining.sort((a, b) => a.updatedAt - b.updatedAt);
          for (const stale of remaining.slice(0, remaining.length - CREP_IDB_MAX_ENTRIES)) {
            store.delete(stale.cacheKey);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearCrepClientCache(): Promise<void> {
  const db = await openCrepIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CREP_IDB_STORE, "readwrite");
      tx.objectStore(CREP_IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Browser-native gzip decompression via DecompressionStream("gzip"). */
async function gunzipBrowser(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser does not support native DecompressionStream('gzip')");
  }
  const stream = new Blob([compressed.slice()]).stream().pipeThrough(new DecompressionStream("gzip"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Decodes a .crep container completely in the browser with native gzip decompression.
 * Typical 2 MB .crep hydrates to full 20 Hz MatchReplayV1 in ~15-30 ms.
 */
export async function decodeCrepBufferAsync(crepBytes: Uint8Array): Promise<MatchReplayV1> {
  if (crepBytes.byteLength < 12) {
    throw new Error("Invalid .crep file: truncated header");
  }
  const hdrView = new DataView(crepBytes.buffer, crepBytes.byteOffset, crepBytes.byteLength);
  const flagsHdr = hdrView.getUint16(6, true);
  if ((flagsHdr & 1) === 0) {
    return decodeCrepV1(crepBytes);
  }
  const inflated = await gunzipBrowser(crepBytes.subarray(8));
  // Rebuild uncompressed CREP wrapper header so decodeCrepV1 parses synchronously
  const rawCrep = new Uint8Array(8 + inflated.byteLength);
  rawCrep[0] = 0x43;
  rawCrep[1] = 0x52;
  rawCrep[2] = 0x45;
  rawCrep[3] = 0x50;
  const outView = new DataView(rawCrep.buffer);
  outView.setUint16(4, hdrView.getUint16(4, true), true);
  outView.setUint16(6, 0, true);
  rawCrep.set(inflated, 8);
  return decodeCrepV1(rawCrep);
}

/**
 * Loads and decodes a pre-decoded .crep replay from IndexedDB (keyed by teamId + matchId + crepVersion)
 * or streams it from a Supabase Storage signed URL on cache miss / POV merge version bump.
 */
export async function fetchAndDecodeCrep(opts: {
  teamId: string;
  matchId: string;
  crepVersion: number;
  crepSignedUrl: string;
  signal?: AbortSignal;
}): Promise<{ replay: MatchReplayV1; cacheHit: boolean }> {
  const cacheKey = `${opts.teamId}:${opts.matchId}:v${opts.crepVersion}`;
  const cachedBytes = await readCachedCrepBytes(cacheKey);
  if (cachedBytes) {
    const replay = await decodeCrepBufferAsync(cachedBytes);
    return { replay, cacheHit: true };
  }

  const res = await fetch(opts.crepSignedUrl, { signal: opts.signal });
  if (!res.ok) {
    throw new Error(`Failed to download replay stream (HTTP ${res.status})`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  void writeCachedCrepBytes(opts.teamId, opts.matchId, opts.crepVersion, bytes);
  const replay = await decodeCrepBufferAsync(bytes);
  return { replay, cacheHit: false };
}

/** Computes lowercase hex SHA-256 of a browser File/Blob for pre-upload deduplication. */
export async function computeFileSha256Hex(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}
