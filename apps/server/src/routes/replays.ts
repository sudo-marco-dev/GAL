import crypto from "node:crypto";
import fs from "node:fs";
import zlib from "node:zlib";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  mergePovReplays,
  parseReplay,
  ReplayDecodeError,
  type MatchReplayV1,
  type ReplayRegion,
} from "@codm/replay-parser";
import type { AppDatabase } from "../db.js";
import {
  ANALYTICS_CACHE_SCHEMA_VERSION,
  computeReplayAnalyticsSnapshot,
} from "../services/analytics-cache.js";
import { saveCrepFile } from "../services/crep-store.js";
import { parseBuffersParallel } from "../services/parse-worker.js";
import {
  buildReplaySummary,
  computeSha256Hex,
  ingestParsedReplay,
  ingestReplayBuffer,
  sanitizeFilename,
} from "../services/replay-ingest.js";
import type { ExportBundleV1, ReplaySummary } from "../types.js";
import path from "node:path";

export interface ReplaysRouteDeps {
  db: AppDatabase;
  dataDir: string;
}

const listQuerySchema = z.object({
  scrimId: z.string().min(1).optional(),
  teamTag: z.string().trim().min(1).optional(),
  mode: z.enum(["hardpoint", "snd", "control", "training", "unknown"]).optional(),
  roomType: z.enum(["custom", "ranked", "training", "all"]).optional(),
  mapId: z.coerce.number().int().optional(),
  includeTraining: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => (v === undefined ? true : v === "true" || v === "1")),
  includeFlagged: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === "true" || v === "1"),
  onlyFlagged: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === "true" || v === "1"),
});

const patchReplaySchema = z.object({
  scrimId: z.string().min(1).nullable().optional(),
  teamTag: z.string().trim().max(80).nullable().optional(),
  mapName: z.string().min(1).max(200).optional(),
  notes: z.string().max(4000).nullable().optional(),
  flagOverride: z.enum(["keep", "flagged"]).nullable().optional(),
});

const mergePovJsonSchema = z.object({
  secondaryReplayId: z.string().min(1),
});

const importBundleSchema = z.object({
  version: z.literal(1),
  exportedAt: z.number().optional(),
  scrims: z.array(z.any()).optional().default([]),
  replays: z.array(z.any()).optional().default([]),
  replayPovs: z.array(z.any()).optional().default([]),
  playerAliases: z.array(z.any()).optional().default([]),
  mapCalibrations: z.array(z.any()).optional().default([]),
  annotations: z.array(z.any()).optional().default([]),
  sessionReviews: z.array(z.any()).optional().default([]),
});

function parseRegionOption(raw: unknown): ReplayRegion | undefined {
  if (raw === "garena" || raw === "global") return raw;
  return undefined;
}

async function readBinaryPayload(
  request: {
    isMultipart(): boolean;
    parts(): AsyncIterableIterator<
      | { type: "file"; filename?: string; toBuffer(): Promise<Buffer> }
      | { type: "field"; fieldname: string; value: unknown }
    >;
    body: unknown;
    headers: Record<string, unknown>;
    query: unknown;
  },
): Promise<{
  buffer: Uint8Array;
  filename?: string;
  fields: Record<string, string>;
}> {
  const fields: Record<string, string> = {};
  const queryObj = (request.query && typeof request.query === "object"
    ? request.query
    : {}) as Record<string, unknown>;

  for (const key of ["filename", "scrimId", "teamTag", "region", "packageName", "notes"]) {
    const val = queryObj[key];
    if (typeof val === "string" && val.length > 0) {
      fields[key] = val;
    }
  }

  const headerFilename = request.headers["x-filename"];
  if (typeof headerFilename === "string" && headerFilename.length > 0 && !fields.filename) {
    fields.filename = headerFilename;
  }

  if (request.isMultipart()) {
    let fileBuf: Buffer | null = null;
    let filename: string | undefined;

    for await (const part of request.parts()) {
      if (part.type === "file") {
        filename = part.filename;
        fileBuf = await part.toBuffer();
      } else if (part.type === "field") {
        fields[part.fieldname] = String(part.value ?? "");
      }
    }

    if (!fileBuf) {
      throw new ReplayDecodeError("Missing file part in multipart upload", "MISSING_FILE");
    }

    return {
      buffer: new Uint8Array(fileBuf.buffer, fileBuf.byteOffset, fileBuf.byteLength),
      filename: filename ?? fields.filename,
      fields,
    };
  }

  if (Buffer.isBuffer(request.body)) {
    const buf = request.body;
    return {
      buffer: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      filename: fields.filename,
      fields,
    };
  }

  if (request.body instanceof Uint8Array) {
    return {
      buffer: request.body,
      filename: fields.filename,
      fields,
    };
  }

  throw new ReplayDecodeError(
    "Expected multipart/form-data or application/octet-stream replay payload",
    "INVALID_UPLOAD_BODY",
  );
}

async function readBulkBinaryPayloads(
  request: {
    isMultipart(): boolean;
    parts(): AsyncIterableIterator<
      | { type: "file"; filename?: string; toBuffer(): Promise<Buffer> }
      | { type: "field"; fieldname: string; value: unknown }
    >;
    query: unknown;
  },
): Promise<{
  files: Array<{ buffer: Uint8Array; filename: string }>;
  fields: Record<string, string>;
}> {
  if (!request.isMultipart()) {
    throw new ReplayDecodeError(
      "Expected multipart/form-data payload for bulk replay upload",
      "INVALID_UPLOAD_BODY",
    );
  }

  const fields: Record<string, string> = {};
  const queryObj = (request.query && typeof request.query === "object"
    ? request.query
    : {}) as Record<string, unknown>;

  for (const key of ["scrimId", "teamTag", "region", "packageName", "notes"]) {
    const val = queryObj[key];
    if (typeof val === "string" && val.length > 0) {
      fields[key] = val;
    }
  }

  const files: Array<{ buffer: Uint8Array; filename: string }> = [];
  let index = 0;

  for await (const part of request.parts()) {
    if (part.type === "file") {
      const buf = await part.toBuffer();
      index++;
      files.push({
        buffer: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        filename: part.filename || `replay-${index}.bin`,
      });
    } else if (part.type === "field") {
      fields[part.fieldname] = String(part.value ?? "");
    }
  }

  if (files.length === 0) {
    throw new ReplayDecodeError("Missing file part(s) in bulk multipart upload", "MISSING_FILE");
  }

  return { files, fields };
}

export const replaysRoutes: FastifyPluginAsync<ReplaysRouteDeps> = async (fastify, opts) => {
  const { db, dataDir } = opts;

  fastify.get("/api/replays", async (request) => {
    const query = listQuerySchema.parse(request.query);
    const replays = db.listReplaySummaries({
      scrimId: query.scrimId,
      teamTag: query.teamTag,
      mode: query.mode,
      roomType: query.roomType,
      mapId: query.mapId,
      includeTraining: query.includeTraining,
      includeFlagged: query.includeFlagged,
      onlyFlagged: query.onlyFlagged,
    });
    return { replays, flaggedCount: db.countFlaggedReplays() };
  });

  fastify.get("/api/replays/export", async (): Promise<ExportBundleV1> => {
    return {
      version: 1,
      exportedAt: Date.now(),
      scrims: db.listScrims(),
      replays: db.listAllReplaysFull(),
      replayPovs: db.listReplayPovs(),
      playerAliases: db.listPlayerAliases(),
      mapCalibrations: db.listMapCalibrations(),
      annotations: db.listAnnotations(),
      sessionReviews: db.listSessionReviews(),
    };
  });

  fastify.post("/api/replays/import", async (request, reply) => {
    const bundle = importBundleSchema.parse(request.body);
    db.db.exec("BEGIN");
    try {
      for (const s of bundle.scrims) {
        db.upsertScrim(s);
      }
      for (const r of bundle.replays) {
        const crepPath = saveCrepFile(dataDir, r.meta.id, r.replay);
        db.upsertReplay({ ...r.meta, crepPath }, r.summary, r.replay);
        const snap = computeReplayAnalyticsSnapshot(r.replay);
        db.upsertReplayAnalyticsCache(r.meta.id, ANALYTICS_CACHE_SCHEMA_VERSION, snap.hasHuman, snap);
      }
      for (const p of bundle.replayPovs) {
        db.upsertReplayPov(p);
      }
      for (const a of bundle.playerAliases) {
        db.upsertPlayerAlias(a);
      }
      for (const c of bundle.mapCalibrations) {
        db.upsertMapCalibration(c);
      }
      for (const ann of bundle.annotations) {
        db.upsertAnnotation(ann);
      }
      for (const rev of bundle.sessionReviews) {
        db.upsertSessionReview(rev);
      }
      db.db.exec("COMMIT");
    } catch (err) {
      db.db.exec("ROLLBACK");
      throw err;
    }

    return reply.code(200).send({
      ok: true,
      imported: {
        scrims: bundle.scrims.length,
        replays: bundle.replays.length,
        replayPovs: bundle.replayPovs.length,
        playerAliases: bundle.playerAliases.length,
        mapCalibrations: bundle.mapCalibrations.length,
        annotations: bundle.annotations.length,
        sessionReviews: bundle.sessionReviews.length,
      },
    });
  });

  fastify.get<{ Params: { id: string } }>("/api/replays/:id", async (request, reply) => {
    const rec = db.getReplayFullById(request.params.id);
    if (!rec) {
      return reply.code(404).send({ error: "Replay not found" });
    }
    const body = {
      replay: rec.replay,
      metaRow: rec.meta,
      summary: rec.summary,
      povs: rec.povs,
    };
    const acceptEnc = String(request.headers["accept-encoding"] ?? "");
    if (acceptEnc.includes("gzip")) {
      const jsonStr = JSON.stringify(body);
      if (jsonStr.length > 65_536) {
        const gz = zlib.gzipSync(Buffer.from(jsonStr, "utf8"));
        return reply
          .header("Content-Type", "application/json; charset=utf-8")
          .header("Content-Encoding", "gzip")
          .header("Vary", "Accept-Encoding")
          .send(gz);
      }
    }
    return body;
  });

  fastify.post("/api/replays/upload", async (request, reply) => {
    const payload = await readBinaryPayload(request);
    const scrimId = payload.fields.scrimId || null;
    if (scrimId && !db.getScrimById(scrimId)) {
      return reply.code(400).send({ error: `Unknown scrimId: ${scrimId}` });
    }

    const result = ingestReplayBuffer(db, dataDir, payload.buffer, {
      filename: payload.filename,
      scrimId,
      teamTag: payload.fields.teamTag?.trim() || null,
      region: parseRegionOption(payload.fields.region),
      packageName: payload.fields.packageName || null,
      notes: payload.fields.notes || null,
    });

    if (result.duplicate) {
      return reply.code(200).send({
        duplicate: true,
        id: result.id,
        summary: result.summary,
      });
    }

    return reply.code(201).send({
      duplicate: false,
      merged: Boolean(result.merged),
      id: result.id,
      summary: result.summary,
      replay: result.replay,
    });
  });

  fastify.post("/api/replays/upload-bulk", async (request, reply) => {
    const payload = await readBulkBinaryPayloads(request);
    const scrimId = payload.fields.scrimId || null;
    if (scrimId && !db.getScrimById(scrimId)) {
      return reply.code(400).send({ error: `Unknown scrimId: ${scrimId}` });
    }

    const region = parseRegionOption(payload.fields.region);
    const decodeRegion: ReplayRegion | undefined =
      region ??
      (payload.fields.packageName === "com.activision.callofduty.shooter"
        ? "global"
        : payload.fields.packageName === "com.garena.game.codm"
          ? "garena"
          : undefined);
    const teamTag = payload.fields.teamTag?.trim() || null;
    const packageName = payload.fields.packageName || null;
    const notes = payload.fields.notes || null;

    let imported = 0;
    let merged = 0;
    let duplicates = 0;
    const replays: ReplaySummary[] = [];
    const errors: Array<{ file: string; error: string }> = [];

    const pending: Array<{
      fileIdx: number;
      filename: string;
      buffer: Uint8Array;
      sha256: string;
    }> = [];

    for (let i = 0; i < payload.files.length; i++) {
      const file = payload.files[i];
      const sha256 = computeSha256Hex(file.buffer);
      const existing = db.findReplayBySha256(sha256);
      if (existing) {
        duplicates++;
        replays.push(existing.summary);
      } else {
        pending.push({
          fileIdx: i,
          filename: file.filename,
          buffer: file.buffer,
          sha256,
        });
      }
    }

    if (pending.length > 0) {
      const parsedResults = await parseBuffersParallel(
        pending.map((item, idx) => ({
          id: String(idx),
          buffer: item.buffer,
          region: decodeRegion,
        })),
      );

      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        const parsedRes = parsedResults[i];
        if (!parsedRes?.replay || parsedRes.error) {
          errors.push({
            file: item.filename,
            error: parsedRes?.error ?? "Unknown parse error",
          });
          continue;
        }
        try {
          const result = ingestParsedReplay(db, dataDir, item.buffer, parsedRes.replay, {
            filename: item.filename,
            scrimId,
            teamTag,
            region,
            packageName,
            notes,
            sha256: item.sha256,
          });
          if (result.duplicate) {
            duplicates++;
          } else {
            imported++;
            if (result.merged) merged++;
          }
          replays.push(result.summary);
        } catch (err) {
          errors.push({
            file: item.filename,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return reply.code(200).send({
      total: payload.files.length,
      imported,
      merged,
      duplicates,
      errors,
      replays,
    });
  });

  fastify.post<{ Params: { id: string } }>(
    "/api/replays/:id/merge-pov",
    async (request, reply) => {
      const primaryRecord = db.getReplayFullById(request.params.id);
      if (!primaryRecord) {
        return reply.code(404).send({ error: "Primary replay not found" });
      }

      let secondaryReplay: MatchReplayV1;
      let secSha256: string;
      let secRawPath: string;
      let pendingWriteBuffer: Uint8Array | null = null;

      if (
        !request.isMultipart() &&
        !Buffer.isBuffer(request.body) &&
        !(request.body instanceof Uint8Array)
      ) {
        const parsedBody = mergePovJsonSchema.parse(request.body);
        const secRecord = db.getReplayFullById(parsedBody.secondaryReplayId);
        if (!secRecord) {
          return reply.code(404).send({ error: "Secondary replay not found" });
        }
        secondaryReplay = secRecord.replay;
        secSha256 = secRecord.meta.sha256;
        secRawPath = secRecord.meta.rawPath;
      } else {
        const payload = await readBinaryPayload(request);
        const region = parseRegionOption(payload.fields.region);
        secondaryReplay = parseReplay(payload.buffer, region ? { region } : undefined);
        secSha256 = computeSha256Hex(payload.buffer);
        const replaysDir = path.join(dataDir, "replays");
        secRawPath = path.join(replaysDir, `${secSha256}.bin`);
        pendingWriteBuffer = payload.buffer;
      }

      const mergedReplay = mergePovReplays([primaryRecord.replay, secondaryReplay]);

      if (pendingWriteBuffer && !fs.existsSync(secRawPath)) {
        fs.mkdirSync(path.dirname(secRawPath), { recursive: true });
        fs.writeFileSync(secRawPath, pendingWriteBuffer);
      }
      const mergedSummary = buildReplaySummary(
        primaryRecord.meta.id,
        primaryRecord.meta.sha256,
        sanitizeFilename(primaryRecord.meta.filename),
        mergedReplay,
        {
          packageName: primaryRecord.meta.packageName,
          scrimId: primaryRecord.meta.scrimId,
          teamTag: primaryRecord.meta.teamTag ?? null,
          notes: primaryRecord.meta.notes,
          createdAt: primaryRecord.meta.createdAt,
        },
      );

      db.updateMergedReplay(primaryRecord.meta.id, mergedReplay, mergedSummary);
      const mergedSnapshot = computeReplayAnalyticsSnapshot(mergedReplay);
      db.upsertReplayAnalyticsCache(
        primaryRecord.meta.id,
        ANALYTICS_CACHE_SCHEMA_VERSION,
        mergedSnapshot.hasHuman,
        mergedSnapshot,
      );
      db.upsertReplayPov({
        id: crypto.randomUUID(),
        replayId: primaryRecord.meta.id,
        sha256: secSha256,
        povPlayerId: secondaryReplay.meta.povPlayerIds[0] ?? null,
        rawPath: secRawPath,
        createdAt: Date.now(),
      });

      return reply.code(200).send({
        id: primaryRecord.meta.id,
        replay: mergedReplay,
        summary: mergedSummary,
        povs: db.listReplayPovs(primaryRecord.meta.id),
      });
    },
  );

  fastify.patch<{ Params: { id: string } }>("/api/replays/:id", async (request, reply) => {
    const patch = patchReplaySchema.parse(request.body);
    if (patch.scrimId && !db.getScrimById(patch.scrimId)) {
      return reply.code(400).send({ error: `Unknown scrimId: ${patch.scrimId}` });
    }
    const updated = db.updateReplayMetadata(request.params.id, patch);
    if (!updated) {
      return reply.code(404).send({ error: "Replay not found" });
    }
    return {
      metaRow: updated.meta,
      summary: updated.summary,
    };
  });

  fastify.post("/api/replays/purge-non-custom", async () => {
    const result = db.purgeNonCustomReplays();
    return { ok: true, ...result };
  });

  fastify.post("/api/replays/bulk-delete", async (request) => {
    const body = z
      .object({
        ids: z.array(z.string().min(1)).min(1).max(100),
      })
      .parse(request.body ?? {});
    const deletedIds: string[] = [];
    for (const id of Array.from(new Set(body.ids))) {
      if (db.deleteReplay(id)) {
        deletedIds.push(id);
      }
    }
    return { deletedCount: deletedIds.length, deletedIds };
  });

  fastify.delete<{ Params: { id: string } }>("/api/replays/:id", async (request, reply) => {
    const deleted = db.deleteReplay(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: "Replay not found" });
    }
    return { deleted: true, id: request.params.id };
  });
};
