#!/usr/bin/env node
/**
 * Builds a complete calibration proof bundle (proof_<slug>.json + optional
 * DB apply to map_calibrations) from the solved VOD minimap alignment.
 *
 * Usage:
 *   node tools/maps/vod_align/build_proof_bundle.mjs \
 *     --slug summit \
 *     --map-id 269549600 \
 *     --w2m data/calibration-proofs/frames/summit/world_to_minimap.json \
 *     --reg data/calibration-proofs/frames/summit/registration.json \
 *     --samples data/calibration-proofs/frames/summit/samples_summit.json \
 *     --out data/calibration-proofs/proof_summit.json \
 *     [--extra-zones-mm "A:401.2:400.4:6.0,B:308.0:143.0:6.0"] \
 *     [--apply]
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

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

function applyAffine(M, x, z) {
  return [M[0] * x + M[1] * z + M[2], M[3] * x + M[4] * z + M[5]];
}

function invertAffine(M) {
  const det = M[0] * M[4] - M[1] * M[3];
  if (Math.abs(det) < 1e-10) throw new Error("Singular affine matrix");
  const invDet = 1 / det;
  const a = M[4] * invDet;
  const b = -M[1] * invDet;
  const c = -M[3] * invDet;
  const d = M[0] * invDet;
  const tx = -(a * M[2] + b * M[5]);
  const ty = -(c * M[2] + d * M[5]);
  return [a, b, tx, c, d, ty];
}

function rectPoly(cx, cz, halfW, halfD) {
  return [
    { x: Number((cx - halfW).toFixed(2)), z: Number((cz - halfD).toFixed(2)) },
    { x: Number((cx + halfW).toFixed(2)), z: Number((cz - halfD).toFixed(2)) },
    { x: Number((cx + halfW).toFixed(2)), z: Number((cz + halfD).toFixed(2)) },
    { x: Number((cx - halfW).toFixed(2)), z: Number((cz + halfD).toFixed(2)) },
  ];
}

function main() {
  const args = parseArgs(process.argv);
  for (const k of ["slug", "map-id", "w2m", "reg", "samples", "out"]) {
    if (!args[k]) {
      console.error(`Missing required --${k}`);
      process.exit(1);
    }
  }

  const slug = args.slug;
  const mapId = String(args["map-id"]);
  const w2m = JSON.parse(fs.readFileSync(args.w2m, "utf8"));
  const reg = JSON.parse(fs.readFileSync(args.reg, "utf8"));
  const samples = JSON.parse(fs.readFileSync(args.samples, "utf8"));

  const M_w2t = reg.world_to_tactical;
  const M_w2m = w2m.world_to_minimap;
  const M_m2w = invertAffine(M_w2m);

  // Build hybrid zoneOverrides
  const zoneOverrides = [];
  if (Array.isArray(samples.hills) && samples.hills.length > 0) {
    for (const h of samples.hills) {
      const r = Number(h.radiusM || 5.5);
      const poly = rectPoly(h.x, h.z, r, r);
      const pixelPolygon = poly.map((pt) => {
        const [px, py] = applyAffine(M_w2t, pt.x, pt.z);
        return { x: Number(px.toFixed(2)), y: Number(py.toFixed(2)) };
      });
      zoneOverrides.push({
        id: `hp-${Number(h.index) + 1}`,
        label: h.label || `P${Number(h.index) + 1}`,
        x: Number(h.x.toFixed(2)),
        z: Number(h.z.toFixed(2)),
        widthM: Number((r * 2).toFixed(2)),
        depthM: Number((r * 2).toFixed(2)),
        shape: "rect",
        polygon: poly,
        pixelPolygon,
        source: "crep_hills+vod_minimap",
      });
    }
  }

  // Optional Control / S&D zones measured directly from VOD minimap median icons
  if (args["extra-zones-mm"]) {
    const entries = String(args["extra-zones-mm"]).split(",").map((s) => s.trim()).filter(Boolean);
    for (const entry of entries) {
      const [label, uStr, vStr, rStr] = entry.split(":");
      const u = Number(uStr);
      const v = Number(vStr);
      const r = Number(rStr || 6.0);
      const [wx, wz] = applyAffine(M_m2w, u, v);
      const poly = rectPoly(wx, wz, r, r);
      const pixelPolygon = poly.map((pt) => {
        const [px, py] = applyAffine(M_w2t, pt.x, pt.z);
        return { x: Number(px.toFixed(2)), y: Number(py.toFixed(2)) };
      });
      zoneOverrides.push({
        id: `ctrl-${label.toLowerCase()}`,
        label,
        x: Number(wx.toFixed(2)),
        z: Number(wz.toFixed(2)),
        widthM: Number((r * 2).toFixed(2)),
        depthM: Number((r * 2).toFixed(2)),
        shape: "rect",
        polygon: poly,
        pixelPolygon,
        source: "vod_minimap_icon",
      });
    }
  }

  const proof = {
    schemaVersion: 1,
    slug,
    mapId,
    mode: samples.mode,
    crepPath: samples.crepPath,
    generatedAt: new Date().toISOString(),
    team0Color: w2m.team0_color,
    team1Color: w2m.team1_color,
    worldToMinimap: M_w2m,
    minimapToTactical: reg.minimap_to_tactical,
    worldToTactical: M_w2t,
    minimapPng: `/api/maps/${mapId}/proof/minimap.png`,
    minimapBbox: reg.minimap_bbox,
    tacticalBbox: reg.tactical_bbox,
    tacticalSize: reg.tactical_size,
    bestOrientation: reg.best_orientation,
    confidence: reg.confidence,
    stats: w2m.stats,
    fallbackLandmarks: reg.fallback_landmarks,
    zoneOverrides,
  };

  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(proof, null, 2), "utf8");
  console.log(`Wrote proof bundle -> ${args.out} (${zoneOverrides.length} zones)`);

  if (args.apply) {
    const dbPath = path.resolve(args.db || "data/codm-analytics.db");
    const db = new DatabaseSync(dbPath);
    const transform = {
      presetSlug: slug,
      imageStyle: "tactical",
      opacity: 0.92,
      contrast: 1.08,
      mirrorX: false,
      mirrorY: false,
      mirrorReplayX: false,
      flipReplayY: false,
      useLocalWarp: false,
      smoothWarpAnchors: [],
      zoneOverrides,
      vodProofMeta: {
        generatedAt: proof.generatedAt,
        confidence: proof.confidence,
        stats: proof.stats,
        bestOrientation: proof.bestOrientation,
      },
    };
    const now = Date.now();
    const existing = db.prepare(`SELECT map_id FROM map_calibrations WHERE map_id = ? AND mode = 'tactical'`).get(mapId);
    if (existing) {
      db.prepare(`
        UPDATE map_calibrations
        SET world_to_pixel_json = ?, reflect_z = 1, transform_json = ?, updated_at = ?
        WHERE map_id = ? AND mode = 'tactical'
      `).run(JSON.stringify(M_w2t), JSON.stringify(transform), now, mapId);
    } else {
      db.prepare(`
        INSERT INTO map_calibrations (map_id, mode, world_to_pixel_json, reflect_z, transform_json, updated_at)
        VALUES (?, 'tactical', ?, 1, ?, ?)
      `).run(mapId, JSON.stringify(M_w2t), JSON.stringify(transform), now);
    }
    db.close();
    console.log(`APPLIED map_calibrations for ${slug} (${mapId}) in ${dbPath}`);
  }
}

main();
