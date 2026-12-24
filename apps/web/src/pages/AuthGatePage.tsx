import React, { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowDown,
  BarChart3,
  ExternalLink,
  Heart,
  KeyRound,
  Layers,
  Loader2,
  LogIn,
  Mail,
  Play,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { CountUpStat } from "../components/CountUpStat";
import { RevealBlock, TACTICAL_EASE, TacticalReticleBg } from "../components/MotionPrimitives";
import { DiscordBrandIcon, GoogleBrandIcon } from "../components/OAuthIcons";
import { TeamMarquee } from "../components/TeamMarquee";
import { useAuth } from "../context/AuthContext";
import { fetchPublicPrismStats, type PublicPrismStats } from "../lib/cloudApi";
import { detectIosDevice, detectStandalone } from "../lib/pwa";

const VOID_PORTFOLIO_URL = "https://void-builds.vercel.app/";
const VOID_GITHUB_URL = "https://github.com/sudo-marco-dev";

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

  const [publicStats, setPublicStats] = useState<PublicPrismStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const signInRef = useRef<HTMLElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (needsPasswordSetup) return;
    let active = true;
    setStatsLoading(true);
    fetchPublicPrismStats()
      .then((data) => {
        if (active) setPublicStats(data);
      })
      .catch(() => {
        if (active) setPublicStats(null);
      })
      .finally(() => {
        if (active) setStatsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [needsPasswordSetup]);

  const scrollToSignIn = () => {
    signInRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => {
      emailInputRef.current?.focus({ preventScroll: true });
    }, 320);
  };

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
    <div className="prism-grid-bg relative min-h-screen text-bone overflow-x-clip">
      <TacticalReticleBg />

      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-canvas/85 backdrop-blur-md pt-[env(safe-area-inset-top)]">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[6px] border border-prism/40 bg-prism/10 flex items-center justify-center text-prism shrink-0">
              <PrismLogoMark className="w-4 h-4" />
            </div>
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-sm font-semibold tracking-tight text-bone">PRISM</span>
              <span className="hidden sm:inline font-mono text-[10px] uppercase tracking-[0.1em] text-ink-3 truncate">
                CODM Replay Intel
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <a
              href="#how-it-works"
              className="hidden sm:inline-flex items-center px-3 py-1.5 rounded-md text-xs text-ink-2 hover:text-bone transition-colors"
            >
              How it works
            </a>
            <button
              type="button"
              onClick={scrollToSignIn}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-md border border-prism/40 bg-prism/10 hover:bg-prism/20 text-prism-hi text-xs font-medium transition-colors"
            >
              <LogIn className="w-3.5 h-3.5" />
              Sign in
            </button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 pt-8 pb-[max(4rem,env(safe-area-inset-bottom))] sm:pt-12 lg:pt-14 space-y-14 sm:space-y-18">
        {/* Hero + Live Stats + Team Marquee + Sign-In Card */}
        <section className="grid grid-cols-1 lg:grid-cols-[1.18fr_minmax(360px,420px)] gap-7 lg:gap-x-12 lg:gap-y-10 items-start">
          {/* Hero Copy (row 1 col 1 on desktop, first on mobile/tablet) */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: TACTICAL_EASE }}
            className="order-1 lg:col-start-1 lg:row-start-1 space-y-5 lg:pt-3"
          >
            <div className="inline-flex items-center gap-2 rounded-full border border-prism/30 bg-prism/10 px-3 py-1 font-mono text-[10px] sm:text-[11px] uppercase tracking-[0.08em] text-prism-soft">
              <span className="w-1.5 h-1.5 rounded-full bg-prism" />
              Garena &amp; Global CODM Esports
            </div>

            <div className="space-y-3">
              <h1 className="text-3xl sm:text-5xl lg:text-[54px] font-bold tracking-[-0.035em] leading-[1.03] text-bone">
                Turn raw <span className="font-mono text-prism">.bin</span> replays into{" "}
                <span className="text-bone">scrim intel.</span>
              </h1>
              <p className="text-sm sm:text-base leading-relaxed text-ink-2 max-w-[54ch]">
                <strong className="text-bone font-semibold">PRISM</strong> (Packet Replay Intel &amp; Scrim Metrics) parses Call of Duty: Mobile match packets into frame-accurate 2D reviews, multi-POV timelines, opponent tendencies, and coach-ready debrief sheets — isolated per team workspace.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 lg:hidden">
              <button
                type="button"
                onClick={scrollToSignIn}
                className="inline-flex items-center justify-center gap-2 h-10 px-5 rounded-md bg-prism text-prism-ink text-xs font-semibold hover:bg-prism-soft transition-colors active:scale-[0.98]"
              >
                Sign in / Join team
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <a
                href="#how-it-works"
                className="inline-flex items-center justify-center h-10 px-4 rounded-md border border-white/12 bg-surface/80 text-xs font-medium text-ink-2 hover:text-bone hover:border-white/25 transition-colors"
              >
                How it works
              </a>
            </div>

            <div className="grid grid-cols-3 gap-3 sm:gap-4 pt-4 border-t border-white/[0.08] max-w-xl">
              <div>
                <div className="text-[10px] sm:text-[11px] text-ink-3">Replay engine</div>
                <div className="font-mono text-[11px] sm:text-xs text-bone mt-1">60Hz 2D Canvas</div>
              </div>
              <div>
                <div className="text-[10px] sm:text-[11px] text-ink-3">Workspace model</div>
                <div className="font-mono text-[11px] sm:text-xs text-bone mt-1">Multi-team RBAC</div>
              </div>
              <div>
                <div className="text-[10px] sm:text-[11px] text-ink-3">Exports</div>
                <div className="font-mono text-[11px] sm:text-xs text-bone mt-1">PDF · PNG · Brief</div>
              </div>
            </div>
          </motion.div>

          {/* Live Stats + Scrolling Teams Marquee (row 2 full width on desktop, second on mobile/tablet) */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0.08, ease: TACTICAL_EASE }}
            className="order-2 lg:col-span-2 lg:row-start-2 space-y-5"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
              <CountUpStat
                label="Replays Imported"
                value={publicStats?.replaysImported ?? null}
                loading={statsLoading}
                helper="Verified scrim & custom maps"
              />
              <CountUpStat
                label="Teams Registered"
                value={publicStats?.teamsCount ?? null}
                loading={statsLoading}
                helper="Isolated roster workspaces"
              />
              <CountUpStat
                label="Players Tracked"
                value={publicStats?.playersTracked ?? null}
                loading={statsLoading}
                helper="Unique non-bot competitors"
              />
            </div>

            <TeamMarquee teams={publicStats?.teams ?? []} loading={statsLoading} />
          </motion.div>

          {/* Sign-In Card (row 1 col 2 on desktop, directly below stats/marquee on mobile/tablet) */}
          <motion.section
            ref={signInRef}
            id="signin"
            aria-label="Sign in to PRISM"
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0.05, ease: TACTICAL_EASE }}
            className="order-3 lg:col-start-2 lg:row-start-1 scroll-mt-20 prism-ticks w-full max-w-md mx-auto lg:max-w-none rounded-[10px] border border-white/[0.12] bg-surface p-6 sm:p-7 space-y-5 shadow-2xl"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg border border-prism/40 bg-prism/15 flex items-center justify-center text-prism shrink-0">
                <PrismLogoMark className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-white leading-none">
                  {mode === "signin"
                    ? "Sign in to PRISM"
                    : mode === "signup"
                      ? "Create your account"
                      : "Reset password"}
                </h2>
                <p className="text-xs text-slate-400 mt-1 leading-none">
                  Enter with your team invite or apply inside
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-white/5 bg-[#08090a] px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-slate-400">
              <ShieldCheck className="w-4 h-4 text-prism shrink-0" />
              <span>Multi-team workspace. Replays and stats stay isolated per roster.</span>
            </div>

            {mode !== "forgot" && (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleOAuth("discord")}
                    className="h-10 rounded-md border border-white/10 bg-[#171a1f] hover:bg-[#1e2229] hover:border-white/20 text-xs font-medium text-slate-100 flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                  >
                    {busy === "discord" ? (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-300" />
                    ) : (
                      <DiscordBrandIcon className="w-4 h-4 shrink-0" />
                    )}
                    <span>Discord</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleOAuth("google")}
                    className="h-10 rounded-md border border-white/10 bg-[#171a1f] hover:bg-[#1e2229] hover:border-white/20 text-xs font-medium text-slate-100 flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                  >
                    {busy === "google" ? (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-300" />
                    ) : (
                      <GoogleBrandIcon className="w-4 h-4 shrink-0" />
                    )}
                    <span>Google</span>
                  </button>
                </div>
                {detectIosDevice() && detectStandalone() && (
                  <p className="text-[11px] leading-snug text-ink-3 text-center">
                    On Home Screen app, use email login if Discord or Google opens in Safari.
                  </p>
                )}

                <div className="relative flex items-center">
                  <div className="flex-1 border-t border-white/10" />
                  <span className="px-3 text-[11px] text-slate-500">or email</span>
                  <div className="flex-1 border-t border-white/10" />
                </div>
              </>
            )}

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
              {mode === "forgot" && (
                <p className="text-xs text-slate-400">
                  Enter your account email and we&apos;ll send you a password reset link.
                </p>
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
                    placeholder="e.g. void"
                    className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-prism/60"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label htmlFor="prism-email" className="text-xs text-slate-300">
                  Email
                </label>
                <input
                  ref={emailInputRef}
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
                className="hover:text-prism-soft transition-colors text-center"
              >
                {mode === "signin"
                  ? "Need an account? Sign up to redeem a code or apply"
                  : mode === "forgot"
                    ? "Back to sign in"
                    : "Already have an account? Sign in"}
              </button>
            </div>
          </motion.section>
        </section>

        {/* Feature Highlights */}
        <RevealBlock className="space-y-5">
          <div className="space-y-1">
            <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-prism">
              Built for competitive CODM teams
            </div>
            <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-bone">
              Everything your roster needs after a scrim block
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-lg border border-white/[0.09] bg-surface p-5 space-y-2.5">
              <div className="w-9 h-9 rounded-md border border-prism/30 bg-prism/10 flex items-center justify-center text-prism">
                <Play className="w-4 h-4" />
              </div>
              <h3 className="text-sm font-semibold text-bone">2D Tactical Playback</h3>
              <p className="text-xs leading-relaxed text-ink-2">
                Scrub through 60Hz top-down minimaps with live kill lines, utility paths, round control, and team rotation timings — built to work smoothly on mobile and desktop.
              </p>
            </div>

            <div className="rounded-lg border border-white/[0.09] bg-surface p-5 space-y-2.5">
              <div className="w-9 h-9 rounded-md border border-prism/30 bg-prism/10 flex items-center justify-center text-prism">
                <Layers className="w-4 h-4" />
              </div>
              <h3 className="text-sm font-semibold text-bone">Multi-POV &amp; Clean Filtering</h3>
              <p className="text-xs leading-relaxed text-ink-2">
                Drop in multiple teammate <span className="font-mono text-bone">.bin</span> files and PRISM auto-merges POVs, tracks import history, and flags 0–0 draws, unfinished maps, and tiny lobbies.
              </p>
            </div>

            <div className="rounded-lg border border-white/[0.09] bg-surface p-5 space-y-2.5">
              <div className="w-9 h-9 rounded-md border border-prism/30 bg-prism/10 flex items-center justify-center text-prism">
                <BarChart3 className="w-4 h-4" />
              </div>
              <h3 className="text-sm font-semibold text-bone">Scrim &amp; Coach Debriefs</h3>
              <p className="text-xs leading-relaxed text-ink-2">
                Track canonical player IGNs, map win rates, heatmaps, and mental check-ins across scrims, then export crisp PDF briefs or 2x PNG review sheets.
              </p>
            </div>
          </div>
        </RevealBlock>

        {/* How Joining Works */}
        <RevealBlock delay={0.05} className="scroll-mt-20">
          <div
            id="how-it-works"
            className="rounded-[10px] border border-white/[0.09] bg-surface/80 p-5 sm:p-7 space-y-5"
          >
            <div className="space-y-1">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-prism">
                Getting started
              </div>
              <h2 className="text-lg sm:text-xl font-semibold tracking-tight text-bone">
                How joining works
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                {
                  step: "01",
                  title: "Sign in",
                  desc: "Continue with Discord, Google, or email in seconds.",
                },
                {
                  step: "02",
                  title: "Join your team",
                  desc: "Redeem your captain's invite code or search your team and apply for approval.",
                },
                {
                  step: "03",
                  title: "Upload .bin & review",
                  desc: "Import scrim replays, watch 2D reviews, and track team stats together.",
                },
              ].map((item) => (
                <div
                  key={item.step}
                  className="rounded-lg border border-white/[0.07] bg-canvas/80 p-4 space-y-1.5"
                >
                  <div className="font-mono text-[11px] font-semibold text-prism">{item.step}</div>
                  <div className="text-sm font-semibold text-bone">{item.title}</div>
                  <p className="text-xs leading-relaxed text-ink-2">{item.desc}</p>
                </div>
              ))}
            </div>

            <p className="text-xs text-ink-3 pt-1">
              Don&apos;t see your team yet or need a workspace set up? Ask your captain or reach out to{" "}
              <a
                href={VOID_PORTFOLIO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-prism hover:text-prism-soft underline underline-offset-2 transition-colors"
              >
                void
              </a>
              .
            </p>
          </div>
        </RevealBlock>

        {/* Developer Footer */}
        <footer className="border-t border-white/[0.08] pt-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-ink-3">
          <div className="flex items-center gap-1.5 flex-wrap justify-center">
            <span>Made with</span>
            <Heart className="w-3.5 h-3.5 text-opp fill-opp" aria-label="love" />
            <span>by</span>
            <a
              href={VOID_PORTFOLIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono font-semibold text-bone hover:text-prism transition-colors"
            >
              void
            </a>
            <span className="text-white/15 px-1">·</span>
            <span className="font-mono text-[11px] text-ink-3">PRISM</span>
          </div>

          <div className="flex items-center gap-2">
            <a
              href={VOID_PORTFOLIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-white/10 bg-surface hover:border-prism/40 hover:text-bone text-ink-2 transition-colors"
            >
              <span>Portfolio</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={VOID_GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-white/10 bg-surface hover:border-prism/40 hover:text-bone text-ink-2 transition-colors"
            >
              <span>GitHub</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </footer>
      </main>
    </div>
  );
};
