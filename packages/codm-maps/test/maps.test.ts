import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseReplay } from "@codm/replay-parser";
import {
  COMPETITIVE_2026_MAP_SLUGS,
  generateSchematicSvg,
  getTacticalMapById,
  listTacticalMaps,
  resolveTacticalMapForReplay,
  worldToSvg,
} from "../src/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_DIR = path.resolve(__dirname, "..");
const SVG_DIR = path.join(PKG_DIR, "svg");
const SRC_DIR = path.join(PKG_DIR, "src");
const SAMPLES_DIR = path.resolve(PKG_DIR, "../../samples/raw_replays");
const HAS_SAMPLES = fs.existsSync(SAMPLES_DIR);

const OBSERVED_SCENE_IDS = [
  268500997,
  269549592,
  269549600,
  269549652,
  269549687,
  271712512,
];

const COMPETITIVE_SLUGS = [
  "firing-range",
  "standoff",
  "raid",
  "summit",
  "takeoff",
  "slums",
  "hacienda",
  "tunisia",
  "arsenal",
  "combine",
  "crossroads-strike",
  "coastal",
  "meltdown",
];

describe("@codm/maps", () => {
  it("exposes strictly the 13 official tournament scrim maps plus training range", () => {
    const maps = listTacticalMaps();
    expect(maps.length).toBe(14);

    for (const id of OBSERVED_SCENE_IDS) {
      const m = getTacticalMapById(id);
      expect(m, `missing mapId ${id}`).toBeDefined();
      expect(m!.source).toBe("clean_room_svg");
      expect(getTacticalMapById(String(id))).toEqual(m);
    }

    expect(getTacticalMapById(268500997)?.displayName).toBe("Tunisia");
    expect(getTacticalMapById(269549592)?.displayName).toBe("Takeoff");
    expect(getTacticalMapById(269549600)?.displayName).toBe("Summit");
    expect(getTacticalMapById(269549652)?.displayName).toBe("Hacienda");
    expect(getTacticalMapById(269549687)?.displayName).toBe("Combine");

    for (const removed of ["apocalypse", "kurohana-metropolis", "express", "crash"]) {
      expect(getTacticalMapById(removed)).toBeUndefined();
    }

    for (const slug of COMPETITIVE_SLUGS) {
      const m = getTacticalMapById(slug);
      expect(m, `missing slug ${slug}`).toBeDefined();
      expect(m!.source).toBe("clean_room_svg");
      expect(m!.callouts.length).toBeGreaterThanOrEqual(4);
      expect(m!.objectives.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("commits well-formed, clean-room vector SVGs with zero raster/external assets", () => {
    const maps = listTacticalMaps();
    const svgFiles = fs.readdirSync(SVG_DIR).filter((f) => f.endsWith(".svg"));
    expect(svgFiles.length).toBe(maps.length);

    for (const m of maps) {
      expect(m.svgFile).toBeTruthy();
      const diskPath = path.join(SVG_DIR, m.svgFile!);
      expect(fs.existsSync(diskPath), `missing ${diskPath}`).toBe(true);
      const svgText = fs.readFileSync(diskPath, "utf8");
      expect(svgText).toBe(m.svg);

      expect(svgText).toContain("<svg ");
      expect(svgText).toContain('viewBox="0 0 1000 1000"');
      expect(svgText).toContain("</svg>");

      // Clean-room invariant: strictly vector, zero raster images or external URLs
      expect(svgText).not.toMatch(/<image\b/i);
      expect(svgText).not.toMatch(/data:image\//i);
      expect(svgText).not.toMatch(/xlink:href/i);
      expect(svgText).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
    }
  });

  it("projects North (+z) to top (-py) and East (+x) to right (+px) within 1000x1000 viewBox", () => {
    for (const m of listTacticalMaps()) {
      const [a, b, tx, c, d, ty] = m.worldToSvgMatrix;
      expect(a).toBeGreaterThan(0);
      expect(b).toBe(0);
      expect(c).toBe(0);
      expect(d).toBeLessThan(0);
      expect(Number.isFinite(tx)).toBe(true);
      expect(Number.isFinite(ty)).toBe(true);

      const sw = worldToSvg(m.worldToSvgMatrix, m.bounds.minX, m.bounds.minZ);
      const ne = worldToSvg(m.worldToSvgMatrix, m.bounds.maxX, m.bounds.maxZ);

      // East (+x) -> larger px; North (+z) -> smaller py (top of SVG)
      expect(ne.px).toBeGreaterThan(sw.px);
      expect(ne.py).toBeLessThan(sw.py);

      // Entire world bounding box fits inside [0, 1000] x [0, 1000]
      expect(sw.px).toBeGreaterThanOrEqual(0);
      expect(ne.px).toBeLessThanOrEqual(1000);
      expect(ne.py).toBeGreaterThanOrEqual(0);
      expect(sw.py).toBeLessThanOrEqual(1000);
    }
  });

  it("contains zero node:fs or node:path imports in runtime src/ (browser + Vite safe)", () => {
    const srcFiles = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    expect(srcFiles.length).toBeGreaterThan(0);
    for (const file of srcFiles) {
      const content = fs.readFileSync(path.join(SRC_DIR, file), "utf8");
      expect(content).not.toMatch(/from\s+["'](?:node:)?(?:fs|path)["']|require\(["'](?:node:)?(?:fs|path)["']\)/);
    }
  });

  it.skipIf(!HAS_SAMPLES)(
    "resolves all 8 real .bin replays and generates dynamic schematics for unknown map IDs",
    () => {
      const binFiles = fs.readdirSync(SAMPLES_DIR).filter((f) => f.endsWith(".bin"));
      expect(binFiles.length).toBe(8);

      for (const file of binFiles) {
        const buf = fs.readFileSync(path.join(SAMPLES_DIR, file));
        const replay = parseReplay(buf);
        const resolved = resolveTacticalMapForReplay(replay);

        expect(resolved.source).toBe("clean_room_svg");
        expect(resolved.mapId).toBe(replay.meta.mapId);

        // Empirical replay bounds fit comfortably inside calibrated map bounds
        expect(replay.meta.bounds.minX).toBeGreaterThanOrEqual(resolved.bounds.minX);
        expect(replay.meta.bounds.maxX).toBeLessThanOrEqual(resolved.bounds.maxX);
        expect(replay.meta.bounds.minZ).toBeGreaterThanOrEqual(resolved.bounds.minZ);
        expect(replay.meta.bounds.maxZ).toBeLessThanOrEqual(resolved.bounds.maxZ);
      }

      // Test generateSchematicSvg on real Hardpoint & S&D replays with custom unknown mapId
      const hpFile = binFiles.find((f) => f.startsWith("269549592__"))!;
      const hpReplay = parseReplay(fs.readFileSync(path.join(SAMPLES_DIR, hpFile)));
      const customHpReplay = {
        ...hpReplay,
        meta: { ...hpReplay.meta, mapId: 999000111, mapName: "Custom Scrim Arena" },
      };
      const dynHp = resolveTacticalMapForReplay(customHpReplay);
      expect(dynHp.source).toBe("dynamic_schematic");
      expect(dynHp.svg).toContain("<svg ");
      expect(dynHp.svg).toContain('viewBox="0 0 1000 1000"');
      expect(dynHp.svg).toContain("path-density-lanes");
      expect(dynHp.worldToSvgMatrix[4]).toBeLessThan(0);
      expect(dynHp.objectives.some((o) => o.kind === "hardpoint" && o.label === "P1")).toBe(true);

      const sndFile = binFiles.find((f) => f.startsWith("268500997__"))!;
      const sndReplay = parseReplay(fs.readFileSync(path.join(SAMPLES_DIR, sndFile)));
      const dynSnd = generateSchematicSvg({
        ...sndReplay,
        meta: { ...sndReplay.meta, mapId: 999000222, mapName: "Custom S&D" },
      });
      expect(dynSnd.source).toBe("dynamic_schematic");
      expect(dynSnd.objectives.filter((o) => o.kind === "bomb_site").length).toBe(2);
      expect(dynSnd.svg).not.toMatch(/<image\b|data:image\//i);
    },
    30_000,
  );

  it("maps all 5 observed scrim scene IDs to named maps with blueprint, tactical, and ingame PNGs + curated Takeoff shapes", () => {
    const takeoff = getTacticalMapById(269549592);
    expect(takeoff).toBeDefined();
    expect(takeoff!.displayName).toBe("Takeoff");
    expect(takeoff!.tacticalMapUrl).toBe("/maps/tactical/takeoff.png");
    expect(takeoff!.ingameMapUrl).toBe("/maps/ingame/takeoff.png");
    expect(takeoff!.tacticalMapMatrix).toEqual([0.120924, 12.092017, 1515.347697, 12.837539, -0.12838, 1084.061388]);

    const summit = getTacticalMapById(269549600);
    expect(summit!.tacticalMapMatrix).toEqual([0, 10.902569, 790.508097, 10.474117, 0, 1704.892196]);
    expect(summit!.levelCutsY).toEqual([10.875]);

    const p1 = takeoff!.objectives.find((o) => o.label === "P1");
    const p2 = takeoff!.objectives.find((o) => o.label === "P2");
    expect(p1?.shape).toBe("circle");
    expect(p2?.shape).toBe("polygon");
    expect(p2?.polygon?.length).toBeGreaterThanOrEqual(6);

    for (const id of [268500997, 269549592, 269549600, 269549652, 269549687, 268501045, 270139414, 268501014, 270139493, 270139394, 268500994]) {
      const m = getTacticalMapById(id);
      expect(m?.tacticalMapUrl).toMatch(/^\/maps\/tactical\/[a-z-]+\.png$/);
      expect(m?.tacticalMapMatrix).toBeDefined();
    }

    const publicDir = path.resolve(PKG_DIR, "../../apps/web/public");
    const allMaps = listTacticalMaps();
    for (const m of allMaps) {
      expect(m.blueprintUrl).toMatch(/^\/maps\/.+\.png$/);
      expect(m.blueprintMatrix).toBeDefined();
      expect(m.blueprintMatrix![4]).toBeLessThan(0);

      for (const rel of [m.blueprintUrl, m.tacticalMapUrl, m.ingameMapUrl]) {
        if (!rel) continue;
        const pngPath = path.join(publicDir, rel.replace(/^\//, ""));
        expect(fs.existsSync(pngPath)).toBe(true);
        const header = fs.readFileSync(pngPath).subarray(0, 4);
        expect(Array.from(header)).toEqual([0x89, 0x50, 0x4e, 0x47]);
      }
    }
  });

  it("provides clean isotropic 1:1 Version 1 PNGs and matrices for all 13 2026 competitive pool maps + fixed Arsenal bounds", () => {
    const publicDir = path.resolve(PKG_DIR, "../../apps/web/public");
    expect(COMPETITIVE_2026_MAP_SLUGS).toHaveLength(13);

    for (const slug of COMPETITIVE_2026_MAP_SLUGS) {
      const m = getTacticalMapById(slug);
      expect(m).toBeDefined();
      expect(m?.v1MapUrl).toBe(`/maps/v1/${slug}.png`);
      expect(m?.v1MapMatrix).toBeDefined();

      const [a, b, , c, d] = m!.v1MapMatrix!;
      const scaleX = Math.hypot(a, c);
      const scaleY = Math.hypot(b, d);
      expect(scaleX).toBeGreaterThan(5);
      expect(Math.abs(scaleX - scaleY)).toBeLessThan(1e-3);
      expect(Math.abs(a * b + c * d)).toBeLessThan(1e-3);

      const v1Path = path.join(publicDir, m!.v1MapUrl!.replace(/^\//, ""));
      expect(fs.existsSync(v1Path)).toBe(true);
      const header = fs.readFileSync(v1Path).subarray(0, 4);
      expect(Array.from(header)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }

    const arsenal = getTacticalMapById(269549672);
    expect(arsenal?.slug).toBe("arsenal");
    expect(arsenal!.bounds.maxZ - arsenal!.bounds.minZ).toBeGreaterThan(170);
    const p1 = arsenal!.objectives.find((o) => o.label === "P1");
    expect(p1?.x).toBeCloseTo(-5.03, 1);
    expect(p1?.z).toBeCloseTo(-0.26, 1);
  });
});
