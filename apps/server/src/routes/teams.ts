import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { recordTeamAuditLog } from "../services/audit-log.js";
import {
  decodeAndValidateTeamLogo,
} from "../services/team-logo.js";
import {
  getAdminSupabaseClient,
  isCloudSupabaseEnabled,
  verifySupabaseRequestUser,
} from "../services/supabase.js";

const TEAM_LOGOS_BUCKET = "team-logos";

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
        .select("role, team_id, teams!inner(id, slug, name, clan_tag, logo_url, default_roster_id)")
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

  fastify.patch("/api/me", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    const body = z
      .object({
        displayName: z.string().trim().min(1).max(80).optional(),
        codmPlayerUid: z.string().trim().regex(/^\d{5,30}$/).nullable().optional(),
      })
      .parse(request.body ?? {});
    const patch: Record<string, unknown> = {};
    if (body.displayName !== undefined) patch.display_name = body.displayName;
    if (body.codmPlayerUid !== undefined) patch.codm_player_uid = body.codmPlayerUid;
    if (Object.keys(patch).length === 0) return reply.code(400).send({ error: "No updates provided" });
    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("profiles")
      .update(patch)
      .eq("id", user.userId)
      .select("id, email, display_name, avatar_url, codm_player_uid, is_platform_admin, default_team_id")
      .single();
    if (error) return reply.code(500).send({ error: error.message });
    return { profile: data };
  });

  fastify.get("/api/admin/teams", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    if (!user.isPlatformAdmin) return reply.code(403).send({ error: "Platform Admin required" });

    const admin = getAdminSupabaseClient();
    const [teamsRes, membersRes, matchesRes, invitesRes] = await Promise.all([
      admin.from("teams").select("id, slug, name, clan_tag, logo_url, created_at").order("created_at", { ascending: true }),
      admin.from("team_members").select("team_id"),
      admin.from("matches").select("team_id"),
      admin.from("team_invites").select("team_id, revoked, max_uses, uses_count, expires_at"),
    ]);
    if (teamsRes.error) return reply.code(500).send({ error: teamsRes.error.message });
    const nowMs = Date.now();
    const memberCounts = new Map<string, number>();
    for (const r of membersRes.data ?? []) {
      memberCounts.set(r.team_id, (memberCounts.get(r.team_id) ?? 0) + 1);
    }
    const matchCounts = new Map<string, number>();
    for (const r of matchesRes.data ?? []) {
      matchCounts.set(r.team_id, (matchCounts.get(r.team_id) ?? 0) + 1);
    }
    const activeInviteCounts = new Map<string, number>();
    for (const inv of invitesRes.data ?? []) {
      const expired = inv.expires_at ? Date.parse(inv.expires_at) < nowMs : false;
      const exhausted = inv.max_uses !== null && inv.uses_count >= inv.max_uses;
      if (!inv.revoked && !expired && !exhausted) {
        activeInviteCounts.set(inv.team_id, (activeInviteCounts.get(inv.team_id) ?? 0) + 1);
      }
    }
    const teams = (teamsRes.data ?? []).map((t) => ({
      ...t,
      member_count: memberCounts.get(t.id) ?? 0,
      match_count: matchCounts.get(t.id) ?? 0,
      active_invite_count: activeInviteCounts.get(t.id) ?? 0,
    }));
    return { teams };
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
      .select("id, slug, name, clan_tag, logo_url, created_at")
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
    if (!user.isPlatformAdmin && membership?.role === "coach" && body.role === "captain") {
      return reply.code(403).send({ error: "Only Captains or Platform Admins can create Captain invite codes" });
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
    await recordTeamAuditLog(admin, {
      teamId,
      user,
      actorRole: user.isPlatformAdmin ? "admin" : membership?.role ?? "staff",
      action: "invite.create",
      entityType: "invite",
      entityId: invite.id,
      summary: `Created ${body.role} invite code ${invite.code}`,
      metadata: { code: invite.code, role: body.role, maxUses: body.maxUses ?? null, expiresAt },
    });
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

      const { data: invRow } = await admin
        .from("team_invites")
        .select("code, role")
        .eq("id", inviteId)
        .eq("team_id", teamId)
        .maybeSingle();

      if (!user.isPlatformAdmin && membership?.role === "coach" && invRow?.role === "captain") {
        return reply.code(403).send({ error: "Only Captains or Platform Admins can revoke Captain invite codes" });
      }

      const { error } = await admin
        .from("team_invites")
        .update({ revoked: true })
        .eq("id", inviteId)
        .eq("team_id", teamId);
      if (error) return reply.code(500).send({ error: error.message });
      await recordTeamAuditLog(admin, {
        teamId,
        user,
        actorRole: user.isPlatformAdmin ? "admin" : membership?.role ?? "staff",
        action: "invite.revoke",
        entityType: "invite",
        entityId: inviteId,
        summary: `Revoked invite code ${invRow?.code ?? inviteId}`,
        metadata: { code: invRow?.code ?? null },
      });
      return { ok: true };
    },
  );

  fastify.get<{ Params: { teamId: string } }>("/api/teams/:teamId/audit-logs", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });

    const teamId = z.string().uuid().parse(request.params.teamId);
    const q = z
      .object({
        actionPrefix: z.string().trim().max(40).optional(),
        entityType: z.string().trim().max(32).optional(),
        search: z.string().trim().max(120).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional().default(100),
        offset: z.coerce.number().int().min(0).optional().default(0),
      })
      .parse(request.query ?? {});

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

    let query = admin
      .from("team_audit_logs")
      .select("id, team_id, actor_user_id, actor_name, actor_email, actor_role, action, entity_type, entity_id, summary, metadata_json, created_at", { count: "exact" })
      .eq("team_id", teamId)
      .order("created_at", { ascending: false })
      .range(q.offset, q.offset + q.limit - 1);

    if (q.actionPrefix) query = query.like("action", `${q.actionPrefix}%`);
    if (q.entityType) query = query.eq("entity_type", q.entityType);
    if (q.search) {
      const safe = q.search.replace(/[,()%]/g, " ").trim();
      if (safe) query = query.or(`summary.ilike.%${safe}%,actor_name.ilike.%${safe}%,actor_email.ilike.%${safe}%`);
    }

    const { data, error, count } = await query;
    if (error) return reply.code(500).send({ error: error.message });
    return {
      logs: (data ?? []).map((r) => ({
        id: r.id,
        teamId: r.team_id,
        actorUserId: r.actor_user_id,
        actorName: r.actor_name,
        actorEmail: user.isPlatformAdmin ? r.actor_email : null,
        actorRole: r.actor_role,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        summary: r.summary,
        metadata: r.metadata_json ?? {},
        createdAt: r.created_at,
      })),
      total: count ?? 0,
    };
  });

  fastify.patch<{ Params: { teamId: string; userId: string } }>(
    "/api/teams/:teamId/members/:userId",
    async (request, reply) => {
      if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
      const user = await verifySupabaseRequestUser(request.headers.authorization);
      if (!user) return reply.code(401).send({ error: "Authentication required" });
      const teamId = z.string().uuid().parse(request.params.teamId);
      const targetUserId = z.string().uuid().parse(request.params.userId);
      const body = z.object({ role: z.enum(["captain", "coach", "player"]) }).parse(request.body);
      const admin = getAdminSupabaseClient();
      const { data: membership } = await admin
        .from("team_members")
        .select("role")
        .eq("team_id", teamId)
        .eq("user_id", user.userId)
        .maybeSingle();
      if (!user.isPlatformAdmin && membership?.role !== "captain") {
        return reply.code(403).send({ error: "Captain role required to change member roles" });
      }
      const { data: prev } = await admin
        .from("team_members")
        .select("role, profiles(display_name, email)")
        .eq("team_id", teamId)
        .eq("user_id", targetUserId)
        .maybeSingle();
      if (!prev) return reply.code(404).send({ error: "Member not found" });
      const { error } = await admin
        .from("team_members")
        .update({ role: body.role })
        .eq("team_id", teamId)
        .eq("user_id", targetUserId);
      if (error) return reply.code(500).send({ error: error.message });
      const prof = Array.isArray(prev.profiles) ? prev.profiles[0] : prev.profiles;
      const targetLabel = prof?.display_name || prof?.email || targetUserId;
      await recordTeamAuditLog(admin, {
        teamId,
        user,
        actorRole: user.isPlatformAdmin ? "admin" : membership?.role ?? "captain",
        action: "member.role_update",
        entityType: "member",
        entityId: targetUserId,
        summary: `Changed ${targetLabel}'s role from ${prev.role} to ${body.role}`,
        metadata: { targetUserId, fromRole: prev.role, toRole: body.role },
      });
      return { ok: true, role: body.role };
    },
  );

  fastify.delete<{ Params: { teamId: string; userId: string } }>(
    "/api/teams/:teamId/members/:userId",
    async (request, reply) => {
      if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
      const user = await verifySupabaseRequestUser(request.headers.authorization);
      if (!user) return reply.code(401).send({ error: "Authentication required" });
      const teamId = z.string().uuid().parse(request.params.teamId);
      const targetUserId = z.string().uuid().parse(request.params.userId);
      const admin = getAdminSupabaseClient();
      const { data: membership } = await admin
        .from("team_members")
        .select("role")
        .eq("team_id", teamId)
        .eq("user_id", user.userId)
        .maybeSingle();
      if (!user.isPlatformAdmin && membership?.role !== "captain") {
        return reply.code(403).send({ error: "Captain role required to remove members" });
      }
      const { data: prev } = await admin
        .from("team_members")
        .select("role, profiles(display_name, email)")
        .eq("team_id", teamId)
        .eq("user_id", targetUserId)
        .maybeSingle();
      if (!prev) return reply.code(404).send({ error: "Member not found" });
      await admin.from("team_members").delete().eq("team_id", teamId).eq("user_id", targetUserId);
      const prof = Array.isArray(prev.profiles) ? prev.profiles[0] : prev.profiles;
      const targetLabel = prof?.display_name || prof?.email || targetUserId;
      await recordTeamAuditLog(admin, {
        teamId,
        user,
        actorRole: user.isPlatformAdmin ? "admin" : membership?.role ?? "captain",
        action: "member.remove",
        entityType: "member",
        entityId: targetUserId,
        summary: `Removed ${targetLabel} (${prev.role}) from team`,
        metadata: { targetUserId, prevRole: prev.role },
      });
      return { ok: true };
    },
  );

  fastify.patch<{ Params: { teamId: string } }>("/api/teams/:teamId", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    const teamId = z.string().uuid().parse(request.params.teamId);
    const body = z
      .object({
        name: z.string().trim().min(2).max(80).optional(),
        clanTag: z.string().trim().max(16).nullable().optional(),
      })
      .parse(request.body ?? {});
    const admin = getAdminSupabaseClient();
    const { data: membership } = await admin
      .from("team_members")
      .select("role")
      .eq("team_id", teamId)
      .eq("user_id", user.userId)
      .maybeSingle();
    if (!user.isPlatformAdmin && membership?.role !== "captain") {
      return reply.code(403).send({ error: "Captain role required to update team details" });
    }
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.clanTag !== undefined) patch.clan_tag = body.clanTag ? body.clanTag.trim() : null;
    if (Object.keys(patch).length === 0) {
      return reply.code(400).send({ error: "No fields provided to update" });
    }
    const { data, error } = await admin
      .from("teams")
      .update(patch)
      .eq("id", teamId)
      .select("id, slug, name, clan_tag, logo_url")
      .maybeSingle();
    if (error) return reply.code(500).send({ error: error.message });
    if (!data) return reply.code(404).send({ error: "Team not found" });
    await recordTeamAuditLog(admin, {
      teamId,
      user,
      actorRole: user.isPlatformAdmin ? "admin" : membership?.role ?? "captain",
      action: "team.update",
      entityType: "team",
      entityId: teamId,
      summary: `Updated team workspace to ${data.clan_tag ? `[${data.clan_tag}] ` : ""}${data.name}`,
      metadata: { fields: Object.keys(patch), name: data.name, clanTag: data.clan_tag },
    });
    return {
      team: {
        teamId: data.id,
        slug: data.slug,
        name: data.name,
        clanTag: data.clan_tag,
        logoUrl: data.logo_url ?? null,
      },
    };
  });

  const uploadTeamLogoSchema = z.object({
    mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
    dataBase64: z.string().min(1),
  });

  fastify.post<{ Params: { teamId: string } }>("/api/teams/:teamId/logo", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    const teamId = z.string().uuid().parse(request.params.teamId);
    const body = uploadTeamLogoSchema.parse(request.body ?? {});

    const admin = getAdminSupabaseClient();
    const { data: membership } = await admin
      .from("team_members")
      .select("role")
      .eq("team_id", teamId)
      .eq("user_id", user.userId)
      .maybeSingle();
    const canManageLogo =
      user.isPlatformAdmin || membership?.role === "captain" || membership?.role === "coach";
    if (!canManageLogo) {
      return reply.code(403).send({ error: "Captain or coach role required to update team logo" });
    }

    let decoded;
    try {
      decoded = decodeAndValidateTeamLogo(body.mimeType, body.dataBase64);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : "Invalid logo image" });
    }

    const { data: existingTeam } = await admin
      .from("teams")
      .select("id, name")
      .eq("id", teamId)
      .maybeSingle();
    if (!existingTeam) return reply.code(404).send({ error: "Team not found" });

    const { data: priorObjects } = await admin.storage
      .from(TEAM_LOGOS_BUCKET)
      .list(teamId, { limit: 100 });

    const storagePath = `${teamId}/logo-${Date.now()}.${decoded.ext}`;
    const { error: uploadErr } = await admin.storage
      .from(TEAM_LOGOS_BUCKET)
      .upload(storagePath, decoded.buffer, {
        contentType: decoded.mimeType,
        cacheControl: "31536000",
        upsert: false,
      });
    if (uploadErr) return reply.code(500).send({ error: uploadErr.message });

    const { data: publicUrlData } = admin.storage.from(TEAM_LOGOS_BUCKET).getPublicUrl(storagePath);
    const logoUrl = publicUrlData.publicUrl;

    const { error: updateErr } = await admin
      .from("teams")
      .update({ logo_url: logoUrl })
      .eq("id", teamId);
    if (updateErr) {
      await admin.storage.from(TEAM_LOGOS_BUCKET).remove([storagePath]).catch(() => {});
      return reply.code(500).send({ error: updateErr.message });
    }

    const stalePaths = (priorObjects ?? [])
      .map((obj) => `${teamId}/${obj.name}`)
      .filter((p) => p !== storagePath);
    if (stalePaths.length > 0) {
      await admin.storage.from(TEAM_LOGOS_BUCKET).remove(stalePaths).catch(() => {});
    }

    await recordTeamAuditLog(admin, {
      teamId,
      user,
      actorRole: user.isPlatformAdmin ? "admin" : membership?.role ?? "captain",
      action: "team.logo_update",
      entityType: "team",
      entityId: teamId,
      summary: `Updated logo for ${existingTeam.name}`,
      metadata: { mimeType: decoded.mimeType, sizeBytes: decoded.buffer.length },
    });

    return { logoUrl };
  });

  fastify.delete<{ Params: { teamId: string } }>("/api/teams/:teamId/logo", async (request, reply) => {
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
    const canManageLogo =
      user.isPlatformAdmin || membership?.role === "captain" || membership?.role === "coach";
    if (!canManageLogo) {
      return reply.code(403).send({ error: "Captain or coach role required to remove team logo" });
    }

    const { data: existingTeam } = await admin
      .from("teams")
      .select("id, name")
      .eq("id", teamId)
      .maybeSingle();
    if (!existingTeam) return reply.code(404).send({ error: "Team not found" });

    const { data: objects } = await admin.storage
      .from(TEAM_LOGOS_BUCKET)
      .list(teamId, { limit: 100 });
    const objectPaths = (objects ?? []).map((obj) => `${teamId}/${obj.name}`);
    if (objectPaths.length > 0) {
      await admin.storage.from(TEAM_LOGOS_BUCKET).remove(objectPaths).catch(() => {});
    }

    const { error: updateErr } = await admin
      .from("teams")
      .update({ logo_url: null })
      .eq("id", teamId);
    if (updateErr) return reply.code(500).send({ error: updateErr.message });

    await recordTeamAuditLog(admin, {
      teamId,
      user,
      actorRole: user.isPlatformAdmin ? "admin" : membership?.role ?? "captain",
      action: "team.logo_remove",
      entityType: "team",
      entityId: teamId,
      summary: `Removed logo for ${existingTeam.name}`,
      metadata: { removedObjects: objectPaths.length },
    });

    return { ok: true, logoUrl: null };
  });

  fastify.delete<{ Params: { teamId: string } }>("/api/teams/:teamId", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });
    if (!user.isPlatformAdmin) return reply.code(403).send({ error: "Platform Admin required to delete teams" });

    const teamId = z.string().uuid().parse(request.params.teamId);
    const admin = getAdminSupabaseClient();
    const { data: existing } = await admin
      .from("teams")
      .select("id, name, slug")
      .eq("id", teamId)
      .maybeSingle();
    if (!existing) return reply.code(404).send({ error: "Team not found" });

    const [matchesRes, povsRes, logosRes] = await Promise.all([
      admin.from("matches").select("crep_storage_path").eq("team_id", teamId),
      admin.from("match_povs").select("raw_storage_path").eq("team_id", teamId),
      admin.storage.from(TEAM_LOGOS_BUCKET).list(teamId, { limit: 100 }),
    ]);
    const crepPaths = (matchesRes.data ?? [])
      .map((m) => m.crep_storage_path)
      .filter((p): p is string => Boolean(p));
    const rawPaths = (povsRes.data ?? [])
      .map((p) => p.raw_storage_path)
      .filter((p): p is string => Boolean(p));
    const logoPaths = (logosRes.data ?? []).map((obj) => `${teamId}/${obj.name}`);

    const { error } = await admin.from("teams").delete().eq("id", teamId);
    if (error) return reply.code(500).send({ error: error.message });

    for (let i = 0; i < crepPaths.length; i += 100) {
      await admin.storage.from("replays-crep").remove(crepPaths.slice(i, i + 100)).catch(() => {});
    }
    for (let i = 0; i < rawPaths.length; i += 100) {
      await admin.storage.from("replays-raw").remove(rawPaths.slice(i, i + 100)).catch(() => {});
    }
    if (logoPaths.length > 0) {
      await admin.storage.from(TEAM_LOGOS_BUCKET).remove(logoPaths).catch(() => {});
    }

    return { ok: true, deletedTeamId: teamId, deletedName: existing.name };
  });
};
