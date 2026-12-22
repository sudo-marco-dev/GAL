#!/usr/bin/env node
/**
 * Extracts empirical world geometry (walkable cells, elevation Y thresholds, spawns, kills,
 * Hardpoint hills, S&D plant spots, Control zones) from data/codm-analytics.db + .crep cache
 * for the 2026 CODM Competitive Scrim Map Pool (13 maps).
 * Also checks unresolved Map #IDs via 3m-cell spatial overlap against known competitive maps.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { decodeCrepV1 } from "../../packages/codm-replay-parser/dist/crep.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const DB_PATH = path.join(ROOT, "data/codm-analytics.db");
const CATALOG_PATH = path.join(ROOT, "packages/codm-maps/src/catalog.json");
const REGISTRY_PATH = path.join(ROOT, "packages/codm-replay-parser/src/registries/maps.json");
const OBS_OUT = path.join(ROOT, "tools/maps/observed-geometry.json");
const CLOUDS_OUT = path.join(ROOT, "tools/maps/db-clouds.json");

const COMPETITIVE_2026_SLUGS = new Set([
  "arsenal",
  "combine",
  "hacienda",
  "summit",
  "takeoff",
  "tunisia",
  "firing-range",
  "coastal",
  "slums",
  "meltdown",
  "raid",
  "standoff",
  "crossroads-strike",
]);

function loadIdToSlug() {
  const idToSlug = new Map();
  const reg = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
  for (const item of reg.maps ?? []) {
    if (COMPETITIVE_2026_SLUGS.has(item.slug)) {
      idToSlug.set(Number(item.mapId), item.slug);
    }
  }
  const cat = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  for (const item of cat.maps ?? []) {
    if (!COMPETITIVE_2026_SLUGS.has(item.slug)) continue;
    idToSlug.set(Number(item.mapId), item.slug);
    for (const alt of item.alternateMapIds ?? []) {
      idToSlug.set(Number(alt), item.slug);
    }
  }
  return idToSlug;
}

function cellSet3m(pts) {
  const out = new Set();
  for (const p of pts) {
    out.add(`${Math.round(p[0] / 3.0)},${Math.round(p[2] / 3.0)}`);
  }
  return out;
}

function loadReplayRow(row) {
  if (row.crep_path) {
    const resolved = path.isAbsolute(row.crep_path)
      ? row.crep_path
      : path.join(ROOT, row.crep_path);
    if (fs.existsSync(resolved)) {
      const bytes = fs.readFileSync(resolved);
      return decodeCrepV1(
        new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        (compressed) => new Uint8Array(zlib.gunzipSync(compressed)),
      );
    }
  }
  if (row.parsed_json && row.parsed_json.trim().length > 0) {
    return JSON.parse(row.parsed_json);
  }
  return null;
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
  // Reject large respawn/death teleport gaps (> 1200ms)
  if (Math.abs(s1[0] - tMs) > 1000 && Math.abs(s0[0] - tMs) > 1000) return null;
  if (s1[0] === s0[0]) return [s1[1], s1[2]];
  if (s1[0] - s0[0] > 1500) {
    return Math.abs(tMs - s0[0]) <= 300 ? [s0[1], s0[2]] : Math.abs(s1[0] - tMs) <= 300 ? [s1[1], s1[2]] : null;
  }
  const alpha = Math.max(0, Math.min(1, (tMs - s0[0]) / (s1[0] - s0[0])));
  return [
    s0[1] + (s1[1] - s0[1]) * alpha,
    s0[2] + (s1[2] - s0[2]) * alpha,
  ];
}

function simplifyDP(pts, eps) {
  if (pts.length <= 4) return pts;
  let dmax = 0;
  let index = 0;
  const p0 = pts[0];
  const p1 = pts[pts.length - 1];
  const dx = p1[0] - p0[0];
  const dz = p1[1] - p0[1];
  const lenSq = dx * dx + dz * dz;
  for (let i = 1; i < pts.length - 1; i++) {
    const px = pts[i][0];
    const pz = pts[i][1];
    const d =
      lenSq < 1e-8
        ? Math.hypot(px - p0[0], pz - p0[1])
        : Math.abs(dz * px - dx * pz + p1[0] * p0[1] - p1[1] * p0[0]) / Math.sqrt(lenSq);
    if (d > dmax) {
      dmax = d;
      index = i;
    }
  }
  if (dmax > eps) {
    const left = simplifyDP(pts.slice(0, index + 1), eps);
    const right = simplifyDP(pts.slice(index), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [p0, p1];
}

function extractGridContourPolygon(cells, cellSize, centerX, centerZ) {
  if (cells.length === 0) return null;
  const set = new Set(cells.map(([ix, iz]) => `${ix},${iz}`));

  // Fill 1-cell enclosed holes (3+ orthogonal neighbors)
  const xs = cells.map((c) => c[0]);
  const zs = cells.map((c) => c[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const added = [];
  for (let iz = minZ; iz <= maxZ; iz++) {
    for (let ix = minX; ix <= maxX; ix++) {
      const k = `${ix},${iz}`;
      if (set.has(k)) continue;
      let nbr = 0;
      if (set.has(`${ix + 1},${iz}`)) nbr++;
      if (set.has(`${ix - 1},${iz}`)) nbr++;
      if (set.has(`${ix},${iz + 1}`)) nbr++;
      if (set.has(`${ix},${iz - 1}`)) nbr++;
      if (nbr >= 3) added.push([ix, iz]);
    }
  }
  for (const [ix, iz] of added) set.add(`${ix},${iz}`);

  // Prune 1-cell thin spurs (cells with <= 1 orthogonal neighbor) so stray cut-holding cells never form spikes
  if (set.size >= 8) {
    for (let prunePass = 0; prunePass < 2; prunePass++) {
      const toRemove = [];
      for (const k of set) {
        const [ix, iz] = k.split(",").map(Number);
        let nbr = 0;
        if (set.has(`${ix + 1},${iz}`)) nbr++;
        if (set.has(`${ix - 1},${iz}`)) nbr++;
        if (set.has(`${ix},${iz + 1}`)) nbr++;
        if (set.has(`${ix},${iz - 1}`)) nbr++;
        if (nbr <= 1) toRemove.push(k);
      }
      if (toRemove.length === 0 || set.size - toRemove.length < 6) break;
      for (const k of toRemove) set.delete(k);
    }
  }

  // Keep connected component containing hill center (or largest component nearest center)
  const allKeys = [...set];
  const visited = new Set();
  const components = [];
  for (const k of allKeys) {
    if (visited.has(k)) continue;
    const comp = [];
    const q = [k];
    visited.add(k);
    while (q.length > 0) {
      const cur = q.shift();
      const [ix, iz] = cur.split(",").map(Number);
      comp.push([ix, iz]);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nk = `${ix + dx},${iz + dz}`;
        if (set.has(nk) && !visited.has(nk)) {
          visited.add(nk);
          q.push(nk);
        }
      }
    }
    components.push(comp);
  }
  components.sort((a, b) => {
    const dA = Math.min(...a.map(([ix, iz]) => Math.hypot(ix * cellSize - centerX, iz * cellSize - centerZ)));
    const dB = Math.min(...b.map(([ix, iz]) => Math.hypot(ix * cellSize - centerX, iz * cellSize - centerZ)));
    if (Math.abs(dA - dB) > 3.0) return dA - dB;
    return b.length - a.length;
  });
  const mainComp = components[0];
  if (!mainComp || mainComp.length < 4) return null;

  const mainSet = new Set(mainComp.map(([ix, iz]) => `${ix},${iz}`));
  const edges = new Map();
  const addEdge = (x0, z0, x1, z1) => {
    const key = `${x0},${z0}`;
    (edges.get(key) ?? (() => { const a = []; edges.set(key, a); return a; })()).push({
      x0, z0, x1, z1, used: false,
    });
  };
  for (const [ix, iz] of mainComp) {
    if (!mainSet.has(`${ix},${iz + 1}`)) addEdge(ix + 1, iz + 1, ix, iz + 1);
    if (!mainSet.has(`${ix - 1},${iz}`)) addEdge(ix, iz + 1, ix, iz);
    if (!mainSet.has(`${ix},${iz - 1}`)) addEdge(ix, iz, ix + 1, iz);
    if (!mainSet.has(`${ix + 1},${iz}`)) addEdge(ix + 1, iz, ix + 1, iz + 1);
  }

  let bestLoop = null;
  let bestArea = 0;
  for (const elist of edges.values()) {
    for (const start of elist) {
      if (start.used) continue;
      start.used = true;
      const pts = [[start.x0 * cellSize, start.z0 * cellSize], [start.x1 * cellSize, start.z1 * cellSize]];
      let cx = start.x1, cz = start.z1;
      let pdx = start.x1 - start.x0, pdz = start.z1 - start.z0;
      let guard = 0;
      while ((cx !== start.x0 || cz !== start.z0) && guard++ < 5000) {
        let best = null, bscore = -999;
        for (const cand of edges.get(`${cx},${cz}`) ?? []) {
          if (cand.used) continue;
          const dx = cand.x1 - cand.x0, dz = cand.z1 - cand.z0;
          const cross = pdx * dz - pdz * dx;
          const dot = pdx * dx + pdz * dz;
          const sc = cross > 0 ? 2 : dot > 0 ? 1 : 0;
          if (sc > bscore) {
            bscore = sc;
            best = cand;
          }
        }
        if (!best) break;
        best.used = true;
        cx = best.x1;
        cz = best.z1;
        pdx = best.x1 - best.x0;
        pdz = best.z1 - best.z0;
        if (cx !== start.x0 || cz !== start.z0) {
          pts.push([cx * cellSize, cz * cellSize]);
        }
      }
      if (pts.length >= 4) {
        let area2 = 0;
        for (let i = 0; i < pts.length; i++) {
          const j = (i + 1) % pts.length;
          area2 += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
        }
        if (area2 > bestArea) {
          bestArea = area2;
          bestLoop = pts;
        }
      }
    }
  }
  if (!bestLoop || bestLoop.length < 4) return null;

  // Two light Chaikin passes remove orthogonal stair-steps before simplifying cleanly to 8..20 vertices
  let smooth = bestLoop;
  for (let pass = 0; pass < 2; pass++) {
    const next = [];
    for (let i = 0; i < smooth.length; i++) {
      const a = smooth[i];
      const b = smooth[(i + 1) % smooth.length];
      next.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      next.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    smooth = next;
  }
  const closed = [...smooth, smooth[0]];
  let eps = 0.85;
  let simp = simplifyDP(closed, eps);
  while (simp.length > 21 && eps < 2.2) {
    eps += 0.25;
    simp = simplifyDP(closed, eps);
  }
  simp.pop();
  return simp.length >= 4 ? simp.map(([x, z]) => [roundN(x, 2), roundN(z, 2)]) : bestLoop.map(([x, z]) => [roundN(x, 2), roundN(z, 2)]);
}

function roundN(n, digits = 2) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function main() {
  const idToSlug = loadIdToSlug();
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const rows = db
    .prepare("SELECT id, map_id, map_name, mode, crep_path, parsed_json FROM replays")
    .all();

  const byId = new Map();
  for (const row of rows) {
    const replay = loadReplayRow(row);
    if (!replay) continue;
    const mid = Number(row.map_id);
    let st = byId.get(mid);
    if (!st) {
      st = {
        mapId: mid,
        mapName: row.map_name,
        modes: new Set(),
        replayCount: 0,
        pts: [],
        kills: [],
        spawns: {},
        r1Spawns: {},
        bombPickups: [],
        hills: {},
        hillSteppingSamples: {},
        plants: [],
        ctrlCaps: {},
      };
      byId.set(mid, st);
    }
    st.modes.add(row.mode);
    st.replayCount += 1;

    for (const track of Object.values(replay.posTracks ?? {})) {
      for (const sample of track ?? []) {
        const x = Number(sample[1] ?? 0);
        const z = Number(sample[2] ?? 0);
        const y = Number(sample[3] ?? 0);
        if (Math.abs(x) < 0.05 && Math.abs(z) < 0.05) continue;
        if (Math.abs(x) > 500 || Math.abs(z) > 500) continue;
        st.pts.push([roundN(x, 3), roundN(y, 3), roundN(z, 3)]);
      }
    }

    const roundStarts = (replay.events ?? [])
      .filter((e) => e.type === "round_start")
      .sort((a, b) => a.tMs - b.tMs);
    const r1EndMs = roundStarts[1]?.tMs ?? 25000;

    for (const ev of replay.events ?? []) {
      const ex = Number(ev.x ?? 0);
      const ez = Number(ev.z ?? 0);
      const hasPos = Number.isFinite(ex) && Number.isFinite(ez) && (Math.abs(ex) > 0.05 || Math.abs(ez) > 0.05);
      if (!hasPos) continue;
      if (ev.type === "kill") {
        st.kills.push([roundN(ex, 3), roundN(ez, 3)]);
      } else if (ev.type === "spawn") {
        const teamKey = String(ev.team ?? 0);
        (st.spawns[teamKey] ??= []).push([roundN(ex, 3), roundN(ez, 3)]);
        if (Number(ev.tMs ?? 0) <= Math.min(25000, r1EndMs)) {
          (st.r1Spawns[teamKey] ??= []).push([roundN(ex, 3), roundN(ez, 3)]);
        }
      } else if (ev.type === "bomb_pickup") {
        st.bombPickups.push([Number(ev.team ?? 1), roundN(ex, 3), roundN(ez, 3)]);
      } else if (ev.type === "bomb_plant" || ev.type === "bomb_defuse") {
        const site = ev.data?.site || ev.site || "A";
        st.plants.push([site, roundN(ex, 3), roundN(ez, 3)]);
      } else if (row.mode === "control" && (ev.type === "zone_capture" || ev.type === "zone_tick")) {
        const zLbl = ev.data?.zone || "A";
        (st.ctrlCaps[zLbl] ??= []).push([roundN(ex, 3), roundN(ez, 3)]);
      }
    }

    for (const h of replay.hills ?? []) {
      if (h.x != null && h.z != null) {
        const lbl = h.label || "?";
        (st.hills[lbl] ??= []).push([roundN(h.x, 3), roundN(h.z, 3)]);
      }
    }

    // Extract Hardpoint hill-stepping occupancy samples (inside solo/entry vs unlocked-empty outside)
    if (row.mode === "hardpoint" && (replay.hills ?? []).length > 0) {
      const hillByIdx = new Map();
      for (const h of replay.hills ?? []) {
        hillByIdx.set(Number(h.index), h);
      }
      const tracksByTeam = { 0: [], 1: [] };
      const teamByPlayerId = new Map();
      for (const pl of replay.players ?? []) {
        if (!pl.isSpectator && (pl.team === 0 || pl.team === 1)) {
          teamByPlayerId.set(String(pl.id), pl.team);
        }
      }
      for (const [pid, trk] of Object.entries(replay.posTracks ?? {})) {
        const t = teamByPlayerId.get(pid);
        if (t === 0 || t === 1) tracksByTeam[t].push(trk);
      }
      const hc = (replay.events ?? [])
        .filter((e) => e.type === "hill_change")
        .sort((a, b) => a.tMs - b.tMs);
      for (let i = 0; i < hc.length; i++) {
        const ev = hc[i];
        const nextEv = hc[i + 1];
        const hIdx = Number(ev.data?.hillIndex ?? 255);
        const hill = hillByIdx.get(hIdx);
        if (!hill) continue;
        const ctrl = Number(ev.data?.controlState ?? 0);
        const lockTimerMs = Number(ev.data?.lockTimerMs ?? 0);
        const startT = Number(ev.tMs) + (lockTimerMs > 0 && lockTimerMs <= 30000 ? lockTimerMs : 0);
        const endT = nextEv ? Number(nextEv.tMs) : startT + 15000;
        if (endT <= startT) continue;
        const lbl = hill.label || `P${hIdx + 1}`;
        const bucket = (st.hillSteppingSamples[lbl] ??= {
          centerSumX: 0,
          centerSumZ: 0,
          centerCnt: 0,
          inSolo: [],
          inBoundary: [],
          inMulti: [],
          outEmpty: [],
        });
        bucket.centerSumX += Number(hill.x);
        bucket.centerSumZ += Number(hill.z);
        bucket.centerCnt += 1;

        const prevCtrl = i > 0 ? Number(hc[i - 1].data?.controlState ?? 0) : 0;
        const prevHill = i > 0 ? Number(hc[i - 1].data?.hillIndex ?? 255) : -1;
        // Boundary crossing sample when control transitions cleanly between 0 and hold (1 or 2)
        if (prevHill === hIdx && ((prevCtrl === 0 && (ctrl === 1 || ctrl === 2)) || ((prevCtrl === 1 || prevCtrl === 2) && ctrl === 0))) {
          const team = ctrl === 1 || prevCtrl === 1 ? 1 : 0;
          let nearest = null;
          let nearestD = 15.0;
          for (const trk of tracksByTeam[team]) {
            const p = posAtTime(trk, Number(ev.tMs));
            if (!p) continue;
            const d = Math.hypot(p[0] - hill.x, p[1] - hill.z);
            if (d < nearestD) {
              nearestD = d;
              nearest = p;
            }
          }
          if (nearest) bucket.inBoundary.push([roundN(nearest[0], 2), roundN(nearest[1], 2)]);
        }

        if (ctrl === 1 || ctrl === 2) {
          const team = ctrl === 1 ? 1 : 0;
          for (let t = startT + 150; t <= endT - 150; t += 250) {
            const near = [];
            for (const trk of tracksByTeam[team]) {
              const p = posAtTime(trk, t);
              if (!p) continue;
              if (Math.hypot(p[0] - hill.x, p[1] - hill.z) <= 15.0) near.push(p);
            }
            if (near.length === 1) {
              bucket.inSolo.push([roundN(near[0][0], 2), roundN(near[0][1], 2)]);
            } else if (near.length >= 2 && near.length <= 3) {
              for (const p of near) bucket.inMulti.push([roundN(p[0], 2), roundN(p[1], 2)]);
            }
          }
        } else if (ctrl === 0) {
          for (let t = startT + 250; t <= endT - 250; t += 450) {
            for (const team of [0, 1]) {
              for (const trk of tracksByTeam[team]) {
                const p = posAtTime(trk, t);
                if (!p) continue;
                if (Math.hypot(p[0] - hill.x, p[1] - hill.z) <= 16.5) {
                  bucket.outEmpty.push([roundN(p[0], 2), roundN(p[1], 2)]);
                }
              }
            }
          }
        }
      }
    }
  }

  const knownSlugCells = new Map();
  for (const [mid, st] of byId.entries()) {
    const slug = idToSlug.get(mid);
    if (!slug) continue;
    let s = knownSlugCells.get(slug);
    if (!s) {
      s = new Set();
      knownSlugCells.set(slug, s);
    }
    for (const key of cellSet3m(st.pts)) s.add(key);
  }

  console.log("=== DB Map ID Resolution Check ===");
  const resolvedExtra = new Map();
  for (const [mid, st] of [...byId.entries()].sort((a, b) => a[0] - b[0])) {
    const slug = idToSlug.get(mid);
    if (slug) {
      console.log(
        `  [KNOWN]      ${mid} -> ${slug.padEnd(18)} modes=${[...st.modes].sort().join(",")} n=${st.replayCount} pts=${st.pts.length}`,
      );
      continue;
    }
    const cU = cellSet3m(st.pts);
    let bestSlug = null;
    let bestOverlap = 0;
    let minXU = Infinity, maxXU = -Infinity, minZU = Infinity, maxZU = -Infinity;
    for (const p of st.pts) {
      if (p[0] < minXU) minXU = p[0];
      if (p[0] > maxXU) maxXU = p[0];
      if (p[2] < minZU) minZU = p[2];
      if (p[2] > maxZU) maxZU = p[2];
    }
    for (const [candSlug, cK] of knownSlugCells.entries()) {
      if (cU.size === 0 || cK.size === 0) continue;
      let inter = 0;
      for (const k of cU) if (cK.has(k)) inter++;
      const union = cU.size + cK.size - inter;
      const jaccard = union > 0 ? inter / union : 0;
      if (jaccard > bestOverlap) {
        bestOverlap = jaccard;
        bestSlug = candSlug;
      }
    }
    if (bestSlug && bestOverlap >= 0.95) {
      resolvedExtra.set(mid, bestSlug);
      console.log(
        `  [AUTO-MATCH] ${mid} -> ${bestSlug.padEnd(18)} overlap=${(bestOverlap * 100).toFixed(1)}% modes=${[...st.modes].sort().join(",")} n=${st.replayCount}`,
      );
    } else {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of st.pts) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[2] < minZ) minZ = p[2];
        if (p[2] > maxZ) maxZ = p[2];
      }
      const minXStr = st.pts.length ? minX.toFixed(1) : "0";
      const maxXStr = st.pts.length ? maxX.toFixed(1) : "0";
      const minZStr = st.pts.length ? minZ.toFixed(1) : "0";
      const maxZStr = st.pts.length ? maxZ.toFixed(1) : "0";
      const hillsStr = Object.entries(st.hills)
        .map(([k, v]) => `${k}@(${roundN(v[0][0], 1)},${roundN(v[0][1], 1)})`)
        .join(" ");
      console.log(
        `  [UNMATCHED]  ${mid} (${st.mapName}) best=${bestSlug ?? "none"}:${(bestOverlap * 100).toFixed(1)}% modes=${[...st.modes].sort().join(",")} n=${st.replayCount} X=[${minXStr},${maxXStr}] Z=[${minZStr},${maxZStr}] ${hillsStr}`,
      );
    }
  }

  const cloudsBySlug = new Map();
  for (const [mid, st] of byId.entries()) {
    const slug = idToSlug.get(mid) || resolvedExtra.get(mid);
    if (!slug || !COMPETITIVE_2026_SLUGS.has(slug)) continue;
    let ent = cloudsBySlug.get(slug);
    if (!ent) {
      ent = {
        slug,
        mapIds: [],
        modes: new Set(),
        pts: [],
        kills: [],
        spawns: {},
        r1Spawns: {},
        bombPickups: [],
        hills: {},
        hillSteppingSamples: {},
        plants: [],
        ctrlCaps: {},
      };
      cloudsBySlug.set(slug, ent);
    }
    ent.mapIds.push(mid);
    for (const m of st.modes) ent.modes.add(m);
    for (const p of st.pts) ent.pts.push(p);
    for (const k of st.kills) ent.kills.push(k);
    for (const [t, arr] of Object.entries(st.spawns)) {
      const dst = (ent.spawns[t] ??= []);
      for (const item of arr) dst.push(item);
    }
    for (const [t, arr] of Object.entries(st.r1Spawns)) {
      const dst = (ent.r1Spawns[t] ??= []);
      for (const item of arr) dst.push(item);
    }
    for (const bp of st.bombPickups) ent.bombPickups.push(bp);
    for (const [lbl, arr] of Object.entries(st.hills)) {
      const dst = (ent.hills[lbl] ??= []);
      for (const item of arr) dst.push(item);
    }
    for (const [lbl, b] of Object.entries(st.hillSteppingSamples)) {
      const dst = (ent.hillSteppingSamples[lbl] ??= {
        centerSumX: 0,
        centerSumZ: 0,
        centerCnt: 0,
        inSolo: [],
        inBoundary: [],
        inMulti: [],
        outEmpty: [],
      });
      dst.centerSumX += b.centerSumX;
      dst.centerSumZ += b.centerSumZ;
      dst.centerCnt += b.centerCnt;
      for (const p of b.inSolo) dst.inSolo.push(p);
      for (const p of b.inBoundary) dst.inBoundary.push(p);
      for (const p of b.inMulti) dst.inMulti.push(p);
      for (const p of b.outEmpty) dst.outEmpty.push(p);
    }
    for (const pl of st.plants) ent.plants.push(pl);
    for (const [zLbl, arr] of Object.entries(st.ctrlCaps)) {
      const dst = (ent.ctrlCaps[zLbl] ??= []);
      for (const item of arr) dst.push(item);
    }
  }

  const cat = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  const slugToPrimaryId = new Map(cat.maps.map((m) => [m.slug, Number(m.mapId)]));
  const newObs = fs.existsSync(OBS_OUT) ? JSON.parse(fs.readFileSync(OBS_OUT, "utf8")) : {};
  const serializableClouds = {};

  console.log("\n=== Competitive 2026 Pool Summary ===");
  for (const slug of [...COMPETITIVE_2026_SLUGS].sort()) {
    const ent = cloudsBySlug.get(slug);
    if (!ent || ent.pts.length === 0) {
      console.log(`  ${slug.padEnd(18)} NO DB .bin MATCHES YET (will normalize reference blueprint)`);
      continue;
    }
    const pts = ent.pts;
    const xs = pts.map((p) => p[0]).sort((a, b) => a - b);
    const ys = pts.map((p) => p[1]).sort((a, b) => a - b);
    const zs = pts.map((p) => p[2]).sort((a, b) => a - b);
    const n = pts.length;
    const lo = Math.max(0, Math.floor(0.001 * n));
    const hi = Math.min(n - 1, Math.floor(0.999 * n));
    const bounds = {
      minX: roundN(xs[lo], 2),
      maxX: roundN(xs[hi], 2),
      minY: roundN(ys[lo], 2),
      maxY: roundN(ys[hi], 2),
      minZ: roundN(zs[lo], 2),
      maxZ: roundN(zs[hi], 2),
    };
    const yMed = ys[Math.floor(n / 2)];
    const elevThresh = roundN(yMed + 2.5, 2);

    const cellStats = new Map();
    const cellSize = 1.5;
    for (const [x, y, z] of pts) {
      if (x < bounds.minX - 2 || x > bounds.maxX + 2 || z < bounds.minZ - 2 || z > bounds.maxZ + 2) {
        continue;
      }
      const ix = Math.round(x / cellSize);
      const iz = Math.round(z / cellSize);
      const key = `${ix},${iz}`;
      let cs = cellStats.get(key);
      if (!cs) {
        cs = [ix, iz, 0, 0];
        cellStats.set(key, cs);
      }
      cs[2] += 1;
      if (y >= elevThresh) cs[3] += 1;
    }

    const walkableCells = [...cellStats.values()]
      .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]))
      .map(([ix, iz, cnt, ecnt]) => ({
        x: roundN(ix * cellSize, 2),
        z: roundN(iz * cellSize, 2),
        hits: cnt,
        elevated: ecnt / cnt >= 0.45,
      }));

    const sampleEvenly = (arr, maxCount) => {
      if (!arr || arr.length === 0) return [];
      if (arr.length <= maxCount) return arr.map(([x, z]) => [roundN(x, 2), roundN(z, 2)]);
      const out = [];
      const step = arr.length / maxCount;
      for (let i = 0; i < maxCount; i++) {
        const pt = arr[Math.floor(i * step)];
        out.push([roundN(pt[0], 2), roundN(pt[1], 2)]);
      }
      return out;
    };

    const hillCenters = {};
    const hillPolygons = {};
    const steppingSamples = {};
    for (const [lbl, coords] of Object.entries(ent.hills).sort()) {
      if (coords.length > 0) {
        const mx = coords.reduce((acc, c) => acc + c[0], 0) / coords.length;
        const mz = coords.reduce((acc, c) => acc + c[1], 0) / coords.length;
        hillCenters[lbl] = { x: roundN(mx, 2), z: roundN(mz, 2), samples: coords.length };

        const step = ent.hillSteppingSamples[lbl];
        if (step && (step.inSolo.length + step.inBoundary.length + step.inMulti.length) >= 4) {
          const corePts = [...step.inSolo, ...step.inBoundary];
          let cx = mx;
          let cz = mz;
          if (corePts.length >= 10) {
            const cxs = corePts.map((p) => p[0]).sort((a, b) => a - b);
            const czs = corePts.map((p) => p[1]).sort((a, b) => a - b);
            const lo = Math.floor(corePts.length * 0.08);
            const hi = Math.min(corePts.length - 1, Math.floor(corePts.length * 0.92));
            cx = (cxs[lo] + cxs[hi]) / 2;
            cz = (czs[lo] + czs[hi]) / 2;
          }
          const strongCount = step.inSolo.length + step.inBoundary.length;
          const maxR = strongCount >= 30 ? 13.0 : 14.5;
          const cellSize = 1.5;
          const scores = new Map();
          const posHits = new Map();
          const addScore = (x, z, w, isStrong = false) => {
            if (Math.hypot(x - cx, z - cz) > maxR) return;
            const ix = Math.floor(x / cellSize);
            const iz = Math.floor(z / cellSize);
            const key = `${ix},${iz}`;
            scores.set(key, (scores.get(key) ?? 0) + w);
            if (isStrong) posHits.set(key, (posHits.get(key) ?? 0) + 1);
          };
          for (const [x, z] of step.inSolo) addScore(x, z, 2.5, true);
          for (const [x, z] of step.inBoundary) addScore(x, z, 3.5, true);
          if (strongCount < 24) {
            for (const [x, z] of step.inMulti) addScore(x, z, 0.35, true);
          }
          for (const [x, z] of step.outEmpty) addScore(x, z, -2.4, false);

          // Neighborhood smoothing across 4-neighbors so interior corners link cleanly without outer spikes
          const smoothed = new Map();
          for (const [key, val] of scores.entries()) {
            const [ix, iz] = key.split(",").map(Number);
            let acc = val * 0.56;
            for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
              acc += (scores.get(`${ix + dx},${iz + dz}`) ?? 0) * 0.11;
            }
            smoothed.set(key, acc);
          }
          const minScore = strongCount >= 30 ? 0.9 : 0.4;
          const minHits = strongCount >= 120 ? 2 : 1;
          const positiveCells = [];
          for (const [key, val] of smoothed.entries()) {
            const hits = posHits.get(key) ?? 0;
            if (val > minScore && (hits >= minHits || val > 2.2)) {
              const [ix, iz] = key.split(",").map(Number);
              positiveCells.push([ix, iz]);
            }
          }
          const poly = extractGridContourPolygon(positiveCells, cellSize, cx, cz);
          let cleanCx = cx;
          let cleanCz = cz;
          if (poly && poly.length >= 4) {
            hillPolygons[lbl] = poly;
            const pxs = poly.map((p) => p[0]);
            const pzs = poly.map((p) => p[1]);
            cleanCx = (Math.min(...pxs) + Math.max(...pxs)) / 2;
            cleanCz = (Math.min(...pzs) + Math.max(...pzs)) / 2;
          }
          steppingSamples[lbl] = {
            center: [roundN(cleanCx, 2), roundN(cleanCz, 2)],
            inSolo: sampleEvenly(corePts.length >= 8 ? step.inSolo : [...step.inSolo, ...step.inMulti], 250),
            outEmpty: sampleEvenly(step.outEmpty, 200),
          };
        }
      }
    }

    const primaryId = String(slugToPrimaryId.get(slug) ?? ent.mapIds[0]);
    const obsEntry = {
      mapId: Number(primaryId),
      mapIds: [...ent.mapIds].sort((a, b) => a - b),
      slug,
      bounds,
      medianY: roundN(yMed, 2),
      elevThreshY: elevThresh,
      cellSizeM: cellSize,
      walkableCells,
      hillCenters,
      hillPolygons,
    };
    newObs[primaryId] = obsEntry;
    newObs[slug] = obsEntry;

    const stride = Math.max(1, Math.floor(pts.length / 18000));
    const sampledPts = [];
    for (let i = 0; i < pts.length; i += stride) sampledPts.push(pts[i]);

    serializableClouds[slug] = {
      slug,
      mapIds: [...ent.mapIds].sort((a, b) => a - b),
      modes: [...ent.modes].sort(),
      bounds,
      pts: sampledPts,
      kills: ent.kills,
      spawns: ent.spawns,
      r1Spawns: ent.r1Spawns,
      bombPickups: ent.bombPickups,
      hills: ent.hills,
      hillPolygons,
      steppingSamples,
      plants: ent.plants,
      ctrlCaps: ent.ctrlCaps,
    };
    console.log(
      `  ${slug.padEnd(18)} ids=${JSON.stringify(obsEntry.mapIds)} cells=${String(walkableCells.length).padStart(4)} X=[${bounds.minX.toFixed(1)}..${bounds.maxX.toFixed(1)}] Z=[${bounds.minZ.toFixed(1)}..${bounds.maxZ.toFixed(1)}] hills=${Object.keys(hillCenters).join(",")}`,
    );
  }

  fs.writeFileSync(OBS_OUT, JSON.stringify(newObs, null, 2), "utf8");
  fs.writeFileSync(CLOUDS_OUT, JSON.stringify(serializableClouds), "utf8");
  console.log(`\nWrote ${OBS_OUT} and ${CLOUDS_OUT}`);
}

main();
