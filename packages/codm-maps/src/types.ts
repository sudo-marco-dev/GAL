import type { GameMode, ReplayBounds } from "@codm/replay-parser";

/**
 * 2D affine projection matrix from Unity world (x: East, z: North)
 * to SVG viewBox coordinates (px: Right, py: Down):
 *   px = a * x + b * z + tx
 *   py = c * x + d * z + ty
 * With North-up Z-reflection, d < 0 so larger +z maps toward the top (smaller py).
 */
export type AffineMatrix = [
  a: number,
  b: number,
  tx: number,
  c: number,
  d: number,
  ty: number,
];

export interface MapCallout {
  id: string;
  label: string;
  x: number;
  z: number;
  category?: "lane" | "landmark" | "spawn" | "elevation";
}

export interface MapObjective {
  id: string;
  label: string;
  kind: "hardpoint" | "bomb_site" | "spawn" | "control_zone";
  x: number;
  z: number;
  radiusM?: number;
  widthM?: number;
  depthM?: number;
  shape?: "circle" | "rect" | "polygon";
  polygon?: Array<{ x: number; z: number }>;
  yMin?: number;
  yMax?: number;
  rotationDeg?: number;
  marginM?: number;
}

export interface TacticalMapMeta {
  mapId: number;
  alternateMapIds?: number[];
  slug: string;
  displayName: string;
  modeHint?: GameMode;
  source: "clean_room_svg" | "dynamic_schematic";
  bounds: ReplayBounds;
  levelCutsY?: number[];
  mainLevelIndex?: number;
  defaultRotateDeg?: number;
  viewBox: string;
  width: number;
  height: number;
  worldToSvgMatrix: AffineMatrix;
  svg: string;
  svgFile?: string;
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

export function computeWorldToSvgMatrix(
  bounds: ReplayBounds,
  viewBoxSize = 1000,
  padding = 72,
): AffineMatrix {
  const spanX = Math.max(10, bounds.maxX - bounds.minX);
  const spanZ = Math.max(10, bounds.maxZ - bounds.minZ);
  const usable = Math.max(100, viewBoxSize - padding * 2);
  const scale = usable / Math.max(spanX, spanZ);

  const midX = (bounds.minX + bounds.maxX) / 2;
  const midZ = (bounds.minZ + bounds.maxZ) / 2;
  const half = viewBoxSize / 2;

  const a = round6(scale);
  const b = 0;
  const tx = round6(half - scale * midX);
  const c = 0;
  const d = round6(-scale);
  const ty = round6(half + scale * midZ);

  return [a, b, tx, c, d, ty];
}

export function worldToSvg(
  matrix: AffineMatrix,
  x: number,
  z: number,
): { px: number; py: number } {
  const [a, b, tx, c, d, ty] = matrix;
  return {
    px: a * x + b * z + tx,
    py: c * x + d * z + ty,
  };
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}
