import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { computeAffineFromTwoPoints, type AffineMatrix } from "@codm/analytics";
import { getTacticalMapById, listTacticalMaps } from "@codm/maps";
import type { AppDatabase } from "../db.js";
import {
  detectImageType,
  isValidMapId,
  resolveSafeChildPath,
} from "../services/replay-ingest.js";
import type { MapCalibrationRecord } from "../types.js";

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
});

const calibrationBodySchema = z.object({
  mode: z.enum(["svg", "local_image", "blueprint", "tactical", "ingame"]),
  worldToPixel: z
    .tuple([
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
    ])
    .optional(),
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
      imageStyle: z.enum(["tactical", "ingame", "blueprint", "custom"]).nullable().optional(),
      opacity: z.number().min(0.1).max(1.0).optional(),
      contrast: z.number().min(0.5).max(2.0).optional(),
      mirrorX: z.boolean().optional(),
      zoneOverrides: z.array(zoneOverrideSchema).max(20).optional(),
    })
    .nullable()
    .optional(),
});

const BLUEPRINTS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../web/public/maps",
);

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
      if (style !== "tactical" && style !== "ingame") {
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
    const calByMapId = new Map(calibrations.map((c) => [c.mapId, c]));

    const maps = catalog.map((m) => {
      const cal = calByMapId.get(String(m.mapId)) ?? calByMapId.get(m.slug) ?? null;
      return {
        ...m,
        calibration: cal,
        userImageUrl: cal?.imageFilename ? `/api/maps/${m.mapId}/image` : null,
      };
    });

    return { maps, calibrations };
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
};
