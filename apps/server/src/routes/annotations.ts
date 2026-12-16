import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../db.js";
import type { AnnotationRecord } from "../types.js";

export interface AnnotationsRouteDeps {
  db: AppDatabase;
}

const worldPointSchema = z.object({
  x: z.number().finite(),
  z: z.number().finite(),
});

const geometrySchema = z.union([
  z.object({
    type: z.enum(["polyline", "polygon", "stroke"]),
    points: z.array(worldPointSchema).min(1),
  }),
  z.object({
    type: z.enum(["arrow", "line"]),
    from: worldPointSchema,
    to: worldPointSchema,
  }),
  z.object({
    type: z.literal("circle"),
    center: worldPointSchema,
    radiusM: z.number().positive(),
  }),
  z.object({
    type: z.literal("pin"),
    point: worldPointSchema,
  }),
  z.record(z.unknown()),
]);

const createAnnotationSchema = z.object({
  roundLabel: z.string().max(64).nullable().optional(),
  tMs: z.number().int().min(0).nullable().optional(),
  kind: z.string().min(1).max(64).optional().default("stroke"),
  geometry: geometrySchema,
  label: z.string().max(300).nullable().optional(),
  color: z.string().max(64).nullable().optional(),
});

export const annotationsRoutes: FastifyPluginAsync<AnnotationsRouteDeps> = async (fastify, opts) => {
  const { db } = opts;

  fastify.get<{ Params: { replayId: string } }>(
    "/api/annotations/:replayId",
    async (request, reply) => {
      const replay = db.getReplaySummaryById(request.params.replayId);
      if (!replay) {
        return reply.code(404).send({ error: "Replay not found" });
      }
      return {
        replayId: request.params.replayId,
        annotations: db.listAnnotations(request.params.replayId),
      };
    },
  );

  fastify.post<{ Params: { replayId: string } }>(
    "/api/annotations/:replayId",
    async (request, reply) => {
      const replay = db.getReplaySummaryById(request.params.replayId);
      if (!replay) {
        return reply.code(404).send({ error: "Replay not found" });
      }
      const body = createAnnotationSchema.parse(request.body);
      const annotation: AnnotationRecord = {
        id: crypto.randomUUID(),
        replayId: request.params.replayId,
        roundLabel: body.roundLabel ?? null,
        tMs: body.tMs ?? null,
        kind: body.kind,
        geometry: body.geometry,
        label: body.label ?? null,
        color: body.color ?? "#ef4444",
        createdAt: Date.now(),
      };
      db.insertAnnotation(annotation);
      return reply.code(201).send({ annotation });
    },
  );

  fastify.delete<{ Params: { replayId: string; annotationId: string } }>(
    "/api/annotations/:replayId/:annotationId",
    async (request, reply) => {
      const deleted = db.deleteAnnotation(request.params.replayId, request.params.annotationId);
      if (!deleted) {
        return reply.code(404).send({ error: "Annotation not found" });
      }
      return {
        deleted: true,
        id: request.params.annotationId,
      };
    },
  );
};
