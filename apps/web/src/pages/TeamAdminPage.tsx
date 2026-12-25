import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  History,
  Inbox,
  KeyRound,
  Link2,
  Loader2,
  Pencil,
  Plus,
  Search,
  Shield,
  Tag,
  Trash2,
  UserMinus,
  Users,
  XCircle,
} from "lucide-react";
import { PlayerAliasModal } from "../components/PlayerAliasModal";
import { TeamDirectoryPanel } from "../components/TeamDirectoryPanel";
import { useAuth } from "../context/AuthContext";
import { fetchKnownPlayers, type KnownPlayerRecord } from "../lib/api";
import {
  createTeamInvite,
  fetchTeamApplications,
  fetchTeamAuditLogs,
  fetchTeamInvites,
  linkOwnCodmUid,
  removeTeamMember,
  reviewTeamApplication,
  revokeTeamInvite,
  updateTeamMemberRole,
  updateTeamWorkspace,
  type CloudInviteRecord,
  type TeamApplicationRecord,
  type TeamAuditLogEntry,
} from "../lib/cloudApi";
import { supabase } from "../lib/supabaseClient";
import { PrismSelect } from "../components/PrismSelect";
import { usePrismDialog } from "../components/PrismDialog";
import { TeamLogoBadge } from "../components/TeamLogoBadge";
import { TeamLogoManager } from "../components/TeamLogoManager";

interface RosterMemberRow {
  user_id: string;
  role: "captain" | "coach" | "player";
  joined_at: string;
  display_name: string;
  email: string | null;
  codm_player_uid: string | null;
}

type TeamTab = "roster" | "applications" | "igns" | "audit";

const ACTION_GROUP_LABELS: Record<string, string> = {
  replay: "Imports & Replays",
  scrim: "Scrims",
  roster: "Rosters",
  player: "IGN Changes",
  invite: "Invites",
  application: "Applications",
  member: "Members",
  team: "Team Settings",
};

function actionTone(action: string): string {
  if (
    action.endsWith(".delete") ||
    action.endsWith(".revoke") ||
    action.endsWith(".remove") ||
    action.endsWith(".rejected") ||
    action.endsWith(".reject") ||
    action.endsWith(".cancel")
  ) {
    return "border-rose-500/30 bg-rose-500/10 text-rose-200";
  }
  if (action.endsWith(".duplicate") || action.endsWith(".submit")) {
    return "border-amber-500/30 bg-amber-500/10 text-amber-200";
  }
  if (action.endsWith(".flag_override")) {
    return "border-prism/30 bg-prism/10 text-prism-soft";
  }
  if (
    action.endsWith(".import") ||
    action.endsWith(".merge_pov") ||
    action.endsWith(".join") ||
    action.endsWith(".approve")
  ) {
    return "border-prism/30 bg-prism/10 text-prism-hi";
  }
  if (action.includes("alias")) {
    return "border-amber-500/30 bg-amber-500/10 text-amber-200";
  }
  return "border-white/10 bg-[#171a1f] text-[#a0a6b2]";
}

export const TeamAdminPage: React.FC = () => {
  const { authEnabled, activeTeam, profile, redeemInviteCode, refreshAuth } = useAuth();
  const { confirm } = usePrismDialog();
  const canManage =
    !authEnabled ||
    Boolean(profile?.isPlatformAdmin) ||
    activeTeam?.role === "captain" ||
    activeTeam?.role === "coach";
  const isCaptainOrAdmin =
    !authEnabled || Boolean(profile?.isPlatformAdmin) || activeTeam?.role === "captain";

  const [tab, setTab] = useState<TeamTab>("roster");
  const [members, setMembers] = useState<RosterMemberRow[]>([]);
  const [invites, setInvites] = useState<CloudInviteRecord[]>([]);
  const [players, setPlayers] = useState<KnownPlayerRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<TeamAuditLogEntry[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditEntityFilter, setAuditEntityFilter] = useState("");
  const [auditSearch, setAuditSearch] = useState("");
  const [ignSearch, setIgnSearch] = useState("");
  const [aliasTarget, setAliasTarget] = useState<KnownPlayerRecord | null>(null);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);
  const [editTeamOpen, setEditTeamOpen] = useState(false);
  const [teamNameDraft, setTeamNameDraft] = useState("");
  const [teamTagDraft, setTeamTagDraft] = useState("");
  const [savingTeam, setSavingTeam] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const [newRole, setNewRole] = useState<"player" | "coach" | "captain">("player");
  const [newMaxUses, setNewMaxUses] = useState<string>("5");
  const [newDays, setNewDays] = useState<string>("14");
  const [creating, setCreating] = useState(false);

  const [joinCode, setJoinCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinFeedback, setJoinFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [browseTeamsOpen, setBrowseTeamsOpen] = useState(false);

  const [applications, setApplications] = useState<TeamApplicationRecord[]>([]);
  const [pendingAppCount, setPendingAppCount] = useState(0);
  const [appStatusFilter, setAppStatusFilter] = useState<"pending" | "all">("pending");
  const [appsLoading, setAppsLoading] = useState(false);
  const [reviewBusyId, setReviewBusyId] = useState<string | null>(null);
  const [approveRoleDrafts, setApproveRoleDrafts] = useState<Record<string, "player" | "coach" | "captain">>({});
  const [rejectingAppId, setRejectingAppId] = useState<string | null>(null);
  const [rejectNoteDraft, setRejectNoteDraft] = useState("");

  const [linkingUid, setLinkingUid] = useState(false);
  const [selectedOwnUid, setSelectedOwnUid] = useState<string>(profile?.codmPlayerUid ?? "");

  useEffect(() => {
    setSelectedOwnUid(profile?.codmPlayerUid ?? "");
  }, [profile?.codmPlayerUid]);

  const loadApplications = useCallback(async () => {
    if (!authEnabled || !activeTeam || !canManage) return;
    setAppsLoading(true);
    try {
      const res = await fetchTeamApplications(activeTeam.teamId, appStatusFilter);
      setApplications(res.applications);
      setPendingAppCount(res.pendingCount);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load team applications");
    } finally {
      setAppsLoading(false);
    }
  }, [authEnabled, activeTeam, canManage, appStatusFilter]);

  const loadData = useCallback(async () => {
    if (!authEnabled || !activeTeam || !supabase) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [mRes, pRes] = await Promise.all([
        supabase
          .from("team_members")
          .select("user_id, role, joined_at, profiles!inner(display_name, email, codm_player_uid)")
          .eq("team_id", activeTeam.teamId),
        fetchKnownPlayers().catch(() => ({ players: [] })),
      ]);

      if (mRes.error) throw mRes.error;
      const mapped: RosterMemberRow[] = ((mRes.data ?? []) as Array<{
        user_id: string;
        role: string;
        joined_at: string;
        profiles:
          | { display_name: string; email: string | null; codm_player_uid: string | null }
          | Array<{ display_name: string; email: string | null; codm_player_uid: string | null }>;
      }>).map((row) => {
        const p = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
        return {
          user_id: row.user_id,
          role: row.role === "captain" || row.role === "coach" ? row.role : "player",
          joined_at: row.joined_at,
          display_name: p?.display_name || p?.email || "Member",
          email: p?.email ?? null,
          codm_player_uid: p?.codm_player_uid ?? null,
        };
      });
      setMembers(mapped);
      setPlayers(pRes.players ?? []);

      if (canManage) {
        const [invRes, appRes] = await Promise.all([
          fetchTeamInvites(activeTeam.teamId),
          fetchTeamApplications(activeTeam.teamId, "pending").catch(() => ({
            pendingCount: 0,
            applications: [] as TeamApplicationRecord[],
          })),
        ]);
        setInvites(invRes.invites);
        setPendingAppCount(appRes.pendingCount);
      } else {
        setInvites([]);
        setPendingAppCount(0);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load team roster");
    } finally {
      setLoading(false);
    }
  }, [authEnabled, activeTeam, canManage]);

  const loadAuditLogs = useCallback(async () => {
    if (!authEnabled || !activeTeam || !canManage) return;
    setAuditLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchTeamAuditLogs(activeTeam.teamId, {
        entityType: auditEntityFilter || undefined,
        search: auditSearch.trim() || undefined,
        limit: 120,
      });
      setAuditLogs(res.logs);
      setAuditTotal(res.total);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load audit log");
    } finally {
      setAuditLoading(false);
    }
  }, [authEnabled, activeTeam, canManage, auditEntityFilter, auditSearch]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (tab === "audit" && canManage) {
      void loadAuditLogs();
    }
  }, [tab, canManage, loadAuditLogs]);

  useEffect(() => {
    if (tab === "applications" && canManage) {
      void loadApplications();
    }
  }, [tab, canManage, loadApplications]);

  const handleApproveApplication = async (app: TeamApplicationRecord) => {
    if (!activeTeam) return;
    const role = approveRoleDrafts[app.id] ?? app.requestedRole;
    setReviewBusyId(app.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await reviewTeamApplication(activeTeam.teamId, app.id, {
        decision: "approve",
        grantedRole: role,
      });
      setStatusMsg(`Approved ${app.ign} as ${role}.`);
      await Promise.all([loadApplications(), loadData()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to approve application");
    } finally {
      setReviewBusyId(null);
    }
  };

  const handleRejectApplication = async (app: TeamApplicationRecord) => {
    if (!activeTeam) return;
    setReviewBusyId(app.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await reviewTeamApplication(activeTeam.teamId, app.id, {
        decision: "reject",
        decisionNote: rejectNoteDraft.trim() || null,
      });
      setStatusMsg(`Rejected application from ${app.ign}.`);
      setRejectingAppId(null);
      setRejectNoteDraft("");
      await loadApplications();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to reject application");
    } finally {
      setReviewBusyId(null);
    }
  };

  const sortedPlayersForIgn = useMemo(() => {
    const q = ignSearch.trim().toLowerCase();
    const list = q
      ? players.filter(
          (p) =>
            p.ign.toLowerCase().includes(q) ||
            p.allIgns.some((a) => a.toLowerCase().includes(q)) ||
            p.id.includes(q),
        )
      : players;
    return [...list].sort((a, b) => {
      const multiDiff = (b.allIgns.length > 1 ? 1 : 0) - (a.allIgns.length > 1 ? 1 : 0);
      if (multiDiff !== 0) return multiDiff;
      return b.matchesCount - a.matchesCount;
    });
  }, [players, ignSearch]);

  const multiIgnCount = useMemo(
    () => players.filter((p) => p.allIgns.length > 1).length,
    [players],
  );

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTeam) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      const maxUses = newMaxUses.trim() ? Math.max(1, Number(newMaxUses)) : null;
      const expiresInDays = newDays.trim() ? Math.max(1, Number(newDays)) : null;
      const { invite } = await createTeamInvite(activeTeam.teamId, {
        role: newRole,
        maxUses: Number.isFinite(maxUses) ? maxUses : null,
        expiresInDays: Number.isFinite(expiresInDays) ? expiresInDays : null,
      });
      setInvites((prev) => [invite, ...prev]);
      setStatusMsg(`Invite ${invite.code} created.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create invite code");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (inviteId: string) => {
    if (!activeTeam) return;
    setErrorMsg(null);
    try {
      await revokeTeamInvite(activeTeam.teamId, inviteId);
      setInvites((prev) => prev.map((i) => (i.id === inviteId ? { ...i, revoked: true } : i)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to revoke invite");
    }
  };

  const handleRoleChange = async (userId: string, nextRole: "captain" | "coach" | "player") => {
    if (!activeTeam) return;
    setErrorMsg(null);
    try {
      await updateTeamMemberRole(activeTeam.teamId, userId, nextRole);
      setMembers((prev) => prev.map((m) => (m.user_id === userId ? { ...m, role: nextRole } : m)));
      setStatusMsg("Member role updated.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update role");
    }
  };

  const handleRemoveMember = async (member: RosterMemberRow) => {
    if (!activeTeam) return;
    const ok = await confirm({
      title: "Remove member",
      message: `Remove ${member.display_name} from ${activeTeam.name}?`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    setErrorMsg(null);
    try {
      await removeTeamMember(activeTeam.teamId, member.user_id);
      setMembers((prev) => prev.filter((m) => m.user_id !== member.user_id));
      setStatusMsg(`${member.display_name} removed from team.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to remove member");
    }
  };

  const handleSaveOwnUid = async () => {
    setLinkingUid(true);
    setErrorMsg(null);
    try {
      await linkOwnCodmUid(selectedOwnUid || null);
      await refreshAuth();
      setStatusMsg(selectedOwnUid ? `Linked account to UID ${selectedOwnUid}.` : "Unlinked CODM UID.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to link CODM UID");
    } finally {
      setLinkingUid(false);
    }
  };

  const handleCopy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleJoinAnother = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinFeedback(null);
    setJoining(true);
    try {
      const res = await redeemInviteCode(joinCode);
      if (res.error) {
        setJoinFeedback({ kind: "err", text: res.error });
      } else {
        setJoinFeedback({ kind: "ok", text: `Joined ${res.teamName ?? "team"}.` });
        setJoinCode("");
      }
    } finally {
      setJoining(false);
    }
  };

  if (!authEnabled || !activeTeam) {
    return (
      <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-6 text-xs text-[#a0a6b2]">
        Team accounts and invite codes are active when connected to Supabase cloud mode.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex items-center gap-3">
            <TeamLogoBadge
              name={activeTeam.name}
              clanTag={activeTeam.clanTag}
              logoUrl={activeTeam.logoUrl}
              size="lg"
            />
            <div className="min-w-0">
              <h1 className="text-lg font-semibold tracking-tight text-[#f4f5f7] flex items-center gap-2 flex-wrap">
                <span>
                  {activeTeam.clanTag ? `[${activeTeam.clanTag}] ` : ""}
                  {activeTeam.name}
                </span>
                {isCaptainOrAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setTeamNameDraft(activeTeam.name);
                      setTeamTagDraft(activeTeam.clanTag ?? "");
                      setEditTeamOpen(true);
                    }}
                    aria-label="Edit team name and clan tag"
                    title="Edit team name and clan tag"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/10 bg-[#101214] text-[11px] font-medium text-[#a0a6b2] hover:text-prism-soft"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                )}
              </h1>
              <p className="text-xs text-[#a0a6b2] mt-1">
                Role: <span className="text-prism-soft font-medium capitalize">{activeTeam.role}</span> · Manage members, canonical player IGNs, and immutable audit trail
              </p>
            </div>
          </div>
        </div>

        {canManage && (
          <TeamLogoManager
            teamId={activeTeam.teamId}
            teamName={activeTeam.name}
            clanTag={activeTeam.clanTag}
            logoUrl={activeTeam.logoUrl}
            onChanged={async (nextLogoUrl) => {
              await refreshAuth();
              setStatusMsg(nextLogoUrl ? "Team logo updated." : "Team logo removed.");
              void loadAuditLogs();
            }}
          />
        )}
      </div>

      <div className="flex flex-wrap rounded-md border border-white/10 bg-[#0c0e11] p-0.5 text-xs gap-0.5">
          {[
            { id: "roster" as TeamTab, label: "Roster & Invites", Icon: Users, badge: 0 },
            ...(canManage
              ? [
                  {
                    id: "applications" as TeamTab,
                    label: "Applications",
                    Icon: Inbox,
                    badge: pendingAppCount,
                  },
                ]
              : []),
            {
              id: "igns" as TeamTab,
              label: multiIgnCount > 0 ? `Player IGNs (${multiIgnCount} changed)` : "Player IGNs",
              Icon: Tag,
              badge: 0,
            },
            ...(canManage ? [{ id: "audit" as TeamTab, label: "Audit Log", Icon: History, badge: 0 }] : []),
          ].map(({ id, label, Icon, badge }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                  active
                    ? "prism-active-surface text-[#f4f5f7]"
                    : "text-[#a0a6b2] hover:text-[#f4f5f7]"
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${active ? "text-prism" : "text-[#6c7382]"}`} />
                <span>{label}</span>
                {badge > 0 && (
                  <span className="ml-0.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-prism text-prism-ink font-mono text-[10px] font-bold tabular-nums">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

      {errorMsg && (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-md border border-prism/30 bg-prism/10 px-3 py-2 text-xs text-prism-hi flex items-center justify-between">
          <span>{statusMsg}</span>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="text-prism-soft/70 hover:text-prism-hi text-[11px]"
          >
            Dismiss
          </button>
        </div>
      )}

      {tab === "roster" && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium text-[#f4f5f7]">
                  Team Members ({members.length})
                </h2>
                {loading && <Loader2 className="w-3.5 h-3.5 text-prism animate-spin" />}
              </div>
              <div className="divide-y divide-white/[0.06]">
                {members.map((m) => {
                  const isSelf = m.user_id === profile?.id;
                  return (
                    <div key={m.user_id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-[#f4f5f7] truncate flex items-center gap-2">
                          <span>{m.display_name}</span>
                          {m.codm_player_uid && (
                            <span className="font-mono text-[10px] text-[#6c7382] px-1.5 py-0.5 rounded bg-[#08090a] border border-white/[0.06]">
                              UID …{m.codm_player_uid.slice(-6)}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#6c7382] truncate">{m.email ?? m.user_id}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isCaptainOrAdmin && !isSelf ? (
                          <>
                            <PrismSelect
                              aria-label={`Role for ${m.display_name}`}
                              value={m.role}
                              onChange={(e) =>
                                void handleRoleChange(m.user_id, e.target.value as "captain" | "coach" | "player")
                              }
                              className="h-7 rounded border border-white/10 bg-[#08090a] px-2 text-[11px] text-[#f4f5f7]"
                            >
                              <option value="player">Player</option>
                              <option value="coach">Coach</option>
                              <option value="captain">Captain</option>
                            </PrismSelect>
                            <button
                              type="button"
                              onClick={() => void handleRemoveMember(m)}
                              title={`Remove ${m.display_name}`}
                              className="p-1.5 rounded border border-white/10 text-[#6c7382] hover:text-rose-300 hover:border-rose-500/40 transition-colors"
                            >
                              <UserMinus className="w-3.5 h-3.5" />
                            </button>
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded border border-white/10 bg-[#08090a] px-2 py-0.5 text-[11px] text-[#a0a6b2] capitalize">
                            {m.role === "captain" && <Shield className="w-3 h-3 text-prism" />}
                            {m.role}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
                <h2 className="text-sm font-medium text-[#f4f5f7] flex items-center gap-1.5">
                  <Link2 className="w-4 h-4 text-prism" />
                  Link My CODM Player UID
                </h2>
                <p className="text-xs text-[#a0a6b2]">
                  Links your account to your permanent in-game UID so My Stats opens straight to you and you can update your own current IGN.
                </p>
                <div className="flex gap-2">
                  <PrismSelect
                    aria-label="My CODM player UID"
                    value={selectedOwnUid}
                    onChange={(e) => setSelectedOwnUid(e.target.value)}
                    className="flex-1 min-w-0 h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs text-[#f4f5f7]"
                  >
                    <option value="">Not linked</option>
                    {players.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.ign} (UID …{p.id.slice(-6)} · {p.matchesCount}m)
                      </option>
                    ))}
                  </PrismSelect>
                  <button
                    type="button"
                    disabled={linkingUid}
                    onClick={() => void handleSaveOwnUid()}
                    className="h-8 px-3 rounded-md bg-[#f4f5f7] hover:bg-white text-[#08090a] text-xs font-semibold shrink-0 disabled:opacity-50"
                  >
                    {linkingUid ? "Saving..." : "Save"}
                  </button>
                </div>
              </div>

              <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3">
                <h2 className="text-sm font-medium text-[#f4f5f7] flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-prism" />
                  Join Another Team
                </h2>
                <form onSubmit={(e) => void handleJoinAnother(e)} className="flex gap-2">
                  <input
                    type="text"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="CLAN-XXXX-XXXX"
                    className="flex-1 h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs font-mono text-[#f4f5f7] placeholder:text-[#6c7382] focus:outline-none focus:border-prism/60"
                  />
                  <button
                    type="submit"
                    disabled={joining || !joinCode.trim()}
                    className="h-8 px-3 rounded-md border border-white/10 bg-[#171a1f] hover:bg-[#252b38] text-[#f4f5f7] text-xs font-medium disabled:opacity-50"
                  >
                    {joining ? "Joining..." : "Join"}
                  </button>
                </form>
                {joinFeedback && (
                  <div className={`text-xs ${joinFeedback.kind === "ok" ? "text-prism-soft" : "text-rose-300"}`}>
                    {joinFeedback.text}
                  </div>
                )}
                <div className="pt-2 border-t border-white/[0.06] space-y-3">
                  <button
                    type="button"
                    onClick={() => setBrowseTeamsOpen((v) => !v)}
                    className="w-full flex items-center justify-between text-xs text-prism hover:text-prism-soft transition-colors"
                  >
                    <span>Browse &amp; apply to another team</span>
                    {browseTeamsOpen ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {browseTeamsOpen && <TeamDirectoryPanel compact />}
                </div>
              </div>
            </div>
          </div>

          {canManage && (
            <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-medium text-[#f4f5f7]">Team Invite Codes</h2>
                  <p className="text-xs text-[#a0a6b2]">
                    Share an invite code with teammates or coaches to grant scoped access to this team only.
                  </p>
                </div>
              </div>

              <form onSubmit={(e) => void handleCreateInvite(e)} className="flex flex-wrap items-end gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-[#a0a6b2] block">Role</label>
                  <PrismSelect
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as "player" | "coach" | "captain")}
                    className="h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs text-[#f4f5f7]"
                  >
                    <option value="player">Player</option>
                    <option value="coach">Coach</option>
                    <option value="captain">Captain</option>
                  </PrismSelect>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-[#a0a6b2] block">Max Uses</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={newMaxUses}
                    onChange={(e) => setNewMaxUses(e.target.value)}
                    className="w-20 h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs text-[#f4f5f7]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-[#a0a6b2] block">Expires (days)</label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={newDays}
                    onChange={(e) => setNewDays(e.target.value)}
                    className="w-24 h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs text-[#f4f5f7]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={creating}
                  className="h-8 px-3 rounded-md bg-[#f4f5f7] hover:bg-white text-[#08090a] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  Generate Code
                </button>
              </form>

              <div className="sm:hidden divide-y divide-white/[0.06]">
                {invites.length === 0 ? (
                  <div className="py-4 text-xs text-[#6c7382]">No invite codes yet.</div>
                ) : (
                  invites.map((inv) => {
                    const expired = Boolean(inv.expires_at && new Date(inv.expires_at) <= new Date());
                    const exhausted = inv.max_uses !== null && inv.uses_count >= inv.max_uses;
                    const active = !inv.revoked && !expired && !exhausted;
                    return (
                      <div key={inv.id} className="py-3 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[#f4f5f7] font-medium truncate">{inv.code}</span>
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium border shrink-0 ${
                              active
                                ? "bg-prism/10 border-prism/30 text-prism-soft"
                                : "bg-white/5 border-white/10 text-[#6c7382]"
                            }`}
                          >
                            {inv.revoked ? "Revoked" : expired ? "Expired" : exhausted ? "Full" : "Active"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[#a0a6b2] capitalize">
                            {inv.role} · <span className="font-mono tabular-nums">{inv.uses_count}{inv.max_uses !== null ? `/${inv.max_uses}` : ""} uses</span>
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleCopy(inv.code)}
                              className="inline-flex items-center gap-1 h-9 rounded border border-white/10 bg-[#171a1f] px-3 text-[11px] text-[#f4f5f7]"
                            >
                              {copiedCode === inv.code ? <Check className="w-3.5 h-3.5 text-prism" /> : <Copy className="w-3.5 h-3.5" />}
                              {copiedCode === inv.code ? "Copied" : "Copy"}
                            </button>
                            {!inv.revoked && (
                              <button
                                type="button"
                                aria-label={`Revoke invite ${inv.code}`}
                                onClick={() => void handleRevoke(inv.id)}
                                className="inline-flex items-center justify-center h-9 w-9 rounded border border-rose-500/30 bg-rose-500/10 text-rose-200"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-[11px] text-[#a0a6b2] border-b border-white/[0.08]">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Code</th>
                      <th className="py-2 pr-3 font-medium">Role</th>
                      <th className="py-2 pr-3 font-medium">Uses</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {invites.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-4 text-[#6c7382]">
                          No invite codes yet.
                        </td>
                      </tr>
                    ) : (
                      invites.map((inv) => {
                        const expired = Boolean(inv.expires_at && new Date(inv.expires_at) <= new Date());
                        const exhausted = inv.max_uses !== null && inv.uses_count >= inv.max_uses;
                        const active = !inv.revoked && !expired && !exhausted;
                        return (
                          <tr key={inv.id}>
                            <td className="py-2 pr-3 font-mono text-[#f4f5f7]">{inv.code}</td>
                            <td className="py-2 pr-3 capitalize text-[#a0a6b2]">{inv.role}</td>
                            <td className="py-2 pr-3 font-mono tabular-nums text-[#a0a6b2]">
                              {inv.uses_count}
                              {inv.max_uses !== null ? `/${inv.max_uses}` : ""}
                            </td>
                            <td className="py-2 pr-3">
                              <span
                                className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                                  active
                                    ? "bg-prism/10 border-prism/30 text-prism-soft"
                                    : "bg-white/5 border-white/10 text-[#6c7382]"
                                }`}
                              >
                                {inv.revoked ? "Revoked" : expired ? "Expired" : exhausted ? "Full" : "Active"}
                              </span>
                            </td>
                            <td className="py-2 text-right space-x-1.5">
                              <button
                                type="button"
                                onClick={() => void handleCopy(inv.code)}
                                className="inline-flex items-center gap-1 rounded border border-white/10 bg-[#171a1f] px-2 py-1 text-[11px] text-[#f4f5f7] hover:bg-[#252b38]"
                              >
                                {copiedCode === inv.code ? <Check className="w-3 h-3 text-prism" /> : <Copy className="w-3 h-3" />}
                                {copiedCode === inv.code ? "Copied" : "Copy"}
                              </button>
                              {!inv.revoked && (
                                <button
                                  type="button"
                                  onClick={() => void handleRevoke(inv.id)}
                                  className="inline-flex items-center rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {tab === "applications" && canManage && (
        <div className="rounded-lg border border-white/[0.08] bg-[#101214] overflow-hidden">
          <div className="border-b border-white/[0.08] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium text-[#f4f5f7] flex items-center gap-2">
                <span>Join Applications</span>
                {pendingAppCount > 0 && (
                  <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-prism text-prism-ink font-mono text-[10px] font-bold tabular-nums">
                    {pendingAppCount} pending
                  </span>
                )}
              </h2>
              <p className="text-xs text-[#a0a6b2]">
                Approve applicants directly into your roster or reject with an optional note.
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-md border border-white/10 bg-[#08090a] p-0.5 text-[11px]">
              {(["pending", "all"] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setAppStatusFilter(status)}
                  className={`px-2.5 py-1 rounded capitalize transition-colors ${
                    appStatusFilter === status
                      ? "bg-[#171a1f] text-bone font-medium"
                      : "text-ink-3 hover:text-bone"
                  }`}
                >
                  {status === "pending" ? "Pending" : "All"}
                </button>
              ))}
            </div>
          </div>

          {appsLoading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-ink-3">
              <Loader2 className="w-4 h-4 text-prism animate-spin" />
              Loading applications…
            </div>
          ) : applications.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[#6c7382]">
              {appStatusFilter === "pending"
                ? "No pending applications right now."
                : "No applications submitted yet."}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {applications.map((app) => {
                const isPending = app.status === "pending";
                const isBusy = reviewBusyId === app.id;
                const isRejecting = rejectingAppId === app.id;
                const roleValue = approveRoleDrafts[app.id] ?? app.requestedRole;
                return (
                  <div key={app.id} className="px-4 py-3.5 space-y-2.5 text-xs">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-bone">{app.ign}</span>
                          {app.applicantName && app.applicantName !== app.ign && (
                            <span className="text-[11px] text-ink-3">({app.applicantName})</span>
                          )}
                          <span className="px-1.5 py-0.5 rounded border border-white/10 bg-[#08090a] font-mono text-[10px] text-ink-2 capitalize">
                            Requested: {app.requestedRole}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border font-mono text-[10px] uppercase ${
                              app.status === "approved"
                                ? "border-prism/35 bg-prism/10 text-prism-hi"
                                : app.status === "rejected" || app.status === "cancelled"
                                  ? "border-rose-500/35 bg-rose-500/10 text-rose-200"
                                  : "border-amber-500/35 bg-amber-500/10 text-amber-200"
                            }`}
                          >
                            {app.status}
                          </span>
                        </div>
                        {app.applicantEmail && (
                          <div className="text-[11px] font-mono text-ink-3">{app.applicantEmail}</div>
                        )}
                        {app.note && (
                          <div className="text-xs text-ink-2 bg-[#08090a] border border-white/[0.06] rounded px-2.5 py-1.5 max-w-xl">
                            “{app.note}”
                          </div>
                        )}
                        <div className="text-[11px] text-ink-3">
                          Applied {new Date(app.createdAt).toLocaleString()}
                          {app.reviewedByName && app.reviewedAt && (
                            <span>
                              {" "}· Reviewed by {app.reviewedByName}
                              {app.grantedRole ? ` as ${app.grantedRole}` : ""}
                            </span>
                          )}
                        </div>
                        {app.decisionNote && (
                          <div className="text-[11px] text-ink-2">
                            Decision note: “{app.decisionNote}”
                          </div>
                        )}
                      </div>

                      {isPending && !isRejecting && (
                        <div className="flex items-center gap-2 shrink-0 flex-wrap">
                          <PrismSelect
                            aria-label={`Approve role for ${app.ign}`}
                            value={roleValue}
                            disabled={isBusy}
                            onChange={(e) =>
                              setApproveRoleDrafts((prev) => ({
                                ...prev,
                                [app.id]: e.target.value as "player" | "coach" | "captain",
                              }))
                            }
                            className="h-8 rounded-md border border-white/10 bg-[#08090a] px-2 text-xs text-bone"
                          >
                            <option value="player">Player</option>
                            <option value="coach">Coach</option>
                            {isCaptainOrAdmin && <option value="captain">Captain</option>}
                          </PrismSelect>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleApproveApplication(app)}
                            className="h-8 px-3 rounded-md bg-prism text-prism-ink font-semibold text-xs inline-flex items-center gap-1 hover:bg-prism-soft disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setRejectingAppId(app.id);
                              setRejectNoteDraft("");
                            }}
                            className="h-8 px-3 rounded-md border border-rose-500/35 bg-rose-500/10 text-rose-200 font-medium text-xs inline-flex items-center gap-1 hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        </div>
                      )}
                    </div>

                    {isPending && isRejecting && (
                      <div className="rounded-md border border-rose-500/25 bg-[#08090a] p-3 flex flex-col sm:flex-row sm:items-center gap-2">
                        <input
                          type="text"
                          maxLength={300}
                          value={rejectNoteDraft}
                          onChange={(e) => setRejectNoteDraft(e.target.value)}
                          placeholder="Optional reason note shown to applicant…"
                          className="flex-1 h-8 rounded border border-white/10 bg-surface px-2.5 text-xs text-bone placeholder:text-slate-600 focus:outline-none focus:border-rose-400/50"
                        />
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRejectApplication(app)}
                            className="h-8 px-3 rounded bg-rose-500/90 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-50"
                          >
                            {isBusy ? "Rejecting…" : "Confirm reject"}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setRejectingAppId(null);
                              setRejectNoteDraft("");
                            }}
                            className="h-8 px-2.5 rounded border border-white/10 text-xs text-ink-2 hover:text-bone"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "igns" && (
        <div className="rounded-lg border border-white/[0.08] bg-[#101214] overflow-hidden">
          <div className="border-b border-white/[0.08] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium text-[#f4f5f7]">
                Player UIDs &amp; Current IGNs ({players.length})
              </h2>
              <p className="text-xs text-[#a0a6b2]">
                Every player has a permanent 64-bit CODM UID. Players with multiple names appear first so you can pick their current IGN.
              </p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-[#6c7382] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={ignSearch}
                onChange={(e) => setIgnSearch(e.target.value)}
                placeholder="Search IGN or UID"
                className="w-full h-8 rounded-md border border-white/10 bg-[#08090a] pl-8 pr-2.5 text-xs text-[#f4f5f7] placeholder:text-[#6c7382] focus:outline-none focus:border-prism/60"
              />
            </div>
          </div>

          <div className="sm:hidden divide-y divide-white/[0.06]">
            {sortedPlayersForIgn.map((p) => {
              const canEdit =
                canManage || Boolean(profile?.codmPlayerUid && profile.codmPlayerUid === p.id);
              const hasMultiple = p.allIgns.length > 1;
              return (
                <div key={p.id} className="px-4 py-3 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-[#f4f5f7]">{p.ign}</span>
                        {p.aliasOverride && (
                          <span className="px-1.5 py-0.5 rounded bg-prism/10 border border-prism/30 text-[11px] font-mono text-prism-soft">
                            Custom
                          </span>
                        )}
                        {hasMultiple && !p.aliasOverride && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-[11px] font-mono text-amber-300">
                            {p.allIgns.length} IGNs
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-[#6c7382] mt-0.5">UID {p.id}</div>
                    </div>
                    <span className="font-mono text-[11px] text-[#a0a6b2] tabular-nums shrink-0">
                      {p.matchesCount}m
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] text-[#a0a6b2] truncate">{p.allIgns.join(" · ")}</div>
                    {canEdit ? (
                      <button
                        type="button"
                        onClick={() => setAliasTarget(p)}
                        className="inline-flex items-center gap-1 h-9 px-3 rounded border border-white/10 bg-[#171a1f] text-[11px] text-[#f4f5f7] shrink-0"
                      >
                        <Pencil className="w-3 h-3" />
                        Edit
                      </button>
                    ) : (
                      <span className="text-[11px] text-[#6c7382] shrink-0">Staff only</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.08] bg-[#0c0e11] text-[#a0a6b2]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Current IGN</th>
                  <th className="px-3 py-2.5 font-medium">Permanent UID</th>
                  <th className="px-3 py-2.5 font-medium">Seen IGN History</th>
                  <th className="px-3 py-2.5 text-right font-medium">Matches</th>
                  <th className="px-4 py-2.5 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {sortedPlayersForIgn.map((p) => {
                  const canEdit =
                    canManage || Boolean(profile?.codmPlayerUid && profile.codmPlayerUid === p.id);
                  const hasMultiple = p.allIgns.length > 1;
                  return (
                    <tr key={p.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5 font-medium text-[#f4f5f7]">
                        <div className="flex items-center gap-2">
                          <span>{p.ign}</span>
                          {p.aliasOverride && (
                            <span className="px-1.5 py-0.5 rounded bg-prism/10 border border-prism/30 text-[10px] font-mono text-prism-soft">
                              Custom
                            </span>
                          )}
                          {hasMultiple && !p.aliasOverride && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-[10px] font-mono text-amber-300">
                              {p.allIgns.length} IGNs
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-[#6c7382]">{p.id}</td>
                      <td className="px-3 py-2.5 text-[#a0a6b2]">
                        {p.allIgns.join(" · ")}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[#a0a6b2]">
                        {p.matchesCount}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {canEdit ? (
                          <button
                            type="button"
                            onClick={() => setAliasTarget(p)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/10 bg-[#171a1f] hover:bg-[#252b38] text-[11px] text-[#f4f5f7] transition-colors"
                          >
                            <Pencil className="w-3 h-3" />
                            Edit IGN
                          </button>
                        ) : (
                          <span className="text-[11px] text-[#6c7382]">Staff only</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "audit" && canManage && (
        <div className="rounded-lg border border-white/[0.08] bg-[#101214] overflow-hidden">
          <div className="border-b border-white/[0.08] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium text-[#f4f5f7] flex items-center gap-2">
                <History className="w-4 h-4 text-prism" />
                Immutable Team Audit Trail ({auditTotal})
              </h2>
              <p className="text-xs text-[#a0a6b2]">
                Append-only log of imports, POV merges, duplicates, rejected files, flag overrides, deletions, edits, IGN changes, invites, and roster changes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <PrismSelect
                aria-label="Filter audit category"
                value={auditEntityFilter}
                onChange={(e) => setAuditEntityFilter(e.target.value)}
                className="h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs text-[#f4f5f7]"
              >
                <option value="">All Actions</option>
                {Object.entries(ACTION_GROUP_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </PrismSelect>
              <div className="relative w-48">
                <Search className="w-3.5 h-3.5 text-[#6c7382] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Search user or event"
                  className="w-full h-8 rounded-md border border-white/10 bg-[#08090a] pl-8 pr-2.5 text-xs text-[#f4f5f7] placeholder:text-[#6c7382]"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadAuditLogs()}
                className="h-8 px-2.5 rounded-md border border-white/10 bg-[#171a1f] hover:bg-[#252b38] text-xs text-[#f4f5f7]"
              >
                Refresh
              </button>
            </div>
          </div>

          <div className="divide-y divide-white/[0.06]">
            {auditLoading ? (
              <div className="p-6 flex items-center justify-center gap-2 text-xs text-[#a0a6b2]">
                <Loader2 className="w-4 h-4 animate-spin text-prism" />
                Loading audit history...
              </div>
            ) : auditLogs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#6c7382]">
                No audit events recorded yet for this filter.
              </div>
            ) : (
              auditLogs.map((log) => {
                const expanded = expandedAuditId === log.id;
                const hasMeta = log.metadata && Object.keys(log.metadata).length > 0;
                return (
                  <div key={log.id} className="px-4 py-3 text-xs hover:bg-white/[0.02]">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${actionTone(log.action)}`}>
                            {log.action}
                          </span>
                          <span className="font-medium text-[#f4f5f7]">{log.summary}</span>
                        </div>
                        <div className="text-[11px] text-[#6c7382]">
                          By <span className="text-[#a0a6b2]">{log.actorName}</span>
                          {log.actorEmail ? ` (${log.actorEmail})` : ""} · role:{" "}
                          <span className="capitalize">{log.actorRole}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-[11px] text-[#6c7382] tabular-nums">
                          {new Date(log.createdAt).toLocaleString()}
                        </span>
                        {hasMeta && (
                          <button
                            type="button"
                            onClick={() => setExpandedAuditId(expanded ? null : log.id)}
                            className="text-[11px] text-prism hover:text-prism-soft"
                          >
                            {expanded ? "Hide" : "Details"}
                          </button>
                        )}
                      </div>
                    </div>
                    {expanded && hasMeta && (
                      <pre className="mt-2 rounded-md border border-white/[0.06] bg-[#08090a] p-2.5 text-[11px] font-mono text-[#a0a6b2] overflow-x-auto">
                        {JSON.stringify(log.metadata, null, 2)}
                      </pre>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {editTeamOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingTeam) setEditTeamOpen(false);
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!teamNameDraft.trim()) return;
              setSavingTeam(true);
              setErrorMsg(null);
              try {
                await updateTeamWorkspace(activeTeam.teamId, {
                  name: teamNameDraft.trim(),
                  clanTag: teamTagDraft.trim() || null,
                });
                await refreshAuth();
                setEditTeamOpen(false);
                setStatusMsg("Updated team name and clan tag.");
                void loadAuditLogs();
              } catch (err) {
                setErrorMsg(err instanceof Error ? err.message : "Failed to update team");
              } finally {
                setSavingTeam(false);
              }
            }}
            className="w-full max-w-sm rounded-xl border border-white/10 bg-[#101214] p-5 space-y-4 shadow-2xl text-xs"
          >
            <h2 className="text-sm font-semibold text-[#f4f5f7]">Edit team workspace</h2>
            <label className="block space-y-1">
              <span className="text-[#a0a6b2]">Team name</span>
              <input
                type="text"
                required
                minLength={2}
                value={teamNameDraft}
                onChange={(e) => setTeamNameDraft(e.target.value)}
                className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 text-[#f4f5f7]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[#a0a6b2]">Clan tag (optional)</span>
              <input
                type="text"
                maxLength={16}
                value={teamTagDraft}
                onChange={(e) => setTeamTagDraft(e.target.value)}
                placeholder="e.g. NER"
                className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-2 font-mono text-[#f4f5f7]"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditTeamOpen(false)}
                className="px-3 py-1.5 rounded border border-white/10 text-[#a0a6b2]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingTeam || teamNameDraft.trim().length < 2}
                className="px-3.5 py-1.5 rounded bg-[#f4f5f7] text-[#08090a] font-semibold disabled:opacity-50"
              >
                {savingTeam ? "Saving..." : "Save changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {aliasTarget && (
        <PlayerAliasModal
          open={Boolean(aliasTarget)}
          playerUid={aliasTarget.id}
          currentIgn={aliasTarget.ign}
          latestIgn={aliasTarget.latestIgn}
          allIgns={aliasTarget.allIgns}
          aliasOverride={aliasTarget.aliasOverride}
          onClose={() => setAliasTarget(null)}
          onSaved={() => {
            setStatusMsg(`Updated IGN for UID ${aliasTarget.id}.`);
            void loadData();
          }}
        />
      )}
    </div>
  );
};
