import React, { useState } from "react";
import { motion } from "motion/react";
import { KeyRound, Loader2, LogIn, Mail, ShieldCheck, UserPlus } from "lucide-react";
import { TACTICAL_EASE, TacticalReticleBg } from "../components/MotionPrimitives";
import { useAuth } from "../context/AuthContext";

/** Obsidian Zero (O3 Classic) faceted split-triangle PRISM mark */
export const PrismLogoMark: React.FC<{ className?: string }> = ({ className = "w-5 h-5" }) => (
  <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <path
      d="M14 3L25 22.5H3L14 3Z"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="miter"
    />
    <line x1="14" y1="3" x2="14" y2="22.5" stroke="currentColor" strokeWidth="1" strokeOpacity="0.45" />
    <line x1="9" y1="15.5" x2="19" y2="15.5" stroke="#f4f5f7" strokeWidth="1.2" />
    <circle cx="14" cy="15.5" r="1.8" fill="currentColor" />
  </svg>
);

export const AuthGatePage: React.FC = () => {
  const {
    signInWithEmail,
    signUpWithEmail,
    signInWithOAuth,
    sendPasswordReset,
    updatePassword,
    needsPasswordSetup,
    clearPasswordSetup,
    profile,
    user,
  } = useAuth();
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">("signin");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const handlePasswordSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (newPassword.length < 8) {
      setErrorMsg("Password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg("Passwords do not match.");
      return;
    }
    setBusy("password");
    try {
      const res = await updatePassword(newPassword);
      if (res.error) {
        setErrorMsg(res.error);
      } else {
        setNewPassword("");
        setConfirmPassword("");
      }
    } finally {
      setBusy(null);
    }
  };

  if (needsPasswordSetup) {
    const accountEmail = profile?.email ?? user?.email ?? null;
    return (
      <div className="prism-grid-bg relative min-h-screen text-bone flex items-center justify-center p-4 overflow-hidden">
        <TacticalReticleBg />
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: TACTICAL_EASE }}
          className="prism-ticks relative z-10 w-full max-w-md rounded-[10px] border border-white/[0.12] bg-surface p-7 space-y-6 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg border border-prism/40 bg-prism/15 flex items-center justify-center text-prism shrink-0">
              <PrismLogoMark className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-white leading-none">PRISM</h1>
              <p className="text-xs text-slate-400 mt-1 leading-none">
                Packet Replay Intel &amp; Scrim Metrics
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-prism/25 bg-[#08090a] px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-slate-300">
            <KeyRound className="w-4 h-4 text-prism shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-medium text-white">Set your new password</div>
              <div className="text-slate-400">
                {accountEmail
                  ? `Create a password for ${accountEmail} so you can sign in directly next time.`
                  : "Choose a strong password for your PRISM account (minimum 8 characters)."}
              </div>
            </div>
          </div>

          <form onSubmit={(e) => void handlePasswordSetupSubmit(e)} className="space-y-3.5">
            <div className="space-y-1">
              <label htmlFor="prism-new-password" className="text-xs text-slate-300">
                New password
              </label>
              <input
                id="prism-new-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="prism-confirm-password" className="text-xs text-slate-300">
                Confirm password
              </label>
              <input
                id="prism-confirm-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your new password"
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
              />
            </div>

            {errorMsg && (
              <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={busy !== null}
              className="w-full h-9 rounded-md bg-[#f4f5f7] hover:bg-white text-[#08090a] text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
            >
              {busy === "password" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <KeyRound className="w-3.5 h-3.5" />
              )}
              Save password
            </button>
          </form>

          <div className="flex items-center justify-center text-xs text-slate-400">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setErrorMsg(null);
                clearPasswordSetup();
              }}
              className="hover:text-prism-soft transition-colors disabled:opacity-50"
            >
              Skip for now
            </button>
          </div>
        </motion.div>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (mode === "forgot") {
      if (!email.trim()) {
        setErrorMsg("Enter your email address.");
        return;
      }
      setBusy("forgot");
      try {
        const res = await sendPasswordReset(email);
        if (res.error) {
          setErrorMsg(res.error);
        } else {
          setInfoMsg(
            "Password reset link sent. Check your inbox and open the link to set a new password.",
          );
        }
      } finally {
        setBusy(null);
      }
      return;
    }
    if (!email.trim() || !password) {
      setErrorMsg("Enter your email and password.");
      return;
    }
    setBusy("email");
    try {
      if (mode === "signin") {
        const res = await signInWithEmail(email, password);
        if (res.error) setErrorMsg(res.error);
      } else {
        if (password.length < 8) {
          setErrorMsg("Password must be at least 8 characters.");
          return;
        }
        const res = await signUpWithEmail(email, password, displayName || email.split("@")[0]);
        if (res.error) {
          setErrorMsg(res.error);
        } else if (res.needsEmailConfirmation) {
          setInfoMsg("Check your inbox to confirm your email address, then sign in.");
          setMode("signin");
        }
      }
    } finally {
      setBusy(null);
    }
  };

  const handleOAuth = async (provider: "discord" | "google") => {
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(provider);
    const res = await signInWithOAuth(provider);
    if (res.error) {
      setErrorMsg(res.error);
      setBusy(null);
    }
  };

  return (
    <div className="prism-grid-bg relative min-h-screen text-bone flex items-center justify-center p-4 lg:p-8 overflow-hidden">
      <TacticalReticleBg />
      <div className="relative z-10 w-full max-w-5xl grid grid-cols-1 lg:grid-cols-[1.15fr_minmax(340px,420px)] gap-10 lg:gap-14 items-center">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: TACTICAL_EASE }}
          className="hidden lg:block space-y-6"
        >
          <div className="inline-flex items-center gap-3 pb-2 border-b border-white/[0.08] font-mono text-[11px] text-ink-2">
            <span className="text-prism font-medium">PRISM</span>
            <span>·</span>
            <span>Tactical Telemetry</span>
          </div>
          <div className="flex items-center gap-5">
            <div className="w-14 h-14 rounded-[6px] border border-white/[0.16] bg-surface flex items-center justify-center text-prism shrink-0">
              <PrismLogoMark className="w-7 h-7" />
            </div>
            <h1 className="text-6xl font-bold tracking-[-0.035em] leading-none text-bone">
              PRISM
            </h1>
          </div>
          <p className="text-base leading-relaxed text-ink-2 max-w-[46ch]">
            Packet Replay Intel &amp; Scrim Metrics. Turn raw Garena and Global CODM{" "}
            <span className="font-mono text-bone text-[14px]">.bin</span> replays into frame-accurate 2D reviews, opponent tendencies, and coach-ready debrief sheets.
          </p>
          <div className="grid grid-cols-3 gap-4 pt-5 border-t border-white/[0.08] max-w-lg">
            <div>
              <div className="text-[11px] text-ink-3">Replay engine</div>
              <div className="font-mono text-xs text-bone mt-1">60Hz 2D Canvas</div>
            </div>
            <div>
              <div className="text-[11px] text-ink-3">Workspace model</div>
              <div className="font-mono text-xs text-bone mt-1">Multi-team RBAC</div>
            </div>
            <div>
              <div className="text-[11px] text-ink-3">Exports</div>
              <div className="font-mono text-xs text-bone mt-1">PDF · 2x PNG · Brief</div>
            </div>
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.06, ease: TACTICAL_EASE }}
          className="prism-ticks w-full max-w-md mx-auto rounded-[10px] border border-white/[0.12] bg-surface p-7 space-y-6 shadow-2xl"
        >
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg border border-prism/40 bg-prism/15 flex items-center justify-center text-prism shrink-0">
            <PrismLogoMark className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-white leading-none">PRISM</h1>
            <p className="text-xs text-slate-400 mt-1 leading-none">
              Packet Replay Intel &amp; Scrim Metrics
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-white/5 bg-[#08090a] px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-prism shrink-0" />
          <span>Invite-only multi-team workspace. Replays and stats are isolated per roster.</span>
        </div>

        {mode !== "forgot" && (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleOAuth("discord")}
                className="h-9 rounded-md border border-white/10 bg-[#171a1f] hover:bg-[#1e2229] text-xs font-medium text-slate-100 flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
              >
                {busy === "discord" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                Discord
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleOAuth("google")}
                className="h-9 rounded-md border border-white/10 bg-[#171a1f] hover:bg-[#1e2229] text-xs font-medium text-slate-100 flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
              >
                {busy === "google" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                Google
              </button>
            </div>

            <div className="relative flex items-center">
              <div className="flex-1 border-t border-white/10" />
              <span className="px-3 text-[11px] text-slate-500">or email</span>
              <div className="flex-1 border-t border-white/10" />
            </div>
          </>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          {mode === "forgot" && (
            <div className="space-y-1">
              <h2 className="text-sm font-medium text-white">Reset your password</h2>
              <p className="text-xs text-slate-400">
                Enter your account email and we&apos;ll send you a password reset link.
              </p>
            </div>
          )}

          {mode === "signup" && (
            <div className="space-y-1">
              <label htmlFor="prism-name" className="text-xs text-slate-300">
                Player / IGN Name
              </label>
              <input
                id="prism-name"
                type="text"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. V0ID"
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
              />
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="prism-email" className="text-xs text-slate-300">
              Email
            </label>
            <input
              id="prism-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@team.gg"
              className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
            />
          </div>

          {mode !== "forgot" && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="prism-password" className="text-xs text-slate-300">
                  Password
                </label>
                {mode === "signin" && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode("forgot");
                      setErrorMsg(null);
                      setInfoMsg(null);
                    }}
                    className="text-[11px] text-prism hover:text-prism-soft transition-colors"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <input
                id="prism-password"
                type="password"
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === "signup" ? "Minimum 8 characters" : "••••••••"}
                className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
              />
            </div>
          )}

          {errorMsg && (
            <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}
          {infoMsg && (
            <div className="rounded-md border border-prism/30 bg-prism/10 px-3 py-2 text-xs text-prism-hi">
              {infoMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={busy !== null}
            className="w-full h-9 rounded-md bg-[#f4f5f7] hover:bg-white text-[#08090a] text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
          >
            {busy === "email" || busy === "forgot" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : mode === "signin" ? (
              <LogIn className="w-3.5 h-3.5" />
            ) : mode === "forgot" ? (
              <Mail className="w-3.5 h-3.5" />
            ) : (
              <UserPlus className="w-3.5 h-3.5" />
            )}
            {mode === "signin"
              ? "Sign in to PRISM"
              : mode === "forgot"
                ? "Send reset link"
                : "Create account"}
          </button>
        </form>

        <div className="flex items-center justify-center text-xs text-slate-400">
          <button
            type="button"
            onClick={() => {
              setMode((m) => (m === "signin" ? "signup" : "signin"));
              setErrorMsg(null);
              setInfoMsg(null);
            }}
            className="hover:text-prism-soft transition-colors"
          >
            {mode === "signin"
              ? "Need an account? Sign up with your invite code next"
              : mode === "forgot"
                ? "Back to sign in"
                : "Already have an account? Sign in"}
          </button>
        </div>
        </motion.div>
      </div>
    </div>
  );
};
