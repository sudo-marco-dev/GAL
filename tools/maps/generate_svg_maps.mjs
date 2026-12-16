import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "../..");
const SVG_DIR = path.join(ROOT, "packages/codm-maps/svg");
const SRC_DIR = path.join(ROOT, "packages/codm-maps/src");
const OBSERVED_GEOM_PATH = path.join(ROOT, "tools/maps/observed-geometry.json");
const OBSERVED_GEOMETRY = fs.existsSync(OBSERVED_GEOM_PATH)
  ? JSON.parse(fs.readFileSync(OBSERVED_GEOM_PATH, "utf8"))
  : {};

const VIEWBOX_SIZE = 1000;
const PADDING = 72;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round6(n) {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function escapeXml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function computeMatrix(bounds) {
  const spanX = Math.max(10, bounds.maxX - bounds.minX);
  const spanZ = Math.max(10, bounds.maxZ - bounds.minZ);
  const usable = VIEWBOX_SIZE - PADDING * 2;
  const scale = usable / Math.max(spanX, spanZ);
  const midX = (bounds.minX + bounds.maxX) / 2;
  const midZ = (bounds.minZ + bounds.maxZ) / 2;
  const half = VIEWBOX_SIZE / 2;
  return [
    round6(scale),
    0,
    round6(half - scale * midX),
    0,
    round6(-scale),
    round6(half + scale * midZ),
  ];
}

function proj(matrix, x, z) {
  return {
    px: round2(matrix[0] * x + matrix[1] * z + matrix[2]),
    py: round2(matrix[3] * x + matrix[4] * z + matrix[5]),
  };
}

function rectWorld(matrix, x1, z1, x2, z2) {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minZ = Math.min(z1, z2);
  const maxZ = Math.max(z1, z2);
  const tl = proj(matrix, minX, maxZ);
  const br = proj(matrix, maxX, minZ);
  return {
    x: round2(tl.px),
    y: round2(tl.py),
    w: round2(Math.max(1, br.px - tl.px)),
    h: round2(Math.max(1, br.py - tl.py)),
  };
}

/**
 * Map definitions (Clean-Room):
 * - lanes: walkable corridor rects [x1, z1, x2, z2]
 * - structures: building footprints / walls / cover [x1, z1, x2, z2, label?, elevated?]
 * - waterOrVoid: optional depressed/hazard zones [x1, z1, x2, z2]
 * - callouts: { id, label, x, z, category }
 * - objectives: { id, label, kind, x, z, radiusM? }
 */
const MAP_SPECS = [
  // =========================================================================
  // 6 OBSERVED REPLAY SCENE IDs (Calibrated to real .bin telemetry bounds)
  // =========================================================================
  {
    mapId: 268500997,
    slug: "tunisia",
    displayName: "Tunisia",
    modeHint: "snd",
    levelCutsY: [-1.875, 4.125],
    mainLevelIndex: 1,
    defaultRotateDeg: 90,
    bounds: { minX: -45, maxX: 56, minY: -4, maxY: 16, minZ: -72, maxZ: 48 },
    aliases: ["268500997", "scene-268500997", "tunisia", "map 268500997 (s&d)"],
    lanes: [
      [-18, 12, 16, 44],   // North ATK approach
      [-38, -60, -14, 14], // West B lane & courtyard
      [-12, -46, 18, 22],  // Mid street & connector
      [20, -40, 52, 12],   // East A site lane
      [-30, -68, 28, -44], // South DEF rotation
      [-16, -24, 24, -8],  // Cross-mid connector
    ],
    structures: [
      [-38, 16, -16, 40, "NW Ruins"],
      [18, 16, 50, 40, "NE Overlook", true],
      [-16, -8, -6, 10, "Mid Pillar"],
      [10, -28, 20, -6, "A Connector Wall", true],
      [28, -4, 48, 8, "A Long Arch"],
      [-20, -44, -8, -22, "B Cutout"],
      [26, -64, 50, -42, "SE Garage"],
      [34, -26, 46, -14, "A Platform", true],
      [-36, -40, -22, -22, "B Pit"],
    ],
    callouts: [
      { id: "atk-spawn", label: "ATK SPAWN", x: -6, z: 38, category: "spawn" },
      { id: "def-spawn", label: "DEF SPAWN", x: -4, z: -60, category: "spawn" },
      { id: "mid", label: "MID STREET", x: 3, z: -6, category: "lane" },
      { id: "a-site", label: "SITE A (ELEV)", x: 40, z: -20, category: "elevation" },
      { id: "b-site", label: "SITE B (LOW)", x: -29, z: -31, category: "landmark" },
      { id: "west-lane", label: "WEST CANAL", x: -30, z: -6, category: "lane" },
      { id: "east-lane", label: "EAST TERRACE", x: 36, z: 6, category: "lane" },
    ],
    objectives: [
      { id: "site-a", label: "A", kind: "bomb_site", x: 38.04, z: -21.26, radiusM: 5.5, shape: "circle" },
      { id: "site-b", label: "B", kind: "bomb_site", x: -26.1, z: -39.32, radiusM: 5.5, shape: "circle" },
      { id: "spawn-n", label: "ATK", kind: "spawn", x: -7, z: 39 },
      { id: "spawn-s", label: "DEF", kind: "spawn", x: -8, z: -60 },
    ],
  },
  {
    mapId: 269549592,
    slug: "takeoff",
    displayName: "Takeoff",
    modeHint: "hardpoint",
    levelCutsY: [3.125],
    mainLevelIndex: 0,
    defaultRotateDeg: 90,
    bounds: { minX: -56, maxX: 38, minY: -2, maxY: 8, minZ: -114, maxZ: 18 },
    aliases: ["269549592", "scene-269549592", "takeoff", "map 269549592 (hardpoint)"],
    lanes: [
      [-28, -8, 22, 12],     // North spawn plaza
      [-48, -68, -22, -12],  // West flank corridor
      [-22, -84, 14, -6],    // Central combat spine
      [14, -78, 32, -14],    // East alley
      [-14, -110, 18, -80],  // South spawn zone
    ],
    structures: [
      [-48, -10, -24, 10, "NW Compound"],
      [20, -10, 34, 10, "NE Hangar"],
      [-32, -32, -16, -22, "West Mid Block"],
      [4, -36, 18, -20, "East Mid Block", true],
      [-46, -86, -24, -68, "SW Warehouse"],
      [18, -94, 34, -76, "SE Depot"],
      [-16, -50, -6, -42, "Mid Cover"],
    ],
    callouts: [
      { id: "spawn-n", label: "NORTH SPAWN", x: -10, z: 7, category: "spawn" },
      { id: "spawn-s", label: "SOUTH SPAWN", x: 3, z: -101, category: "spawn" },
      { id: "mid", label: "MID COURTYARD", x: -9, z: -41, category: "landmark" },
      { id: "west-flank", label: "WEST FLANK", x: -36, z: -44, category: "lane" },
      { id: "east-alley", label: "EAST ALLEY", x: 22, z: -48, category: "lane" },
      { id: "north-plaza", label: "NORTH PLAZA", x: -19, z: -13, category: "landmark" },
    ],
    objectives: [
      { id: "p1", label: "P1", kind: "hardpoint", x: -14.62, z: -45.62, radiusM: 6.2, yMin: -2.46, yMax: 1.86, shape: "circle" },
      {
        id: "p2",
        label: "P2",
        kind: "hardpoint",
        x: 2.74,
        z: -57.04,
        radiusM: 6.2,
        yMin: 1.5,
        yMax: 6.13,
        marginM: 0.15,
        shape: "polygon",
        polygon: [
          { x: -1.93, z: -72.11 },
          { x: -2.89, z: -71.15 },
          { x: -2.89, z: -55.87 },
          { x: 0.26, z: -52.63 },
          { x: -0.67, z: -51.78 },
          { x: -0.67, z: -49.69 },
          { x: 0.86, z: -48.01 },
          { x: 2.05, z: -48.01 },
          { x: 3.46, z: -49.43 },
          { x: 4.87, z: -48.01 },
          { x: 10.08, z: -48.01 },
          { x: 10.08, z: -50.12 },
          { x: 8.98, z: -50.95 },
          { x: 9.62, z: -51.59 },
          { x: 2.33, z: -58.76 },
          { x: 2.33, z: -67.23 },
          { x: 1.54, z: -68.09 },
          { x: 3.33, z: -70.12 },
          { x: 1.34, z: -72.11 },
        ],
      },
      { id: "p3", label: "P3", kind: "hardpoint", x: -26.0, z: -13.93, widthM: 13.78, depthM: 12.22, yMin: -0.15, yMax: 1.5, shape: "rect" },
      {
        id: "p4",
        label: "P4",
        kind: "hardpoint",
        x: -31.67,
        z: -65.12,
        radiusM: 5.8,
        yMin: 0.41,
        yMax: 3.48,
        shape: "polygon",
        polygon: [
          { x: -24.8, z: -76.33 },
          { x: -29.82, z: -76.33 },
          { x: -30.54, z: -75.61 },
          { x: -30.54, z: -72.01 },
          { x: -31.76, z: -70.11 },
          { x: -36.14, z: -66.46 },
          { x: -37.44, z: -66.46 },
          { x: -38.4, z: -65.5 },
          { x: -38.4, z: -55.3 },
          { x: -32.12, z: -55.3 },
          { x: -30.91, z: -57.21 },
          { x: -32.45, z: -58.99 },
          { x: -31.62, z: -60.31 },
          { x: -30.07, z: -61.04 },
          { x: -26.85, z: -61.04 },
          { x: -24.8, z: -63.93 },
        ],
      },
      { id: "spawn-n", label: "T1", kind: "spawn", x: -11, z: 8 },
      { id: "spawn-s", label: "T2", kind: "spawn", x: 3, z: -102 },
    ],
  },
  {
    mapId: 269549600,
    alternateMapIds: [268501024],
    slug: "summit",
    displayName: "Summit",
    modeHint: "hardpoint",
    levelCutsY: [10.875],
    mainLevelIndex: 0,
    defaultRotateDeg: 90,
    bounds: { minX: -108, maxX: -36, minY: 2, maxY: 15, minZ: -56, maxZ: 90 },
    aliases: ["269549600", "268501024", "scene-269549600", "summit", "map 269549600 (hardpoint)", "map 268501024 (s&d)"],
    lanes: [
      [-98, 52, -62, 86],   // North ridge & spawn
      [-104, -22, -84, 52], // West catwalk & deck
      [-86, -24, -64, 56],  // Central control interior
      [-64, -18, -42, 46],  // East overlook lane
      [-94, -52, -60, -22], // South radar pad
    ],
    structures: [
      [-104, 54, -92, 84, "NW Cliff"],
      [-60, 52, -40, 84, "NE Gondola Drop", true],
      [-92, -16, -80, 6, "West Tower", true],
      [-58, 22, -44, 38, "East Catwalk", true],
      [-102, -48, -88, -24, "SW Ridge"],
      [-58, -48, -42, -20, "SE Cliff"],
      [-76, 12, -68, 28, "Control Pillar"],
    ],
    callouts: [
      { id: "spawn-n", label: "NORTH DECK", x: -87, z: 81, category: "spawn" },
      { id: "spawn-s", label: "SOUTH PAD", x: -82, z: -38, category: "spawn" },
      { id: "ctrl", label: "CONTROL ROOM", x: -82, z: 23, category: "elevation" },
      { id: "west-walk", label: "WEST CATWALK", x: -94, z: 18, category: "lane" },
      { id: "east-ridge", label: "EAST OVERLOOK", x: -50, z: 18, category: "elevation" },
      { id: "south-hill", label: "RADAR", x: -72, z: -4, category: "landmark" },
    ],
    objectives: [
      { id: "p1", label: "P1", kind: "hardpoint", x: -73.84, z: 23.33, widthM: 20.82, depthM: 17.64, yMin: 6.82, yMax: 11.14, shape: "rect" },
      {
        id: "p2",
        label: "P2",
        kind: "hardpoint",
        x: -101.15,
        z: 22.45,
        yMin: 7.6,
        yMax: 10.81,
        marginM: 0.15,
        shape: "polygon",
        polygon: [
          { x: -95.98, z: 16.38 }, { x: -95.88, z: 10.1 }, { x: -99.58, z: 8.78 }, { x: -99.61, z: 13 },
          { x: -102.09, z: 15.67 }, { x: -102.88, z: 17.89 }, { x: -104.4, z: 17.96 }, { x: -105.3, z: 20.51 },
          { x: -105.21, z: 25.62 }, { x: -103.99, z: 26.06 }, { x: -103.62, z: 27.03 }, { x: -102.7, z: 27.36 },
          { x: -102.7, z: 36.2 }, { x: -101.3, z: 36.2 }, { x: -101.3, z: 27.86 }, { x: -101.28, z: 27.86 },
          { x: -101.18, z: 27.58 }, { x: -99.99, z: 27.64 }, { x: -99.29, z: 25.66 }, { x: -99.24, z: 18.1 },
          { x: -96.54, z: 17.95 },
        ],
      },
      {
        id: "p3",
        label: "P3",
        kind: "hardpoint",
        x: -64.26,
        z: -11.56,
        yMin: 6.8,
        yMax: 11.36,
        marginM: 0.45,
        shape: "polygon",
        polygon: [
          { x: -61.59, z: -3.63 }, { x: -61.53, z: -6.94 }, { x: -59.35, z: -6.91 }, { x: -59.21, z: -16.1 },
          { x: -61.73, z: -16.13 }, { x: -61.68, z: -19.36 }, { x: -74.36, z: -19.56 }, { x: -74.6, z: -3.84 },
        ],
      },
      { id: "p4", label: "P4", kind: "hardpoint", x: -61.26, z: 49.3, widthM: 8.08, depthM: 12.76, yMin: 7.24, yMax: 13.22, shape: "rect" },
      { id: "spawn-n", label: "T2", kind: "spawn", x: -87, z: 84 },
      { id: "spawn-s", label: "T1", kind: "spawn", x: -82, z: -39 },
    ],
  },
  {
    mapId: 269549652,
    slug: "hacienda",
    displayName: "Hacienda",
    modeHint: "hardpoint",
    levelCutsY: [2.375],
    mainLevelIndex: 0,
    defaultRotateDeg: 90,
    bounds: { minX: -49, maxX: 47, minY: -3, maxY: 6, minZ: -85, maxZ: 86 },
    aliases: ["269549652", "scene-269549652", "hacienda", "map 269549652 (hardpoint)"],
    lanes: [
      [-24, 52, 24, 82],    // North spawn courtyard
      [-45, -26, -20, 48],  // West flank alley
      [-20, -54, 20, 52],   // Central plaza spine
      [20, -48, 43, 36],    // East flank lane
      [-24, -82, 22, -52],  // South spawn courtyard
    ],
    structures: [
      [-44, 50, -24, 78, "NW Wall"],
      [22, 48, 42, 78, "NE Building"],
      [-28, 18, -12, 30, "NW Pillar"],
      [14, 16, 28, 32, "NE Annex"],
      [-22, -14, -8, -4, "West Cover"],
      [10, -14, 26, -4, "East Cover"],
      [-44, -76, -24, -46, "SW Compound"],
      [24, -76, 42, -48, "SE Compound"],
    ],
    callouts: [
      { id: "spawn-n", label: "NORTH SPAWN", x: 0, z: 73, category: "spawn" },
      { id: "spawn-s", label: "SOUTH SPAWN", x: -2, z: -76, category: "spawn" },
      { id: "center", label: "CENTRAL PLAZA", x: 3, z: 0, category: "landmark" },
      { id: "west", label: "WEST LANE", x: -34, z: 10, category: "lane" },
      { id: "east", label: "EAST LANE", x: 32, z: 2, category: "lane" },
    ],
    objectives: [
      { id: "p1", label: "P1", kind: "hardpoint", x: -0.29, z: -0.07, widthM: 21.14, depthM: 15.34, yMin: -0.6, yMax: 3.68, shape: "rect" },
      {
        id: "p2",
        label: "P2",
        kind: "hardpoint",
        x: -24.54,
        z: 33.64,
        yMin: -1.09,
        yMax: 4.31,
        shape: "polygon",
        polygon: [
          { x: -21.38, z: 43.88 }, { x: -21.37, z: 43.39 }, { x: -19.39, z: 43.43 }, { x: -19.27, z: 37.29 },
          { x: -15.99, z: 37.35 }, { x: -15.87, z: 31.55 }, { x: -16.42, z: 31.54 }, { x: -16.35, z: 28.11 },
          { x: -17.26, z: 28.95 }, { x: -21.02, z: 28.87 }, { x: -21, z: 28.02 }, { x: -35.4, z: 27.74 },
          { x: -35.42, z: 28.56 }, { x: -35.09, z: 28.57 }, { x: -35.13, z: 30.59 }, { x: -35.46, z: 30.71 },
          { x: -35.38, z: 43.32 },
        ],
      },
      {
        id: "p3",
        label: "P3",
        kind: "hardpoint",
        x: 27.93,
        z: -22.59,
        yMin: -0.4,
        yMax: 4.05,
        marginM: 0.6,
        shape: "polygon",
        polygon: [
          { x: 19.78, z: -31.94 }, { x: 19.78, z: -20.46 }, { x: 20.85, z: -19.52 }, { x: 25.22, z: -19.52 },
          { x: 28.21, z: -14.92 }, { x: 38.06, z: -14.92 }, { x: 38.06, z: -27.46 }, { x: 33.51, z: -31.94 },
        ],
      },
      {
        id: "p4",
        label: "P4",
        kind: "hardpoint",
        x: -29.62,
        z: -1.7,
        yMin: 1.42,
        yMax: 4.09,
        marginM: 0.8,
        shape: "polygon",
        polygon: [
          { x: -38.14, z: -11 }, { x: -39.6, z: -9.41 }, { x: -39.6, z: 10.81 }, { x: -30.25, z: 10.81 },
          { x: -30.25, z: 8.9 }, { x: -28.91, z: 7.97 }, { x: -24.35, z: 7.97 }, { x: -23.23, z: 7.19 },
          { x: -23.23, z: -6.89 }, { x: -24.27, z: -8.38 }, { x: -26.53, z: -6.77 }, { x: -27.44, z: -8.06 },
          { x: -28.91, z: -8.06 }, { x: -29.82, z: -9.56 }, { x: -29.82, z: -11 },
        ],
      },
      { id: "spawn-n", label: "T2", kind: "spawn", x: 0, z: 75 },
      { id: "spawn-s", label: "T1", kind: "spawn", x: -3, z: -79 },
    ],
  },
  {
    mapId: 269549687,
    slug: "combine",
    displayName: "Combine",
    modeHint: "hardpoint",
    levelCutsY: [6.125],
    mainLevelIndex: 0,
    defaultRotateDeg: 90,
    bounds: { minX: -30, maxX: 35, minY: 2, maxY: 10, minZ: -84, maxZ: 60 },
    aliases: ["269549687", "scene-269549687", "combine", "map 269549687 (hardpoint)"],
    lanes: [
      [-16, 26, 12, 56],   // North spawn deck
      [-26, -54, -10, 26], // West corridor
      [-12, -56, 10, 28],  // Center lane
      [8, -24, 31, 20],    // East wing & upper deck
      [-14, -80, 12, -54], // South approach
    ],
    structures: [
      [-26, 28, -14, 54, "NW Perimeter"],
      [12, 24, 30, 54, "NE Block"],
      [-16, -8, -8, 6, "Mid Divider"],
      [10, -10, 20, 0, "East Divider"],
      [12, -74, 30, -28, "SE Courtyard Wall"],
      [-24, -76, -14, -56, "SW Wall"],
      [-8, -48, 2, -38, "South Bunker Cover"],
    ],
    callouts: [
      { id: "spawn-n", label: "NORTH SPAWN", x: -5, z: 48, category: "spawn" },
      { id: "spawn-s", label: "SOUTH SPAWN", x: 0, z: -72, category: "spawn" },
      { id: "mid", label: "MID CROSS", x: -4, z: 2, category: "landmark" },
      { id: "east-wing", label: "EAST WING", x: 20, z: 6, category: "lane" },
      { id: "west-lane", label: "WEST ALLEY", x: -18, z: -12, category: "lane" },
      { id: "south-bunker", label: "SOUTH BUNKER", x: -7, z: -34, category: "landmark" },
    ],
    objectives: [
      {
        id: "p1",
        label: "P1",
        kind: "hardpoint",
        x: -2.18,
        z: -3.63,
        yMin: 3.66,
        yMax: 7.43,
        marginM: 0.15,
        shape: "polygon",
        polygon: [
          { x: 1.18, z: -10.09 }, { x: 0.56, z: -10.65 }, { x: -5.1, z: -10.29 }, { x: -4.86, z: -6.69 },
          { x: -2.36, z: -4.28 }, { x: -4.79, z: -2.86 }, { x: -4.5, z: 1.77 }, { x: -3.62, z: 2.73 },
          { x: -0.25, z: 2.51 }, { x: 1.92, z: 1.55 },
        ],
      },
      { id: "p2", label: "P2", kind: "hardpoint", x: 6.31, z: 19.54, widthM: 14.36, depthM: 10.26, yMin: 3.46, yMax: 6.33, shape: "rect" },
      {
        id: "p3",
        label: "P3",
        kind: "hardpoint",
        x: -8.53,
        z: -36.56,
        yMin: 3.66,
        yMax: 7.13,
        shape: "polygon",
        polygon: [
          { x: -7.14, z: -44.37 }, { x: -7.14, z: -43.46 }, { x: -9.36, z: -40.98 }, { x: -12.15, z: -40.98 },
          { x: -13.37, z: -39.35 }, { x: -13.37, z: -34.49 }, { x: -13.37, z: -32.9 }, { x: -12.09, z: -31.48 },
          { x: -8.51, z: -31.48 }, { x: -8.51, z: -28.57 }, { x: -7.71, z: -27.84 }, { x: -1.88, z: -27.84 },
          { x: -1.88, z: -43.77 }, { x: -2.89, z: -44.37 },
        ],
      },
      {
        id: "p4",
        label: "P4",
        kind: "hardpoint",
        x: 21.75,
        z: -3.78,
        yMin: 2.25,
        yMax: 5.08,
        marginM: 0.8,
        shape: "polygon",
        polygon: [
          { x: 30.41, z: -11.61 }, { x: 17.43, z: -11.61 }, { x: 17.43, z: -8.3 }, { x: 17.87, z: -7.59 },
          { x: 11.5, z: -7.59 }, { x: 11.5, z: -0.86 }, { x: 19.36, z: -0.86 }, { x: 19.36, z: 3.43 },
          { x: 20.23, z: 4.48 }, { x: 30.41, z: 4.48 }, { x: 30.41, z: -0.51 }, { x: 26.46, z: -4.46 },
          { x: 30.41, z: -8.13 },
        ],
      },
      { id: "spawn-n", label: "T2", kind: "spawn", x: -6, z: 48 },
      { id: "spawn-s", label: "T1", kind: "spawn", x: 0, z: -72 },
    ],
  },
  {
    mapId: 271712512,
    slug: "training-range",
    displayName: "Training Range",
    modeHint: "training",
    bounds: { minX: 48, maxX: 82, minY: 0, maxY: 3, minZ: 4, maxZ: 36 },
    aliases: ["271712512", "training-range", "practice-range"],
    lanes: [
      [52, 10, 78, 30],   // Main shooting range floor
      [70, 12, 77, 28],   // Firing booth deck
    ],
    structures: [
      [77, 10, 80, 30, "Rear Armory Wall"],
      [50, 8, 78, 10, "South Range Wall"],
      [50, 30, 78, 32, "North Range Wall"],
      [68.5, 14, 69.5, 17, "Booth Divider"],
      [68.5, 22, 69.5, 25, "Booth Divider"],
      [59, 13, 60.5, 16, "10m Target"],
      [59, 23, 60.5, 26, "10m Target"],
      [53, 17, 54.5, 22, "20m Target"],
    ],
    callouts: [
      { id: "booth", label: "FIRING BOOTH", x: 74, z: 20, category: "spawn" },
      { id: "10m", label: "10M LANE", x: 64, z: 20, category: "lane" },
      { id: "20m", label: "20M TARGETS", x: 55, z: 20, category: "landmark" },
    ],
    objectives: [
      { id: "booth", label: "LINE", kind: "spawn", x: 74, z: 20 },
      { id: "t10", label: "10M", kind: "control_zone", x: 64, z: 20, radiusM: 2.5 },
      { id: "t20", label: "20M", kind: "control_zone", x: 55, z: 20, radiusM: 2.5 },
    ],
  },

  // =========================================================================
  // 10 CORE COMPETITIVE CODM TEMPLATES (Clean-Room Tactical Callout Layouts)
  // =========================================================================
  {
    mapId: 269549589,
    alternateMapIds: [268501013, 100001],
    slug: "firing-range",
    displayName: "Firing Range",
    modeHint: "snd",
    bounds: { minX: -66, maxX: 36, minY: -4, maxY: 7, minZ: -69, maxZ: 24 },
    aliases: ["269549589", "268501013", "firing range", "firing-range"],
    lanes: [
      [-48, 34, 48, 54],   // North Back Alley / P5
      [-52, -40, -24, 38], // West Lane (Garage -> Trailer)
      [-24, -38, 22, 36],  // Mid (Tower / Tire / Mid)
      [22, -42, 52, 38],   // East Lane (Tin / Wood / Bunker)
      [-46, -54, 46, -34], // South Spawn Lane
    ],
    structures: [
      [-46, 6, -26, 26, "Trailer"],
      [-10, -6, 6, 12, "Tower", true],
      [26, 10, 44, 30, "Tin Building"],
      [28, -26, 46, -6, "Wood Building"],
      [-44, -30, -26, -10, "Garage"],
      [-16, -34, 14, -20, "Bunker"],
      [10, 26, 26, 38, "Sandbags"],
    ],
    callouts: [
      { id: "trailer", label: "TRAILER", x: -25.1, z: -33.1, category: "landmark" },
      { id: "tower", label: "CENTER", x: -2.4, z: -29.6, category: "elevation" },
      { id: "tin", label: "TIN", x: 17.4, z: -34.6, category: "landmark" },
      { id: "bunker", label: "BUNKER", x: -2.6, z: -50.2, category: "landmark" },
      { id: "garage", label: "GARAGE", x: -34.0, z: -18.0, category: "lane" },
    ],
    objectives: [
      { id: "p1", label: "P1", kind: "hardpoint", x: -2.4, z: -29.6, radiusM: 5.5 },
      { id: "p2", label: "P2", kind: "hardpoint", x: -2.38, z: -29.63, radiusM: 5.5 },
      { id: "p3", label: "P3", kind: "hardpoint", x: 17.36, z: -34.62, radiusM: 5.5 },
      { id: "p4", label: "P4", kind: "hardpoint", x: -2.63, z: -50.2, radiusM: 5.5 },
      { id: "p5", label: "P5", kind: "hardpoint", x: -25.07, z: -33.06, radiusM: 5.5 },
      { id: "a", label: "A", kind: "bomb_site", x: 17.4, z: -34.6, radiusM: 5, shape: "circle" },
      { id: "b", label: "B", kind: "bomb_site", x: -25.1, z: -33.1, radiusM: 5, shape: "circle" },
    ],
  },
  {
    mapId: 270139394,
    alternateMapIds: [268500994, 100002],
    slug: "standoff",
    displayName: "Standoff",
    modeHint: "control",
    levelCutsY: [2.875],
    mainLevelIndex: 0,
    defaultRotateDeg: 90,
    bounds: { minX: -44, maxX: 50, minY: -2, maxY: 6, minZ: -44, maxZ: 54 },
    aliases: ["270139394", "268500994", "standoff"],
    lanes: [
      [-44, 34, 44, 54],   // North Gas Station -> Alley
      [-52, -44, -20, 36], // West Alley -> Warehouse
      [-18, -42, 18, 38],  // Mid Street (Statue)
      [18, -44, 52, 36],   // East Brown Brick -> Granny's
      [-46, -54, 46, -34], // South Spawn Road
    ],
    structures: [
      [-48, 22, -26, 44, "Gas Station"],
      [-46, -24, -24, 4, "Warehouse"],
      [-10, -8, 10, 8, "Statue"],
      [22, 18, 48, 42, "Granny's", true],
      [24, -26, 46, 2, "Brown Brick", true],
      [-16, -42, 16, -26, "Mid Tractor"],
    ],
    callouts: [
      { id: "statue", label: "STATUE", x: 2.8, z: 5.0, category: "landmark" },
      { id: "ctrl-a", label: "ZONE A", x: 5.38, z: 8.13, category: "landmark" },
      { id: "ctrl-b", label: "ZONE B", x: 18.5, z: -32.75, category: "landmark" },
      { id: "warehouse", label: "WAREHOUSE", x: -32.0, z: -10.0, category: "lane" },
      { id: "grannys", label: "GRANNYS", x: 34.0, z: 28.0, category: "elevation" },
    ],
    objectives: [
      { id: "ctrl-a", label: "A", kind: "control_zone", x: 5.38, z: 8.13, widthM: 9.25, depthM: 16.25, shape: "rect" },
      { id: "ctrl-b", label: "B", kind: "control_zone", x: 18.5, z: -32.75, widthM: 18.0, depthM: 14.5, shape: "rect" },
      { id: "p1", label: "P1", kind: "hardpoint", x: 2.8, z: 5.0, radiusM: 5.5 },
    ],
  },
  {
    mapId: 270139414,
    alternateMapIds: [268501014, 100003],
    slug: "raid",
    displayName: "Raid",
    modeHint: "control",
    bounds: { minX: -62, maxX: 68, minY: -2, maxY: 8, minZ: -42, maxZ: 56 },
    aliases: ["270139414", "268501014", "raid", "map 270139414", "map 268501014"],
    lanes: [
      [-48, 36, 48, 58],   // North Garage / Drive
      [-56, -40, -22, 38], // West Pool / Basketball
      [-22, -44, 22, 38],  // Center Ring / Courtyard
      [22, -44, 56, 38],   // East Kitchen / Jungle
      [-48, -58, 48, -38], // South Driveway
    ],
    structures: [
      [-52, 4, -26, 28, "Pool"],
      [-52, -32, -28, -8, "Basketball"],
      [-10, -10, 10, 10, "Center Ring"],
      [24, 14, 50, 36, "Kitchen"],
      [24, -28, 52, -4, "Laundry", true],
      [-22, 34, 18, 52, "Garage"],
    ],
    callouts: [
      { id: "ring", label: "RING", x: 8.5, z: 4.0, category: "landmark" },
      { id: "bball", label: "BASKETBALL (B)", x: -8.3, z: 37.1, category: "landmark" },
      { id: "yard", label: "COURTYARD (A)", x: -56.4, z: -1.4, category: "landmark" },
      { id: "kitchen", label: "KITCHEN", x: 34.0, z: 22.0, category: "lane" },
      { id: "garage", label: "GARAGE", x: 0.0, z: 44.0, category: "spawn" },
    ],
    objectives: [
      { id: "ctrl-a", label: "A", kind: "control_zone", x: -56.45, z: -1.39, widthM: 12.0, depthM: 10.0, shape: "rect" },
      { id: "ctrl-b", label: "B", kind: "control_zone", x: -8.29, z: 37.14, widthM: 12.0, depthM: 10.0, shape: "rect" },
    ],
  },
  {
    mapId: 269549639,
    alternateMapIds: [268501063, 100006],
    slug: "slums",
    displayName: "Slums",
    modeHint: "snd",
    levelCutsY: [12.125],
    mainLevelIndex: 1,
    defaultRotateDeg: 90,
    bounds: { minX: -36, maxX: 31, minY: 11, maxY: 17, minZ: -57, maxZ: 83 },
    aliases: ["269549639", "268501063", "slums"],
    lanes: [
      [-46, 32, 46, 52],   // North Garage / Parking
      [-52, -38, -22, 34], // West Graveyard Lane
      [-22, -40, 22, 34],  // Center Fountain
      [22, -38, 52, 34],   // East Blue / Laundry
      [-46, -52, 46, -32], // South Police Street
    ],
    structures: [
      [-10, -10, 10, 10, "Fountain"],
      [-48, -22, -24, 18, "Graveyard"],
      [24, 8, 48, 30, "Blue Building"],
      [24, -26, 48, -4, "Laundry"],
      [-24, 34, 20, 50, "Garage"],
      [-22, -50, 22, -34, "Police"],
    ],
    callouts: [
      { id: "fountain", label: "FOUNTAIN", x: -12.4, z: 18.2, category: "landmark" },
      { id: "garage", label: "GARAGE", x: 5.4, z: 54.2, category: "landmark" },
      { id: "police", label: "POLICE", x: 10.7, z: -16.2, category: "lane" },
      { id: "graveyard", label: "GRAVEYARD", x: -14.9, z: -12.5, category: "lane" },
    ],
    objectives: [
      { id: "p1", label: "P1", kind: "hardpoint", x: -12.43, z: 18.21, radiusM: 5.5 },
      { id: "p2", label: "P2", kind: "hardpoint", x: 5.4, z: 54.24, radiusM: 5.5 },
      { id: "p3", label: "P3", kind: "hardpoint", x: 10.74, z: -16.24, radiusM: 5.5 },
      { id: "p4", label: "P4", kind: "hardpoint", x: -14.89, z: -12.5, radiusM: 5.5 },
      { id: "a", label: "A", kind: "bomb_site", x: 12.58, z: 29.89, radiusM: 5, shape: "circle" },
      { id: "b", label: "B", kind: "bomb_site", x: -30.92, z: 19.04, radiusM: 5, shape: "circle" },
    ],
  },
  {
    mapId: 269549672,
    alternateMapIds: [100011],
    slug: "arsenal",
    displayName: "Arsenal",
    modeHint: "hardpoint",
    defaultRotateDeg: 90,
    bounds: { minX: -75, maxX: 75, minZ: -55, maxZ: 55 },
    aliases: ["269549672", "arsenal"],
    lanes: [
      [-68, -36, -34, 36], // West Loading Bay
      [-36, 16, 36, 44],   // North Vents / Catwalks
      [-36, -18, 36, 18],  // Central Octagon & Mid
      [-36, -44, 36, -18], // South Courtyard Lane
      [34, -36, 68, 36],   // East Facility Wing
    ],
    structures: [
      [-14, -14, 14, 14, "Octagon", true],
      [-46, 18, -16, 38, "NW Catwalk", true],
      [-12, 22, 16, 40, "North Vents", true],
      [-42, -38, -18, -18, "SW Office"],
      [22, -40, 56, -16, "SE Yard"],
      [30, 12, 58, 36, "NE Corridors"],
    ],
    callouts: [
      { id: "octagon", label: "OCTAGON", x: 0, z: 0, category: "elevation" },
      { id: "vents", label: "NORTH VENTS", x: 2, z: 32, category: "elevation" },
      { id: "loading", label: "WEST BAY", x: -54, z: 0, category: "spawn" },
      { id: "se-yard", label: "SE COURTYARD", x: 38, z: -28, category: "landmark" },
      { id: "sw-office", label: "SW ROOM", x: -30, z: -28, category: "landmark" },
    ],
    objectives: [
      { id: "p1", label: "P1", kind: "hardpoint", x: 0, z: 0, widthM: 12, depthM: 12, shape: "rect" },
      { id: "p2", label: "P2", kind: "hardpoint", x: -32, z: 28, widthM: 11, depthM: 9, shape: "rect" },
      { id: "p3", label: "P3", kind: "hardpoint", x: 38, z: -28, widthM: 11, depthM: 10, shape: "rect" },
      { id: "p4", label: "P4", kind: "hardpoint", x: 2, z: 30, widthM: 10, depthM: 9, shape: "rect" },
      { id: "p5", label: "P5", kind: "hardpoint", x: -30, z: -28, widthM: 10, depthM: 9, shape: "rect" },
    ],
  },
  {
    mapId: 270139493,
    alternateMapIds: [100013],
    slug: "crossroads-strike",
    displayName: "Crossroads Strike",
    modeHint: "control",
    bounds: { minX: -46, maxX: 60, minY: 0, maxY: 10, minZ: -100, maxZ: -24 },
    aliases: ["270139493", "crossroads", "crossroads-strike", "crossroads strike", "map 270139493"],
    lanes: [
      [-44, -44, 44, -20], // South Snow Yard
      [-44, 20, 44, 44],   // North Container Lane
      [-8, -26, 8, 26],    // Central Alley
      [-46, -24, -26, 24], // West Snow Perimeter
      [26, -24, 46, 24],   // East Snow Perimeter
    ],
    structures: [
      [-32, -16, -6, 20, "West Multi-Level", true],
      [8, -20, 32, 22, "East Warehouse", true],
      [-6, 0, 8, 6, "Skybridge", true],
      [18, -40, 38, -26, "SE Crates"],
    ],
    callouts: [
      { id: "ctrl-a", label: "ZONE A", x: 17.69, z: -59.63, category: "landmark" },
      { id: "ctrl-b", label: "ZONE B", x: 8.52, z: -34.48, category: "landmark" },
      { id: "warehouse", label: "WAREHOUSE", x: 20.0, z: -50.0, category: "elevation" },
      { id: "snow-yard", label: "SNOW YARD", x: -12.0, z: -48.0, category: "lane" },
    ],
    objectives: [
      { id: "ctrl-a", label: "A", kind: "control_zone", x: 17.69, z: -59.63, widthM: 11.5, depthM: 11.5, shape: "rect" },
      { id: "ctrl-b", label: "B", kind: "control_zone", x: 8.52, z: -34.48, widthM: 11.5, depthM: 11.5, shape: "rect" },
    ],
  },
  {
    mapId: 268501045,
    alternateMapIds: [100015],
    slug: "coastal",
    displayName: "Coastal",
    modeHint: "snd",
    levelCutsY: [-1.125],
    mainLevelIndex: 1,
    defaultRotateDeg: 90,
    bounds: { minX: -60, maxX: 46, minY: -3, maxY: 4, minZ: -52, maxZ: 52 },
    aliases: ["268501045", "coastal", "map 268501045", "map 268501045 (s&d)"],
    lanes: [
      [-52, -62, 52, -36], // South Courtyard Spawn
      [-56, -34, -18, 48], // West Cellar / B Lane
      [-18, -36, 18, 44],  // Central Main Street
      [18, -34, 56, 48],   // East Multi-Level / A Lane
      [-48, 36, 48, 62],   // North Defenders Back
    ],
    structures: [
      [-50, -52, -18, -24, "SW Building Block"],
      [-10, -8, 10, 10, "Center Planter"],
      [20, -16, 44, 18, "East Multi-Level", true],
      [-46, 16, -24, 42, "NW Cellar"],
      [24, 24, 52, 48, "NE Terrace", true],
    ],
    callouts: [
      { id: "main-st", label: "MID ARCH", x: -15.8, z: 12.6, category: "lane" },
      { id: "site-a", label: "SITE A", x: 21.98, z: 21.61, category: "elevation" },
      { id: "site-b", label: "SITE B", x: -45.35, z: 21.27, category: "landmark" },
      { id: "cellar", label: "CELLAR", x: -32.0, z: 28.0, category: "landmark" },
    ],
    objectives: [
      { id: "a", label: "A", kind: "bomb_site", x: 21.98, z: 21.61, radiusM: 5.5, shape: "circle" },
      { id: "b", label: "B", kind: "bomb_site", x: -45.35, z: 21.27, radiusM: 5.5, shape: "circle" },
    ],
  },
  {
    mapId: 268501015,
    alternateMapIds: [100016],
    slug: "meltdown",
    displayName: "Meltdown",
    modeHint: "snd",
    levelCutsY: [0.125],
    mainLevelIndex: 0,
    defaultRotateDeg: 90,
    bounds: { minX: -75, maxX: 75, minZ: -55, maxZ: 55 },
    aliases: ["268501015", "meltdown"],
    lanes: [
      [-64, 30, 64, 48],   // Waterfront
      [-32, 10, 32, 28],   // Turbine Elevated Walkway
      [-16, -10, 16, 14],  // Middle Hill
      [-64, -36, -24, 28], // West Control Wing
      [24, -36, 64, 28],   // East Control Wing
    ],
    structures: [
      [-58, -12, -30, 16, "West Control", true],
      [30, -12, 58, 16, "East Control", true],
      [-26, 8, -10, 22, "West Side Room"],
      [10, 8, 26, 22, "East Side Room"],
      [-18, -42, 18, -14, "Cooling Tower"],
    ],
    callouts: [
      { id: "waterfront", label: "WATERFRONT", x: 0, z: 40, category: "lane" },
      { id: "turbine", label: "TURBINE", x: 0, z: 22, category: "elevation" },
      { id: "mid-hill", label: "MIDDLE HILL", x: 0, z: 2, category: "landmark" },
      { id: "cooling", label: "COOLING TOWER", x: 0, z: -28, category: "landmark" },
      { id: "ctrl-w", label: "CONTROL BLDG W", x: -44, z: 2, category: "elevation" },
      { id: "ctrl-e", label: "CONTROL BLDG E", x: 44, z: 2, category: "elevation" },
    ],
    objectives: [
      { id: "a", label: "A", kind: "bomb_site", x: 4.49, z: -43.79, radiusM: 5, shape: "circle" },
      { id: "b", label: "B", kind: "bomb_site", x: -60.47, z: -43.52, radiusM: 5, shape: "circle" },
    ],
  },
];

function chamferRectilinear(pts, chamfer = 0.45) {
  // Snap tiny 1-cell staircase zig-zags, then lightly chamfer 90-deg corners for crisp CAD architecture
  let cur = pts;
  for (let pass = 0; pass < 2; pass++) {
    const cleaned = [];
    const n = cur.length;
    for (let i = 0; i < n; i++) {
      const a = cur[(i - 1 + n) % n];
      const b = cur[i];
      const c = cur[(i + 1) % n];
      const lenAB = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const lenBC = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const distAC = Math.hypot(c[0] - a[0], c[1] - a[1]);
      // Collapse tiny <2.1m single-cell 90-deg spurs into a clean straight bevel
      if (lenAB <= 2.05 && lenBC <= 2.05 && distAC <= 3.1) continue;
      cleaned.push(b);
    }
    cur = cleaned.length >= 4 ? cleaned : cur;
  }
  const out = [];
  const n = cur.length;
  for (let i = 0; i < n; i++) {
    const pPrev = cur[(i - 1 + n) % n];
    const pCurr = cur[i];
    const pNext = cur[(i + 1) % n];
    const d1 = Math.hypot(pCurr[0] - pPrev[0], pCurr[1] - pPrev[1]);
    const d2 = Math.hypot(pNext[0] - pCurr[0], pNext[1] - pCurr[1]);
    const r1 = d1 > 0.1 ? Math.min(chamfer, d1 * 0.25) / d1 : 0;
    const r2 = d2 > 0.1 ? Math.min(chamfer, d2 * 0.25) / d2 : 0;
    out.push([
      pCurr[0] + (pPrev[0] - pCurr[0]) * r1,
      pCurr[1] + (pPrev[1] - pCurr[1]) * r1,
    ]);
    out.push([
      pCurr[0] + (pNext[0] - pCurr[0]) * r2,
      pCurr[1] + (pNext[1] - pCurr[1]) * r2,
    ]);
  }
  return out;
}

function simplifyCollinearLoop(pts) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const dx1 = curr[0] - prev[0];
    const dz1 = curr[1] - prev[1];
    const dx2 = next[0] - curr[0];
    const dz2 = next[1] - curr[1];
    if (Math.abs(dx1 * dz2 - dz1 * dx2) > 1e-6) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : pts;
}

function extractSmoothedContoursFromCells(cells, cellSize = 2, fillHoles = true) {
  if (!cells || cells.length === 0) return { outerLoops: [], holeLoops: [] };
  const cellSet = new Set();
  let minIx = Infinity;
  let maxIx = -Infinity;
  let minIz = Infinity;
  let maxIz = -Infinity;
  for (const c of cells) {
    const ix = Math.round(c.x / cellSize);
    const iz = Math.round(c.z / cellSize);
    cellSet.add(`${ix},${iz}`);
    if (ix < minIx) minIx = ix;
    if (ix > maxIx) maxIx = ix;
    if (iz < minIz) minIz = iz;
    if (iz > maxIz) maxIz = iz;
  }
  // 1-pass hole closing to fuse sparse telemetry gaps inside open rooms
  if (fillHoles) {
    const additions = [];
    for (let iz = minIz; iz <= maxIz; iz++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        const k = `${ix},${iz}`;
        if (cellSet.has(k)) continue;
        let nbr = 0;
        if (cellSet.has(`${ix + 1},${iz}`)) nbr++;
        if (cellSet.has(`${ix - 1},${iz}`)) nbr++;
        if (cellSet.has(`${ix},${iz + 1}`)) nbr++;
        if (cellSet.has(`${ix},${iz - 1}`)) nbr++;
        if (nbr >= 3) additions.push(k);
      }
    }
    for (const k of additions) cellSet.add(k);
  }

  // Directed boundary edges around cell (ix, iz) in CCW world grid (so walkable interior is on LEFT)
  const edgesByStart = new Map();
  const addEdge = (x0, z0, x1, z1) => {
    const k = `${x0},${z0}`;
    let list = edgesByStart.get(k);
    if (!list) {
      list = [];
      edgesByStart.set(k, list);
    }
    list.push({ x0, z0, x1, z1, used: false });
  };

  for (const key of cellSet) {
    const [ix, iz] = key.split(",").map(Number);
    if (!cellSet.has(`${ix},${iz + 1}`)) addEdge(ix + 1, iz + 1, ix, iz + 1); // Top edge: right->left
    if (!cellSet.has(`${ix - 1},${iz}`)) addEdge(ix, iz + 1, ix, iz);         // Left edge: top->bottom
    if (!cellSet.has(`${ix},${iz - 1}`)) addEdge(ix, iz, ix + 1, iz);         // Bottom edge: left->right
    if (!cellSet.has(`${ix + 1},${iz}`)) addEdge(ix + 1, iz, ix + 1, iz + 1); // Right edge: bottom->top
  }

  const loops = [];
  for (const edgeList of edgesByStart.values()) {
    for (const startEdge of edgeList) {
      if (startEdge.used) continue;
      startEdge.used = true;
      const pts = [
        [startEdge.x0 * cellSize, startEdge.z0 * cellSize],
        [startEdge.x1 * cellSize, startEdge.z1 * cellSize],
      ];
      let cx = startEdge.x1;
      let cz = startEdge.z1;
      let prevDx = startEdge.x1 - startEdge.x0;
      let prevDz = startEdge.z1 - startEdge.z0;
      let guard = 0;
      while ((cx !== startEdge.x0 || cz !== startEdge.z0) && guard++ < 25000) {
        const candidates = edgesByStart.get(`${cx},${cz}`) ?? [];
        // Prefer turning left to trace tightest contour without crossing figure-8 vertices
        let picked = null;
        let bestScore = -999;
        for (const cand of candidates) {
          if (cand.used) continue;
          const dx = cand.x1 - cand.x0;
          const dz = cand.z1 - cand.z0;
          const cross = prevDx * dz - prevDz * dx;
          const dot = prevDx * dx + prevDz * dz;
          const score = cross > 0 ? 2 : dot > 0 ? 1 : 0;
          if (score > bestScore) {
            bestScore = score;
            picked = cand;
          }
        }
        if (!picked) break;
        picked.used = true;
        cx = picked.x1;
        cz = picked.z1;
        prevDx = picked.x1 - picked.x0;
        prevDz = picked.z1 - picked.z0;
        if (cx !== startEdge.x0 || cz !== startEdge.z0) {
          pts.push([cx * cellSize, cz * cellSize]);
        }
      }
      if (pts.length >= 4) {
        // Signed area in world coords: positive = outer perimeter CCW, negative = interior cutout CW
        let area2 = 0;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          area2 += a[0] * b[1] - b[0] * a[1];
        }
        // Filter out micro noise blobs (<16 m^2)
        if (Math.abs(area2) * 0.5 < 16) continue;
        const smoothed = chamferRectilinear(simplifyCollinearLoop(pts), 0.4);
        loops.push({ pts: smoothed, area2 });
      }
    }
  }

  return {
    outerLoops: loops.filter((l) => l.area2 > 0),
    holeLoops: loops.filter((l) => l.area2 < 0),
  };
}

function buildSvg(spec, matrix) {
  const { bounds, lanes, structures, callouts, objectives, displayName, mapId, modeHint } = spec;
  const parts = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}" width="${VIEWBOX_SIZE}" height="${VIEWBOX_SIZE}" data-map-id="${mapId}" data-slug="${escapeXml(spec.slug)}">`,
  );
  parts.push(`  <defs>`);
  parts.push(
    `    <pattern id="tac-grid-${spec.slug}" width="50" height="50" patternUnits="userSpaceOnUse">`,
  );
  parts.push(
    `      <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#131820" stroke-width="1"/>`,
  );
  parts.push(`    </pattern>`);
  parts.push(`  </defs>`);

  // Monochrome tactical radar backdrop
  parts.push(`  <rect x="0" y="0" width="${VIEWBOX_SIZE}" height="${VIEWBOX_SIZE}" fill="#0b0e13"/>`);
  parts.push(
    `  <rect x="0" y="0" width="${VIEWBOX_SIZE}" height="${VIEWBOX_SIZE}" fill="url(#tac-grid-${spec.slug})"/>`,
  );

  // Outer world bounds frame
  const boundary = rectWorld(matrix, bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ);
  parts.push(
    `  <rect x="${boundary.x}" y="${boundary.y}" width="${boundary.w}" height="${boundary.h}" rx="8" fill="#10141c" stroke="#222a38" stroke-width="2"/>`,
  );

  // Walkable tactical geography (Chaikin-smoothed continuous outlines instead of grid squares)
  const obsGeom = OBSERVED_GEOMETRY[String(mapId)];
  const extractedObs =
    obsGeom && Array.isArray(obsGeom.walkableCells)
      ? extractSmoothedContoursFromCells(obsGeom.walkableCells, 2, true)
      : null;

  if (extractedObs && extractedObs.outerLoops.length > 0) {
    const loopToD = (pts) =>
      pts
        .map((pt, i) => {
          const p = proj(matrix, pt[0], pt[1]);
          return `${i === 0 ? "M" : "L"} ${p.px} ${p.py}`;
        })
        .join(" ") + " Z";

    const floorD = [
      ...extractedObs.outerLoops.map((l) => loopToD(l.pts)),
      ...extractedObs.holeLoops.map((l) => loopToD(l.pts)),
    ].join(" ");

    parts.push(`  <g id="tactical-lanes">`);
    parts.push(
      `    <path d="${floorD}" fill="#202631" fill-rule="evenodd" stroke="#64748b" stroke-width="2.2" stroke-linejoin="round"/>`,
    );
    // Elevated decks smoothed as soft second-level contours
    const elevCells = obsGeom.walkableCells.filter((c) => c.elevated);
    if (elevCells.length >= 3) {
      const elevObs = extractSmoothedContoursFromCells(elevCells, 2, false);
      const elevD = elevObs.outerLoops.map((l) => loopToD(l.pts)).join(" ");
      if (elevD) {
        parts.push(
          `    <path d="${elevD}" fill="#2b3342" fill-opacity="0.72" stroke="#475569" stroke-width="1.2" stroke-dasharray="4 3"/>`,
        );
      }
    }
    parts.push(`  </g>`);
  } else {
    parts.push(`  <g id="tactical-lanes">`);
    for (const [x1, z1, x2, z2] of lanes) {
      const r = rectWorld(matrix, x1, z1, x2, z2);
      parts.push(
        `    <rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="4" fill="#202631" stroke="#334155" stroke-width="1.4"/>`,
      );
    }
    parts.push(`  </g>`);
  }

  // World meter axis crosshairs (every 20m)
  parts.push(`  <g id="world-grid" opacity="0.45">`);
  const step = bounds.maxX - bounds.minX <= 40 ? 5 : 20;
  const startX = Math.ceil(bounds.minX / step) * step;
  for (let wx = startX; wx <= bounds.maxX; wx += step) {
    const p1 = proj(matrix, wx, bounds.minZ);
    const p2 = proj(matrix, wx, bounds.maxZ);
    parts.push(
      `    <line x1="${p1.px}" y1="${p1.py}" x2="${p2.px}" y2="${p2.py}" stroke="#1c2330" stroke-width="1" stroke-dasharray="4 6"/>`,
    );
  }
  const startZ = Math.ceil(bounds.minZ / step) * step;
  for (let wz = startZ; wz <= bounds.maxZ; wz += step) {
    const p1 = proj(matrix, bounds.minX, wz);
    const p2 = proj(matrix, bounds.maxX, wz);
    parts.push(
      `    <line x1="${p1.px}" y1="${p1.py}" x2="${p2.px}" y2="${p2.py}" stroke="#1c2330" stroke-width="1" stroke-dasharray="4 6"/>`,
    );
  }
  parts.push(`  </g>`);

  // Building footprints & interior courtyard walls
  parts.push(`  <g id="structures">`);
  if (extractedObs && extractedObs.holeLoops.length > 0) {
    const holeD = extractedObs.holeLoops
      .map(
        (l) =>
          l.pts
            .map((pt, i) => {
              const p = proj(matrix, pt[0], pt[1]);
              return `${i === 0 ? "M" : "L"} ${p.px} ${p.py}`;
            })
            .join(" ") + " Z",
      )
      .join(" ");
    parts.push(
      `    <path d="${holeD}" fill="#12161d" stroke="#7c8ba1" stroke-width="2" stroke-linejoin="round"/>`,
    );
  } else {
    for (const st of structures) {
      const [x1, z1, x2, z2, label, elevated] = st;
      const r = rectWorld(matrix, x1, z1, x2, z2);
      const fill = elevated ? "#252c38" : "#151922";
      const stroke = elevated ? "#64748b" : "#475569";
      parts.push(
        `    <rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>`,
      );
      if (label && r.w >= 34 && r.h >= 20) {
        parts.push(
          `    <text x="${round2(r.x + r.w / 2)}" y="${round2(r.y + r.h / 2 + 3)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9" fill="#94a3b8">${escapeXml(label)}</text>`,
        );
      }
    }
  }
  parts.push(`  </g>`);

  // Objectives (Hardpoint rectangular zone boundaries / Bomb Sites / Spawns)
  parts.push(`  <g id="objectives">`);
  const scale = matrix[0];
  for (const obj of objectives) {
    const pt = proj(matrix, obj.x, obj.z);
    if (obj.kind === "hardpoint") {
      const boxM = (obj.radiusM ?? 5.5) * 1.9;
      const boxPx = round2(Math.max(24, boxM * scale));
      const x0 = round2(pt.px - boxPx / 2);
      const y0 = round2(pt.py - boxPx / 2);
      parts.push(
        `    <rect x="${x0}" y="${y0}" width="${boxPx}" height="${boxPx}" rx="2" fill="#eab308" fill-opacity="0.10" stroke="#eab308" stroke-width="1.6" stroke-dasharray="5 3"/>`,
      );
      parts.push(
        `    <text x="${pt.px}" y="${round2(pt.py + 4)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="#fde047">${escapeXml(obj.label)}</text>`,
      );
    } else if (obj.kind === "bomb_site") {
      const rPx = round2(Math.max(14, (obj.radiusM ?? 5) * scale));
      parts.push(
        `    <circle cx="${pt.px}" cy="${pt.py}" r="${rPx}" fill="#ef4444" fill-opacity="0.12" stroke="#ef4444" stroke-width="1.8" stroke-dasharray="4 3"/>`,
      );
      parts.push(
        `    <rect x="${round2(pt.px - 10)}" y="${round2(pt.py - 10)}" width="20" height="20" rx="4" fill="#0d1118" stroke="#f87171" stroke-width="1.5"/>`,
      );
      parts.push(
        `    <text x="${pt.px}" y="${round2(pt.py + 3.5)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="#fecaca">${escapeXml(obj.label)}</text>`,
      );
    } else if (obj.kind === "spawn") {
      parts.push(
        `    <polygon points="${pt.px},${round2(pt.py - 8)} ${round2(pt.px + 8)},${round2(pt.py + 6)} ${round2(pt.px - 8)},${round2(pt.py + 6)}" fill="#14b8a6" fill-opacity="0.20" stroke="#14b8a6" stroke-width="1.5"/>`,
      );
      parts.push(
        `    <text x="${pt.px}" y="${round2(pt.py + 18)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9" font-weight="600" fill="#5eead4">${escapeXml(obj.label)}</text>`,
      );
    } else {
      const rPx = round2(Math.max(12, (obj.radiusM ?? 3) * scale));
      parts.push(
        `    <circle cx="${pt.px}" cy="${pt.py}" r="${rPx}" fill="#14b8a6" fill-opacity="0.12" stroke="#14b8a6" stroke-width="1.5"/>`,
      );
      parts.push(
        `    <text x="${pt.px}" y="${round2(pt.py + 3)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9" fill="#99f6e4">${escapeXml(obj.label)}</text>`,
      );
    }
  }
  parts.push(`  </g>`);

  // Tactical callout annotations
  parts.push(`  <g id="callouts">`);
  for (const c of callouts) {
    const pt = proj(matrix, c.x, c.z);
    const color =
      c.category === "spawn"
        ? "#7dd3fc"
        : c.category === "elevation"
          ? "#fcd34d"
          : "#cbd5e1";
    parts.push(
      `    <text x="${pt.px}" y="${pt.py}" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="10" font-weight="600" letter-spacing="0.6" fill="${color}" opacity="0.88">${escapeXml(c.label)}</text>`,
    );
  }
  parts.push(`  </g>`);

  // Tactical HUD chrome: Title, North compass (+Z UP), Scale bar (10m)
  parts.push(`  <g id="hud-chrome">`);
  parts.push(
    `    <text x="24" y="34" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700" fill="#e2e8f0">${escapeXml(displayName.toUpperCase())}</text>`,
  );
  parts.push(
    `    <text x="24" y="50" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" fill="#64748b">ID ${mapId} · ${(modeHint ?? "tactical").toUpperCase()} · CLEAN-ROOM SCHEMATIC</text>`,
  );

  // North arrow (+Z up)
  parts.push(
    `    <g transform="translate(952, 42)">`,
  );
  parts.push(`      <circle cx="0" cy="0" r="18" fill="#0f1726" stroke="#334155" stroke-width="1.5"/>`);
  parts.push(`      <polygon points="0,-12 5,4 0,0 -5,4" fill="#38bdf8"/>`);
  parts.push(
    `      <text x="0" y="13" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="9" font-weight="700" fill="#94a3b8">N +Z</text>`,
  );
  parts.push(`    </g>`);

  // 10m scale bar
  const barMeters = bounds.maxX - bounds.minX <= 40 ? 5 : 10;
  const barPx = round2(barMeters * scale);
  parts.push(`    <g transform="translate(24, 968)">`);
  parts.push(
    `      <line x1="0" y1="0" x2="${barPx}" y2="0" stroke="#94a3b8" stroke-width="2"/>`,
  );
  parts.push(`      <line x1="0" y1="-4" x2="0" y2="4" stroke="#94a3b8" stroke-width="2"/>`);
  parts.push(
    `      <line x1="${barPx}" y1="-4" x2="${barPx}" y2="4" stroke="#94a3b8" stroke-width="2"/>`,
  );
  parts.push(
    `      <text x="${round2(barPx + 8)}" y="4" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" fill="#94a3b8">${barMeters}m</text>`,
  );
  parts.push(`    </g>`);
  parts.push(`  </g>`);
  parts.push(`</svg>`);

  return parts.join("\n") + "\n";
}

function main() {
  fs.mkdirSync(SVG_DIR, { recursive: true });
  fs.mkdirSync(SRC_DIR, { recursive: true });

  const catalog = [];
  const svgEntries = [];

  for (const spec of MAP_SPECS) {
    const matrix = computeMatrix(spec.bounds);
    const svg = buildSvg(spec, matrix);
    const svgFile = `${spec.slug}.svg`;
    fs.writeFileSync(path.join(SVG_DIR, svgFile), svg, "utf8");

    const blueprintMatrix = [
      round6(matrix[0] * 2),
      round6(matrix[1] * 2),
      round6(matrix[2] * 2),
      round6(matrix[3] * 2),
      round6(matrix[4] * 2),
      round6(matrix[5] * 2),
    ];
    const webMapsDir = path.resolve(ROOT, "apps/web/public/maps");
    const hasTactical = fs.existsSync(path.join(webMapsDir, "tactical", `${spec.slug}.png`));
    const hasIngame = fs.existsSync(path.join(webMapsDir, "ingame", `${spec.slug}.png`));

    // Verified world-to-pixel non-uniform affine alignments for Gamecoach tactical & in-game minimap PNGs
    // Fitted directly against real .bin telemetry point clouds and validated on montage overlays
    const TACTICAL_MATRICES = {
      268500997: [15.060152, -0.421794, 938.965296, -0.393729, -14.058076, 800.994031],   // Tunisia
      269549592: [0.120924, 12.092017, 1515.347697, 12.837539, -0.12838, 1084.061388],     // Takeoff
      269549600: [0.0, 10.902569, 790.508097, 10.474117, 0.0, 1704.892196],                // Summit (fixed full-scale!)
      269549652: [0.194946, 9.746019, 957.886044, -10.022046, 0.200468, 965.432101],       // Hacienda
      269549687: [0.0, 9.360623, 1053.92211, 9.45238, 0.0, 959.269287],                    // Combine
      268501045: [15.680543, 0.0, 1118.473924, 0.0, -15.682333, 984.624278],               // Coastal
      270139414: [-0.216426, 12.022358, 878.05901, 12.30883, 0.221583, 928.286382],        // Raid
      270139493: [-13.302127, -0.133026, 1074.274765, -0.144605, 14.460016, 1863.867799],  // Crossroads Strike
      270139394: [-14.242172, 0.185159, 1027.058526, 0.186073, 14.312474, 897.793202],     // Standoff (100% inside)
      269549589: [-0.2093, 14.949014, 1393.343797, 16.355061, 0.228986, 1242.021679],      // Firing Range
      269549639: [0.0, 9.867413, 856.102139, 10.352896, 0.0, 1011.158706],                 // Slums
    };
    const INGAME_MATRICES = {
      268500997: [0.0, -17.36153, 801.637668, 20.89156, 0.0, 870.023893],
      269549592: [0.0, 18.143212, 1827.140564, 21.495763, 0.0, 1247.070507],
      269549600: [24.176394, 0.0, 2752.294166, 0.0, -20.405764, 1447.987673],
      269549652: [19.859979, 0.0, 992.425204, 0.0, -16.762551, 1027.094533],
      269549687: [0.1043, -10.429615, 917.46965, 10.011262, 0.100116, 1015.584076],
      268501045: [16.568498, 0.364566, 1127.757451, 0.365121, -16.593745, 1019.267981],
      270139414: [0.0, -21.739184, 1149.15255, -18.348669, 0.0, 975.357748],
      270139394: [-0.448726, 20.393335, 918.288127, 20.905698, 0.46, 944.162941],
      269549589: [20.079362, 0.040159, 1260.405774, 0.04246, -21.230184, 525.020048],
    };
    const tacticalMapMatrix = TACTICAL_MATRICES[spec.mapId] ?? blueprintMatrix;
    const ingameMapMatrix = INGAME_MATRICES[spec.mapId] ?? tacticalMapMatrix;

    catalog.push({
      mapId: spec.mapId,
      ...(spec.alternateMapIds ? { alternateMapIds: spec.alternateMapIds } : {}),
      slug: spec.slug,
      displayName: spec.displayName,
      modeHint: spec.modeHint,
      source: "clean_room_svg",
      bounds: spec.bounds,
      ...(spec.levelCutsY ? { levelCutsY: spec.levelCutsY, mainLevelIndex: spec.mainLevelIndex ?? 0 } : {}),
      ...(spec.defaultRotateDeg ? { defaultRotateDeg: spec.defaultRotateDeg } : {}),
      viewBox: `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`,
      width: VIEWBOX_SIZE,
      height: VIEWBOX_SIZE,
      worldToSvgMatrix: matrix,
      svgFile,
      blueprintUrl: `/maps/${spec.slug}.png`,
      blueprintMatrix,
      ...(hasTactical
        ? { tacticalMapUrl: `/maps/tactical/${spec.slug}.png`, tacticalMapMatrix }
        : {}),
      ...(hasIngame ? { ingameMapUrl: `/maps/ingame/${spec.slug}.png`, ingameMapMatrix } : {}),
      callouts: spec.callouts,
      objectives: spec.objectives,
      aliases: spec.aliases ?? [spec.slug],
    });
    svgEntries.push([spec.slug, svg]);
  }

  fs.writeFileSync(
    path.join(SRC_DIR, "catalog.json"),
    JSON.stringify({ maps: catalog }, null, 2) + "\n",
    "utf8",
  );

  const tsLines = [
    "// Auto-generated by tools/maps/generate_svg_maps.mjs — DO NOT EDIT MANUALLY.",
    "// Embedded clean-room SVG strings so @codm/maps is 100% browser + Node isomorphic (zero filesystem imports).",
    "",
    "export const GENERATED_SVGS: Record<string, string> = {",
  ];
  for (const [slug, svg] of svgEntries) {
    tsLines.push(`  ${JSON.stringify(slug)}: ${JSON.stringify(svg)},`);
  }
  tsLines.push("};");
  tsLines.push("");

  fs.writeFileSync(path.join(SRC_DIR, "generated-maps.ts"), tsLines.join("\n"), "utf8");
  console.log(`Generated ${catalog.length} clean-room SVG maps in ${SVG_DIR}`);
}

main();
