import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { recordTeamAuditLog, resolveProfileNameMap } from "../services/audit-log.js";
import {
  getAdminSupabaseClient,
  isCloudSupabaseEnabled,
  verifySupabaseRequestUser,
} from "../services/supabase.js";

const submitApplicationSchema = z.object({
  ign: z.string().trim().min(1, "Enter your IGN").max(64),
  requestedRole: z.enum(["player", "coach"]).default("player"),
  note: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional(),
});

const reviewApplicationSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  grantedRole: z.enum(["player", "coach", "captain"]).optional(),
  decisionNote: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional(),
});

function sanitizeIlike(raw: string): string {
  return raw.replace(/[,()*%\\]/g, " ").trim().slice(0, 64);
}

interface ApplicationDbRow {
  id: string;
  team_id: string;
  user_id: string;
  ign: string;
  requested_role: "player" | "coach";
  note: string | null;
  status: "pending" | "approved" | "rejected" | "cancelled";
  granted_role: "player" | "coach" | "captain" | null;
  decision_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export const teamApplicationsRoutes: FastifyPluginAsync = async (fastify) => {
  // Searchable authenticated team directory (returns captain display names, never emails/UIDs)
  fastify.get<{ Querystring: { q?: string } }>("/api/teams/directory", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });

    const admin = getAdminSupabaseClient();
    const safeQ = sanitizeIlike(String(request.query.q ?? ""));

    let teamsQuery = admin
      .from("teams")
      .select("id, name, slug, clan_tag, logo_url")
      .order("name", { ascending: true })
      .limit(50);

    if (safeQ) {
      teamsQuery = teamsQuery.or(`name.ilike.%${safeQ}%,slug.ilike.%${safeQ}%,clan_tag.ilike.%${safeQ}%`);
    }

    const { data: teams, error: teamsErr } = await teamsQuery;
    if (teamsErr) return reply.code(500).send({ error: teamsErr.message });

    const teamRows = (teams ?? []) as Array<{
      id: string;
      name: string;
      slug: string;
      clan_tag: string | null;
      logo_url: string | null;
    }>;

    if (teamRows.length === 0) {
      return { teams: [] };
    }

    const teamIds = teamRows.map((t) => t.id);

    const [membersRes, myAppsRes] = await Promise.all([
      admin
        .from("team_members")
        .select("team_id, user_id, role")
        .in("team_id", teamIds),
      admin
        .from("team_applications")
        .select(
          "id, team_id, user_id, ign, requested_role, note, status, granted_role, decision_note, reviewed_by, reviewed_at, created_at, updated_at",
        )
        .eq("user_id", user.userId)
        .in("team_id", teamIds)
        .order("created_at", { ascending: false }),
    ]);

    if (membersRes.error) return reply.code(500).send({ error: membersRes.error.message });
    if (myAppsRes.error) return reply.code(500).send({ error: myAppsRes.error.message });

    const memberRows = (membersRes.data ?? []) as Array<{
      team_id: string;
      user_id: string;
      role: "captain" | "coach" | "player";
    }>;

    const captainUserIds = memberRows
      .filter((m) => m.role === "captain")
      .map((m) => m.user_id);

    const nameMap = await resolveProfileNameMap(admin, captainUserIds);

    const memberCountByTeam = new Map<string, number>();
    const captainsByTeam = new Map<string, string[]>();
    const myRoleByTeam = new Map<string, "captain" | "coach" | "player">();

    for (const m of memberRows) {
      memberCountByTeam.set(m.team_id, (memberCountByTeam.get(m.team_id) ?? 0) + 1);
      if (m.user_id === user.userId) {
        myRoleByTeam.set(m.team_id, m.role);
      }
      if (m.role === "captain") {
        const list = captainsByTeam.get(m.team_id) ?? [];
        const label = nameMap.get(m.user_id) ?? "Team Captain";
        if (!list.includes(label)) list.push(label);
        captainsByTeam.set(m.team_id, list);
      }
    }

    const latestAppByTeam = new Map<string, ApplicationDbRow>();
    for (const app of (myAppsRes.data ?? []) as ApplicationDbRow[]) {
      const existing = latestAppByTeam.get(app.team_id);
      // Prefer a pending row if present, otherwise keep newest non-cancelled row
      if (!existing) {
        latestAppByTeam.set(app.team_id, app);
      } else if (existing.status !== "pending" && app.status === "pending") {
        latestAppByTeam.set(app.team_id, app);
      }
    }

    return {
      teams: teamRows.map((t) => {
        const app = latestAppByTeam.get(t.id) ?? null;
        return {
          teamId: t.id,
          name: t.name,
          slug: t.slug,
          clanTag: t.clan_tag,
          logoUrl: t.logo_url ?? null,
          memberCount: memberCountByTeam.get(t.id) ?? 0,
          captainNames: captainsByTeam.get(t.id) ?? [],
          myRole: myRoleByTeam.get(t.id) ?? null,
          myApplication: app
            ? {
                id: app.id,
                status: app.status,
                requestedRole: app.requested_role,
                grantedRole: app.granted_role,
                ign: app.ign,
                note: app.note,
                decisionNote: app.decision_note,
                createdAt: app.created_at,
                reviewedAt: app.reviewed_at,
              }
            : null,
        };
      }),
    };
  });

  // Signed-in user's own applications across teams
  fastify.get("/api/team-applications/mine", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });

    const admin = getAdminSupabaseClient();
    const { data, error } = await admin
      .from("team_applications")
      .select(
        "id, team_id, user_id, ign, requested_role, note, status, granted_role, decision_note, reviewed_by, reviewed_at, created_at, updated_at",
      )
      .eq("user_id", user.userId)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) return reply.code(500).send({ error: error.message });

    const apps = (data ?? []) as ApplicationDbRow[];
    const teamIds = Array.from(new Set(apps.map((a) => a.team_id)));
    const teamMap = new Map<string, { name: string; slug: string; clan_tag: string | null }>();

    if (teamIds.length > 0) {
      const { data: teams } = await admin
        .from("teams")
        .select("id, name, slug, clan_tag")
        .in("id", teamIds);
      for (const t of (teams ?? []) as Array<{ id: string; name: string; slug: string; clan_tag: string | null }>) {
        teamMap.set(t.id, { name: t.name, slug: t.slug, clan_tag: t.clan_tag });
      }
    }

    return {
      applications: apps.map((a) => {
        const team = teamMap.get(a.team_id);
        return {
          id: a.id,
          teamId: a.team_id,
          teamName: team?.name ?? "Team",
          teamSlug: team?.slug ?? "",
          teamClanTag: team?.clan_tag ?? null,
          ign: a.ign,
          requestedRole: a.requested_role,
          note: a.note,
          status: a.status,
          grantedRole: a.granted_role,
          decisionNote: a.decision_note,
          createdAt: a.created_at,
          reviewedAt: a.reviewed_at,
        };
      }),
    };
  });

  // Submit application to join a team
  fastify.post<{ Params: { teamId: string } }>("/api/teams/:teamId/applications", async (request, reply) => {
    if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
    const user = await verifySupabaseRequestUser(request.headers.authorization);
    if (!user) return reply.code(401).send({ error: "Authentication required" });

    const teamId = z.string().uuid().parse(request.params.teamId);
    const body = submitApplicationSchema.parse(request.body);
    const admin = getAdminSupabaseClient();

    const { data: team } = await admin
      .from("teams")
      .select("id, name, slug, clan_tag")
      .eq("id", teamId)
      .maybeSingle();
    if (!team) return reply.code(404).send({ error: "Team not found" });

    const { data: existingMember } = await admin
      .from("team_members")
      .select("role")
      .eq("team_id", teamId)
      .eq("user_id", user.userId)
      .maybeSingle();
    if (existingMember) {
      return reply.code(409).send({ error: `You are already a ${existingMember.role} on ${team.name}.` });
    }

    const { data: pendingApp } = await admin
      .from("team_applications")
      .select("id")
      .eq("team_id", teamId)
      .eq("user_id", user.userId)
      .eq("status", "pending")
      .maybeSingle();
    if (pendingApp) {
      return reply.code(409).send({ error: "You already have a pending application for this team." });
    }

    const noteClean = body.note && body.note.length > 0 ? body.note : null;

    const { data: inserted, error: insertErr } = await admin
      .from("team_applications")
      .insert({
        team_id: teamId,
        user_id: user.userId,
        ign: body.ign,
        requested_role: body.requestedRole,
        note: noteClean,
        status: "pending",
      })
      .select(
        "id, team_id, user_id, ign, requested_role, note, status, granted_role, decision_note, reviewed_by, reviewed_at, created_at, updated_at",
      )
      .single();

    if (insertErr) {
      if (insertErr.code === "23505") {
        return reply.code(409).send({ error: "You already have a pending application for this team." });
      }
      return reply.code(500).send({ error: insertErr.message });
    }

    const row = inserted as ApplicationDbRow;
    await recordTeamAuditLog(admin, {
      teamId,
      user,
      actorName: body.ign,
      actorRole: "applicant",
      action: "application.submit",
      entityType: "application",
      entityId: row.id,
      summary: `${body.ign} applied to join as ${body.requestedRole}`,
      metadata: {
        requestedRole: body.requestedRole,
        ign: body.ign,
        hasNote: Boolean(noteClean),
      },
    });

    return reply.code(201).send({
      application: {
        id: row.id,
        teamId: row.team_id,
        teamName: team.name,
        teamSlug: team.slug,
        teamClanTag: team.clan_tag,
        ign: row.ign,
        requestedRole: row.requested_role,
        note: row.note,
        status: row.status,
        grantedRole: row.granted_role,
        decisionNote: row.decision_note,
        createdAt: row.created_at,
        reviewedAt: row.reviewed_at,
      },
    });
  });

  // Applicant cancels own pending application
  fastify.delete<{ Params: { applicationId: string } }>(
    "/api/team-applications/:applicationId",
    async (request, reply) => {
      if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
      const user = await verifySupabaseRequestUser(request.headers.authorization);
      if (!user) return reply.code(401).send({ error: "Authentication required" });

      const applicationId = z.string().uuid().parse(request.params.applicationId);
      const admin = getAdminSupabaseClient();

      const { data: existing } = await admin
        .from("team_applications")
        .select("id, team_id, user_id, ign, status")
        .eq("id", applicationId)
        .maybeSingle();

      if (!existing) return reply.code(404).send({ error: "Application not found" });
      if (existing.user_id !== user.userId) {
        return reply.code(403).send({ error: "You can only cancel your own application" });
      }
      if (existing.status !== "pending") {
        return reply.code(409).send({ error: "Only pending applications can be cancelled" });
      }

      const { data: updated, error } = await admin
        .from("team_applications")
        .update({ status: "cancelled" })
        .eq("id", applicationId)
        .eq("user_id", user.userId)
        .eq("status", "pending")
        .select("id, status")
        .maybeSingle();

      if (error) return reply.code(500).send({ error: error.message });
      if (!updated) return reply.code(409).send({ error: "Application is no longer pending" });

      await recordTeamAuditLog(admin, {
        teamId: existing.team_id,
        user,
        actorName: existing.ign,
        actorRole: "applicant",
        action: "application.cancel",
        entityType: "application",
        entityId: applicationId,
        summary: `${existing.ign} cancelled their join application`,
        metadata: { ign: existing.ign },
      });

      return { ok: true, id: applicationId, status: "cancelled" };
    },
  );

  // Team staff (Captain, Coach, Platform Admin) list applications
  fastify.get<{ Params: { teamId: string }; Querystring: { status?: string } }>(
    "/api/teams/:teamId/applications",
    async (request, reply) => {
      if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
      const user = await verifySupabaseRequestUser(request.headers.authorization);
      if (!user) return reply.code(401).send({ error: "Authentication required" });

      const teamId = z.string().uuid().parse(request.params.teamId);
      const statusFilter = request.query.status === "all" ? "all" : "pending";
      const admin = getAdminSupabaseClient();

      const { data: membership } = await admin
        .from("team_members")
        .select("role")
        .eq("team_id", teamId)
        .eq("user_id", user.userId)
        .maybeSingle();

      if (!user.isPlatformAdmin && membership?.role !== "captain" && membership?.role !== "coach") {
        return reply.code(403).send({ error: "Captain, Coach, or Admin role required" });
      }

      const [listRes, pendingCountRes] = await Promise.all([
        (() => {
          let q = admin
            .from("team_applications")
            .select(
              "id, team_id, user_id, ign, requested_role, note, status, granted_role, decision_note, reviewed_by, reviewed_at, created_at, updated_at",
            )
            .eq("team_id", teamId)
            .order("created_at", { ascending: false })
            .limit(100);
          if (statusFilter === "pending") {
            q = q.eq("status", "pending");
          }
          return q;
        })(),
        admin
          .from("team_applications")
          .select("id", { head: true, count: "exact" })
          .eq("team_id", teamId)
          .eq("status", "pending"),
      ]);

      if (listRes.error) return reply.code(500).send({ error: listRes.error.message });
      if (pendingCountRes.error) return reply.code(500).send({ error: pendingCountRes.error.message });

      const rows = (listRes.data ?? []) as ApplicationDbRow[];
      const userIds = Array.from(
        new Set(
          rows
            .flatMap((r) => [r.user_id, r.reviewed_by])
            .filter((id): id is string => Boolean(id)),
        ),
      );

      const profileNameMap = await resolveProfileNameMap(admin, userIds);
      const emailMap = new Map<string, string | null>();
      if (user.isPlatformAdmin && userIds.length > 0) {
        const applicantIds = Array.from(new Set(rows.map((r) => r.user_id)));
        const { data: profs } = await admin
          .from("profiles")
          .select("id, email")
          .in("id", applicantIds);
        for (const p of (profs ?? []) as Array<{ id: string; email: string | null }>) {
          emailMap.set(p.id, p.email ?? null);
        }
      }

      return {
        pendingCount: pendingCountRes.count ?? 0,
        applications: rows.map((r) => ({
          id: r.id,
          teamId: r.team_id,
          userId: r.user_id,
          applicantName: profileNameMap.get(r.user_id) ?? r.ign,
          applicantEmail: user.isPlatformAdmin ? (emailMap.get(r.user_id) ?? null) : null,
          ign: r.ign,
          requestedRole: r.requested_role,
          note: r.note,
          status: r.status,
          grantedRole: r.granted_role,
          decisionNote: r.decision_note,
          reviewedByName: r.reviewed_by ? (profileNameMap.get(r.reviewed_by) ?? "Staff") : null,
          reviewedAt: r.reviewed_at,
          createdAt: r.created_at,
        })),
      };
    },
  );

  // Team staff (Captain, Coach, Platform Admin) approve or reject a pending application
  fastify.post<{ Params: { teamId: string; applicationId: string } }>(
    "/api/teams/:teamId/applications/:applicationId/review",
    async (request, reply) => {
      if (!isCloudSupabaseEnabled()) return reply.code(503).send({ error: "Supabase not configured" });
      const user = await verifySupabaseRequestUser(request.headers.authorization);
      if (!user) return reply.code(401).send({ error: "Authentication required" });

      const teamId = z.string().uuid().parse(request.params.teamId);
      const applicationId = z.string().uuid().parse(request.params.applicationId);
      const body = reviewApplicationSchema.parse(request.body);
      const admin = getAdminSupabaseClient();

      const { data: membership } = await admin
        .from("team_members")
        .select("role")
        .eq("team_id", teamId)
        .eq("user_id", user.userId)
        .maybeSingle();

      if (!user.isPlatformAdmin && membership?.role !== "captain" && membership?.role !== "coach") {
        return reply.code(403).send({ error: "Captain, Coach, or Admin role required" });
      }

      const { data: existing } = await admin
        .from("team_applications")
        .select(
          "id, team_id, user_id, ign, requested_role, note, status, granted_role, decision_note, reviewed_by, reviewed_at, created_at, updated_at",
        )
        .eq("id", applicationId)
        .eq("team_id", teamId)
        .maybeSingle();

      if (!existing) return reply.code(404).send({ error: "Application not found" });
      if (existing.status !== "pending") {
        return reply.code(409).send({ error: `Application has already been ${existing.status}.` });
      }

      const isCaptainOrAdmin = user.isPlatformAdmin || membership?.role === "captain";
      const grantedRole =
        body.decision === "approve"
          ? (body.grantedRole ?? existing.requested_role)
          : null;

      if (grantedRole === "captain" && !isCaptainOrAdmin) {
        return reply.code(403).send({ error: "Only Captains or Platform Admins can grant the Captain role" });
      }

      const decisionNoteClean =
        body.decisionNote && body.decisionNote.length > 0 ? body.decisionNote : null;
      const nextStatus = body.decision === "approve" ? "approved" : "rejected";
      const nowIso = new Date().toISOString();

      // Conditional atomic transition prevents concurrent double-review races
      const { data: updated, error: updateErr } = await admin
        .from("team_applications")
        .update({
          status: nextStatus,
          granted_role: grantedRole,
          decision_note: decisionNoteClean,
          reviewed_by: user.userId,
          reviewed_at: nowIso,
        })
        .eq("id", applicationId)
        .eq("team_id", teamId)
        .eq("status", "pending")
        .select(
          "id, team_id, user_id, ign, requested_role, note, status, granted_role, decision_note, reviewed_by, reviewed_at, created_at, updated_at",
        )
        .maybeSingle();

      if (updateErr) return reply.code(500).send({ error: updateErr.message });
      if (!updated) {
        return reply.code(409).send({ error: "Application was already reviewed by someone else." });
      }

      const actorRole = user.isPlatformAdmin ? "admin" : (membership?.role ?? "captain");

      if (body.decision === "approve" && grantedRole) {
        const { error: memberErr } = await admin
          .from("team_members")
          .upsert(
            {
              team_id: teamId,
              user_id: existing.user_id,
              role: grantedRole,
            },
            { onConflict: "team_id,user_id", ignoreDuplicates: true },
          );
        if (memberErr) {
          return reply.code(500).send({ error: memberErr.message });
        }

        const { data: prof } = await admin
          .from("profiles")
          .select("default_team_id")
          .eq("id", existing.user_id)
          .maybeSingle();
        if (prof && !prof.default_team_id) {
          await admin
            .from("profiles")
            .update({ default_team_id: teamId })
            .eq("id", existing.user_id);
        }

        await recordTeamAuditLog(admin, {
          teamId,
          user,
          actorRole,
          action: "application.approve",
          entityType: "application",
          entityId: applicationId,
          summary: `Approved ${existing.ign} as ${grantedRole}`,
          metadata: {
            applicantUserId: existing.user_id,
            ign: existing.ign,
            requestedRole: existing.requested_role,
            grantedRole,
            decisionNote: decisionNoteClean,
          },
        });
      } else {
        await recordTeamAuditLog(admin, {
          teamId,
          user,
          actorRole,
          action: "application.reject",
          entityType: "application",
          entityId: applicationId,
          summary: `Rejected application from ${existing.ign}`,
          metadata: {
            applicantUserId: existing.user_id,
            ign: existing.ign,
            requestedRole: existing.requested_role,
            decisionNote: decisionNoteClean,
          },
        });
      }

      const reviewerNames = await resolveProfileNameMap(admin, [user.userId, existing.user_id]);
      const row = updated as ApplicationDbRow;
      return {
        application: {
          id: row.id,
          teamId: row.team_id,
          userId: row.user_id,
          applicantName: reviewerNames.get(row.user_id) ?? row.ign,
          applicantEmail: null,
          ign: row.ign,
          requestedRole: row.requested_role,
          note: row.note,
          status: row.status,
          grantedRole: row.granted_role,
          decisionNote: row.decision_note,
          reviewedByName: reviewerNames.get(user.userId) ?? "Staff",
          reviewedAt: row.reviewed_at,
          createdAt: row.created_at,
        },
      };
    },
  );
};
