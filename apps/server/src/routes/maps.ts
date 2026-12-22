import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { computeAffineFromTwoPoints, type AffineMatrix } from "@codm/analytics";
import { COMPETITIVE_2026_MAP_SLUGS, getTacticalMapById, listTacticalMaps } from "@codm/maps";
import type { AppDatabase } from "../db.js";
import {
  detectImageType,
  isValidMapId,
  resolveSafeChildPath,
} from "../services/replay-ingest.js";
import type { MapCalibrationRecord, MapPointGeometryRecord } from "../types.js";

export interface MapsRouteDeps {
  db: AppDatabase;
  dataDir: string;
}

const worldPointSchema = z.object({
  x: z.number().finite(),
  z: z.number().finite(),
});

const pixelPointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

const zoneOverrideSchema = z.object({
  id: z.string().min(1).max(32),
  label: z.string().min(1).max(32),
  x: z.number().finite(),
  z: z.number().finite(),
  widthM: z.number().min(2).max(40),
  depthM: z.number().min(2).max(40),
  shape: z.enum(["circle", "rect", "polygon"]).optional(),
  polygon: z.array(worldPointSchema).min(3).max(128).optional(),
  pixelPolygon: z.array(pixelPointSchema).min(3).max(128).optional(),
});

const smoothWarpAnchorSchema = z.object({
  wx: z.number().finite(),
  wz: z.number().finite(),
  weightX: z.number().finite(),
  weightY: z.number().finite(),
  sigmaM: z.number().positive(),
});

const affineTupleSchema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

const calibrationBodySchema = z.object({
  mode: z.enum(["svg", "local_image", "blueprint", "tactical", "ingame", "v1", "v2"]),
  worldToPixel: affineTupleSchema.optional(),
  reflectZ: z.boolean().optional().default(true),
  p1: pixelPointSchema.nullable().optional(),
  p2: pixelPointSchema.nullable().optional(),
  w1: worldPointSchema.nullable().optional(),
  w2: worldPointSchema.nullable().optional(),
  imageFilename: z.string().min(1).max(200).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  transform: z
    .object({
      presetSlug: z.string().min(1).max(100).nullable().optional(),
      imageStyle: z.enum(["tactical", "ingame", "blueprint", "v1", "v2", "custom"]).nullable().optional(),
      opacity: z.number().min(0.1).max(1.0).optional(),
      contrast: z.number().min(0.5).max(2.0).optional(),
      mirrorX: z.boolean().optional(),
      mirrorY: z.boolean().optional(),
      mirrorReplayX: z.boolean().optional(),
      flipReplayY: z.boolean().optional(),
      useLocalWarp: z.boolean().optional(),
      smoothWarpAnchors: z.array(smoothWarpAnchorSchema).max(24).optional(),
      zoneOverrides: z.array(zoneOverrideSchema).max(20).optional(),
    })
    .nullable()
    .optional(),
});

const pointGeometryShapeSchema = z.object({
  id: z.string().min(1).max(48),
  label: z.string().min(1).max(32),
  kind: z.enum(["hardpoint", "bomb_site", "control_zone", "spawn"]),
  shape: z.enum(["polygon", "circle", "rect"]),
  polygon: z.array(worldPointSchema).min(3).max(128),
  pixelPolygon: z.array(pixelPointSchema).min(3).max(128).optional(),
  center: worldPointSchema.optional(),
  pixelCenter: pixelPointSchema.optional(),
  radiusM: z.number().positive().max(80).optional(),
  widthM: z.number().positive().max(80).optional(),
  depthM: z.number().positive().max(80).optional(),
});

const pointPinSchema = z.object({
  label: z.string().min(1).max(32),
  kind: z.enum(["hardpoint", "bomb_site", "control_zone", "spawn"]),
  pixel: pixelPointSchema,
});

const pointGeometryBodySchema = z.object({
  shapes: z.array(pointGeometryShapeSchema).max(32),
  pins: z.array(pointPinSchema).max(24).optional(),
  fittedMatrix: affineTupleSchema.nullable().optional(),
  smoothWarpAnchors: z.array(smoothWarpAnchorSchema).max(24).optional(),
  useLocalWarp: z.boolean().optional(),
  applyToReplays: z.boolean().optional(),
  syncCatalog: z.boolean().optional(),
  notes: z.string().max(4000).nullable().optional(),
});

const BLUEPRINTS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../web/public/maps",
);

const TOOLS_MAPS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../tools/maps",
);

function buildStoreZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const crc = zlib.crc32(entry.data) >>> 0;
    const size = entry.data.byteLength;

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0x0800, 6);
    localHdr.writeUInt16LE(0, 8);
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(size, 18);
    localHdr.writeUInt32LE(size, 22);
    localHdr.writeUInt16LE(nameBuf.byteLength, 26);
    localHdr.writeUInt16LE(0, 28);
    localParts.push(localHdr, nameBuf, entry.data);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(0, 10);
    centralHdr.writeUInt16LE(0, 12);
    centralHdr.writeUInt16LE(0, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(size, 20);
    centralHdr.writeUInt32LE(size, 24);
    centralHdr.writeUInt16LE(nameBuf.byteLength, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(offset, 42);
    centralParts.push(centralHdr, nameBuf);

    offset += localHdr.byteLength + nameBuf.byteLength + size;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function mimeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "application/octet-stream";
}

export const mapsRoutes: FastifyPluginAsync<MapsRouteDeps> = async (fastify, opts) => {
  const { db, dataDir } = opts;
  const userMapsDir = path.join(dataDir, "user-maps");

  fastify.get<{ Params: { style: string; filename: string } }>(
    "/maps/:style/:filename",
    async (request, reply) => {
      const { style } = request.params;
      if (style !== "tactical" && style !== "ingame" && style !== "v1" && style !== "v2") {
        return reply.code(400).send({ error: "Invalid map style" });
      }
      const base = path.basename(request.params.filename);
      if (!/^[a-z0-9_-]+\.png$/i.test(base)) {
        return reply.code(400).send({ error: "Invalid minimap filename" });
      }
      let targetPath = path.join(BLUEPRINTS_DIR, style, base);
      if (!fs.existsSync(targetPath)) {
        const stem = base.replace(/\.png$/i, "");
        const resolved = getTacticalMapById(stem);
        if (resolved) {
          targetPath = path.join(BLUEPRINTS_DIR, style, `${resolved.slug}.png`);
        }
      }
      if (!fs.existsSync(targetPath)) {
        return reply.code(404).send({ error: "Minimap image not found" });
      }
      return reply.header("Content-Type", "image/png").send(fs.readFileSync(targetPath));
    },
  );

  let cloudsCache: Record<string, unknown> | null = null;
  const loadCloudsCache = (): Record<string, unknown> => {
    if (cloudsCache) return cloudsCache;
    const cloudsFile = path.join(TOOLS_MAPS_DIR, "db-clouds.json");
    if (!fs.existsSync(cloudsFile)) return {};
    try {
      cloudsCache = JSON.parse(fs.readFileSync(cloudsFile, "utf8")) as Record<string, unknown>;
    } catch {
      cloudsCache = {};
    }
    return cloudsCache;
  };

  const defaultRepoDataDir = path.resolve(TOOLS_MAPS_DIR, "../../data");
  const isProdRepoContext = () =>
    !process.env.VITEST &&
    process.env.NODE_ENV !== "test" &&
    path.resolve(dataDir) === defaultRepoDataDir;

  const syncUserPointsFile = () => {
    // Skip tracked fixture file sync under tests, :memory:, or isolated temp test dirs
    if (!isProdRepoContext()) {
      return;
    }
    try {
      const all = db.listJsonSettingsByPrefix<MapPointGeometryRecord>("map_point_geometry:");
      const out: Record<string, MapPointGeometryRecord> = {};
      for (const item of all) {
        out[item.value.slug] = item.value;
      }
      fs.mkdirSync(TOOLS_MAPS_DIR, { recursive: true });
      fs.writeFileSync(path.join(TOOLS_MAPS_DIR, "user-points.json"), JSON.stringify(out, null, 2), "utf8");
    } catch {
      // ignore read-only tools dir in constrained test sandboxes
    }
  };

  const syncCatalogJson = (
    slug: string,
    fittedMatrix: AffineMatrix | null,
    shapes: Array<{
      id: string;
      label: string;
      kind: "hardpoint" | "bomb_site" | "control_zone" | "spawn";
      shape: "polygon" | "circle" | "rect";
      polygon: Array<{ x: number; z: number }>;
      center?: { x: number; z: number };
      widthM?: number;
      depthM?: number;
    }>,
  ): boolean => {
    if (!isProdRepoContext()) return false;
    const catalogPath = path.resolve(TOOLS_MAPS_DIR, "../../packages/codm-maps/src/catalog.json");
    if (!fs.existsSync(catalogPath)) return false;
    try {
      const catalogAll = JSON.parse(fs.readFileSync(catalogPath, "utf8")) as {
        maps: Array<{
          slug: string;
          tacticalMapMatrix?: AffineMatrix;
          objectives: Array<Record<string, unknown> & { label: string; kind: string }>;
        }>;
      };
      const idx = catalogAll.maps.findIndex((m) => m.slug === slug);
      if (idx < 0) return false;
      const cur = catalogAll.maps[idx];
      const prevByLabel = new Map(cur.objectives.map((o) => [String(o.label).toUpperCase(), o]));
      const nonSpawnShapes = shapes.filter((s) => s.kind !== "spawn" && s.polygon.length >= 3);
      if (nonSpawnShapes.length === 0) return false;
      const updatedObjs = nonSpawnShapes.map((s) => {
        const prev = prevByLabel.get(s.label.toUpperCase());
        const xs = s.polygon.map((p) => p.x);
        const zs = s.polygon.map((p) => p.z);
        const cx = s.center?.x ?? Math.round(((Math.min(...xs) + Math.max(...xs)) / 2) * 100) / 100;
        const cz = s.center?.z ?? Math.round(((Math.min(...zs) + Math.max(...zs)) / 2) * 100) / 100;
        return {
          id: s.label.toLowerCase().replace(/\s+/g, "-"),
          label: s.label,
          kind: s.kind,
          x: cx,
          z: cz,
          ...(s.shape === "rect" && s.widthM && s.depthM ? { widthM: s.widthM, depthM: s.depthM } : {}),
          ...(prev?.yMin !== undefined ? { yMin: prev.yMin } : {}),
          ...(prev?.yMax !== undefined ? { yMax: prev.yMax } : {}),
          ...(prev?.marginM !== undefined ? { marginM: prev.marginM } : {}),
          shape: "polygon",
          polygon: s.polygon,
        };
      });
      const existingSpawns = cur.objectives.filter((o) => o.kind === "spawn");
      catalogAll.maps[idx] = {
        ...cur,
        ...(fittedMatrix ? { tacticalMapMatrix: fittedMatrix } : {}),
        objectives: [...updatedObjs, ...existingSpawns],
      };
      fs.writeFileSync(catalogPath, JSON.stringify(catalogAll, null, 2) + "\n", "utf8");
      return true;
    } catch {
      return false;
    }
  };

  let rebuildInFlight: Promise<{ ok: boolean; mapsUpdated: number; durationMs: number; error?: string }> | null = null;

  fastify.post("/api/maps/rebuild-clouds", async (_request, reply) => {
    if (!isProdRepoContext()) {
      return reply.code(200).send({ ok: true, mapsUpdated: 0, durationMs: 0, skipped: true });
    }
    const extractScript = path.join(TOOLS_MAPS_DIR, "extract_db_geometry.mjs");
    if (!fs.existsSync(extractScript)) {
      return reply.code(404).send({ ok: false, error: "extract_db_geometry.mjs not found" });
    }
    if (!rebuildInFlight) {
      const start = Date.now();
      rebuildInFlight = new Promise<{
        ok: boolean;
        mapsUpdated: number;
        durationMs: number;
        error?: string;
      }>((resolve) => {
        execFile(
          process.execPath,
          [extractScript],
          { cwd: path.resolve(TOOLS_MAPS_DIR, "../.."), timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
          (err) => {
            if (err) {
              resolve({
                ok: false,
                mapsUpdated: 0,
                durationMs: Date.now() - start,
                error: err.message,
              });
              return;
            }
            cloudsCache = null;
            const loaded = loadCloudsCache();
            resolve({
              ok: true,
              mapsUpdated: Object.keys(loaded).length,
              durationMs: Date.now() - start,
            });
          },
        );
      }).finally(() => {
        rebuildInFlight = null;
      });
    }
    const pending = rebuildInFlight;
    if (!pending) {
      return reply.code(500).send({ ok: false, error: "Rebuild task failed to initialize" });
    }
    const result = await pending;
    return reply.code(result.ok ? 200 : 500).send(result);
  });

  fastify.get("/api/maps/v1/export.zip", async (_request, reply) => {
    const v1Dir = path.join(BLUEPRINTS_DIR, "v1");
    const entries: Array<{ name: string; data: Buffer }> = [];
    for (const slug of COMPETITIVE_2026_MAP_SLUGS) {
      const pngPath = path.join(v1Dir, `${slug}.png`);
      if (fs.existsSync(pngPath)) {
        entries.push({ name: `${slug}.png`, data: fs.readFileSync(pngPath) });
      }
    }
    entries.push({
      name: "README.txt",
      data: Buffer.from(
        [
          "CODM Tactical Analytics - Version 1 (1:1 Clean Architectural Map Pool)",
          "Maps included: 13 competitive maps from the 2026 Championship Scrim Pool.",
          "Resolution: 2000x2000 PNG, uniform 1:1 isotropic world scale, zero watermarks or callouts.",
          "How to mark points:",
          "  Option A: Use the in-app V1 Point & Polygon Drawer Studio.",
          "  Option B: Draw P1-P5 / A-B outlines directly onto any PNG and upload it back in the Studio.",
        ].join("\n"),
        "utf8",
      ),
    });
    const zipBuf = buildStoreZip(entries);
    return reply
      .header("Content-Type", "application/zip")
      .header("Content-Disposition", 'attachment; filename="codm-2026-pool-v1-maps.zip"')
      .send(zipBuf);
  });

  fastify.get("/api/maps/point-geometry", async () => {
    const rows = db.listJsonSettingsByPrefix<MapPointGeometryRecord>("map_point_geometry:");
    const records: Record<string, MapPointGeometryRecord> = {};
    for (const r of rows) {
      records[r.value.slug] = r.value;
    }
    return { records };
  });

  fastify.get<{ Params: { slug: string } }>("/api/maps/:slug/point-geometry", async (request, reply) => {
    const slug = request.params.slug.trim().toLowerCase();
    const mapEntry = getTacticalMapById(slug);
    if (!mapEntry) {
      return reply.code(404).send({ error: "Unknown map slug" });
    }
    const existing = db.getJsonSetting<MapPointGeometryRecord>(`map_point_geometry:${mapEntry.slug}`);
    return {
      record: existing ?? {
        slug: mapEntry.slug,
        shapes: [],
        pins: [],
        externalDrawnFilename: null,
        notes: null,
        updatedAt: 0,
      },
    };
  });

  fastify.put<{ Params: { slug: string } }>("/api/maps/:slug/point-geometry", async (request, reply) => {
    const slug = request.params.slug.trim().toLowerCase();
    const mapEntry = getTacticalMapById(slug);
    if (!mapEntry) {
      return reply.code(404).send({ error: "Unknown map slug" });
    }
    const body = pointGeometryBodySchema.parse(request.body ?? {});
    const prev = db.getJsonSetting<MapPointGeometryRecord>(`map_point_geometry:${mapEntry.slug}`);
    const fittedMatrix =
      body.fittedMatrix !== undefined ? body.fittedMatrix : (prev?.fittedMatrix ?? null);
    const smoothWarpAnchors =
      body.smoothWarpAnchors !== undefined ? body.smoothWarpAnchors : (prev?.smoothWarpAnchors ?? []);
    const useLocalWarp =
      body.useLocalWarp !== undefined ? body.useLocalWarp : (prev?.useLocalWarp ?? true);

    const next: MapPointGeometryRecord = {
      slug: mapEntry.slug,
      shapes: body.shapes,
      pins: body.pins !== undefined ? body.pins : (prev?.pins ?? []),
      fittedMatrix,
      smoothWarpAnchors,
      useLocalWarp,
      externalDrawnFilename: prev?.externalDrawnFilename ?? null,
      notes: body.notes !== undefined ? body.notes : (prev?.notes ?? null),
      updatedAt: Date.now(),
    };
    db.setJsonSetting(`map_point_geometry:${mapEntry.slug}`, next);
    syncUserPointsFile();

    let updatedCalibrations = 0;
    let clearedAnalyticsCache = 0;
    let catalogSynced = false;
    if (body.applyToReplays) {
      const targetMatrix =
        fittedMatrix ?? mapEntry.tacticalMapMatrix ?? mapEntry.blueprintMatrix ?? mapEntry.worldToSvgMatrix;
      const det = targetMatrix[0] * targetMatrix[4] - targetMatrix[1] * targetMatrix[3];
      const zoneOverrides = body.shapes
        .filter((s) => s.kind !== "spawn" && s.polygon.length >= 3)
        .slice(0, 20)
        .map((s) => {
          const xs = s.polygon.map((p) => p.x);
          const zs = s.polygon.map((p) => p.z);
          const minX = Math.min(...xs);
          const maxX = Math.max(...xs);
          const minZ = Math.min(...zs);
          const maxZ = Math.max(...zs);
          const cx = s.center?.x ?? (minX + maxX) / 2;
          const cz = s.center?.z ?? (minZ + maxZ) / 2;
          const hpMatch = s.label.match(/^P(\d+)$/i);
          const overrideId = hpMatch ? `hp-${hpMatch[1]}` : s.id;
          return {
            id: overrideId,
            label: s.label,
            x: Math.round(cx * 100) / 100,
            z: Math.round(cz * 100) / 100,
            widthM: Math.max(2, Math.min(40, Math.round((maxX - minX) * 100) / 100)),
            depthM: Math.max(2, Math.min(40, Math.round((maxZ - minZ) * 100) / 100)),
            shape: s.shape,
            polygon: s.polygon,
            ...(s.pixelPolygon ? { pixelPolygon: s.pixelPolygon } : {}),
          };
        });

      const allIds = Array.from(
        new Set([String(mapEntry.mapId), ...(mapEntry.alternateMapIds ?? []).map(String)]),
      );
      for (const idStr of allIds) {
        const existingCal = db.getMapCalibration(idStr);
        db.upsertMapCalibration({
          mapId: idStr,
          mode: "tactical",
          worldToPixel: targetMatrix,
          reflectZ: det < 0,
          p1: existingCal?.p1 ?? null,
          p2: existingCal?.p2 ?? null,
          w1: existingCal?.w1 ?? null,
          w2: existingCal?.w2 ?? null,
          imageFilename: existingCal?.imageFilename ?? null,
          notes: existingCal?.notes ?? null,
          transform: {
            presetSlug: mapEntry.slug,
            imageStyle: "tactical",
            opacity: existingCal?.transform?.opacity ?? 0.92,
            contrast: existingCal?.transform?.contrast ?? 1.08,
            mirrorX: false,
            mirrorReplayX: false,
            useLocalWarp,
            smoothWarpAnchors,
            zoneOverrides,
          },
          updatedAt: Date.now(),
        });
        updatedCalibrations++;
      }
      clearedAnalyticsCache = db.clearReplayAnalyticsCacheByMapIds(
        allIds.map((id) => Number(id)).filter((n) => Number.isFinite(n)),
      );
    }

    if (body.syncCatalog) {
      catalogSynced = syncCatalogJson(mapEntry.slug, fittedMatrix, body.shapes);
    }

    return { record: next, updatedCalibrations, clearedAnalyticsCache, catalogSynced };
  });

  fastify.get<{ Params: { slug: string } }>("/api/maps/:slug/v1-drawn", async (request, reply) => {
    const slug = request.params.slug.trim().toLowerCase();
    const mapEntry = getTacticalMapById(slug);
    if (!mapEntry) {
      return reply.code(404).send({ error: "Unknown map slug" });
    }
    const rec = db.getJsonSetting<MapPointGeometryRecord>(`map_point_geometry:${mapEntry.slug}`);
    if (!rec?.externalDrawnFilename) {
      return reply.code(404).send({ error: "No drawn V1 overlay uploaded yet" });
    }
    const drawnDir = path.join(dataDir, "v1-drawn");
    const targetPath = resolveSafeChildPath(drawnDir, rec.externalDrawnFilename);
    if (!fs.existsSync(targetPath)) {
      return reply.code(404).send({ error: "Drawn overlay missing on disk" });
    }
    return reply
      .header("Content-Type", mimeFromFilename(rec.externalDrawnFilename))
      .send(fs.readFileSync(targetPath));
  });

  fastify.post<{ Params: { slug: string } }>("/api/maps/:slug/v1-drawn", async (request, reply) => {
    const slug = request.params.slug.trim().toLowerCase();
    const mapEntry = getTacticalMapById(slug);
    if (!mapEntry) {
      return reply.code(404).send({ error: "Unknown map slug" });
    }
    let buf: Buffer | null = null;
    if (request.isMultipart()) {
      for await (const part of request.parts()) {
        if (part.type === "file") {
          buf = await part.toBuffer();
        }
      }
    } else if (Buffer.isBuffer(request.body)) {
      buf = request.body;
    } else if (request.body instanceof Uint8Array) {
      buf = Buffer.from(request.body);
    }
    if (!buf || buf.byteLength === 0) {
      return reply.code(400).send({ error: "Missing image payload" });
    }
    const detected = detectImageType(buf);
    if (!detected) {
      return reply.code(400).send({ error: "Unsupported image format; expected PNG, JPEG, or WEBP" });
    }
    const drawnDir = path.join(dataDir, "v1-drawn");
    fs.mkdirSync(drawnDir, { recursive: true });
    const filename = `${mapEntry.slug}.${detected.ext}`;
    const targetPath = resolveSafeChildPath(drawnDir, filename);
    fs.writeFileSync(targetPath, buf);

    const prev = db.getJsonSetting<MapPointGeometryRecord>(`map_point_geometry:${mapEntry.slug}`);
    const next: MapPointGeometryRecord = {
      slug: mapEntry.slug,
      shapes: prev?.shapes ?? [],
      ...(prev?.pins ? { pins: prev.pins } : {}),
      ...(prev?.fittedMatrix !== undefined ? { fittedMatrix: prev.fittedMatrix } : {}),
      ...(prev?.smoothWarpAnchors ? { smoothWarpAnchors: prev.smoothWarpAnchors } : {}),
      ...(prev?.useLocalWarp !== undefined ? { useLocalWarp: prev.useLocalWarp } : {}),
      externalDrawnFilename: filename,
      notes: prev?.notes ?? null,
      updatedAt: Date.now(),
    };
    db.setJsonSetting(`map_point_geometry:${mapEntry.slug}`, next);
    syncUserPointsFile();
    return reply.code(201).send({
      slug: mapEntry.slug,
      imageUrl: `/api/maps/${mapEntry.slug}/v1-drawn`,
      record: next,
    });
  });

  fastify.get<{ Params: { slug: string } }>("/api/maps/:slug/guide-cloud", async (request, reply) => {
    const slug = request.params.slug.trim().toLowerCase();
    const mapEntry = getTacticalMapById(slug);
    if (!mapEntry) {
      return reply.code(404).send({ error: "Unknown map slug" });
    }
    const clouds = loadCloudsCache();
    const raw = clouds[mapEntry.slug] as
      | {
          pts?: Array<[number, number, number]>;
          hills?: Record<string, Array<[number, number]>>;
          hillPolygons?: Record<string, Array<[number, number]>>;
          steppingSamples?: Record<
            string,
            {
              center?: [number, number];
              inSolo: Array<[number, number]>;
              outEmpty: Array<[number, number]>;
            }
          >;
          plants?: Array<[string, number, number]>;
          bombPickups?: Array<[number, number, number]>;
          r1Spawns?: Record<string, Array<[number, number]>>;
          spawns?: Record<string, Array<[number, number]>>;
          kills?: Array<[number, number]>;
        }
      | undefined;
    if (!raw) {
      return {
        slug: mapEntry.slug,
        hasTelemetry: false,
        pts: [],
        hills: [],
        plants: [],
        spawns: [],
        anchors: [],
      };
    }
    const ptsAll = raw.pts ?? [];
    const stride = Math.max(1, Math.floor(ptsAll.length / 2200));
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < ptsAll.length; i += stride) {
      pts.push([ptsAll[i][0], ptsAll[i][2]]);
    }
    const anchors: Array<{
      label: string;
      kind: "hardpoint" | "bomb_site" | "control_zone" | "spawn";
      x: number;
      z: number;
      polygon?: Array<[number, number]>;
    }> = [];
    const hills: Array<{ label: string; x: number; z: number; polygon?: Array<[number, number]> }> = [];
    for (const [lbl, coords] of Object.entries(raw.hills ?? {})) {
      if (!coords.length) continue;
      const poly = raw.hillPolygons?.[lbl];
      const stepCenter = raw.steppingSamples?.[lbl]?.center;
      let mx = Math.round((coords.reduce((a, c) => a + c[0], 0) / coords.length) * 100) / 100;
      let mz = Math.round((coords.reduce((a, c) => a + c[1], 0) / coords.length) * 100) / 100;
      if (stepCenter && stepCenter.length === 2) {
        mx = stepCenter[0];
        mz = stepCenter[1];
      } else if (poly && poly.length >= 4) {
        const pxs = poly.map((p) => p[0]);
        const pzs = poly.map((p) => p[1]);
        mx = Math.round(((Math.min(...pxs) + Math.max(...pxs)) / 2) * 100) / 100;
        mz = Math.round(((Math.min(...pzs) + Math.max(...pzs)) / 2) * 100) / 100;
      }
      hills.push({ label: lbl, x: mx, z: mz, ...(poly && poly.length >= 4 ? { polygon: poly } : {}) });
      anchors.push({ label: lbl, kind: "hardpoint", x: mx, z: mz, ...(poly && poly.length >= 4 ? { polygon: poly } : {}) });
    }

    const rawPlants = raw.plants ?? [];
    const plants = rawPlants.slice(0, 60).map(([site, x, z]) => ({ site, x, z }));
    // Split S&D bomb plants into up to 2 spatial clusters and match to catalog Site A / Site B
    const bombCatalog = mapEntry.objectives.filter((o) => o.kind === "bomb_site");
    if (rawPlants.length >= 1) {
      const p0 = [rawPlants[0][1], rawPlants[0][2]];
      let farthest = p0;
      let maxD = 0;
      for (const [, x, z] of rawPlants) {
        const d = Math.hypot(x - p0[0], z - p0[1]);
        if (d > maxD) {
          maxD = d;
          farthest = [x, z];
        }
      }
      const clusters: Array<Array<[number, number]>> = maxD >= 18 ? [[], []] : [[]];
      for (const [, x, z] of rawPlants) {
        if (clusters.length === 1) {
          clusters[0].push([x, z]);
        } else {
          const d0 = Math.hypot(x - p0[0], z - p0[1]);
          const d1 = Math.hypot(x - farthest[0], z - farthest[1]);
          clusters[d0 <= d1 ? 0 : 1].push([x, z]);
        }
      }
      const clusterCenters = clusters
        .filter((c) => c.length > 0)
        .map((c) => ({
          x: Math.round((c.reduce((a, p) => a + p[0], 0) / c.length) * 100) / 100,
          z: Math.round((c.reduce((a, p) => a + p[1], 0) / c.length) * 100) / 100,
        }));
      const usedLabels = new Set<string>();
      for (const cc of clusterCenters) {
        let bestLabel = usedLabels.has("Site A") ? "Site B" : "Site A";
        if (bombCatalog.length >= 2) {
          const candidates = bombCatalog
            .map((b) => ({
              label: b.label.startsWith("Site") ? b.label : `Site ${b.label}`,
              d: Math.hypot(cc.x - b.x, cc.z - b.z),
            }))
            .filter((item) => !usedLabels.has(item.label))
            .sort((a, b) => a.d - b.d);
          if (candidates[0]) bestLabel = candidates[0].label;
        }
        usedLabels.add(bestLabel);
        const sitePts = clusters.find((c) => {
          const cx = c.reduce((a, p) => a + p[0], 0) / c.length;
          const cz = c.reduce((a, p) => a + p[1], 0) / c.length;
          return Math.hypot(cx - cc.x, cz - cc.z) < 0.1;
        }) ?? [[cc.x, cc.z]];
        const sxs = sitePts.map((p) => p[0]);
        const szs = sitePts.map((p) => p[1]);
        const pad = 4.2;
        const bx0 = Math.round((Math.min(...sxs) - pad) * 100) / 100;
        const bx1 = Math.round((Math.max(...sxs) + pad) * 100) / 100;
        const bz0 = Math.round((Math.min(...szs) - pad) * 100) / 100;
        const bz1 = Math.round((Math.max(...szs) + pad) * 100) / 100;
        const sitePoly: Array<[number, number]> = [
          [bx0, bz1],
          [bx1, bz1],
          [bx1, bz0],
          [bx0, bz0],
        ];
        anchors.push({ label: bestLabel, kind: "bomb_site", x: cc.x, z: cc.z, polygon: sitePoly });
      }
    }

    const r1SpawnsMap = raw.r1Spawns ?? {};
    const spawns: Array<{ team: string; x: number; z: number }> = [];
    for (const [team, coords] of Object.entries(raw.spawns ?? {})) {
      for (const c of coords.slice(0, 40)) {
        spawns.push({ team, x: c[0], z: c[1] });
      }
    }
    const r1Centroids: Array<{ team: string; x: number; z: number }> = [];
    for (const [team, coords] of Object.entries(r1SpawnsMap)) {
      if (!coords.length) continue;
      r1Centroids.push({
        team,
        x: Math.round((coords.reduce((a, c) => a + c[0], 0) / coords.length) * 100) / 100,
        z: Math.round((coords.reduce((a, c) => a + c[1], 0) / coords.length) * 100) / 100,
      });
    }
    if (r1Centroids.length >= 2) {
      let atkTeam = "1";
      const pickups = raw.bombPickups ?? [];
      if (pickups.length > 0) {
        const px = pickups.reduce((a, b) => a + b[1], 0) / pickups.length;
        const pz = pickups.reduce((a, b) => a + b[2], 0) / pickups.length;
        const sortedByPickup = [...r1Centroids].sort(
          (a, b) => Math.hypot(a.x - px, a.z - pz) - Math.hypot(b.x - px, b.z - pz),
        );
        atkTeam = sortedByPickup[0].team;
      } else {
        const spawnObjs = mapEntry.objectives.filter((o) => o.kind === "spawn");
        const atkObj = spawnObjs.find((o) => /atk|attack|t1/i.test(o.label));
        if (atkObj) {
          const sortedByObj = [...r1Centroids].sort(
            (a, b) => Math.hypot(a.x - atkObj.x, a.z - atkObj.z) - Math.hypot(b.x - atkObj.x, b.z - atkObj.z),
          );
          atkTeam = sortedByObj[0].team;
        }
      }
      for (const rc of r1Centroids) {
        anchors.push({
          label: rc.team === atkTeam ? "ATK Spawn" : "DEF Spawn",
          kind: "spawn",
          x: rc.x,
          z: rc.z,
        });
      }
    }

    return {
      slug: mapEntry.slug,
      hasTelemetry: true,
      pts,
      hills,
      plants,
      spawns,
      anchors,
      ...(raw.steppingSamples ? { steppingSamples: raw.steppingSamples } : {}),
    };
  });

  fastify.get<{ Params: { filename: string } }>("/maps/:filename", async (request, reply) => {
    const base = path.basename(request.params.filename);
    if (!/^[a-z0-9_-]+\.png$/i.test(base)) {
      return reply.code(400).send({ error: "Invalid blueprint filename" });
    }
    let targetPath = path.join(BLUEPRINTS_DIR, base);
    if (!fs.existsSync(targetPath)) {
      const stem = base.replace(/\.png$/i, "");
      const resolved = getTacticalMapById(stem);
      if (resolved) {
        targetPath = path.join(BLUEPRINTS_DIR, `${resolved.slug}.png`);
      }
    }
    if (!fs.existsSync(targetPath)) {
      return reply.code(404).send({ error: "Blueprint image not found" });
    }
    return reply.header("Content-Type", "image/png").send(fs.readFileSync(targetPath));
  });

  fastify.get("/api/maps", async () => {
    const catalog = listTacticalMaps();
    const calibrations = db.listMapCalibrations();
    const customNames = db.getMapCustomNames();
    const calByMapId = new Map(calibrations.map((c) => [c.mapId, c]));

    const maps = catalog.map((m) => {
      const cal = calByMapId.get(String(m.mapId)) ?? calByMapId.get(m.slug) ?? null;
      return {
        ...m,
        displayName: customNames.get(m.mapId) ?? m.displayName,
        calibration: cal,
        userImageUrl: cal?.imageFilename ? `/api/maps/${m.mapId}/image` : null,
      };
    });

    return {
      maps,
      calibrations,
      customNames: Object.fromEntries(customNames.entries()),
    };
  });

  fastify.patch<{ Params: { mapId: string } }>("/api/maps/:mapId", async (request, reply) => {
    const idNum = Number(request.params.mapId);
    if (!Number.isInteger(idNum) || idNum <= 0) {
      return reply.code(400).send({ error: "Invalid numeric mapId" });
    }
    const body = z
      .object({ displayName: z.string().trim().max(80).nullable() })
      .parse(request.body ?? {});
    db.setMapCustomName(idNum, body.displayName ?? null);
    return {
      mapId: idNum,
      displayName: body.displayName?.trim() || getTacticalMapById(idNum)?.displayName || `Map #${idNum}`,
    };
  });

  fastify.get<{ Params: { mapId: string } }>("/api/maps/:mapId", async (request, reply) => {
    const { mapId } = request.params;
    if (!isValidMapId(mapId)) {
      return reply.code(400).send({ error: "Invalid mapId" });
    }
    const tacticalMap = getTacticalMapById(mapId) ?? null;
    const calibration =
      db.getMapCalibration(mapId) ??
      (tacticalMap ? db.getMapCalibration(String(tacticalMap.mapId)) : null);

    if (!tacticalMap && !calibration) {
      return reply.code(404).send({ error: "Map not found" });
    }

    return {
      map: tacticalMap,
      calibration,
      userImageUrl: calibration?.imageFilename ? `/api/maps/${mapId}/image` : null,
    };
  });

  fastify.get<{ Params: { mapId: string } }>("/api/maps/:mapId/image", async (request, reply) => {
    const { mapId } = request.params;
    if (!isValidMapId(mapId)) {
      return reply.code(400).send({ error: "Invalid mapId" });
    }

    const tacticalMap = getTacticalMapById(mapId);
    const cal =
      db.getMapCalibration(mapId) ??
      (tacticalMap ? db.getMapCalibration(String(tacticalMap.mapId)) : null);
    if (!cal?.imageFilename) {
      return reply.code(404).send({ error: "No local user map image configured for this map" });
    }

    let targetPath: string;
    try {
      targetPath = resolveSafeChildPath(userMapsDir, cal.imageFilename);
    } catch {
      return reply.code(400).send({ error: "Invalid image filename" });
    }

    if (!fs.existsSync(targetPath)) {
      return reply.code(404).send({ error: "User map image file missing on disk" });
    }

    const bytes = fs.readFileSync(targetPath);
    return reply
      .header("Content-Type", mimeFromFilename(cal.imageFilename))
      .send(bytes);
  });

  fastify.post<{ Params: { mapId: string } }>("/api/maps/:mapId/image", async (request, reply) => {
    const { mapId } = request.params;
    if (!isValidMapId(mapId)) {
      return reply.code(400).send({ error: "Invalid mapId" });
    }

    let buf: Buffer | null = null;
    if (request.isMultipart()) {
      for await (const part of request.parts()) {
        if (part.type === "file") {
          buf = await part.toBuffer();
        }
      }
    } else if (Buffer.isBuffer(request.body)) {
      buf = request.body;
    } else if (request.body instanceof Uint8Array) {
      buf = Buffer.from(request.body);
    }

    if (!buf || buf.byteLength === 0) {
      return reply.code(400).send({ error: "Missing image payload" });
    }

    const detected = detectImageType(buf);
    if (!detected) {
      return reply
        .code(400)
        .send({ error: "Unsupported image format; expected PNG, JPEG, or WEBP" });
    }

    fs.mkdirSync(userMapsDir, { recursive: true });
    const imageFilename = `${mapId}.${detected.ext}`;
    const targetPath = resolveSafeChildPath(userMapsDir, imageFilename);
    fs.writeFileSync(targetPath, buf);

    const existing = db.getMapCalibration(mapId);
    const tacticalMap = getTacticalMapById(mapId);
    const fallbackMatrix: AffineMatrix =
      tacticalMap?.worldToSvgMatrix ?? [1, 0, 0, 0, -1, 0];

    const saved = db.upsertMapCalibration({
      mapId,
      mode: existing?.mode ?? "local_image",
      worldToPixel: existing?.worldToPixel ?? fallbackMatrix,
      reflectZ: existing?.reflectZ ?? true,
      p1: existing?.p1 ?? null,
      p2: existing?.p2 ?? null,
      w1: existing?.w1 ?? null,
      w2: existing?.w2 ?? null,
      imageFilename,
      notes: existing?.notes ?? null,
      updatedAt: Date.now(),
    });

    return reply.code(201).send({
      mapId,
      imageFilename,
      imageUrl: `/api/maps/${mapId}/image`,
      mimeType: detected.mimeType,
      bytes: buf.byteLength,
      calibration: saved,
    });
  });

  fastify.put<{ Params: { mapId: string } }>(
    "/api/maps/:mapId/calibration",
    async (request, reply) => {
      const { mapId } = request.params;
      if (!isValidMapId(mapId)) {
        return reply.code(400).send({ error: "Invalid mapId" });
      }

      const body = calibrationBodySchema.parse(request.body);
      let worldToPixel: AffineMatrix;

      if (body.worldToPixel) {
        worldToPixel = body.worldToPixel;
      } else if (body.w1 && body.w2 && body.p1 && body.p2) {
        try {
          worldToPixel = computeAffineFromTwoPoints(body.w1, body.w2, body.p1, body.p2, {
            reflectZ: body.reflectZ,
          });
        } catch (err) {
          return reply.code(400).send({
            error: err instanceof Error ? err.message : "Invalid two-point calibration input",
          });
        }
      } else {
        return reply.code(400).send({
          error: "Provide either worldToPixel (6 numbers) or both world/pixel point pairs (w1, w2, p1, p2)",
        });
      }

      const det = worldToPixel[0] * worldToPixel[4] - worldToPixel[1] * worldToPixel[3];
      if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) {
        return reply.code(400).send({
          error: "Singular worldToPixel affine matrix (determinant must be non-zero)",
        });
      }

      let safeImageFilename: string | null = body.imageFilename ?? null;
      if (safeImageFilename) {
        try {
          resolveSafeChildPath(userMapsDir, safeImageFilename);
        } catch {
          return reply.code(400).send({ error: "Invalid imageFilename" });
        }
      }

      const existing = db.getMapCalibration(mapId);
      const record: MapCalibrationRecord = {
        mapId,
        mode: body.mode,
        worldToPixel,
        reflectZ: body.reflectZ,
        p1: body.p1 ?? existing?.p1 ?? null,
        p2: body.p2 ?? existing?.p2 ?? null,
        w1: body.w1 ?? existing?.w1 ?? null,
        w2: body.w2 ?? existing?.w2 ?? null,
        imageFilename: safeImageFilename ?? existing?.imageFilename ?? null,
        notes: body.notes !== undefined ? body.notes : (existing?.notes ?? null),
        transform: body.transform !== undefined ? body.transform : (existing?.transform ?? null),
        updatedAt: Date.now(),
      };

      const saved = db.upsertMapCalibration(record);
      return { calibration: saved };
    },
  );

  const proofsDir = path.join(dataDir, "calibration-proofs");

  function findProofFileForMap(mapId: string): string | null {
    if (!fs.existsSync(proofsDir)) return null;
    const files = fs.readdirSync(proofsDir).filter((f) => f.startsWith("proof_") && f.endsWith(".json"));
    for (const file of files) {
      const fullPath = path.join(proofsDir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as { mapId?: string | number };
        if (String(parsed.mapId) === String(mapId)) {
          return fullPath;
        }
      } catch {
        // Ignore malformed proof files
      }
    }
    return null;
  }

  fastify.get<{ Params: { mapId: string } }>(
    "/api/maps/:mapId/proof",
    async (request, reply) => {
      const { mapId } = request.params;
      if (!isValidMapId(mapId)) {
        return reply.code(400).send({ error: "Invalid mapId" });
      }
      const proofPath = findProofFileForMap(mapId);
      if (!proofPath) {
        return reply.code(404).send({ error: "No VOD calibration proof found for this map" });
      }
      const raw = JSON.parse(fs.readFileSync(proofPath, "utf8")) as Record<string, unknown>;
      return { proof: raw };
    },
  );

  fastify.get<{ Params: { mapId: string } }>(
    "/api/maps/:mapId/proof/minimap.png",
    async (request, reply) => {
      const { mapId } = request.params;
      if (!isValidMapId(mapId)) {
        return reply.code(400).send({ error: "Invalid mapId" });
      }
      const proofPath = findProofFileForMap(mapId);
      if (!proofPath) {
        return reply.code(404).send({ error: "No VOD calibration proof found for this map" });
      }
      const parsed = JSON.parse(fs.readFileSync(proofPath, "utf8")) as { slug?: string };
      const slug = typeof parsed.slug === "string" ? parsed.slug.replace(/[^a-z0-9_-]/gi, "") : "";
      if (!slug) {
        return reply.code(404).send({ error: "Invalid proof slug" });
      }
      const pngPath = path.join(proofsDir, `minimap_${slug}_clean.png`);
      if (!fs.existsSync(pngPath)) {
        return reply.code(404).send({ error: "Clean minimap proof PNG not found" });
      }
      reply.type("image/png");
      return fs.readFileSync(pngPath);
    },
  );
};
