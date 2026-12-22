#!/usr/bin/env node
/**
 * Syncs a VOD frame manifest (manifest_<slug>.json) to a matching .crep replay
 * and exports synchronized world player positions + hills/zones.
 *
 * Usage:
 *   node tools/maps/vod_align/match_and_sync.mjs \
 *     --manifest data/calibration-proofs/frames/summit/manifest_summit.json \
 *     --crep data/parsed/af751cbd-d892-4a6c-bd4b-2f0adbba49fa.crep \
 *     --offset-s 6.5 \
 *     --out data/calibration-proofs/frames/summit/samples_summit.json
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { decodeCrepV1 } from "../../../packages/codm-replay-parser/dist/crep.js";

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[k] = true;
      } else {
        args[k] = next;
        i++;
      }
    }
  }
  return args;
}

function loadCrep(crepPath) {
  const bytes = fs.readFileSync(crepPath);
  return decodeCrepV1(
    new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    (compressed) => new Uint8Array(zlib.gunzipSync(compressed)),
  );
}

function posAt(track, tMs) {
  if (!track || !track.length) return null;
  // Find bracketing samples for linear interpolation when gap <= 1200ms
  let lo = 0;
  let hi = track.length - 1;
  if (tMs <= track[0][0]) {
    const s = track[0];
    return { t: s[0], x: s[1], z: s[2], y: s[3], dtMs: s[0] - tMs };
  }
  if (tMs >= track[hi][0]) {
    const s = track[hi];
    return { t: s[0], x: s[1], z: s[2], y: s[3], dtMs: tMs - s[0] };
  }
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid][0] <= tMs) lo = mid;
    else hi = mid;
  }
  const a = track[lo];
  const b = track[hi];
  const span = b[0] - a[0];
  if (span > 0 && span <= 1200) {
    const f = (tMs - a[0]) / span;
    return {
      t: tMs,
      x: a[1] + (b[1] - a[1]) * f,
      z: a[2] + (b[2] - a[2]) * f,
      y: a[3] + (b[3] - a[3]) * f,
      dtMs: Math.min(tMs - a[0], b[0] - tMs),
    };
  }
  const s = tMs - a[0] <= b[0] - tMs ? a : b;
  return { t: s[0], x: s[1], z: s[2], y: s[3], dtMs: Math.abs(tMs - s[0]) };
}

function main() {
  const args = parseArgs(process.argv);
  if (!args.manifest || !args.crep || !args.out) {
    console.error("Required: --manifest, --crep, --out [--offset-s N]");
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(args.manifest, "utf8"));
  const replay = loadCrep(args.crep);
  const offsetS = Number(args["offset-s"] ?? 0);

  const frames = manifest.frames.map((fr) => {
    const crepMs = Math.max(0, Math.min(replay.meta.durationMs, (fr.actual_s + offsetS) * 1000));
    const players = [];
    for (const p of replay.players) {
      if (p.isSpectator) continue;
      const pos = posAt(replay.posTracks[p.id], crepMs);
      if (!pos || pos.dtMs > 2500) continue;
      players.push({
        id: p.id,
        ign: p.ign.replace(/\xa0/g, " "),
        team: p.team,
        x: Number(pos.x.toFixed(3)),
        z: Number(pos.z.toFixed(3)),
        h: Number(pos.y.toFixed(3)),
        dtMs: Math.round(pos.dtMs),
      });
    }
    return {
      actual_s: fr.actual_s,
      crep_ms: Math.round(crepMs),
      players,
    };
  });

  const out = {
    slug: manifest.slug,
    mapId: replay.meta.mapId,
    mode: replay.meta.mode,
    crepPath: path.resolve(args.crep),
    liveStartMs: replay.meta.liveStartMs,
    durationMs: replay.meta.durationMs,
    offset_s: offsetS,
    hills: replay.hills ?? [],
    rounds: (replay.rounds ?? []).map((r) => ({ index: r.index, startMs: r.startMs, endMs: r.endMs })),
    frames,
  };

  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(out, null, 2), "utf8");
  console.log(`Wrote ${args.out} (${frames.length} frames, ${out.hills.length} hills, offset=${offsetS}s)`);
}

main();
