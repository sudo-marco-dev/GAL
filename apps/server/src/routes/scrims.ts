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
  teamTag: z.string().trim().max(80).nullable().optional(),
  playedAt: z.number().int().nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
});

const updateScrimSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  opponent: z.string().trim().max(200).nullable().optional(),
  teamTag: z.string().trim().max(80).nullable().optional(),
  playedAt: z.number().int().nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
});

const createRosterSchema = z.object({
  id: z.string().trim().min(1).max(100).optional(),
  name: z.string().trim().min(1).max(100),
  anchorPlayerId: z.string().trim().min(1).max(64).nullable().optional(),
  memberIds: z.array(z.string().trim().min(1).max(64)).max(50).default([]),
  isDefault: z.boolean().optional(),
});

const updateRosterSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  anchorPlayerId: z.string().trim().min(1).max(64).nullable().optional(),
  memberIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  isDefault: z.boolean().optional(),
});

const perspectiveSchema = z.object({
  playerId: z.string().trim().min(1).max(64).nullable().optional(),
  rosterId: z.string().trim().min(1).max(100).nullable().optional(),
});

export const scrimsRoutes: FastifyPluginAsync<ScrimsRouteDeps> = async (fastify, opts) => {
  const { db } = opts;

  fastify.get("/api/teams", async () => {
    return {
      teams: db.listTeams(),
      rosters: db.listRosters(),
      perspective: db.getActivePerspective(),
    };
  });

  fastify.get("/api/players", async () => {
    return { players: db.listKnownPlayers() };
  });

  fastify.get("/api/perspective", async () => {
    return { perspective: db.getActivePerspective() };
  });

  fastify.put("/api/perspective", async (request) => {
    const body = perspectiveSchema.parse(request.body ?? {});
    const cur = db.getActivePerspective();
    const next = db.setActivePerspective({
      playerId: body.playerId !== undefined ? body.playerId : cur.playerId,
      rosterId: body.rosterId !== undefined ? body.rosterId : cur.rosterId,
    });
    return { perspective: next };
  });

  fastify.get("/api/rosters", async () => {
    return {
      rosters: db.listRosters(),
      perspective: db.getActivePerspective(),
    };
  });

  fastify.post("/api/rosters", async (request, reply) => {
    const body = createRosterSchema.parse(request.body);
    const roster = db.upsertRoster({
      id: body.id || crypto.randomUUID(),
      name: body.name,
      anchorPlayerId: body.anchorPlayerId ?? null,
      memberIds: body.memberIds,
      isDefault: body.isDefault,
    });
    return reply.code(201).send({ roster });
  });

  fastify.patch<{ Params: { id: string } }>("/api/rosters/:id", async (request, reply) => {
    const existing = db.getRosterById(request.params.id);
    if (!existing) {
      return reply.code(404).send({ error: "Roster not found" });
    }
    const patch = updateRosterSchema.parse(request.body ?? {});
    const roster = db.upsertRoster({
      id: existing.id,
      name: patch.name ?? existing.name,
      anchorPlayerId: patch.anchorPlayerId !== undefined ? patch.anchorPlayerId : existing.anchorPlayerId,
      memberIds: patch.memberIds ?? existing.memberIds,
      isDefault: patch.isDefault ?? existing.isDefault,
      createdAt: existing.createdAt,
    });
    return { roster };
  });

  fastify.delete<{ Params: { id: string } }>("/api/rosters/:id", async (request, reply) => {
    const deleted = db.deleteRoster(request.params.id);
    if (!deleted) {
      return reply.code(404).send({ error: "Roster not found" });
    }
    return { deleted: true, id: request.params.id };
  });

  fastify.get("/api/scrims", async (request) => {
    const q = z
      .object({ teamTag: z.string().trim().min(1).optional() })
      .parse(request.query ?? {});
    const isRosterFilter = Boolean(q.teamTag?.startsWith("roster:"));
    const scrims = db.listScrims(isRosterFilter ? undefined : q.teamTag);
    const replays = db.listReplaySummaries({
      includeTraining: false,
      teamTag: q.teamTag,
    });

    const enriched: ScrimRecord[] = scrims.map((s) => {
      const linked = replays.filter((r) => r.scrimId === s.id);
      let wins = 0;
      let losses = 0;
      for (const r of linked) {
        const focusTeam = r.focusTeam ?? db.resolveSummaryFocus(r, { rosterId: q.teamTag }).focusTeam;
        const oppTeam = focusTeam === 0 ? 1 : 0;
        if (r.finalScore[focusTeam] > r.finalScore[oppTeam]) wins++;
        else if (r.finalScore[focusTeam] < r.finalScore[oppTeam]) losses++;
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
      teamTag: body.teamTag?.trim() || null,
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
