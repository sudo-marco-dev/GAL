import type { MatchReplayV1, ReplayBounds } from "@codm/replay-parser";
import {
  computeWorldToSvgMatrix,
  type MapCallout,
  type MapObjective,
  type TacticalMapMeta,
  worldToSvg,
} from "./types.js";

const VIEWBOX_SIZE = 1000;
const PADDING = 72;
const GRID_RES = 24;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function escapeXml(str: string): string {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function normalizeBounds(raw: ReplayBounds): ReplayBounds {
  const minX = Number.isFinite(raw.minX) ? raw.minX : -50;
  const maxX = Number.isFinite(raw.maxX) ? raw.maxX : 50;
  const minZ = Number.isFinite(raw.minZ) ? raw.minZ : -50;
  const maxZ = Number.isFinite(raw.maxZ) ? raw.maxZ : 50;
  const padX = Math.max(4, (maxX - minX) * 0.06);
  const padZ = Math.max(4, (maxZ - minZ) * 0.06);
  return {
    minX: round2(minX - padX),
    maxX: round2(Math.max(minX + 10, maxX) + padX),
    ...(raw.minY !== undefined ? { minY: raw.minY } : {}),
    ...(raw.maxY !== undefined ? { maxY: raw.maxY } : {}),
    minZ: round2(minZ - padZ),
    maxZ: round2(Math.max(minZ + 10, maxZ) + padZ),
  };
}

function clusterPoints(
  points: Array<{ x: number; z: number }>,
  mergeRadiusM = 14,
): Array<{ x: number; z: number; count: number }> {
  const clusters: Array<{ sumX: number; sumZ: number; count: number; cx: number; cz: number }> = [];
  for (const pt of points) {
    let best = null as (typeof clusters)[number] | null;
    let bestDist = Infinity;
    for (const c of clusters) {
      const d = Math.hypot(pt.x - c.cx, pt.z - c.cz);
      if (d <= mergeRadiusM && d < bestDist) {
        best = c;
        bestDist = d;
      }
    }
    if (best) {
      best.sumX += pt.x;
      best.sumZ += pt.z;
      best.count += 1;
      best.cx = best.sumX / best.count;
      best.cz = best.sumZ / best.count;
    } else {
      clusters.push({ sumX: pt.x, sumZ: pt.z, count: 1, cx: pt.x, cz: pt.z });
    }
  }
  return clusters
    .sort((a, b) => b.count - a.count)
    .map((c) => ({ x: round2(c.cx), z: round2(c.cz), count: c.count }));
}

/**
 * Generates an original dark-mode tactical SVG schematic dynamically from any
 * parsed MatchReplayV1 using player path traversal density, empirical world bounds,
 * and Hardpoint hill / S&D bomb plant clusters. Zero Node fs/path dependencies.
 */
export function generateSchematicSvg(replay: MatchReplayV1): TacticalMapMeta {
  const bounds = normalizeBounds(replay.meta.bounds);
  const matrix = computeWorldToSvgMatrix(bounds, VIEWBOX_SIZE, PADDING);
  const spanX = Math.max(1, bounds.maxX - bounds.minX);
  const spanZ = Math.max(1, bounds.maxZ - bounds.minZ);

  // Build 24x24 traversal density grid
  const grid = new Int32Array(GRID_RES * GRID_RES);
  let maxDensity = 1;
  for (const tick of replay.ticks) {
    for (const ent of tick.entities) {
      if (!ent.alive) continue;
      const gx = Math.min(
        GRID_RES - 1,
        Math.max(0, Math.floor(((ent.x - bounds.minX) / spanX) * GRID_RES)),
      );
      const gz = Math.min(
        GRID_RES - 1,
        Math.max(0, Math.floor(((ent.z - bounds.minZ) / spanZ) * GRID_RES)),
      );
      const idx = gz * GRID_RES + gx;
      grid[idx] += 1;
      if (grid[idx] > maxDensity) maxDensity = grid[idx];
    }
  }

  // Extract objectives & callouts from telemetry
  const objectives: MapObjective[] = [];
  const callouts: MapCallout[] = [];

  if (replay.hills && replay.hills.length > 0) {
    for (const h of replay.hills) {
      objectives.push({
        id: `hill-${h.index}`,
        label: h.label,
        kind: "hardpoint",
        x: h.x,
        z: h.z,
        radiusM: h.radiusM,
      });
      callouts.push({
        id: `callout-hill-${h.index}`,
        label: h.label,
        x: h.x,
        z: round2(h.z + 5),
        category: "landmark",
      });
    }
  }

  const plantPts = replay.events
    .filter((ev) => ev.type === "bomb_plant" && ev.x !== undefined && ev.z !== undefined)
    .map((ev) => ({ x: ev.x!, z: ev.z! }));
  if (plantPts.length > 0) {
    const siteClusters = clusterPoints(plantPts, 14).slice(0, 2);
    const labels = ["A", "B"];
    siteClusters.forEach((site, idx) => {
      const label = labels[idx] ?? `S${idx + 1}`;
      objectives.push({
        id: `plant-site-${label.toLowerCase()}`,
        label,
        kind: "bomb_site",
        x: site.x,
        z: site.z,
        radiusM: 5.5,
      });
      callouts.push({
        id: `callout-site-${label.toLowerCase()}`,
        label: `SITE ${label}`,
        x: site.x,
        z: round2(site.z + 6),
        category: "landmark",
      });
    });
  }

  // Spawn centroids from initial tick or spawn events
  const playerTeam = new Map(replay.players.map((p) => [p.id, p.team]));
  const team0Pts: Array<{ x: number; z: number }> = [];
  const team1Pts: Array<{ x: number; z: number }> = [];
  const firstMultiTick = replay.ticks.find((t) => t.entities.length >= 2) ?? replay.ticks[0];
  if (firstMultiTick) {
    for (const ent of firstMultiTick.entities) {
      const t = playerTeam.get(ent.playerId);
      if (t === 0) team0Pts.push({ x: ent.x, z: ent.z });
      else if (t === 1) team1Pts.push({ x: ent.x, z: ent.z });
    }
  }
  if (team0Pts.length > 0) {
    const cx = round2(team0Pts.reduce((s, p) => s + p.x, 0) / team0Pts.length);
    const cz = round2(team0Pts.reduce((s, p) => s + p.z, 0) / team0Pts.length);
    objectives.push({ id: "spawn-t1", label: "T1", kind: "spawn", x: cx, z: cz });
  }
  if (team1Pts.length > 0) {
    const cx = round2(team1Pts.reduce((s, p) => s + p.x, 0) / team1Pts.length);
    const cz = round2(team1Pts.reduce((s, p) => s + p.z, 0) / team1Pts.length);
    objectives.push({ id: "spawn-t2", label: "T2", kind: "spawn", x: cx, z: cz });
  }

  // Build SVG vector output
  const slug = `schematic-${replay.meta.mapId}`;
  const displayName = replay.meta.mapName || `Map #${replay.meta.mapId}`;
  const parts: string[] = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}" width="${VIEWBOX_SIZE}" height="${VIEWBOX_SIZE}" data-map-id="${replay.meta.mapId}" data-slug="${escapeXml(slug)}" data-source="dynamic_schematic">`,
  );
  parts.push(`  <defs>`);
  parts.push(
    `    <pattern id="dyn-grid-${replay.meta.mapId}" width="50" height="50" patternUnits="userSpaceOnUse">`,
  );
  parts.push(
    `      <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#182234" stroke-width="1"/>`,
  );
  parts.push(`    </pattern>`);
  parts.push(`  </defs>`);
  parts.push(`  <rect x="0" y="0" width="${VIEWBOX_SIZE}" height="${VIEWBOX_SIZE}" fill="#0a0f18"/>`);
  parts.push(
    `  <rect x="0" y="0" width="${VIEWBOX_SIZE}" height="${VIEWBOX_SIZE}" fill="url(#dyn-grid-${replay.meta.mapId})"/>`,
  );

  // Monochrome radar frame + architectural contours from traversed paths
  const tl = worldToSvg(matrix, bounds.minX, bounds.maxZ);
  const br = worldToSvg(matrix, bounds.maxX, bounds.minZ);
  const fw = round2(Math.max(4, br.px - tl.px));
  const fh = round2(Math.max(4, br.py - tl.py));
  parts.push(
    `  <rect x="${round2(tl.px)}" y="${round2(tl.py)}" width="${fw}" height="${fh}" rx="8" fill="#0d1118" stroke="#222a38" stroke-width="2"/>`,
  );

  // Smooth contiguous floor + wall boundary pass (no square pixel borders)
  const cellW = spanX / GRID_RES;
  const cellZ = spanZ / GRID_RES;
  const occ = new Uint8Array(GRID_RES * GRID_RES);
  for (let i = 0; i < GRID_RES * GRID_RES; i++) {
    if (grid[i] > 0) occ[i] = 1;
  }
  // 1-pass hole closing so thin 1-cell telemetry gaps fuse cleanly into continuous rooms
  const closed = new Uint8Array(occ);
  for (let gz = 1; gz < GRID_RES - 1; gz++) {
    for (let gx = 1; gx < GRID_RES - 1; gx++) {
      const idx = gz * GRID_RES + gx;
      if (occ[idx]) continue;
      const n =
        occ[(gz - 1) * GRID_RES + gx] +
        occ[(gz + 1) * GRID_RES + gx] +
        occ[gz * GRID_RES + (gx - 1)] +
        occ[gz * GRID_RES + (gx + 1)];
      if (n >= 3) closed[idx] = 1;
    }
  }

  parts.push(`  <g id="path-density-lanes">`);
  for (let gz = 0; gz < GRID_RES; gz++) {
    for (let gx = 0; gx < GRID_RES; gx++) {
      if (!closed[gz * GRID_RES + gx]) continue;
      const wx1 = bounds.minX + gx * cellW;
      const wz1 = bounds.minZ + gz * cellZ;
      const cTl = worldToSvg(matrix, wx1 - cellW * 0.08, wz1 + cellZ * 1.08);
      const cBr = worldToSvg(matrix, wx1 + cellW * 1.08, wz1 - cellZ * 0.08);
      const cw = round2(Math.max(1, cBr.px - cTl.px));
      const ch = round2(Math.max(1, cBr.py - cTl.py));
      parts.push(
        `    <rect x="${round2(cTl.px)}" y="${round2(cTl.py)}" width="${cw}" height="${ch}" rx="3" fill="#1d2430"/>`,
      );
    }
  }
  // Crisp outer & interior wall segments along walkable/void transitions
  const wallLines: string[] = [];
  for (let gz = 0; gz < GRID_RES; gz++) {
    for (let gx = 0; gx < GRID_RES; gx++) {
      if (!closed[gz * GRID_RES + gx]) continue;
      const wx1 = bounds.minX + gx * cellW;
      const wz1 = bounds.minZ + gz * cellZ;
      const wx2 = wx1 + cellW;
      const wz2 = wz1 + cellZ;
      const pNW = worldToSvg(matrix, wx1, wz2);
      const pNE = worldToSvg(matrix, wx2, wz2);
      const pSW = worldToSvg(matrix, wx1, wz1);
      const pSE = worldToSvg(matrix, wx2, wz1);
      if (gz === GRID_RES - 1 || !closed[(gz + 1) * GRID_RES + gx]) {
        wallLines.push(`M ${round2(pNW.px)} ${round2(pNW.py)} L ${round2(pNE.px)} ${round2(pNE.py)}`);
      }
      if (gz === 0 || !closed[(gz - 1) * GRID_RES + gx]) {
        wallLines.push(`M ${round2(pSW.px)} ${round2(pSW.py)} L ${round2(pSE.px)} ${round2(pSE.py)}`);
      }
      if (gx === 0 || !closed[gz * GRID_RES + (gx - 1)]) {
        wallLines.push(`M ${round2(pNW.px)} ${round2(pNW.py)} L ${round2(pSW.px)} ${round2(pSW.py)}`);
      }
      if (gx === GRID_RES - 1 || !closed[gz * GRID_RES + (gx + 1)]) {
        wallLines.push(`M ${round2(pNE.px)} ${round2(pNE.py)} L ${round2(pSE.px)} ${round2(pSE.py)}`);
      }
    }
  }
  if (wallLines.length > 0) {
    parts.push(
      `    <path d="${wallLines.join(" ")}" fill="none" stroke="#64748b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  }
  parts.push(`  </g>`);

  // Kill event micro-markers
  const kills = replay.events.filter(
    (ev) => ev.type === "kill" && ev.x !== undefined && ev.z !== undefined,
  );
  if (kills.length > 0) {
    parts.push(`  <g id="kill-clusters" opacity="0.45">`);
    const step = Math.max(1, Math.floor(kills.length / 180));
    for (let i = 0; i < kills.length; i += step) {
      const k = kills[i];
      const pt = worldToSvg(matrix, k.x!, k.z!);
      parts.push(
        `    <circle cx="${round2(pt.px)}" cy="${round2(pt.py)}" r="2.2" fill="#f43f5e"/>`,
      );
    }
    parts.push(`  </g>`);
  }

  // Objectives
  const scale = matrix[0];
  parts.push(`  <g id="objectives">`);
  for (const obj of objectives) {
    const pt = worldToSvg(matrix, obj.x, obj.z);
    if (obj.kind === "hardpoint") {
      const rPx = round2(Math.max(14, (obj.radiusM ?? 5.5) * scale));
      parts.push(
        `    <circle cx="${round2(pt.px)}" cy="${round2(pt.py)}" r="${rPx}" fill="#f59e0b" fill-opacity="0.16" stroke="#f59e0b" stroke-width="2" stroke-dasharray="5 3"/>`,
      );
      parts.push(
        `    <circle cx="${round2(pt.px)}" cy="${round2(pt.py)}" r="11" fill="#0a0f18" stroke="#fbbf24" stroke-width="1.5"/>`,
      );
      parts.push(
        `    <text x="${round2(pt.px)}" y="${round2(pt.py + 3.5)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" font-weight="700" fill="#fde68a">${escapeXml(obj.label)}</text>`,
      );
    } else if (obj.kind === "bomb_site") {
      const rPx = round2(Math.max(14, (obj.radiusM ?? 5.5) * scale));
      parts.push(
        `    <circle cx="${round2(pt.px)}" cy="${round2(pt.py)}" r="${rPx}" fill="#ef4444" fill-opacity="0.16" stroke="#ef4444" stroke-width="2"/>`,
      );
      parts.push(
        `    <rect x="${round2(pt.px - 10)}" y="${round2(pt.py - 10)}" width="20" height="20" rx="4" fill="#0a0f18" stroke="#f87171" stroke-width="1.5"/>`,
      );
      parts.push(
        `    <text x="${round2(pt.px)}" y="${round2(pt.py + 3.5)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="#fecaca">${escapeXml(obj.label)}</text>`,
      );
    } else if (obj.kind === "spawn") {
      parts.push(
        `    <polygon points="${round2(pt.px)},${round2(pt.py - 9)} ${round2(pt.px + 9)},${round2(pt.py + 7)} ${round2(pt.px - 9)},${round2(pt.py + 7)}" fill="#38bdf8" fill-opacity="0.22" stroke="#38bdf8" stroke-width="1.5"/>`,
      );
      parts.push(
        `    <text x="${round2(pt.px)}" y="${round2(pt.py + 19)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9" font-weight="600" fill="#7dd3fc">${escapeXml(obj.label)}</text>`,
      );
    }
  }
  parts.push(`  </g>`);

  // HUD Chrome
  parts.push(`  <g id="hud-chrome">`);
  parts.push(
    `    <text x="24" y="34" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700" fill="#e2e8f0">${escapeXml(displayName.toUpperCase())}</text>`,
  );
  parts.push(
    `    <text x="24" y="50" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" fill="#64748b">ID ${replay.meta.mapId} · ${replay.meta.mode.toUpperCase()} · DYNAMIC TELEMETRY SCHEMATIC</text>`,
  );
  parts.push(`    <g transform="translate(952, 42)">`);
  parts.push(`      <circle cx="0" cy="0" r="18" fill="#0f1726" stroke="#334155" stroke-width="1.5"/>`);
  parts.push(`      <polygon points="0,-12 5,4 0,0 -5,4" fill="#38bdf8"/>`);
  parts.push(
    `      <text x="0" y="13" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9" font-weight="700" fill="#94a3b8">N +Z</text>`,
  );
  parts.push(`    </g>`);
  const barMeters = spanX <= 40 ? 5 : 10;
  const barPx = round2(barMeters * scale);
  parts.push(`    <g transform="translate(24, 968)">`);
  parts.push(`      <line x1="0" y1="0" x2="${barPx}" y2="0" stroke="#94a3b8" stroke-width="2"/>`);
  parts.push(`      <line x1="0" y1="-4" x2="0" y2="4" stroke="#94a3b8" stroke-width="2"/>`);
  parts.push(`      <line x1="${barPx}" y1="-4" x2="${barPx}" y2="4" stroke="#94a3b8" stroke-width="2"/>`);
  parts.push(
    `      <text x="${round2(barPx + 8)}" y="4" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" fill="#94a3b8">${barMeters}m</text>`,
  );
  parts.push(`    </g>`);
  parts.push(`  </g>`);
  parts.push(`</svg>\n`);

  return {
    mapId: replay.meta.mapId,
    slug,
    displayName,
    modeHint: replay.meta.mode,
    source: "dynamic_schematic",
    bounds,
    viewBox: `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`,
    width: VIEWBOX_SIZE,
    height: VIEWBOX_SIZE,
    worldToSvgMatrix: matrix,
    svg: parts.join("\n"),
    callouts,
    objectives,
  };
}
