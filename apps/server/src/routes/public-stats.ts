import type { FastifyPluginAsync } from "fastify";
import { getAdminSupabaseClient, isCloudSupabaseEnabled } from "../services/supabase.js";

export interface PublicPrismStatsResponse {
  replaysImported: number;
  teamsCount: number;
  playersTracked: number;
  teams: Array<{ name: string; clanTag: string | null }>;
  updatedAt: string;
}

export const publicStatsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/api/public/stats", async (_request, reply) => {
    if (!isCloudSupabaseEnabled()) {
      return reply.code(503).send({ error: "Public stats unavailable in local mode" });
    }

    const admin = getAdminSupabaseClient();
    const { data, error } = await admin.rpc("get_prism_public_stats");
    if (error) {
      return reply.code(500).send({ error: error.message });
    }

    const raw = (data ?? {}) as {
      replaysImported?: unknown;
      teamsCount?: unknown;
      playersTracked?: unknown;
      teams?: unknown;
    };

    const teams = Array.isArray(raw.teams)
      ? raw.teams
          .map((item) => {
            const row = (item ?? {}) as { name?: unknown; clanTag?: unknown };
            const name = typeof row.name === "string" ? row.name.trim() : "";
            const clanTag =
              typeof row.clanTag === "string" && row.clanTag.trim() ? row.clanTag.trim() : null;
            return name ? { name, clanTag } : null;
          })
          .filter((t): t is { name: string; clanTag: string | null } => t !== null)
      : [];

    const payload: PublicPrismStatsResponse = {
      replaysImported: Number.isFinite(Number(raw.replaysImported)) ? Math.max(0, Number(raw.replaysImported)) : 0,
      teamsCount: Number.isFinite(Number(raw.teamsCount)) ? Math.max(0, Number(raw.teamsCount)) : teams.length,
      playersTracked: Number.isFinite(Number(raw.playersTracked)) ? Math.max(0, Number(raw.playersTracked)) : 0,
      teams,
      updatedAt: new Date().toISOString(),
    };

    reply.header("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    return payload;
  });
};
