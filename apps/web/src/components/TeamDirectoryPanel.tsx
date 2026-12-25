import React, { useCallback, useEffect, useState } from "react";
import { TeamLogoBadge } from "./TeamLogoBadge";
import {
  CheckCircle2,
  Clock,
  Loader2,
  Search,
  Send,
  Shield,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { ModalDetent } from "./MotionPrimitives";
import { useAuth } from "../context/AuthContext";
import {
  cancelTeamApplication,
  fetchMyTeamApplications,
  fetchTeamDirectory,
  submitTeamApplication,
  type MyTeamApplicationRecord,
  type TeamDirectoryEntry,
} from "../lib/cloudApi";
import { PrismSelect } from "./PrismSelect";

interface TeamDirectoryPanelProps {
  /** Compact mode when embedded inside TeamAdminPage */
  compact?: boolean;
  onApplicationChanged?: () => void;
}

function statusPill(status: string): string {
  if (status === "approved") return "border-prism/35 bg-prism/10 text-prism-hi";
  if (status === "rejected") return "border-rose-500/35 bg-rose-500/10 text-rose-200";
  if (status === "cancelled") return "border-white/10 bg-white/[0.04] text-ink-3";
  return "border-amber-500/35 bg-amber-500/10 text-amber-200";
}

export const TeamDirectoryPanel: React.FC<TeamDirectoryPanelProps> = ({
  compact = false,
  onApplicationChanged,
}) => {
  const { profile, refreshAuth } = useAuth();
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [teams, setTeams] = useState<TeamDirectoryEntry[]>([]);
  const [myApps, setMyApps] = useState<MyTeamApplicationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [applyTarget, setApplyTarget] = useState<TeamDirectoryEntry | null>(null);
  const [ignDraft, setIgnDraft] = useState(profile?.displayName ?? "");
  const [roleDraft, setRoleDraft] = useState<"player" | "coach">("player");
  const [noteDraft, setNoteDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [dirRes, appsRes] = await Promise.all([
        fetchTeamDirectory(debouncedQuery),
        fetchMyTeamApplications(),
      ]);
      setTeams(dirRes.teams);
      setMyApps(appsRes.applications);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load teams");
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const openApplyModal = (team: TeamDirectoryEntry) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setApplyTarget(team);
    setIgnDraft(profile?.displayName?.trim() || "");
    setRoleDraft("player");
    setNoteDraft("");
  };

  const handleSubmitApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applyTarget) return;
    if (!ignDraft.trim()) {
      setErrorMsg("Enter your IGN so the captain knows who you are.");
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await submitTeamApplication(applyTarget.teamId, {
        ign: ignDraft.trim(),
        requestedRole: roleDraft,
        note: noteDraft.trim() || null,
      });
      setStatusMsg(`Application sent to ${applyTarget.name}. Waiting for captain or coach approval.`);
      setApplyTarget(null);
      await loadDirectory();
      onApplicationChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to submit application");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (applicationId: string, teamName: string) => {
    setBusyId(applicationId);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await cancelTeamApplication(applicationId);
      setStatusMsg(`Cancelled your application to ${teamName}.`);
      await loadDirectory();
      onApplicationChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to cancel application");
    } finally {
      setBusyId(null);
    }
  };

  const pendingOrRecentApps = myApps.filter((a) => a.status !== "cancelled").slice(0, 4);

  return (
    <div className="space-y-4">
      {pendingOrRecentApps.length > 0 && !compact && (
        <div className="rounded-lg border border-white/[0.08] bg-canvas/80 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-ink-3">
              My applications
            </span>
            {pendingOrRecentApps.some((a) => a.status === "approved") && (
              <button
                type="button"
                onClick={() => void refreshAuth()}
                className="text-[11px] font-medium text-prism hover:text-prism-soft"
              >
                Refresh team access
              </button>
            )}
          </div>
          <div className="space-y-2">
            {pendingOrRecentApps.map((app) => (
              <div
                key={app.id}
                className="rounded-md border border-white/[0.07] bg-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    {app.teamClanTag && (
                      <span className="font-mono text-[10px] text-prism font-semibold">
                        [{app.teamClanTag}]
                      </span>
                    )}
                    <span className="font-medium text-bone truncate">{app.teamName}</span>
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] uppercase font-mono ${statusPill(
                        app.status,
                      )}`}
                    >
                      {app.status === "pending" && <Clock className="w-2.5 h-2.5" />}
                      {app.status === "approved" && <CheckCircle2 className="w-2.5 h-2.5" />}
                      {app.status === "rejected" && <XCircle className="w-2.5 h-2.5" />}
                      {app.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-ink-3">
                    IGN: <span className="text-ink-2">{app.ign}</span> · Role:{" "}
                    <span className="capitalize text-ink-2">
                      {app.grantedRole ?? app.requestedRole}
                    </span>
                    {app.decisionNote && (
                      <span className="text-ink-2"> · Note: “{app.decisionNote}”</span>
                    )}
                  </div>
                </div>
                {app.status === "pending" && (
                  <button
                    type="button"
                    disabled={busyId === app.id}
                    onClick={() => void handleCancel(app.id, app.teamName)}
                    className="h-7 px-2.5 rounded border border-white/10 text-[11px] text-ink-2 hover:text-rose-200 hover:border-rose-500/40 disabled:opacity-50"
                  >
                    {busyId === app.id ? "…" : "Cancel"}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="relative">
        <Search className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search teams by name or clan tag…"
          className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] pl-9 pr-8 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
        />
        {searchInput && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setSearchInput("")}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-3 hover:text-bone"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-md border border-prism/30 bg-prism/10 px-3 py-2 text-xs text-prism-hi">
          {statusMsg}
        </div>
      )}

      {loading ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-ink-3">
          <Loader2 className="w-4 h-4 text-prism animate-spin" />
          Loading teams…
        </div>
      ) : teams.length === 0 ? (
        <div className="rounded-lg border border-white/[0.07] bg-canvas/60 px-4 py-7 text-center text-xs text-ink-3">
          {debouncedQuery
            ? `No teams match “${debouncedQuery}”.`
            : "No teams found yet."}
        </div>
      ) : (
        <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
          {teams.map((team) => {
            const app = team.myApplication;
            const isPending = app?.status === "pending";
            const isRejected = app?.status === "rejected";
            return (
              <div
                key={team.teamId}
                className="rounded-lg border border-white/[0.09] bg-[#08090a] px-3.5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <TeamLogoBadge
                      name={team.name}
                      clanTag={team.clanTag}
                      logoUrl={team.logoUrl}
                      size="sm"
                    />
                    {team.clanTag && (
                      <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border border-prism/30 bg-prism/10 text-prism">
                        {team.clanTag}
                      </span>
                    )}
                    <span className="text-xs sm:text-sm font-semibold text-bone truncate">
                      {team.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 flex-wrap text-[11px] text-ink-3">
                    <span className="inline-flex items-center gap-1 min-w-0">
                      <Shield className="w-3 h-3 text-prism/80 shrink-0" />
                      <span className="truncate">
                        Captain:{" "}
                        <span className="text-ink-2">
                          {team.captainNames.length > 0
                            ? team.captainNames.join(", ")
                            : "Unassigned"}
                        </span>
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                      <Users className="w-3 h-3 shrink-0" />
                      {team.memberCount}
                    </span>
                  </div>
                  {isRejected && app?.decisionNote && (
                    <div className="text-[11px] text-rose-200/90">
                      Rejected: “{app.decisionNote}”
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {team.myRole ? (
                    <span className="px-2.5 py-1 rounded border border-prism/30 bg-prism/10 text-[11px] font-medium text-prism-hi capitalize">
                      Member · {team.myRole}
                    </span>
                  ) : isPending && app ? (
                    <>
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-500/35 bg-amber-500/10 text-[11px] font-medium text-amber-200">
                        <Clock className="w-3 h-3" />
                        Pending
                      </span>
                      <button
                        type="button"
                        disabled={busyId === app.id}
                        onClick={() => void handleCancel(app.id, team.name)}
                        className="h-8 px-2.5 rounded-md border border-white/10 text-[11px] text-ink-2 hover:text-rose-200 hover:border-rose-500/40 disabled:opacity-50"
                      >
                        {busyId === app.id ? "…" : "Cancel"}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openApplyModal(team)}
                      className="h-8 px-3.5 rounded-md bg-bone hover:bg-white text-canvas text-xs font-semibold inline-flex items-center gap-1.5 transition-colors active:scale-[0.98]"
                    >
                      <Send className="w-3 h-3" />
                      {isRejected ? "Re-apply" : "Apply"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ModalDetent
        open={applyTarget !== null}
        onBackdropClick={() => !submitting && setApplyTarget(null)}
        ariaLabelledBy="apply-team-modal-title"
        maxWidthClass="max-w-md"
      >
        {applyTarget && (
          <form onSubmit={(e) => void handleSubmitApplication(e)} className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="apply-team-modal-title" className="text-base font-semibold text-bone">
                  Apply to {applyTarget.clanTag ? `[${applyTarget.clanTag}] ` : ""}
                  {applyTarget.name}
                </h3>
                <p className="text-xs text-ink-3 mt-1">
                  Captain:{" "}
                  {applyTarget.captainNames.length > 0
                    ? applyTarget.captainNames.join(", ")
                    : "Team staff"}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                disabled={submitting}
                onClick={() => setApplyTarget(null)}
                className="text-ink-3 hover:text-bone p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1">
              <label htmlFor="apply-ign" className="text-xs text-slate-300">
                Your IGN
              </label>
              <input
                id="apply-ign"
                type="text"
                required
                maxLength={64}
                value={ignDraft}
                onChange={(e) => setIgnDraft(e.target.value)}
                placeholder="e.g. void"
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="apply-role" className="text-xs text-slate-300">
                Requested role
              </label>
              <PrismSelect
                id="apply-role"
                value={roleDraft}
                onChange={(e) => setRoleDraft(e.target.value === "coach" ? "coach" : "player")}
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 focus:outline-none focus:border-prism/60"
              >
                <option value="player">Player</option>
                <option value="coach">Coach / Analyst</option>
              </PrismSelect>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="apply-note" className="text-slate-300">
                  Short note (optional)
                </label>
                <span className="font-mono text-[10px] text-ink-3">{noteDraft.length}/300</span>
              </div>
              <textarea
                id="apply-note"
                rows={3}
                maxLength={300}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="e.g. Main SMG / sub for weekend scrims"
                className="w-full rounded-md border border-white/10 bg-[#08090a] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60 resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setApplyTarget(null)}
                className="h-9 px-3.5 rounded-md border border-white/10 text-xs text-ink-2 hover:text-bone disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-9 px-4 rounded-md bg-prism text-prism-ink text-xs font-semibold hover:bg-prism-soft inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                Submit application
              </button>
            </div>
          </form>
        )}
      </ModalDetent>
    </div>
  );
};
