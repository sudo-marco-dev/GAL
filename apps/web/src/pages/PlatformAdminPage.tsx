import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, Crosshair, Database, Loader2, Plus, Shield } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import {
  createAdminTeam,
  fetchAdminTeams,
  fetchPlatformSettings,
  updatePlatformSettings,
  type CloudTeamRecord,
} from "../lib/cloudApi";

export interface PlatformAdminPageProps {
  onOpenPointStudio?: () => void;
}

export const PlatformAdminPage: React.FC<PlatformAdminPageProps> = ({ onOpenPointStudio }) => {
  const { authEnabled, profile, refreshAuth } = useAuth();
  const [teams, setTeams] = useState<CloudTeamRecord[]>([]);
  const [retainRawBin, setRetainRawBin] = useState(false);
  const [totalMatches, setTotalMatches] = useState(0);
  const [loading, setLoading] = useState(false);
  const [savingToggle, setSavingToggle] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [newName, setNewName] = useState("");
  const [newClanTag, setNewClanTag] = useState("");
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [lastCreatedInvite, setLastCreatedInvite] = useState<{ team: string; code: string } | null>(null);
  const [copied, setCopied] = useState(false);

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
      setErrorMsg("Enter a valid team name.");
      return;
    }
    setCreatingTeam(true);
    setErrorMsg(null);
    try {
      const res = await createAdminTeam({
        name: cleanName,
        slug,
        clanTag: newClanTag.trim() || null,
      });
      setTeams((prev) => [...prev, res.team]);
      setLastCreatedInvite({ team: res.team.name, code: res.initialCaptainInviteCode });
      setNewName("");
      setNewClanTag("");
      await refreshAuth();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to create team");
    } finally {
      setCreatingTeam(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!lastCreatedInvite) return;
    try {
      await navigator.clipboard.writeText(lastCreatedInvite.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  if (authEnabled && !profile?.isPlatformAdmin) {
    return (
      <div className="rounded-lg border border-white/10 bg-[#12161d] p-6 text-xs text-slate-300">
        Platform Admin controls are restricted to PRISM Developers.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-white flex items-center gap-2">
            <Shield className="w-5 h-5 text-teal-400" />
            PRISM Platform Admin
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Developer-only multi-team provisioning, raw `.bin` archive policy, and global calibration access.
          </p>
        </div>
        {loading && <Loader2 className="w-4 h-4 text-teal-400 animate-spin" />}
      </div>

      {errorMsg && (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-teal-400" />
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
                : "border-white/10 bg-[#0b0d11] text-slate-300 hover:text-white"
            }`}
          >
            {savingToggle
              ? "Updating..."
              : retainRawBin
                ? "Raw .bin Archive: ENABLED (Click to Disable)"
                : "Raw .bin Archive: Auto-Delete (Click to Retain)"}
          </button>
        </section>

        <section className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-3">
          <h2 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
            <Crosshair className="w-3.5 h-3.5 text-teal-400" />
            Global Map Calibration
          </h2>
          <p className="text-[11px] text-slate-400">
            Map alignment, 2-point calibration, and Point &amp; Site Studio are locked to Developers and apply globally to all teams so players cannot misalign maps.
          </p>
          {onOpenPointStudio && (
            <button
              type="button"
              onClick={onOpenPointStudio}
              className="px-3 h-8 rounded-md border border-teal-500/40 bg-teal-500/15 hover:bg-teal-500/25 text-teal-200 text-xs font-medium"
            >
              Open Point &amp; Site Studio
            </button>
          )}
        </section>
      </div>

      {authEnabled && (
        <section className="rounded-lg border border-white/10 bg-[#12161d] p-4 space-y-4">
          <h2 className="text-xs font-semibold text-slate-100">Create Team Workspace</h2>
          <form onSubmit={(e) => void handleCreateTeam(e)} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Nerius Academy"
              className="sm:col-span-2 h-8 rounded-md border border-white/10 bg-[#0b0d11] px-2.5 text-xs text-slate-100 focus:outline-none focus:border-teal-500/60"
            />
            <input
              type="text"
              maxLength={16}
              value={newClanTag}
              onChange={(e) => setNewClanTag(e.target.value)}
              placeholder="Tag (e.g. NERA)"
              className="h-8 rounded-md border border-white/10 bg-[#0b0d11] px-2.5 text-xs text-slate-100 focus:outline-none focus:border-teal-500/60"
            />
            <button
              type="submit"
              disabled={creatingTeam}
              className="h-8 rounded-md bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {creatingTeam ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Create Team
            </button>
          </form>

          {lastCreatedInvite && (
            <div className="rounded-md border border-teal-500/30 bg-teal-500/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="text-teal-200">
                Initial 1-use Captain Invite for <strong>{lastCreatedInvite.team}</strong>:{" "}
                <code className="font-mono bg-[#0b0d11] px-2 py-0.5 rounded border border-teal-500/30">
                  {lastCreatedInvite.code}
                </code>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyInvite()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-teal-500/40 bg-[#0b0d11] text-teal-200 text-[11px]"
              >
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          )}

          <div className="divide-y divide-white/5 pt-1">
            {teams.map((t) => (
              <div key={t.id} className="py-2 flex items-center justify-between text-xs">
                <div className="font-medium text-slate-200">
                  {t.clan_tag ? `[${t.clan_tag}] ` : ""}
                  {t.name}
                </div>
                <span className="font-mono text-[11px] text-slate-500">{t.slug}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
