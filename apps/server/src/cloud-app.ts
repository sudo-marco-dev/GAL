import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { ReplayDecodeError } from "@codm/replay-parser";
import { cloudCompatAnalyticsRoutes } from "./routes/cloud-compat-analytics.js";
import { cloudCompatRoutes } from "./routes/cloud-compat.js";
import { cloudReplaysRoutes } from "./routes/cloud-replays.js";
import { teamsRoutes } from "./routes/teams.js";
import { isCloudSupabaseEnabled } from "./services/supabase.js";

/**
 * Serverless Fastify application for Vercel Fluid Compute (`api/index.ts`).
 * Uses 100% Supabase Postgres + Storage with ZERO local SQLite or filesystem dependency.
 */
export async function buildCloudServer(): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: 4 * 1024 * 1024, // Raw .bin files bypass Vercel via signed Storage URLs
    logger: false,
  });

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
      return reply.code(400).send({ error: "Validation error", issues: err.issues });
    }
    if (err instanceof ReplayDecodeError) {
      return reply.code(400).send({ error: err.message, code: err.code });
    }
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === "number"
        ? (err as { statusCode: number }).statusCode >= 400
          ? (err as { statusCode: number }).statusCode
          : 500
        : 500;
    return reply.code(statusCode).send({
      error: err instanceof Error ? err.message : String(err),
    });
  });

  app.get("/api/health", async () => ({
    ok: true,
    brand: "PRISM",
    runtime: "cloud",
    cloudEnabled: isCloudSupabaseEnabled(),
    nodeVersion: process.version,
    dbReady: isCloudSupabaseEnabled(),
  }));

  await app.register(teamsRoutes);
  await app.register(cloudReplaysRoutes);
  await app.register(cloudCompatRoutes);
  await app.register(cloudCompatAnalyticsRoutes);

  await app.ready();
  return app;
}
