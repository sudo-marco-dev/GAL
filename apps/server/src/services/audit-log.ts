import type { SupabaseClient } from "@supabase/supabase-js";
import type { AuthenticatedUser } from "./supabase.js";

export type AuditAction =
  | "replay.import"
  | "replay.merge_pov"
  | "replay.duplicate"
  | "replay.rejected"
  | "replay.update"
  | "replay.flag_override"
  | "replay.delete"
  | "scrim.create"
  | "scrim.update"
  | "scrim.delete"
  | "roster.create"
  | "roster.update"
  | "roster.delete"
  | "player.alias_update"
  | "player.alias_reset"
  | "invite.create"
  | "invite.revoke"
  | "member.join"
  | "member.role_update"
  | "member.remove"
  | "team.update"
  | "team.logo_update"
  | "team.logo_remove"
  | "application.submit"
  | "application.approve"
  | "application.reject"
  | "application.cancel";

export interface TeamAuditEntryInput {
  teamId: string;
  actorUserId?: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  user?: AuthenticatedUser;
  action: AuditAction;
  entityType: "replay" | "scrim" | "roster" | "player" | "invite" | "member" | "team" | "application";
  entityId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

/**
 * Resolves user IDs to safe display names (display_name or email local-part)
 * so raw email addresses are never leaked to non-admin clients.
 */
export async function resolveProfileNameMap(
  admin: SupabaseClient,
  userIds: Array<string | null | undefined>,
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(userIds.filter((id): id is string => Boolean(id && id.trim()))));
  const map = new Map<string, string>();
  if (unique.length === 0) return map;

  const { data } = await admin
    .from("profiles")
    .select("id, display_name, email")
    .in("id", unique);

  for (const row of data ?? []) {
    const id = String(row.id ?? "");
    if (!id) continue;
    const display = row.display_name ? String(row.display_name).trim() : "";
    const emailLocal = row.email ? String(row.email).split("@")[0].trim() : "";
    if (display) map.set(id, display);
    else if (emailLocal) map.set(id, emailLocal);
  }
  return map;
}

/**
 * Best-effort immutable append into public.team_audit_logs (service_role only).
 * Never throws so primary user mutations cannot be rolled back by a logging issue.
 */
export async function recordTeamAuditLog(
  admin: SupabaseClient,
  input: TeamAuditEntryInput,
): Promise<void> {
  try {
    const actorUserId = input.actorUserId ?? input.user?.userId ?? null;
    const actorEmail = input.actorEmail ?? input.user?.email ?? null;
    let actorName = (input.actorName ?? "").trim();

    if (!actorName && actorUserId) {
      const { data: prof } = await admin
        .from("profiles")
        .select("display_name, email")
        .eq("id", actorUserId)
        .maybeSingle();
      actorName =
        (prof?.display_name && String(prof.display_name).trim()) ||
        (prof?.email && String(prof.email).split("@")[0]) ||
        "";
    }
    if (!actorName) {
      actorName = actorEmail ? actorEmail.split("@")[0] : "System";
    }

    const actorRole = input.actorRole ?? (input.user?.isPlatformAdmin ? "admin" : "member");

    const { error } = await admin.from("team_audit_logs").insert({
      team_id: input.teamId,
      actor_user_id: actorUserId,
      actor_name: actorName,
      actor_email: actorEmail,
      actor_role: actorRole,
      action: input.action,
      entity_type: input.entityType,
      entity_id: input.entityId ?? null,
      summary: input.summary.slice(0, 400),
      metadata_json: input.metadata ?? {},
    });
    if (error) {
      console.error("[audit-log] insert failed:", error.message);
    }
  } catch (err) {
    console.error("[audit-log] unexpected error:", err);
  }
}
