import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  getAdminSupabaseClient,
  isCloudSupabaseEnabled,
  verifySupabaseRequestUser,
} from "../services/supabase.js";

const createTeamSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/),
  clanTag: z.string().trim().max(16).nullable().optional(),
});

const createInviteSchema = z.object({
  role: z.enum(["captain", "coach", "player"]).default("player"),
  maxUses: z.number().int().min(1).max(100).nullable().optional(),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  codePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,12}$/).optional(),
});

const updateSettingsSchema = z.object({
  retainRawBinArchive: z.boolean(),
});

function generateInviteCode(prefix: string): string {
  const token = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}-${token.slice(0, 4)}-${token.slice(4, 8)}`;
}

export const teamsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/api/me", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) {
      return reply.code(503).send({ error: "Supabase cloud backend is not configured" });
    }
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });

    const admin = getAdminSupabaseClient();
    const [profileRes, membershipsRes] = await Promise.all([
      admin
        .from("profiles")
        .select("id, email, display_name, avatar_url, codm_player_uid, is_platform_admin, default_team_id")
        .eq("id", user.userId)
        .maybeSingle(),
      admin
        .from("team_members")
        .select("role, team_id, teams!inner(id, slug, name, clan_tag, default_roster_id)")
        .eq("user_id", user.userId),
    ]);

    return {
      profile: profileRes.data,
      teams: (membershipsRes.data ?? []).map((row) => {
        const team = Array.isArray(row.teams) ? row.teams[0] : row.teams;
        return { ...team, role: row.role };
      }),
    };
  });

  fastify.get("/api/admin/teams", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    if (!user.isPlatformAdmin) return reply.code(403).send({ error: "Platform Admin required" });

    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("teams")
      .select("id, slug, name, clan_tag, created_at")
      .order("created_at", { ascending: true });
    if (error) return reply.code(500).send({ error: error.message });
    return { teams: data ?? [] };
  });

  fastify.post("/api/admin/teams", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    if (!user.isPlatformAdmin) return reply.code(403).send({ error: "Platform Admin required" });

    const body = createTeamSchema.parse(request.body);
    const admin = getAdminSupabaseClient();

    const { data: team, error: tErr } = await admin
      .from("teams")
      .insert({
        name: body.name,
        slug: body.slug,
        clan_tag: body.clanTag ?? null,
        created_by: user.userId,
      })
      .select("id, slug, name, clan_tag, created_at")
      .single();

    if (tErr || !team) return reply.code(400).send({ error: tErr?.message ?? "Failed to create team" });

    const prefix = (body.clanTag || "PRISM").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "PRISM";
    const captainCode = generateInviteCode(prefix);

    await Promise.all([
      admin.from("team_members").upsert({ team_id: team.id, user_id: user.userId, role: "captain" }),
      admin.from("team_invites").insert({
        team_id: team.id,
        code: captainCode,
        role: "captain",
        max_uses: 1,
        created_by: user.userId,
      }),
    ]);

    return reply.code(201).send({ team, initialCaptainInviteCode: captainCode });
  });

  fastify.get("/api/admin/platform-settings", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    if (!user.isPlatformAdmin) return reply.code(403).send({ error: "Platform Admin required" });

    const admin = getAdminSupabaseClient();
    const [settingsRes, matchCountRes] = await Promise.all([
      admin.from("platform_settings").select("key, value_json"),
      admin.from("matches").select("id", { count: "exact", head: true }),
    ]);

    const retainSetting = (settingsRes.data ?? []).find((s) => s.key === "retain_raw_bin_archive");
    return {
      retainRawBinArchive: retainSetting?.value_json === true,
      totalMatches: matchCountRes.count ?? 0,
    };
  });

  fastify.patch("/api/admin/platform-settings", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    if (!user.isPlatformAdmin) return reply.code(403).send({ error: "Platform Admin required" });

    const body = updateSettingsSchema.parse(request.body);
    const admin = getAdminSupabaseClient();
    const { error } = await admin.from("platform_settings").upsert({
      key: "retain_raw_bin_archive",
      value_json: body.retainRawBinArchive,
    });
    if (error) return reply.code(500).send({ error: error.message });
    return { retainRawBinArchive: body.retainRawBinArchive };
  });

  fastify.get<{ Params: { teamId: string } }>("/api/teams/:teamId/invites", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });

    const teamId = z.string().uuid().parse(request.params.teamId);
    const admin = getAdminSupabaseClient();
    const { data: membership } = await admin
      .from("team_members")
      .select("role")
      .eq("team_id", teamId)
      .eq("user_id", user.userId)
      .maybeSingle();

    if (!user.isPlatformAdmin && membership?.role !== "captain" && membership?.role !== "coach") {
      return reply.code(403).send({ error: "Captain or Coach role required" });
    }

    const { data, error } = await admin
      .from("team_invites")
      .select("id, team_id, code, role, max_uses, uses_count, expires_at, revoked, created_at")
      .eq("team_id", teamId)
      .order("created_at", { ascending: false });
    if (error) return reply.code(500).send({ error: error.message });
    return { invites: data ?? [] };
  });

  fastify.post<{ Params: { teamId: string } }>("/api/teams/:teamId/invites", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });

    const teamId = z.string().uuid().parse(request.params.teamId);
    const body = createInviteSchema.parse(request.body);
    const admin = getAdminSupabaseClient();
    const { data: membership } = await admin
      .from("team_members")
      .select("role")
      .eq("team_id", teamId)
      .eq("user_id", user.userId)
      .maybeSingle();

    if (!user.isPlatformAdmin && membership?.role !== "captain" && membership?.role !== "coach") {
      return reply.code(403).send({ error: "Captain or Coach role required" });
    }

    const { data: team } = await admin.from("teams").select("clan_tag").eq("id", teamId).maybeSingle();
    const prefix =
      body.codePrefix ||
      (team?.clan_tag ? String(team.clan_tag).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) : "") ||
      "PRISM";
    const code = generateInviteCode(prefix);
    const expiresAt = body.expiresInDays
      ? new Date(Date.now() + body.expiresInDays * 86_400_000).toISOString()
      : null;

    const { data: invite, error } = await admin
      .from("team_invites")
      .insert({
        team_id: teamId,
        code,
        role: body.role,
        max_uses: body.maxUses ?? null,
        expires_at: expiresAt,
        created_by: user.userId,
      })
      .select("id, team_id, code, role, max_uses, uses_count, expires_at, revoked, created_at")
      .single();

    if (error) return reply.code(500).send({ error: error.message });
    return reply.code(201).send({ invite });
  });

  fastify.delete<{ Params: { teamId: string; id: string } }>(
    "/api/teams/:teamId/invites/:id",
    async (request, reply) => {
      if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
      const user = await verifySupabaseRequestUser(request.headers.authorization);
      if (!user) return reply.code(401).send({ error: "Authentication required" });

      const teamId = z.string().uuid().parse(request.params.teamId);
      const inviteId = z.string().uuid().parse(request.params.id);
      const admin = getAdminSupabaseClient();
      const { data: membership } = await admin
        .from("team_members")
        .select("role")
        .eq("team_id", teamId)
        .eq("user_id", user.userId)
        .maybeSingle();

      if (!user.isPlatformAdmin && membership?.role !== "captain" && membership?.role !== "coach") {
        return reply.code(403).send({ error: "Captain or Coach role required" });
      }

      const { error } = await admin
        .from("team_invites")
        .update({ revoked: true })
        .eq("id", inviteId)
        .eq("team_id", teamId);
      if (error) return reply.code(500).send({ error: error.message });
      return { ok: true };
    },
  );
};
