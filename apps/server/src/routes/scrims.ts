import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../db.js";
import type { ScrimRecord } from "../types.js";

export interface ScrimsRouteDeps {
  db: AppDatabase;
}

const createScrimSchema = z.object({
  name: z.string().trim().min(1).max(200),
  opponent: z.string().trim().max(200).nullable().optional(),
  playedAt: z.number().int().nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
});

const updateScrimSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  opponent: z.string().trim().max(200).nullable().optional(),
  playedAt: z.number().int().nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
});

export const scrimsRoutes: FastifyPluginAsync<ScrimsRouteDeps> = async (fastify, opts) => {
  const { db } = opts;

  fastify.get("/api/scrims", async () => {
    const scrims = db.listScrims();
    const replays = db.listReplaySummaries({ includeTraining: false });

    const enriched: ScrimRecord[] = scrims.map((s) => {
      const linked = replays.filter((r) => r.scrimId === s.id);
      let wins = 0;
      let losses = 0;
      for (const r of linked) {
        const povId = r.povPlayerIds[0];
        const povPlayer = povId ? r.players.find((p) => p.id === povId) : undefined;
        const povTeam = povPlayer?.team ?? 0;
        const oppTeam = povTeam === 0 ? 1 : 0;
        if (r.finalScore[povTeam] > r.finalScore[oppTeam]) wins++;
        else if (r.finalScore[povTeam] < r.finalScore[oppTeam]) losses++;
      }
      return {
        ...s,
        replayCount: linked.length,
        wins,
        losses,
      };
    });

    return { scrims: enriched };
  });

  fastify.post("/api/scrims", async (request, reply) => {
    const body = createScrimSchema.parse(request.body);
    const scrim: ScrimRecord = {
      id: crypto.randomUUID(),
      name: body.name,
      opponent: body.opponent ?? null,
      playedAt: body.playedAt ?? Date.now(),
      notes: body.notes ?? null,
      createdAt: Date.now(),
    };
    db.insertScrim(scrim);
    return reply.code(201).send({ scrim });
  });

  fastify.patch<{ Params: { id: string } }>("/api/scrims/:id", async (request, reply) => {
    const patch = updateScrimSchema.parse(request.body);
    const updated = db.updateScrim(request.params.id, patch);
    if (!updated) {
      return reply.code(404).send({ error: "Scrim not found" });
    }
    return { scrim: updated };
  });

  fastify.delete<{ Params: { id: string } }>("/api/scrims/:id", async (request, reply) => {
    const deleted = db.deleteScrim(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: "Scrim not found" });
    }
    return { deleted: true, id: request.params.id };
  });
};
