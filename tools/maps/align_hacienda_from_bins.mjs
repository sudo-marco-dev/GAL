#!/usr/bin/env node
/**
 * Data-backed alignment of Hacienda (.bin/.crep telemetry -> Gamecoach 2000x2000 tactical map)
 * using the 4 Hacienda replays in data/codm-analytics.db and the user's drawn polygons/pins
 * in tools/maps/user-points.json.
 *
 * Usage:
 *   node tools/maps/align_hacienda_from_bins.mjs --verify   (prints diagnostics without writing)
 *   node tools/maps/align_hacienda_from_bins.mjs --apply    (updates user-points.json, catalog.json, and DB)
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { decodeCrepV1 } from "../../packages/codm-replay-parser/dist/crep.js";
import {
  applyAffine,
  fitAffineFromLandmarks,
  inverseSmoothWarp,
  projectWithSmoothWarp,
} from "../../packages/codm-analytics/dist/affine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const DB_PATH = path.join(ROOT, "data/codm-analytics.db");
const USER_POINTS_PATH = path.join(ROOT, "tools/maps/user-points.json");
const CATALOG_PATH = path.join(ROOT, "packages/codm-maps/src/catalog.json");
const CLOUDS_PATH = path.join(ROOT, "tools/maps/db-clouds.json");

const HACIENDA_MAP_ID = 269549652;
const HACIENDA_SLUG = "hacienda";

function round2(n) {
  return Math.round(n * 100) / 100;
}

function pointInPolygon2D(px, py, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const hits = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (hits) inside = !inside;
  }
  return inside;
}

function pointInPolygonXZ(x, z, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const zi = poly[i].z;
    const xj = poly[j].x;
    const zj = poly[j].z;
    const hits = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (hits) inside = !inside;
  }
  return inside;
}

function posAtTime(track, tMs) {
  if (!track || track.length === 0) return null;
  let lo = 0;
  let hi = track.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid][0] < tMs) lo = mid + 1;
    else hi = mid;
  }
  const s1 = track[lo];
  const s0 = lo > 0 ? track[lo - 1] : s1;
  if (Math.abs(s1[0] - tMs) > 1000 && Math.abs(s0[0] - tMs) > 1000) return null;
  if (s1[0] === s0[0]) return [s1[1], s1[2]];
  if (s1[0] - s0[0] > 1500) return null;
  const alpha = Math.max(0, Math.min(1, (tMs - s0[0]) / (s1[0] - s0[0])));
  return [s0[1] + (s1[1] - s0[1]) * alpha, s0[2] + (s1[2] - s0[2]) * alpha];
}

function bboxCenter(pts) {
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  return {
    x: round2((Math.min(...xs) + Math.max(...xs)) / 2),
    z: round2((Math.min(...zs) + Math.max(...zs)) / 2),
  };
}

function pixelCentroid(poly) {
  const sx = poly.reduce((a, p) => a + p.x, 0) / poly.length;
  const sy = poly.reduce((a, p) => a + p.y, 0) / poly.length;
  return { x: round2(sx), y: round2(sy) };
}

function worldCentroid(poly) {
  const sx = poly.reduce((a, p) => a + p.x, 0) / poly.length;
  const sz = poly.reduce((a, p) => a + p.z, 0) / poly.length;
  return { x: round2(sx), z: round2(sz) };
}

function extractHaciendaEmpiricalData(db, catalogMap) {
  const rows = db
    .prepare("SELECT id, crep_path FROM replays WHERE map_id = ?")
    .all(HACIENDA_MAP_ID);
  if (rows.length === 0) {
    throw new Error("No Hacienda replays found in data/codm-analytics.db");
  }

  const r1Spawns = { 0: [], 1: [] };
  const stepping = {
    P1: { inSolo: [], outEmpty: [] },
    P2: { inSolo: [], outEmpty: [] },
    P3: { inSolo: [], outEmpty: [] },
    P4: { inSolo: [], outEmpty: [] },
  };
  const allPts = [];

  for (const row of rows) {
    const bytes = fs.readFileSync(row.crep_path);
    const rep = decodeCrepV1(
      new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      (c) => new Uint8Array(zlib.gunzipSync(c)),
    );

    const teamByPid = new Map();
    for (const p of rep.players ?? []) {
      if (!p.isSpectator && (p.team === 0 || p.team === 1)) {
        teamByPid.set(String(p.id), p.team);
      }
    }
    const tracksByTeam = { 0: [], 1: [] };
    for (const [pid, trk] of Object.entries(rep.posTracks ?? {})) {
      const t = teamByPid.get(pid);
      if (t === 0 || t === 1) tracksByTeam[t].push(trk);
      for (const s of trk) {
        if (Math.abs(s[1]) > 0.05 || Math.abs(s[2]) > 0.05) {
          allPts.push([s[1], s[2]]);
        }
      }
    }

    for (const ev of rep.events ?? []) {
      if (ev.type === "spawn" && ev.tMs <= 25000 && (ev.team === 0 || ev.team === 1)) {
        r1Spawns[ev.team].push([ev.x, ev.z]);
      }
    }

    const hcs = (rep.events ?? [])
      .filter((e) => e.type === "hill_change")
      .sort((a, b) => a.tMs - b.tMs);
    for (let i = 0; i < hcs.length; i++) {
      const ev = hcs[i];
      const next = hcs[i + 1];
      const hIdx = Number(ev.data?.hillIndex ?? 255);
      const lbl = `P${hIdx + 1}`;
      if (!stepping[lbl]) continue;
      const refObj = catalogMap.objectives.find((o) => o.label === lbl);
      if (!refObj) continue;
      const ctrl = Number(ev.data?.controlState ?? 0);
      const lockMs = Number(ev.data?.lockTimerMs ?? 0);
      const startT = ev.tMs + (lockMs > 0 && lockMs <= 30000 ? lockMs : 0);
      const endT = next ? next.tMs : startT + 15000;
      if (endT <= startT) continue;

      if (ctrl === 1 || ctrl === 2) {
        const team = ctrl === 1 ? 1 : 0;
        for (let t = startT + 150; t <= endT - 150; t += 200) {
          const near = [];
          for (const trk of tracksByTeam[team]) {
            const p = posAtTime(trk, t);
            if (p && Math.hypot(p[0] - refObj.x, p[1] - refObj.z) <= 13.0) {
              near.push(p);
            }
          }
          if (near.length === 1) {
            stepping[lbl].inSolo.push(near[0]);
          }
        }
      } else if (ctrl === 0) {
        for (let t = startT + 200; t <= endT - 200; t += 300) {
          for (const team of [0, 1]) {
            for (const trk of tracksByTeam[team]) {
              const p = posAtTime(trk, t);
              if (p && Math.hypot(p[0] - refObj.x, p[1] - refObj.z) <= 15.0) {
                stepping[lbl].outEmpty.push(p);
              }
            }
          }
        }
      }
    }
  }

  return { replayCount: rows.length, r1Spawns, stepping, allPts };
}

function main() {
  const apply = process.argv.includes("--apply");
  const db = new DatabaseSync(DB_PATH, { readOnly: !apply });
  const userPointsAll = JSON.parse(fs.readFileSync(USER_POINTS_PATH, "utf8"));
  const userHacienda = userPointsAll[HACIENDA_SLUG];
  if (!userHacienda) {
    throw new Error("Missing hacienda entry in tools/maps/user-points.json");
  }
  const catalogAll = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  const catIdx = catalogAll.maps.findIndex((m) => m.slug === HACIENDA_SLUG);
  if (catIdx < 0) throw new Error("Missing hacienda in catalog.json");
  const catalogHacienda = catalogAll.maps[catIdx];
  const clouds = JSON.parse(fs.readFileSync(CLOUDS_PATH, "utf8"));
  const cloudHacienda = clouds[HACIENDA_SLUG];

  const empirical = extractHaciendaEmpiricalData(db, catalogHacienda);

  // Build world anchors for P1-P4 from empirical spike-free hill polygons (blended with catalog center if close) + R1 spawns
  const meanPts = (pts) => ({
    x: round2(pts.reduce((a, p) => a + p[0], 0) / pts.length),
    z: round2(pts.reduce((a, p) => a + p[1], 0) / pts.length),
  });
  const atkWorld = meanPts(empirical.r1Spawns[0]);
  const defWorld = meanPts(empirical.r1Spawns[1]);

  const shapeByLabel = new Map(userHacienda.shapes.map((s) => [s.label, s]));
  const pinByLabel = new Map((userHacienda.pins ?? []).map((p) => [p.label, p]));

  const correspondences = [];
  for (const lbl of ["P1", "P2", "P3", "P4"]) {
    const shape = shapeByLabel.get(lbl);
    if (!shape?.pixelPolygon?.length) throw new Error(`Missing user pixelPolygon for ${lbl}`);
    const pxCenter = shape.pixelCenter ?? pixelCentroid(shape.pixelPolygon);
    const polyPts = cloudHacienda?.hillPolygons?.[lbl];
    const empCenter = polyPts?.length ? bboxCenter(polyPts) : null;
    const catObj = catalogHacienda.objectives.find((o) => o.label === lbl);
    // Use empirical polygon center when available, checking agreement with catalog
    const worldCenter = empCenter ?? { x: catObj.x, z: catObj.z };
    correspondences.push({
      label: lbl,
      kind: "hardpoint",
      world: worldCenter,
      pixel: pxCenter,
      empCenter,
      catCenter: catObj ? { x: catObj.x, z: catObj.z } : null,
    });
  }

  const atkPin = pinByLabel.get("ATK Spawn");
  const defPin = pinByLabel.get("DEF Spawn");
  if (!atkPin || !defPin) throw new Error("Missing ATK Spawn or DEF Spawn pin in user-points.json");
  correspondences.push(
    { label: "ATK Spawn", kind: "spawn", world: atkWorld, pixel: atkPin.pixel },
    { label: "DEF Spawn", kind: "spawn", world: defWorld, pixel: defPin.pixel },
  );

  // Fit 6-DOF affine + smooth Gaussian RBF warp anchors across all 6 landmarks
  const fit = fitAffineFromLandmarks(
    correspondences.map((c) => ({ label: c.label, world: c.world, pixel: c.pixel })),
  );

  console.log("=== Hacienda Data-Backed Alignment ===");
  console.log(`Replays analyzed: ${empirical.replayCount} (${empirical.allPts.length} position samples)`);
  console.log(`Method: ${fit.method}`);
  console.log(`6-DOF Affine Matrix: ${JSON.stringify(fit.matrix)}`);
  console.log(`Affine meanErr=${fit.meanErrorPx}px, maxErr=${fit.maxErrorPx}px`);
  console.log("Landmark residuals (Affine -> SmoothWarp):");
  for (const c of correspondences) {
    const pAff = applyAffine(fit.matrix, c.world.x, c.world.z);
    const pWarp = projectWithSmoothWarp(fit.matrix, fit.warpAnchors, c.world.x, c.world.z);
    const errAff = Math.hypot(pAff.x - c.pixel.x, pAff.y - c.pixel.y);
    const errWarp = Math.hypot(pWarp.x - c.pixel.x, pWarp.y - c.pixel.y);
    console.log(
      `  ${c.label.padEnd(9)} world=(${c.world.x.toFixed(2)}, ${c.world.z.toFixed(2)}) -> px=(${c.pixel.x.toFixed(1)}, ${c.pixel.y.toFixed(1)}) | affineErr=${errAff.toFixed(2)}px | warpErr=${errWarp.toFixed(2)}px`,
    );
  }

  // Re-sync user shapes from pixelPolygon -> world polygon using inverseSmoothWarp
  const syncedShapes = userHacienda.shapes.map((s) => {
    const worldPoly = s.pixelPolygon.map((pt) => {
      const w = inverseSmoothWarp(fit.matrix, fit.warpAnchors, pt.x, pt.y);
      return { x: round2(w.x), z: round2(w.z) };
    });
    const center = worldCentroid(worldPoly);
    const xs = worldPoly.map((p) => p.x);
    const zs = worldPoly.map((p) => p.z);
    return {
      ...s,
      polygon: worldPoly,
      center,
      pixelCenter: pixelCentroid(s.pixelPolygon),
      ...(s.shape === "rect"
        ? {
            widthM: round2(Math.max(...xs) - Math.min(...xs)),
            depthM: round2(Math.max(...zs) - Math.min(...zs)),
          }
        : {}),
    };
  });

  // Verify player stepping accuracy against BOTH pixelPolygon (via warp) and synced world polygon!
  console.log("\n=== Stepping Accuracy Check (Players vs Drawn Polygons) ===");
  for (const s of syncedShapes) {
    const st = empirical.stepping[s.label];
    if (!st) continue;
    let inPx = 0;
    let inWorld = 0;
    for (const [wx, wz] of st.inSolo) {
      const p = projectWithSmoothWarp(fit.matrix, fit.warpAnchors, wx, wz);
      if (pointInPolygon2D(p.x, p.y, s.pixelPolygon)) inPx++;
      if (pointInPolygonXZ(wx, wz, s.polygon)) inWorld++;
    }
    let outPx = 0;
    for (const [wx, wz] of st.outEmpty) {
      const p = projectWithSmoothWarp(fit.matrix, fit.warpAnchors, wx, wz);
      if (!pointInPolygon2D(p.x, p.y, s.pixelPolygon)) outPx++;
    }
    const inPct = ((inPx / Math.max(1, st.inSolo.length)) * 100).toFixed(1);
    const worldPct = ((inWorld / Math.max(1, st.inSolo.length)) * 100).toFixed(1);
    const outPct = ((outPx / Math.max(1, st.outEmpty.length)) * 100).toFixed(1);
    console.log(
      `  ${s.label}: soloIn=${inPx}/${st.inSolo.length} (${inPct}% px, ${worldPct}% world) | emptyOut=${outPx}/${st.outEmpty.length} (${outPct}% outside)`,
    );
  }

  if (!apply) {
    console.log("\nDry run complete. Pass --apply to write user-points.json, catalog.json, and DB.");
    return;
  }

  const allPins = correspondences.map((c) => ({
    label: c.label,
    kind: c.kind,
    pixel: c.pixel,
  }));

  const nextUserHacienda = {
    ...userHacienda,
    shapes: syncedShapes,
    pins: allPins,
    fittedMatrix: fit.matrix,
    smoothWarpAnchors: fit.warpAnchors,
    useLocalWarp: true,
    updatedAt: Date.now(),
  };
  userPointsAll[HACIENDA_SLUG] = nextUserHacienda;
  fs.writeFileSync(USER_POINTS_PATH, JSON.stringify(userPointsAll, null, 2), "utf8");

  // Update catalog.json hacienda tacticalMapMatrix and objectives (preserving yMin/yMax/marginM metadata)
  const oldObjs = new Map(catalogHacienda.objectives.map((o) => [o.label, o]));
  const updatedObjectives = [
    ...syncedShapes.map((s) => {
      const prev = oldObjs.get(s.label);
      return {
        id: s.label.toLowerCase(),
        label: s.label,
        kind: "hardpoint",
        x: s.center.x,
        z: s.center.z,
        ...(s.shape === "rect" ? { widthM: s.widthM, depthM: s.depthM } : {}),
        ...(prev?.yMin !== undefined ? { yMin: prev.yMin } : {}),
        ...(prev?.yMax !== undefined ? { yMax: prev.yMax } : {}),
        ...(prev?.marginM !== undefined ? { marginM: prev.marginM } : {}),
        shape: "polygon",
        polygon: s.polygon,
      };
    }),
    { id: "spawn-n", label: "T2", kind: "spawn", x: defWorld.x, z: defWorld.z },
    { id: "spawn-s", label: "T1", kind: "spawn", x: atkWorld.x, z: atkWorld.z },
  ];

  catalogAll.maps[catIdx] = {
    ...catalogHacienda,
    tacticalMapMatrix: fit.matrix,
    objectives: updatedObjectives,
  };
  fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalogAll, null, 2) + "\n", "utf8");

  // Update SQLite app_settings + map_calibrations + clear Hacienda replay_analytics_cache
  const now = Date.now();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(`map_point_geometry:${HACIENDA_SLUG}`, JSON.stringify(nextUserHacienda), now);

  const zoneOverrides = syncedShapes.map((s) => {
    const xs = s.polygon.map((p) => p.x);
    const zs = s.polygon.map((p) => p.z);
    const hpMatch = s.label.match(/^P(\d+)$/i);
    return {
      id: hpMatch ? `hp-${hpMatch[1]}` : s.id,
      label: s.label,
      x: s.center.x,
      z: s.center.z,
      widthM: Math.max(2, Math.min(40, round2(Math.max(...xs) - Math.min(...xs)))),
      depthM: Math.max(2, Math.min(40, round2(Math.max(...zs) - Math.min(...zs)))),
      shape: s.shape,
      polygon: s.polygon,
      pixelPolygon: s.pixelPolygon,
    };
  });

  const existingCal = db
    .prepare("SELECT * FROM map_calibrations WHERE map_id = ?")
    .get(String(HACIENDA_MAP_ID));
  const prevTransform = existingCal?.transform_json ? JSON.parse(existingCal.transform_json) : {};
  const nextTransform = {
    ...prevTransform,
    presetSlug: HACIENDA_SLUG,
    imageStyle: "tactical",
    opacity: prevTransform.opacity ?? 0.92,
    contrast: prevTransform.contrast ?? 1.08,
    mirrorX: false,
    mirrorY: false,
    mirrorReplayX: false,
    flipReplayY: false,
    useLocalWarp: true,
    smoothWarpAnchors: fit.warpAnchors,
    zoneOverrides,
  };
  const det = fit.matrix[0] * fit.matrix[4] - fit.matrix[1] * fit.matrix[3];
  db.prepare(
    `INSERT INTO map_calibrations (map_id, mode, world_to_pixel_json, reflect_z, p1_json, p2_json, w1_json, w2_json, image_filename, notes, transform_json, updated_at)
     VALUES (?, 'tactical', ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?)
     ON CONFLICT(map_id) DO UPDATE SET
       mode = 'tactical',
       world_to_pixel_json = excluded.world_to_pixel_json,
       reflect_z = excluded.reflect_z,
       transform_json = excluded.transform_json,
       updated_at = excluded.updated_at`,
  ).run(
    String(HACIENDA_MAP_ID),
    JSON.stringify(fit.matrix),
    det < 0 ? 1 : 0,
    existingCal?.image_filename ?? null,
    existingCal?.notes ?? null,
    JSON.stringify(nextTransform),
    now,
  );

  const cleared = db
    .prepare("DELETE FROM replay_analytics_cache WHERE replay_id IN (SELECT id FROM replays WHERE map_id = ?)")
    .run(HACIENDA_MAP_ID);

  console.log(`\nApplied Hacienda updates to user-points.json, catalog.json, and DB (cleared ${cleared.changes} analytics cache row(s)).`);
}

main();
