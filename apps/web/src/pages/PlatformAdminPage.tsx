import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Crosshair,
  Database,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import {
  createAdminTeam,
  createTeamInvite,
  deleteAdminTeam,
  fetchAdminTeams,
  fetchPlatformSettings,
  fetchTeamInvites,
  revokeTeamInvite,
  updatePlatformSettings,
  updateTeamWorkspace,
  type CloudInviteRecord,
  type CloudTeamRecord,
} from "../lib/cloudApi";
import { PrismSelect } from "../components/PrismSelect";
import { usePrismDialog } from "../components/PrismDialog";
import { TeamLogoBadge } from "../components/TeamLogoBadge";
import { TeamLogoManager } from "../components/TeamLogoManager";

export interface PlatformAdminPageProps {
  onOpenPointStudio?: () => void;
}

export const PlatformAdminPage: React.FC<PlatformAdminPageProps> = ({ onOpenPointStudio }) => {
  const { authEnabled, profile, refreshAuth } = useAuth();
  const { confirm } = usePrismDialog();
  const [teams, setTeams] = useState<CloudTeamRecord[]>([]);
  const [retainRawBin, setRetainRawBin] = useState(false);
  const [totalMatches, setTotalMatches] = useState(0);
  const [loading, setLoading] = useState(false);
  const [savingToggle, setSavingToggle] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [newName, setNewName] = useState("");
  const [newClanTag, setNewClanTag] = useState("");
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [lastCreatedInvite, setLastCreatedInvite] = useState<{ team: string; code: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Per-team inline invite manager
  const [expandedTeamId, setExpandedTeamId] = useState<string | null>(null);
  const [invitesByTeam, setInvitesByTeam] = useState<Record<string, CloudInviteRecord[]>>({});
  const [loadingInvitesTeamId, setLoadingInvitesTeamId] = useState<string | null>(null);
  const [inviteRole, setInviteRole] = useState<"player" | "coach" | "captain">("player");
  const [inviteMaxUses, setInviteMaxUses] = useState("5");
  const [inviteDays, setInviteDays] = useState("14");
  const [creatingInvite, setCreatingInvite] = useState(false);

  // Edit team modal
  const [editingTeam, setEditingTeam] = useState<CloudTeamRecord | null>(null);
  const [editName, setEditName] = useState("");
  const [editClanTag, setEditClanTag] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete team confirmation modal
  const [deletingTeam, setDeletingTeam] = useState<CloudTeamRecord | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deletingBusy, setDeletingBusy] = useState(false);

  const loadAll = useCallback(async () => {
    if (!authEnabled || !profile?.isPlatformAdmin) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [tRes, sRes] = await Promise.all([fetchAdminTeams(), fetchPlatformSettings()]);
      setTeams(tRes.teams);
      setRetainRawBin(sRes.retainRawBinArchive);
      setTotalMatches(sRes.totalMatches);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load platform admin settings");
    } finally {
      setLoading(false);
    }
  }, [authEnabled, profile?.isPlatformAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadTeamInvitesList = useCallback(async (teamId: string) => {
    setLoadingInvitesTeamId(teamId);
    setErrorMsg(null);
    try {
      const res = await fetchTeamInvites(teamId);
      setInvitesByTeam((prev) => ({ ...prev, [teamId]: res.invites }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load team invites");
    } finally {
      setLoadingInvitesTeamId((cur) => (cur === teamId ? null : cur));
    }
  }, []);

  const handleToggleTeamInvites = (teamId: string) => {
    if (expandedTeamId === teamId) {
      setExpandedTeamId(null);
      return;
    }
    setExpandedTeamId(teamId);
    void loadTeamInvitesList(teamId);
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode((cur) => (cur === code ? null : cur)), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const handleToggleArchive = async () => {
    setSavingToggle(true);
    setErrorMsg(null);
    try {
      const res = await updatePlatformSettings(!retainRawBin);
      setRetainRawBin(res.retainRawBinArchive);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update setting");
    } finally {
      setSavingToggle(false);
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim();
    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 62);
    if (cleanName.length < 2 || slug.length < 3) {
      setErrorMsg("Enter a valid team name (at least 3 letters/numbers).");
      return;
    }
    setCreatingTeam(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await createAdminTeam({
        name: cleanName,
        slug,
        clanTag: newClanTag.trim() || null,
      });
      setLastCreatedInvite({ team: res.team.name, code: res.initialCaptainInviteCode });
      setNewName("");
      setNewClanTag("");
      setStatusMsg(`Created team "${res.team.name}".`);
      setExpandedTeamId(res.team.id);
      await Promise.all([loadAll(), loadTeamInvitesList(res.team.id), refreshAuth()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create team");
    } finally {
      setCreatingTeam(false);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent, teamId: string) => {
    e.preventDefault();
    setCreatingInvite(true);
    setErrorMsg(null);
    try {
      const maxUsesNum = Number(inviteMaxUses);
      const daysNum = Number(inviteDays);
      const { invite } = await createTeamInvite(teamId, {
        role: inviteRole,
        maxUses: Number.isFinite(maxUsesNum) && maxUsesNum > 0 ? Math.floor(maxUsesNum) : null,
        expiresInDays: Number.isFinite(daysNum) && daysNum > 0 ? Math.floor(daysNum) : null,
      });
      setStatusMsg(`Created ${invite.role} invite code ${invite.code}.`);
      await Promise.all([loadTeamInvitesList(teamId), loadAll()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create invite code");
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (teamId: string, inv: CloudInviteRecord) => {
    const ok = await confirm({
      title: "Revoke invite code",
      message: `Revoke invite code ${inv.code}?`,
      confirmLabel: "Revoke",
      tone: "danger",
    });
    if (!ok) return;
    setErrorMsg(null);
    try {
      await revokeTeamInvite(teamId, inv.id);
      setStatusMsg(`Revoked ${inv.code}.`);
      await Promise.all([loadTeamInvitesList(teamId), loadAll()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to revoke invite code");
    }
  };

  const handleSaveTeamEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTeam || editName.trim().length < 2) return;
    setSavingEdit(true);
    setErrorMsg(null);
    try {
      await updateTeamWorkspace(editingTeam.id, {
        name: editName.trim(),
        clanTag: editClanTag.trim() || null,
      });
      setStatusMsg(`Updated team "${editName.trim()}".`);
      setEditingTeam(null);
      await Promise.all([loadAll(), refreshAuth()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update team");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDeleteTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletingTeam || deleteConfirmText.trim() !== deletingTeam.name) return;
    setDeletingBusy(true);
    setErrorMsg(null);
    try {
      const targetId = deletingTeam.id;
      const targetName = deletingTeam.name;
      await deleteAdminTeam(targetId);
      setDeletingTeam(null);
      setDeleteConfirmText("");
      if (expandedTeamId === targetId) setExpandedTeamId(null);
      setStatusMsg(`Deleted team "${targetName}" and its stored data.`);
      await Promise.all([loadAll(), refreshAuth()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to delete team");
    } finally {
      setDeletingBusy(false);
    }
  };

  if (authEnabled && !profile?.isPlatformAdmin) {
    return (
      <div className="rounded-lg border border-white/10 bg-[#101214] p-6 text-xs text-slate-300">
        Platform Admin controls are restricted to PRISM Developers.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-white flex items-center gap-2">
            <Shield className="w-5 h-5 text-prism" />
            PRISM Platform Admin
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Developer-only multi-team provisioning, invite management, raw `.bin` archive policy, and global calibration access.
          </p>
        </div>
        {loading && <Loader2 className="w-4 h-4 text-prism animate-spin" />}
      </div>

      {errorMsg && (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-rose-300/70 hover:text-rose-100 text-[11px]">
            Dismiss
          </button>
        </div>
      )}

      {statusMsg && (
        <div className="rounded-md border border-prism/30 bg-prism/10 px-3 py-2 text-xs text-prism-hi flex items-center justify-between gap-2">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg(null)} className="text-prism-soft hover:text-prism-hi text-[11px]">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-prism" />
              Storage &amp; Raw `.bin` Archive
            </h2>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {totalMatches} cloud matches
            </span>
          </div>
          <p className="text-[11px] text-slate-400">
            By default, PRISM decodes `.bin` once into ~2 MB `.crep` + normalized Postgres tables and auto-deletes raw ~8 MB `.bin` files (~5× more storage headroom). Enable below only when collecting samples for binary RE.
          </p>
          <button
            type="button"
            disabled={!authEnabled || savingToggle}
            onClick={() => void handleToggleArchive()}
            className={`px-3 h-8 rounded-md border text-xs font-medium transition-colors disabled:opacity-50 ${
              retainRawBin
                ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                : "border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
            }`}
          >
            {savingToggle
              ? "Updating..."
              : retainRawBin
                ? "Raw .bin Archive: ENABLED (Click to Disable)"
                : "Raw .bin Archive: Auto-Delete (Click to Retain)"}
          </button>
        </section>

        <section className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-3">
          <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
            <Crosshair className="w-3.5 h-3.5 text-prism" />
            Global Map Calibration
          </h2>
          <p className="text-[11px] text-slate-400">
            Map alignment, 2-point calibration, and Point &amp; Site Studio are locked to Developers and apply globally to all teams so players cannot misalign maps.
          </p>
          {onOpenPointStudio && (
            <button
              type="button"
              onClick={onOpenPointStudio}
              className="px-3 h-8 rounded-md border border-prism/40 bg-prism/15 hover:bg-prism/25 text-prism-hi text-xs font-medium"
            >
              Open Point &amp; Site Studio
            </button>
          )}
        </section>
      </div>

      {authEnabled && (
        <section className="rounded-lg border border-white/10 bg-[#101214] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">
              Team Workspaces ({teams.length})
            </h2>
            <span className="text-[11px] text-slate-400">
              Create, rename, delete teams, or manage invite codes for any team directly here.
            </span>
          </div>

          <form onSubmit={(e) => void handleCreateTeam(e)} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="New team name (e.g. Nerius Girls)"
              aria-label="New team name"
              className="sm:col-span-2 h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs text-slate-100 focus:outline-none focus:border-prism/60"
            />
            <input
              type="text"
              maxLength={16}
              value={newClanTag}
              onChange={(e) => setNewClanTag(e.target.value)}
              placeholder="Tag (e.g. NERG)"
              aria-label="New team clan tag"
              className="h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-prism/60"
            />
            <button
              type="submit"
              disabled={creatingTeam}
              className="h-8 rounded-md bg-prism hover:bg-prism-soft text-prism-ink text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {creatingTeam ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Create Team
            </button>
          </form>

          {lastCreatedInvite && (
            <div className="rounded-md border border-prism/30 bg-prism/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="text-prism-hi">
                Initial 1-use Captain Invite for <strong>{lastCreatedInvite.team}</strong>:{" "}
                <code className="font-mono bg-[#08090a] px-2 py-0.5 rounded border border-prism/30">
                  {lastCreatedInvite.code}
                </code>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyCode(lastCreatedInvite.code)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-prism/40 bg-[#08090a] text-prism-hi text-[11px]"
              >
                {copiedCode === lastCreatedInvite.code ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedCode === lastCreatedInvite.code ? "Copied" : "Copy"}
              </button>
            </div>
          )}

          <div className="divide-y divide-white/[0.08] border border-white/[0.08] rounded-lg bg-[#08090a]/60">
            {teams.length === 0 ? (
              <div className="p-4 text-xs text-slate-400 text-center">No team workspaces yet.</div>
            ) : (
              teams.map((t) => {
                const isExpanded = expandedTeamId === t.id;
                const teamInvites = invitesByTeam[t.id] ?? [];
                const isLoadingInv = loadingInvitesTeamId === t.id;
                return (
                  <div key={t.id} className="p-3 sm:p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="min-w-0 flex items-center gap-2.5">
                        <TeamLogoBadge
                          name={t.name}
                          clanTag={t.clan_tag}
                          logoUrl={t.logo_url}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="font-medium text-sm text-slate-100 flex items-center gap-2 flex-wrap">
                            <span>
                              {t.clan_tag ? `[${t.clan_tag}] ` : ""}
                              {t.name}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500">{t.slug}</span>
                          </div>
                          <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
                            {t.member_count ?? 0} members · {t.match_count ?? 0} matches · {t.active_invite_count ?? 0} active invites
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <button
                          type="button"
                          onClick={() => handleToggleTeamInvites(t.id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 h-7 rounded border font-medium transition-colors ${
                            isExpanded
                              ? "border-prism/50 bg-prism/15 text-prism-hi"
                              : "border-white/10 bg-[#101214] text-slate-200 hover:border-prism/40"
                          }`}
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>Invites</span>
                          {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTeam(t);
                            setEditName(t.name);
                            setEditClanTag(t.clan_tag ?? "");
                          }}
                          aria-label={`Edit team ${t.name}`}
                          className="inline-flex items-center gap-1 px-2.5 h-7 rounded border border-white/10 bg-[#101214] text-slate-200 hover:border-white/25"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeletingTeam(t);
                            setDeleteConfirmText("");
                          }}
                          aria-label={`Delete team ${t.name}`}
                          className="inline-flex items-center gap-1 px-2.5 h-7 rounded border border-white/10 bg-[#101214] text-rose-300/80 hover:border-rose-500/50 hover:text-rose-200"
                        >
                          <Trash2 className="w-3 h-3" />
                          Delete
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="rounded-md border border-white/[0.08] bg-[#101214] p-3 space-y-3 text-xs">
                        <form
                          onSubmit={(e) => void handleCreateInvite(e, t.id)}
                          className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                        >
                          <PrismSelect
                            aria-label={`Invite role for ${t.name}`}
                            value={inviteRole}
                            onChange={(e) => setInviteRole(e.target.value as "player" | "coach" | "captain")}
                            className="h-8 rounded border border-white/10 bg-[#08090a] px-2 text-xs text-slate-100"
                          >
                            <option value="player">Player</option>
                            <option value="coach">Coach</option>
                            <option value="captain">Captain</option>
                          </PrismSelect>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={inviteMaxUses}
                            onChange={(e) => setInviteMaxUses(e.target.value)}
                            placeholder="Max uses"
                            aria-label="Invite max uses"
                            className="h-8 rounded border border-white/10 bg-[#08090a] px-2 text-xs font-mono text-slate-100"
                          />
                          <input
                            type="number"
                            min={1}
                            max={365}
                            value={inviteDays}
                            onChange={(e) => setInviteDays(e.target.value)}
                            placeholder="Days"
                            aria-label="Invite expiry days"
                            className="h-8 rounded border border-white/10 bg-[#08090a] px-2 text-xs font-mono text-slate-100"
                          />
                          <button
                            type="submit"
                            disabled={creatingInvite}
                            className="h-8 rounded bg-prism hover:bg-prism-soft text-prism-ink font-semibold inline-flex items-center justify-center gap-1 disabled:opacity-50"
                          >
                            {creatingInvite ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
                            Generate Code
                          </button>
                        </form>

                        {isLoadingInv ? (
                          <div className="flex items-center gap-2 text-slate-400 text-[11px]">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-prism" />
                            Loading invites...
                          </div>
                        ) : teamInvites.length === 0 ? (
                          <div className="text-[11px] text-slate-500">No invite codes created for this team yet.</div>
                        ) : (
                          <div className="divide-y divide-white/[0.06]">
                            {teamInvites.map((inv) => {
                              const expired = inv.expires_at ? Date.parse(inv.expires_at) < Date.now() : false;
                              const exhausted = inv.max_uses !== null && inv.uses_count >= inv.max_uses;
                              const active = !inv.revoked && !expired && !exhausted;
                              const statusLabel = inv.revoked
                                ? "Revoked"
                                : expired
                                  ? "Expired"
                                  : exhausted
                                    ? "Used up"
                                    : "Active";
                              return (
                                <div key={inv.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                                    <code className="font-mono text-xs text-slate-100 bg-[#08090a] px-2 py-0.5 rounded border border-white/10">
                                      {inv.code}
                                    </code>
                                    <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-medium capitalize text-slate-300">
                                      {inv.role}
                                    </span>
                                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                                      {inv.uses_count}/{inv.max_uses ?? "∞"} uses
                                    </span>
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                        active
                                          ? "bg-prism/15 text-prism-hi border border-prism/30"
                                          : "bg-white/[0.05] text-slate-500"
                                      }`}
                                    >
                                      {statusLabel}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyCode(inv.code)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-[11px] text-slate-300 hover:text-white"
                                    >
                                      {copiedCode === inv.code ? <Check className="w-3 h-3 text-prism" /> : <Copy className="w-3 h-3" />}
                                      {copiedCode === inv.code ? "Copied" : "Copy"}
                                    </button>
                                    {active && (
                                      <button
                                        type="button"
                                        onClick={() => void handleRevokeInvite(t.id, inv)}
                                        className="px-2 py-1 rounded border border-rose-500/30 bg-rose-500/10 text-[11px] text-rose-200 hover:bg-rose-500/20"
                                      >
                                        Revoke
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {editingTeam && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingEdit) setEditingTeam(null);
          }}
        >
          <form
            onSubmit={(e) => void handleSaveTeamEdit(e)}
            className="w-full max-w-sm max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[14px] md:rounded-xl border-t border-x md:border border-white/10 bg-[#101214] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:pb-5 space-y-4 shadow-2xl text-xs"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Edit team workspace</h2>
              <button type="button" onClick={() => setEditingTeam(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <TeamLogoManager
              compact
              teamId={editingTeam.id}
              teamName={editingTeam.name}
              clanTag={editingTeam.clan_tag}
              logoUrl={editingTeam.logo_url}
              onChanged={async (nextLogoUrl) => {
                setEditingTeam((prev) => (prev ? { ...prev, logo_url: nextLogoUrl } : prev));
                setTeams((prev) =>
                  prev.map((row) =>
                    row.id === editingTeam.id ? { ...row, logo_url: nextLogoUrl } : row,
                  ),
                );
                setStatusMsg(nextLogoUrl ? `Updated logo for ${editingTeam.name}.` : `Removed logo for ${editingTeam.name}.`);
              }}
            />
            <label className="block space-y-1">
              <span className="text-slate-400">Team name</span>
              <input
                type="text"
                required
                minLength={2}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-slate-100"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-slate-400">Clan tag (optional)</span>
              <input
                type="text"
                maxLength={16}
                value={editClanTag}
                onChange={(e) => setEditClanTag(e.target.value)}
                placeholder="e.g. NER"
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-2.5 font-mono text-slate-100"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingTeam(null)}
                className="px-3 py-1.5 rounded border border-white/10 text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit || editName.trim().length < 2}
                className="px-3.5 py-1.5 rounded bg-prism hover:bg-prism-soft text-prism-ink font-semibold disabled:opacity-50"
              >
                {savingEdit ? "Saving..." : "Save changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {deletingTeam && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingBusy) setDeletingTeam(null);
          }}
        >
          <form
            onSubmit={(e) => void handleConfirmDeleteTeam(e)}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[14px] md:rounded-xl border-t border-x md:border border-rose-500/40 bg-[#101214] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:pb-5 space-y-4 shadow-2xl text-xs"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-rose-200">Delete team permanently</h2>
              <button type="button" onClick={() => setDeletingTeam(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-300 leading-relaxed">
              Deleting <strong className="text-white">{deletingTeam.name}</strong> will permanently wipe all{" "}
              <strong>{deletingTeam.match_count ?? 0}</strong> matches, stored replays, scrims, playbooks, invite codes, and audit logs for this team. This cannot be undone.
            </p>
            <label className="block space-y-1">
              <span className="text-slate-400">
                Type <code className="font-mono text-rose-200">{deletingTeam.name}</code> to confirm
              </span>
              <input
                type="text"
                autoFocus
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-slate-100"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingTeam(null)}
                className="px-3 py-1.5 rounded border border-white/10 text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deletingBusy || deleteConfirmText.trim() !== deletingTeam.name}
                className="px-3.5 py-1.5 rounded bg-rose-500 hover:bg-rose-400 text-white font-semibold disabled:opacity-40"
              >
                {deletingBusy ? "Deleting..." : "Delete Team"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
