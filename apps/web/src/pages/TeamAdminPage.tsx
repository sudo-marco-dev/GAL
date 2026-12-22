import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, Loader2, Plus, Shield, Trash2, Users } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import {
  createTeamInvite,
  fetchTeamInvites,
  revokeTeamInvite,
  type CloudInviteRecord,
} from "../lib/cloudApi";
import { supabase } from "../lib/supabaseClient";

interface RosterMemberRow {
  user_id: string;
  role: "captain" | "coach" | "player";
  joined_at: string;
  display_name: string;
  email: string | null;
}

export const TeamAdminPage: React.FC = () => {
  const { authEnabled, activeTeam, profile, redeemInviteCode } = useAuth();
  const canManage =
    !authEnabled ||
    Boolean(profile?.isPlatformAdmin) ||
    activeTeam?.role === "captain" ||
    activeTeam?.role === "coach";

  const [members, setMembers] = useState<RosterMemberRow[]>([]);
  const [invites, setInvites] = useState<CloudInviteRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const [newRole, setNewRole] = useState<"player" | "coach" | "captain">("player");
  const [newMaxUses, setNewMaxUses] = useState<string>("5");
  const [newDays, setNewDays] = useState<string>("14");
  const [creating, setCreating] = useState(false);

  const [joinCode, setJoinCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [joinFeedback, setJoinFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadData = useCallback(async () => {
    if (!authEnabled || !activeTeam || !supabase) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const mRes = await supabase
        .from("team_members")
        .select("user_id, role, joined_at, profiles!inner(display_name, email)")
        .eq("team_id", activeTeam.teamId);

      if (mRes.error) throw mRes.error;
      const mapped: RosterMemberRow[] = ((mRes.data ?? []) as Array<{
        user_id: string;
        role: string;
        joined_at: string;
        profiles:
          | { display_name: string; email: string | null }
          | Array<{ display_name: string; email: string | null }>;
      }>).map((row) => {
        const p = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
        return {
          user_id: row.user_id,
          role: row.role === "captain" || row.role === "coach" ? row.role : "player",
          joined_at: row.joined_at,
          display_name: p?.display_name || p?.email || "Member",
          email: p?.email ?? null,
        };
      });
      setMembers(mapped);

      if (canManage) {
        const invRes = await fetchTeamInvites(activeTeam.teamId);
        setInvites(invRes.invites);
      } else {
        setInvites([]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load team roster");
    } finally {
      setLoading(false);
    }
  }, [authEnabled, activeTeam, canManage]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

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

  const handleCopy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 1500);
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
        setJoinFeedback({
          kind: "ok",
          text: `Joined ${res.teamName ?? "team"}. Use the sidebar Team Switcher to switch workspaces.`,
        });
        setJoinCode("");
      }
    } finally {
      setJoining(false);
    }
  };

  if (!authEnabled || !activeTeam) {
    return (
      <div className="rounded-lg border border-white/10 bg-[#12161d] p-6 space-y-2">
        <h1 className="text-base font-semibold text-white">Team &amp; Invites</h1>
        <p className="text-xs text-slate-400">
          Multi-team invites require Supabase authentication to be configured.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-white flex items-center gap-2">
            <Users className="w-5 h-5 text-teal-400" />
            {activeTeam.clanTag ? `[${activeTeam.clanTag}] ` : ""}
            {activeTeam.name}
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Roster membership and invite-only access for this isolated PRISM team workspace.
          </p>
        </div>
        {loading && <Loader2 className="w-4 h-4 text-teal-400 animate-spin" />}
      </div>

      {errorMsg && (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-100">Team Members ({members.length})</h2>
          </div>
          <div className="divide-y divide-white/5">
            {members.map((m) => (
              <div key={m.user_id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-slate-100 truncate">{m.display_name}</div>
                  {m.email && <div className="text-[11px] text-slate-500 truncate">{m.email}</div>}
                </div>
                <span className="shrink-0 inline-flex items-center gap-1 rounded border border-white/10 bg-[#0b0d11] px-2 py-0.5 text-[10px] font-medium uppercase text-slate-300">
                  {m.role === "captain" && <Shield className="w-2.5 h-2.5 text-teal-400" />}
                  {m.role}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-3">
          <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-teal-400" />
            Join Another Team
          </h2>
          <p className="text-[11px] text-slate-400">
            Have an invite code for another clan roster? Redeem it below to switch between teams.
          </p>
          <form onSubmit={(e) => void handleJoinAnother(e)} className="flex gap-2">
            <input
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="e.g. NER-A1B2-C3D4"
              className="flex-1 h-8 rounded-md border border-white/10 bg-[#0b0d11] px-2.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-teal-500/60"
            />
            <button
              type="submit"
              disabled={joining || !joinCode.trim()}
              className="px-3 h-8 rounded-md bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-semibold disabled:opacity-50"
            >
              {joining ? "Joining..." : "Redeem"}
            </button>
          </form>
          {joinFeedback && (
            <div
              className={`rounded-md border px-2.5 py-1.5 text-[11px] ${
                joinFeedback.kind === "ok"
                  ? "border-teal-500/30 bg-teal-500/10 text-teal-200"
                  : "border-rose-500/30 bg-rose-500/10 text-rose-200"
              }`}
            >
              {joinFeedback.text}
            </div>
          )}
        </section>
      </div>

      {canManage && (
        <section className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-semibold text-slate-100">Team Invite Codes</h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Players who redeem a code join this team only and cannot view any other team&apos;s data.
              </p>
            </div>
          </div>

          <form onSubmit={(e) => void handleCreateInvite(e)} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <select
              aria-label="Invite role"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as "player" | "coach" | "captain")}
              className="h-8 rounded-md border border-white/10 bg-[#0b0d11] px-2.5 text-xs text-slate-100"
            >
              <option value="player">Player (Upload POV + View)</option>
              <option value="coach">Coach (Manage + Delete)</option>
              <option value="captain">Captain (Full Team Admin)</option>
            </select>
            <input
              type="number"
              min={1}
              max={100}
              value={newMaxUses}
              onChange={(e) => setNewMaxUses(e.target.value)}
              placeholder="Max uses"
              className="h-8 rounded-md border border-white/10 bg-[#0b0d11] px-2.5 text-xs text-slate-100"
            />
            <input
              type="number"
              min={1}
              max={365}
              value={newDays}
              onChange={(e) => setNewDays(e.target.value)}
              placeholder="Expires (days)"
              className="h-8 rounded-md border border-white/10 bg-[#0b0d11] px-2.5 text-xs text-slate-100"
            />
            <button
              type="submit"
              disabled={creating}
              className="h-8 rounded-md bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Generate Code
            </button>
          </form>

          <div className="divide-y divide-white/5">
            {invites.length === 0 ? (
              <div className="py-4 text-xs text-slate-500">No invite codes created yet.</div>
            ) : (
              invites.map((inv) => (
                <div
                  key={inv.id}
                  className={`py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                    inv.revoked ? "opacity-50" : ""
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <code className="font-mono text-teal-300 bg-[#0b0d11] border border-white/10 rounded px-2 py-0.5">
                      {inv.code}
                    </code>
                    <span className="uppercase text-[10px] text-slate-400">{inv.role}</span>
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {inv.uses_count}/{inv.max_uses ?? "∞"} used
                    </span>
                    {inv.revoked && <span className="text-[10px] text-rose-400">Revoked</span>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {!inv.revoked && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleCopy(inv.code)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#0b0d11] text-slate-300 hover:text-white text-[11px]"
                        >
                          {copiedCode === inv.code ? (
                            <Check className="w-3 h-3 text-teal-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {copiedCode === inv.code ? "Copied" : "Copy"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRevoke(inv.id)}
                          className="p-1 rounded border border-white/10 bg-[#0b0d11] text-slate-400 hover:text-rose-400"
                          title="Revoke invite"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
};
