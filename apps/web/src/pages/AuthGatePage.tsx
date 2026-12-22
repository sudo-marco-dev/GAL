import React, { useState } from "react";
import { Loader2, LogIn, ShieldCheck, UserPlus } from "lucide-react";
import { useAuth } from "../context/AuthContext";

export const PrismLogoMark: React.FC<{ className?: string }> = ({ className = "w-5 h-5" }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M12 2.5L21 18.5H3L12 2.5Z"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
    <path d="M12 2.5L12 13L21 18.5" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.65" />
    <path d="M12 13L3 18.5" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.65" />
  </svg>
);

export const AuthGatePage: React.FC = () => {
  const { signInWithEmail, signUpWithEmail, signInWithOAuth } = useAuth();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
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

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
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

          <div className="space-y-1">
            <label htmlFor="prism-password" className="text-xs text-slate-300">
              Password
            </label>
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
            className="w-full h-9 rounded-md bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
          >
            {busy === "email" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : mode === "signin" ? (
              <LogIn className="w-3.5 h-3.5" />
            ) : (
              <UserPlus className="w-3.5 h-3.5" />
            )}
            {mode === "signin" ? "Sign in to PRISM" : "Create account"}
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
              : "Already have an account? Sign in"}
          </button>
        </div>
      </div>
    </div>
  );
};
