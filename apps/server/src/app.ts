import path from "node:path";
import { fileURLToPath } from "node:url";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { ReplayDecodeError } from "@codm/replay-parser";
import { AppDatabase } from "./db.js";
import { adbRoutes } from "./routes/adb.js";
import { analyticsRoutes } from "./routes/analytics.js";
import { annotationsRoutes } from "./routes/annotations.js";
import { cloudReplaysRoutes } from "./routes/cloud-replays.js";
import { developmentRoutes } from "./routes/development.js";
import { driveRoutes } from "./routes/drive.js";
import { mapsRoutes } from "./routes/maps.js";
import { replaysRoutes } from "./routes/replays.js";
import { scrimsRoutes } from "./routes/scrims.js";
import { teamsRoutes } from "./routes/teams.js";
import { DefaultAdbRunner } from "./services/adb-runner.js";
import { DefaultDriveRunner } from "./services/drive-runner.js";
import { closeCloudConnections, isCloudSupabaseEnabled } from "./services/supabase.js";
import type { ServerOptions } from "./types.js";

const MAX_BODY_BYTES = 50 * 1024 * 1024; // 50 MiB per file / single upload
const MAX_BULK_BODY_BYTES = 512 * 1024 * 1024; // 512 MiB for bulk multipart batches
const MAX_BULK_FILES = 200;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, "../../..");

export interface ServerInstance extends FastifyInstance {
  db: AppDatabase;
}

export async function buildServer(opts: ServerOptions = {}): Promise<ServerInstance> {
  const dataDir = opts.dataDir ?? path.resolve(DEFAULT_ROOT_DIR, "data");
  const dbPath = opts.dbPath ?? path.join(dataDir, "codm-analytics.db");
  const samplesDir = opts.samplesDir ?? path.resolve(DEFAULT_ROOT_DIR, "samples", "raw_replays");
  const adbRunner = opts.adbRunner ?? new DefaultAdbRunner();
  const driveRunner = opts.driveRunner ?? new DefaultDriveRunner();

  const db = new AppDatabase(dbPath);

  const app = Fastify({
    bodyLimit: MAX_BULK_BODY_BYTES,
    logger: false,
  }) as unknown as ServerInstance;

  app.decorate("db", db);

  await app.register(multipart, {
    limits: {
      fileSize: MAX_BODY_BYTES,
      files: MAX_BULK_FILES,
    },
  });

  app.addContentTypeParser(
    ["application/octet-stream", "image/png", "image/jpeg", "image/webp"],
    { parseAs: "buffer", bodyLimit: MAX_BODY_BYTES },
    (_request, payload, done) => {
      done(null, payload);
    },
  );

  // Local dev CORS headers for frontend integration
  app.addHook("onRequest", async (request, reply) => {
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    reply.header("Access-Control-Allow-Headers", "Content-Type,X-Filename,Authorization,X-Team-Id");
    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: "Validation error",
        issues: err.issues,
      });
    }
    if (err instanceof ReplayDecodeError) {
      const status = err.code === "REPLAY_QUALITY_REJECTED" ? 422 : 400;
      return reply.code(status).send({
        error: err.message,
        code: err.code,
        ...(err.reasons ? { reasons: err.reasons } : {}),
      });
    }
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === "number"
        ? ((err as { statusCode: number }).statusCode >= 400
            ? (err as { statusCode: number }).statusCode
            : 500)
        : 500;
    return reply.code(statusCode).send({
      error: err instanceof Error ? err.message : String(err),
    });
  });

  app.addHook("onClose", async () => {
    await closeCloudConnections();
    db.close();
  });

  app.get("/api/health", async () => ({
    ok: true,
    brand: "PRISM",
    runtime: process.env.VERCEL ? "cloud" : "local",
    cloudEnabled: isCloudSupabaseEnabled(),
    nodeVersion: process.version,
    dbReady: db.isReady(),
  }));

  await app.register(teamsRoutes);
  await app.register(cloudReplaysRoutes);
  await app.register(replaysRoutes, { db, dataDir });
  await app.register(scrimsRoutes, { db });
  await app.register(analyticsRoutes, { db });
  await app.register(mapsRoutes, { db, dataDir });
  await app.register(annotationsRoutes, { db });
  await app.register(adbRoutes, { db, dataDir, adbRunner });
  await app.register(driveRoutes, { db, dataDir, samplesDir, driveRunner });
  await app.register(developmentRoutes, { db });

  return app;
}
