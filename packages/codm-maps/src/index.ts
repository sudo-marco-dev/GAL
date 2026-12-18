import type { GameMode, MatchReplayV1, ReplayBounds } from "@codm/replay-parser";
import catalogJson from "./catalog.json" with { type: "json" };
import { GENERATED_SVGS } from "./generated-maps.js";
import { generateSchematicSvg } from "./schematic.js";
import type { AffineMatrix, MapCallout, MapObjective, TacticalMapMeta } from "./types.js";

export * from "./types.js";
export { generateSchematicSvg } from "./schematic.js";

export const COMPETITIVE_2026_MAP_SLUGS = [
  "arsenal",
  "coastal",
  "combine",
  "crossroads-strike",
  "firing-range",
  "hacienda",
  "meltdown",
  "raid",
  "slums",
  "standoff",
  "summit",
  "takeoff",
  "tunisia",
] as const;

export type Competitive2026MapSlug = (typeof COMPETITIVE_2026_MAP_SLUGS)[number];

interface CatalogEntry {
  mapId: number;
  alternateMapIds?: number[];
  slug: string;
  displayName: string;
  modeHint?: GameMode;
  source: "clean_room_svg";
  bounds: ReplayBounds;
  levelCutsY?: number[];
  mainLevelIndex?: number;
  defaultRotateDeg?: number;
  viewBox: string;
  width: number;
  height: number;
  worldToSvgMatrix: AffineMatrix;
  svgFile: string;
  blueprintUrl?: string;
  blueprintMatrix?: AffineMatrix;
  tacticalMapUrl?: string;
  tacticalMapMatrix?: AffineMatrix;
  ingameMapUrl?: string;
  ingameMapMatrix?: AffineMatrix;
  v1MapUrl?: string;
  v1MapMatrix?: AffineMatrix;
  v2MapUrl?: string;
  v2MapMatrix?: AffineMatrix;
  callouts: MapCallout[];
  objectives: MapObjective[];
  aliases?: string[];
}

const CATALOG: TacticalMapMeta[] = (catalogJson.maps as CatalogEntry[]).map((entry) => {
  const svg = GENERATED_SVGS[entry.slug] ?? "";
  return {
    mapId: entry.mapId,
    alternateMapIds: entry.alternateMapIds,
    slug: entry.slug,
    displayName: entry.displayName,
    modeHint: entry.modeHint,
    source: entry.source,
    bounds: entry.bounds,
    levelCutsY: entry.levelCutsY,
    mainLevelIndex: entry.mainLevelIndex,
    defaultRotateDeg: entry.defaultRotateDeg,
    viewBox: entry.viewBox,
    width: entry.width,
    height: entry.height,
    worldToSvgMatrix: entry.worldToSvgMatrix,
    svg,
    svgFile: entry.svgFile,
    blueprintUrl: entry.blueprintUrl ?? `/maps/${entry.slug}.png`,
    blueprintMatrix: entry.blueprintMatrix ?? ([
      entry.worldToSvgMatrix[0] * 2,
      entry.worldToSvgMatrix[1] * 2,
      entry.worldToSvgMatrix[2] * 2,
      entry.worldToSvgMatrix[3] * 2,
      entry.worldToSvgMatrix[4] * 2,
      entry.worldToSvgMatrix[5] * 2,
    ] as AffineMatrix),
    tacticalMapUrl: entry.tacticalMapUrl,
    tacticalMapMatrix: entry.tacticalMapMatrix,
    ingameMapUrl: entry.ingameMapUrl,
    ingameMapMatrix: entry.ingameMapMatrix,
    v1MapUrl: entry.v1MapUrl,
    v1MapMatrix: entry.v1MapMatrix,
    v2MapUrl: entry.v2MapUrl,
    v2MapMatrix: entry.v2MapMatrix,
    callouts: entry.callouts,
    objectives: entry.objectives,
    aliases: entry.aliases,
  };
});

const byId = new Map<number, TacticalMapMeta>();
const bySlugOrAlias = new Map<string, TacticalMapMeta>();

for (const m of CATALOG) {
  byId.set(m.mapId, m);
  for (const altId of m.alternateMapIds ?? []) {
    if (!byId.has(altId)) byId.set(altId, m);
  }
  bySlugOrAlias.set(m.slug.toLowerCase(), m);
  if (!bySlugOrAlias.has(m.displayName.toLowerCase())) {
    bySlugOrAlias.set(m.displayName.toLowerCase(), m);
  }
  for (const alias of m.aliases ?? []) {
    const key = alias.toLowerCase();
    if (!bySlugOrAlias.has(key)) {
      bySlugOrAlias.set(key, m);
    }
  }
}

export function listTacticalMaps(): TacticalMapMeta[] {
  return CATALOG.slice();
}

export function getTacticalMapById(mapIdOrSlug: number | string): TacticalMapMeta | undefined {
  if (typeof mapIdOrSlug === "number") {
    return byId.get(mapIdOrSlug);
  }
  const trimmed = mapIdOrSlug.trim();
  if (/^\d+$/.test(trimmed)) {
    const asNum = Number(trimmed);
    const hit = byId.get(asNum);
    if (hit) return hit;
  }
  return bySlugOrAlias.get(trimmed.toLowerCase());
}

export function getEquivalentMapIds(mapId: number): number[] {
  const hit = byId.get(mapId);
  if (!hit) return [mapId];
  const ids = new Set<number>([hit.mapId, ...(hit.alternateMapIds ?? []), mapId]);
  return Array.from(ids);
}

export function resolveTacticalMapForReplay(replay: MatchReplayV1): TacticalMapMeta {
  const byMapId = getTacticalMapById(replay.meta.mapId);
  if (byMapId) return byMapId;

  if (replay.meta.mapName) {
    const byName = getTacticalMapById(replay.meta.mapName);
    if (byName) return byName;
  }

  return generateSchematicSvg(replay);
}
