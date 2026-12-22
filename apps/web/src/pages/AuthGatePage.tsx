import React, { useState } from "react";
import { KeyRound, Loader2, LogIn, Mail, ShieldCheck, UserPlus } from "lucide-react";
import { useAuth } from "../context/AuthContext";

export const PrismLogoMark: React.FC<{ className?: string }> = ({ className = "w-5 h-5" }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M12 2.75L20.75 18.25H3.25L12 2.75Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="miter"
    />
    <path d="M12 2.75V12.5M12 12.5L20.75 18.25M12 12.5L3.25 18.25" stroke="currentColor" strokeWidth="1.15" strokeOpacity="0.5" />
    <circle cx="12" cy="12.5" r="1.5" fill="#eef0f5" />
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
      <div className="min-h-screen bg-[#0b0d11] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-xl border border-white/10 bg-[#12161d] p-7 space-y-6 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg border border-teal-500/40 bg-teal-500/15 flex items-center justify-center text-teal-400 shrink-0">
              <PrismLogoMark className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-white leading-none">PRISM</h1>
              <p className="text-xs text-slate-400 mt-1 leading-none">
                Packet Replay Intel &amp; Scrim Metrics
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-teal-500/25 bg-[#0b0d11] px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-slate-300">
            <KeyRound className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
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
                className="w-full h-9 rounded-md border border-white/10 bg-[#0b0d11] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-teal-500/60"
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
                className="w-full h-9 rounded-md border border-white/10 bg-[#0b0d11] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-teal-500/60"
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
              className="w-full h-9 rounded-md bg-[#eef0f5] hover:bg-white text-[#0b0d11] text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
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
              className="hover:text-teal-300 transition-colors disabled:opacity-50"
            >
              Skip for now
            </button>
          </div>
        </div>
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
    <div className="min-h-screen bg-[#0b0d11] text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl border border-white/10 bg-[#12161d] p-7 space-y-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg border border-teal-500/40 bg-teal-500/15 flex items-center justify-center text-teal-400 shrink-0">
            <PrismLogoMark className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-white leading-none">PRISM</h1>
            <p className="text-xs text-slate-400 mt-1 leading-none">
              Packet Replay Intel &amp; Scrim Metrics
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-white/5 bg-[#0b0d11] px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
          <span>Invite-only multi-team workspace. Replays and stats are isolated per roster.</span>
        </div>

        {mode !== "forgot" && (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleOAuth("discord")}
                className="h-9 rounded-md border border-white/10 bg-[#171c25] hover:bg-[#1f2633] text-xs font-medium text-slate-100 flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
              >
                {busy === "discord" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                Discord
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleOAuth("google")}
                className="h-9 rounded-md border border-white/10 bg-[#171c25] hover:bg-[#1f2633] text-xs font-medium text-slate-100 flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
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
                className="w-full h-9 rounded-md border border-white/10 bg-[#0b0d11] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-teal-500/60"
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
              className="w-full h-9 rounded-md border border-white/10 bg-[#0b0d11] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-teal-500/60"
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
                    className="text-[11px] text-teal-400 hover:text-teal-300 transition-colors"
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
                className="w-full h-9 rounded-md border border-white/10 bg-[#0b0d11] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-teal-500/60"
              />
            </div>
          )}

          {errorMsg && (
            <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}
          {infoMsg && (
            <div className="rounded-md border border-teal-500/30 bg-teal-500/10 px-3 py-2 text-xs text-teal-200">
              {infoMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={busy !== null}
            className="w-full h-9 rounded-md bg-[#eef0f5] hover:bg-white text-[#0b0d11] text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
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
            className="hover:text-teal-300 transition-colors"
          >
            {mode === "signin"
              ? "Need an account? Sign up with your invite code next"
              : mode === "forgot"
                ? "Back to sign in"
                : "Already have an account? Sign in"}
          </button>
        </div>
      </div>
    </div>
  );
};
