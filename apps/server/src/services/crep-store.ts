import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { MatchReplayV1 } from "@codm/replay-parser";
import { decodeCrepV1, encodeCrepV1 } from "@codm/replay-parser/crep";

export function getCrepFilePath(dataDir: string, id: string): string {
  return path.join(dataDir, "parsed", `${id}.crep`);
}

export function saveCrepFile(dataDir: string, id: string, replay: MatchReplayV1): string {
  const targetPath = getCrepFilePath(dataDir, id);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const encoded = encodeCrepV1(replay, (raw) =>
    new Uint8Array(zlib.gzipSync(raw, { level: 6 })),
  );
  fs.writeFileSync(targetPath, encoded);
  return targetPath;
}

export function saveCrepToPath(crepPath: string, replay: MatchReplayV1): string {
  fs.mkdirSync(path.dirname(crepPath), { recursive: true });
  const encoded = encodeCrepV1(replay, (raw) =>
    new Uint8Array(zlib.gzipSync(raw, { level: 6 })),
  );
  fs.writeFileSync(crepPath, encoded);
  return crepPath;
}

export function loadCrepFile(crepPath: string): MatchReplayV1 {
  const bytes = fs.readFileSync(crepPath);
  return decodeCrepV1(
    new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    (compressed) => new Uint8Array(zlib.gunzipSync(compressed)),
  );
}

export function deleteCrepFile(crepPath: string | null | undefined): void {
  if (!crepPath) return;
  try {
    if (fs.existsSync(crepPath)) {
      fs.unlinkSync(crepPath);
    }
  } catch {
    // Best-effort cleanup
  }
}
