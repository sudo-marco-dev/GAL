import React, { useState } from "react";
import { motion } from "motion/react";
import { KeyRound, Loader2, LogOut, Plus, Search } from "lucide-react";
import { TACTICAL_EASE, TacticalReticleBg } from "../components/MotionPrimitives";
import { TeamDirectoryPanel } from "../components/TeamDirectoryPanel";
import { useAuth } from "../context/AuthContext";
import { PrismLogoMark } from "./AuthGatePage";

type JoinTab = "invite" | "apply";

export const JoinTeamPage: React.FC = () => {
  const { profile, redeemInviteCode, createTeamAsAdmin, signOut } = useAuth();
  const [tab, setTab] = useState<JoinTab>("invite");
  const [inviteCode, setInviteCode] = useState("");
  const [teamName, setTeamName] = useState("Nerius Main 5");
  const [clanTag, setClanTag] = useState("NER");
  const [busy, setBusy] = useState<"invite" | "create" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy("invite");
    try {
      const res = await redeemInviteCode(inviteCode);
      if (res.error) setErrorMsg(res.error);
    } finally {
      setBusy(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusy("create");
    try {
      const res = await createTeamAsAdmin({
        name: teamName,
        slug: teamName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""),
        clanTag,
      });
      if (res.error) setErrorMsg(res.error);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="prism-grid-bg relative min-h-screen text-bone flex items-center justify-center p-4 sm:p-6 overflow-x-clip">
      <TacticalReticleBg />
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.26, ease: TACTICAL_EASE }}
        className="prism-ticks relative z-10 w-full max-w-2xl rounded-[10px] border border-white/[0.12] bg-surface p-5 sm:p-7 space-y-5 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg border border-white/12 bg-[#08090a] p-1.5 flex items-center justify-center shrink-0">
              <PrismLogoMark className="w-full h-full" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-semibold text-white leading-none">Join a PRISM Team</h1>
              <p className="text-xs text-slate-400 mt-1 leading-none truncate">
                Signed in as {profile?.displayName ?? profile?.email}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void signOut()}
            className="text-slate-400 hover:text-white inline-flex items-center gap-1.5 text-xs shrink-0"
            title="Sign out"
          >
            <LogOut className="w-3.5 h-3.5" />
            Out
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 rounded-md border border-white/10 bg-[#0c0e11] p-0.5 text-xs gap-0.5">
          <button
            type="button"
            onClick={() => {
              setTab("invite");
              setErrorMsg(null);
            }}
            className={`h-9 rounded inline-flex items-center justify-center gap-1.5 font-medium transition-colors ${
              tab === "invite"
                ? "prism-active-surface text-[#f4f5f7]"
                : "text-[#a0a6b2] hover:text-[#f4f5f7]"
            }`}
          >
            <KeyRound className={`w-3.5 h-3.5 ${tab === "invite" ? "text-prism" : "text-[#6c7382]"}`} />
            Invite Code
          </button>
          <button
            type="button"
            onClick={() => {
              setTab("apply");
              setErrorMsg(null);
            }}
            className={`h-9 rounded inline-flex items-center justify-center gap-1.5 font-medium transition-colors ${
              tab === "apply"
                ? "prism-active-surface text-[#f4f5f7]"
                : "text-[#a0a6b2] hover:text-[#f4f5f7]"
            }`}
          >
            <Search className={`w-3.5 h-3.5 ${tab === "apply" ? "text-prism" : "text-[#6c7382]"}`} />
            Find &amp; Apply
          </button>
        </div>

        {tab === "invite" ? (
          <form onSubmit={(e) => void handleRedeem(e)} className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="invite-code" className="text-xs text-slate-300">
                Team Invite Code
              </label>
              <input
                id="invite-code"
                type="text"
                required
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                placeholder="e.g. NER-MAIN5-8K2P"
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs font-mono tracking-wider text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
              />
            </div>
            <button
              type="submit"
              disabled={busy !== null}
              className="w-full h-9 rounded-md bg-bone hover:bg-white text-canvas text-xs font-semibold flex items-center justify-center gap-2 transition-colors active:scale-[0.98] disabled:opacity-50"
            >
              {busy === "invite" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <KeyRound className="w-3.5 h-3.5" />
              )}
              Redeem invite code
            </button>
            <p className="text-[11px] text-ink-3 text-center pt-1">
              No invite code? Switch to{" "}
              <button
                type="button"
                onClick={() => setTab("apply")}
                className="text-prism hover:text-prism-soft underline underline-offset-2"
              >
                Find &amp; Apply
              </button>{" "}
              to search your team and ask the captain for access.
            </p>
          </form>
        ) : (
          <TeamDirectoryPanel />
        )}

        {profile?.isPlatformAdmin && (
          <div className="pt-4 border-t border-white/10 space-y-3">
            <div className="text-xs font-medium text-prism-soft">
              Platform Admin · Create Team Workspace
            </div>
            <form onSubmit={(e) => void handleCreate(e)} className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  required
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  placeholder="Team name"
                  className="sm:col-span-2 h-10 sm:h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 focus:outline-none focus:border-prism/60"
                />
                <input
                  type="text"
                  value={clanTag}
                  onChange={(e) => setClanTag(e.target.value)}
                  placeholder="Tag"
                  maxLength={16}
                  className="h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 focus:outline-none focus:border-prism/60"
                />
              </div>
              <button
                type="submit"
                disabled={busy !== null}
                className="w-full h-9 rounded-md border border-prism/40 bg-prism/15 hover:bg-prism/25 text-prism-hi text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
              >
                {busy === "create" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                Create workspace &amp; enter
              </button>
            </form>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
      </motion.div>
    </div>
  );
};
