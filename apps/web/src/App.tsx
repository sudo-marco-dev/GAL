import React, { useCallback, useEffect, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  Award,
  BarChart3,
  Crosshair,
  Download,
  FolderKanban,
  KeyRound,
  Loader2,
  LogOut,
  Map as MapIcon,
  Menu,
  MoreHorizontal,
  Play,
  Settings2,
  Shield,
  Target,
  Users,
  X,
} from "lucide-react";
import {
  GlobalLoadingProvider,
  TopProgressBar,
  useGlobalLoadingActive,
  useGlobalLoadingIndicator,
} from "./components/LoadingUI";
import {
  MobileSheet,
  ModalDetent,
  PageTransition,
  PrismScrollRail,
  PrismToastProvider,
  TACTICAL_EASE,
  usePrismToast,
} from "./components/MotionPrimitives";
import { InstallInstructionsSheet } from "./components/InstallPwaBanner";
import { useAuth } from "./context/AuthContext";
import { fetchReplays } from "./lib/api";
import { fetchCloudReplays } from "./lib/cloudApi";
import { isCoarsePointer, usePwaInstall } from "./lib/pwa";
import { AuthGatePage, PrismLogoMark } from "./pages/AuthGatePage";
import { DebriefPage } from "./pages/DebriefPage";
import { DevelopmentPage } from "./pages/DevelopmentPage";
import { JoinTeamPage } from "./pages/JoinTeamPage";
import { LibraryPage } from "./pages/LibraryPage";
import { PlatformAdminPage } from "./pages/PlatformAdminPage";
import { PlaybookPage } from "./pages/PlaybookPage";
import { PointDrawerStudio } from "./components/PointDrawerStudio";
import { ReplayPage } from "./pages/ReplayPage";
import { StatsPage } from "./pages/StatsPage";
import { TeamAdminPage } from "./pages/TeamAdminPage";
import { PrismSelect } from "./components/PrismSelect";
import { PrismDialogProvider } from "./components/PrismDialog";
import { TeamLogoBadge } from "./components/TeamLogoBadge";

export type AppView =
  | "library"
  | "replay"
  | "debrief"
  | "stats"
  | "playbook"
  | "team"
  | "point-studio"
  | "admin"
  | "development";

interface RouteState {
  view: AppView;
  replayId: string | null;
  timeMs: number;
  replayTabMode?: "replay" | "analysis";
}

function parseLocation(): RouteState {
  if (typeof window === "undefined") {
    return { view: "library", replayId: null, timeMs: 0 };
  }
  const { pathname, search } = window.location;
  const sp = new URLSearchParams(search);
  const tRaw = Number(sp.get("t"));
  const timeMs = Number.isFinite(tRaw) && tRaw > 0 ? Math.floor(tRaw) : 0;
  const tabParam = sp.get("mode") === "analysis" ? "analysis" : "replay";

  const replayMatch = pathname.match(/^\/replays\/([^/]+)/);
  if (replayMatch) {
    return {
      view: "replay",
      replayId: decodeURIComponent(replayMatch[1]),
      timeMs,
      replayTabMode: tabParam,
    };
  }
  if (pathname.startsWith("/debrief")) {
    return { view: "debrief", replayId: null, timeMs: 0 };
  }
  if (pathname.startsWith("/stats") || pathname.startsWith("/analytics")) {
    return { view: "stats", replayId: null, timeMs: 0 };
  }
  if (pathname.startsWith("/playbook")) {
    return { view: "playbook", replayId: null, timeMs: 0 };
  }
  if (pathname.startsWith("/team")) {
    return { view: "team", replayId: null, timeMs: 0 };
  }
  if (pathname.startsWith("/point-studio")) {
    return { view: "point-studio", replayId: null, timeMs: 0 };
  }
  if (pathname.startsWith("/admin")) {
    return { view: "admin", replayId: null, timeMs: 0 };
  }
  if (pathname.startsWith("/development")) {
    return { view: "development", replayId: null, timeMs: 0 };
  }
  return { view: "library", replayId: null, timeMs: 0 };
}

const AppShell: React.FC = () => {
  const { authEnabled, profile, teams, activeTeam, setActiveTeam, signOut, updatePassword } = useAuth();
  const isDeveloper = !authEnabled || Boolean(profile?.isPlatformAdmin);
  const [route, setRoute] = useState<RouteState>(() => parseLocation());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [installSheetOpen, setInstallSheetOpen] = useState(false);
  const [navigatingReplay, setNavigatingReplay] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);
  const globalLoading = useGlobalLoadingActive();
  const pushToast = usePrismToast();
  const pwaInstall = usePwaInstall();
  const coarsePointer = isCoarsePointer();
  useGlobalLoadingIndicator("app-nav", navigatingReplay);

  const handleInstallAction = useCallback(async () => {
    setMoreSheetOpen(false);
    setMobileMenuOpen(false);
    const result = await pwaInstall.promptInstall();
    if (result === "manual") {
      setInstallSheetOpen(true);
    } else if (result === "accepted") {
      pushToast("PRISM installed");
    }
  }, [pwaInstall, pushToast]);

  useEffect(() => {
    const onSwUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ applyUpdate?: () => void }>).detail;
      if (typeof detail?.applyUpdate === "function") {
        pushToast("Update ready", {
          sticky: true,
          action: { label: "Reload", onClick: detail.applyUpdate },
        });
      }
    };
    window.addEventListener("prism:sw-update", onSwUpdate);
    return () => window.removeEventListener("prism:sw-update", onSwUpdate);
  }, [pushToast]);

  const openPasswordModal = () => {
    setPasswordModalOpen(true);
    setNewPassword("");
    setConfirmPassword("");
    setPasswordError(null);
    setPasswordSuccess(null);
  };

  const closePasswordModal = () => {
    if (passwordBusy) return;
    setPasswordModalOpen(false);
    setPasswordError(null);
    setPasswordSuccess(null);
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);
    if (newPassword.length < 8) {
      setPasswordError("Password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("Passwords do not match.");
      return;
    }
    setPasswordBusy(true);
    try {
      const res = await updatePassword(newPassword);
      if (res.error) {
        setPasswordError(res.error);
      } else {
        setNewPassword("");
        setConfirmPassword("");
        setPasswordSuccess("Password updated successfully.");
        pushToast("Password updated");
      }
    } finally {
      setPasswordBusy(false);
    }
  };

  useEffect(() => {
    const onPopState = () => setRoute(parseLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((view: AppView, opts?: { replayId?: string; timeMs?: number; replayTabMode?: "replay" | "analysis" }) => {
    setMobileMenuOpen(false);
    setMoreSheetOpen(false);
    if (view === "replay") {
      const targetId = opts?.replayId ?? route.replayId;
      const targetTime = opts?.timeMs ?? 0;
      const targetMode = opts?.replayTabMode ?? "replay";
      if (targetId) {
        if (typeof window !== "undefined") {
          const sp = new URLSearchParams();
          if (targetTime > 0) sp.set("t", String(targetTime));
          if (targetMode === "analysis") sp.set("mode", "analysis");
          const qs = sp.toString();
          window.history.pushState(
            {},
            "",
            `/replays/${encodeURIComponent(targetId)}${qs ? `?${qs}` : ""}`,
          );
        }
        setRoute({
          view: "replay",
          replayId: targetId,
          timeMs: targetTime,
          replayTabMode: targetMode,
        });
        return;
      }
      setNavigatingReplay(true);
      const listPromise =
        authEnabled && activeTeam
          ? fetchCloudReplays().catch(() => fetchReplays({ includeTraining: true }))
          : fetchReplays({ includeTraining: true });
      listPromise
        .then((res) => {
          const best = res.replays.find((r) => r.mode !== "training") ?? res.replays[0];
          if (best) {
            if (typeof window !== "undefined") {
              window.history.pushState({}, "", `/replays/${encodeURIComponent(best.id)}`);
            }
            setRoute({ view: "replay", replayId: best.id, timeMs: 0, replayTabMode: "replay" });
          } else {
            setRoute((prev) => ({ ...prev, view: "library" }));
          }
        })
        .catch(() => setRoute((prev) => ({ ...prev, view: "library" })))
        .finally(() => setNavigatingReplay(false));
      return;
    }

    const urlMap: Record<Exclude<AppView, "replay">, string> = {
      library: "/",
      debrief: "/debrief",
      stats: "/stats",
      playbook: "/playbook",
      team: "/team",
      "point-studio": "/point-studio",
      admin: "/admin",
      development: "/development",
    };
    if (typeof window !== "undefined") {
      window.history.pushState({}, "", urlMap[view]);
    }
    setRoute((prev) => ({ ...prev, view, timeMs: 0 }));
  }, [route.replayId, authEnabled, activeTeam]);

  const navItems: Array<{
    group: string;
    items: Array<{
      id: AppView;
      label: string;
      Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    }>;
  }> = [
    {
      group: "Team Hub",
      items: [
        { id: "library", label: "Matches", Icon: FolderKanban },
        { id: "replay", label: "2D Replay", Icon: Play },
        { id: "debrief", label: "Debrief", Icon: Award },
        { id: "stats", label: "Team & Player Stats", Icon: BarChart3 },
        { id: "development", label: "Objectives & Mental", Icon: Target },
      ],
    },
    {
      group: "Prep",
      items: [
        { id: "playbook", label: "Playbook & Callouts", Icon: MapIcon },
        { id: "team", label: "Team & Invites", Icon: Users },
      ],
    },
    ...(isDeveloper
      ? [
          {
            group: "Developer",
            items: [
              { id: "point-studio" as AppView, label: "Point & Site Studio", Icon: Crosshair },
              { id: "admin" as AppView, label: "Platform Admin", Icon: Settings2 },
            ],
          },
        ]
      : []),
  ];

  const isStudio = isDeveloper && route.view === "point-studio";
  const isMobileReplayLocked =
    route.view === "replay" && (route.replayTabMode ?? "replay") === "replay";

  const roleLabel = profile?.isPlatformAdmin
    ? "Developer"
    : activeTeam?.role === "captain"
      ? "Captain"
      : activeTeam?.role === "coach"
        ? "Coach"
        : "Player";

  const showBottomTabBar = !isMobileReplayLocked && !isStudio;
  const primaryTabs: Array<{
    id: AppView;
    label: string;
    Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  }> = [
    { id: "library", label: "Matches", Icon: FolderKanban },
    { id: "replay", label: "Replay", Icon: Play },
    { id: "debrief", label: "Debrief", Icon: Award },
    { id: "stats", label: "Stats", Icon: BarChart3 },
  ];
  const isMoreRouteActive = !primaryTabs.some((t) => t.id === route.view);

  const flatNavItems = navItems.flatMap((sec) => sec.items);

  return (
    <div
      className={`${
        isStudio
          ? "h-dvh overflow-hidden"
          : isMobileReplayLocked
            ? "h-dvh overflow-hidden lg:h-auto lg:min-h-dvh lg:overflow-visible"
            : "min-h-dvh"
      } bg-[#08090a] text-slate-100 flex`}
    >
      <TopProgressBar active={globalLoading || navigatingReplay} />
      <PrismScrollRail />

      {/* Slide-over full sidebar drawer (tablet rail expand trigger) */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.button
            type="button"
            aria-label="Close navigation menu"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14, ease: TACTICAL_EASE }}
            onClick={() => setMobileMenuOpen(false)}
            className="no-print fixed inset-0 z-30 bg-black/70 backdrop-blur-[2px] lg:hidden cursor-default"
          />
        )}
      </AnimatePresence>

      {/* Tablet (768px-1023px) compact 64px icon rail */}
      <nav
        aria-label="Tablet navigation"
        data-testid="tablet-icon-rail"
        className="no-print hidden md:flex lg:hidden sticky top-0 h-dvh w-16 shrink-0 flex-col items-center justify-between border-r border-white/[0.08] bg-[#0c0e11] py-3 prism-safe-top prism-safe-bottom"
      >
        <div className="flex flex-col items-center gap-2 w-full">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation menu"
            title="Expand menu"
            className="w-11 h-11 rounded-[8px] border border-white/12 bg-[#08090a] p-2 flex items-center justify-center hover:border-prism/50 transition-colors"
          >
            <PrismLogoMark className="w-full h-full" />
          </button>
          <div className="w-8 h-px bg-white/[0.08] my-1" />
          <div className="flex flex-col items-center gap-1.5 w-full px-2">
            {flatNavItems.map(({ id, label, Icon }) => {
              const active = route.view === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => navigate(id)}
                  aria-label={label}
                  title={label}
                  aria-current={active ? "page" : undefined}
                  className={`relative w-11 h-11 rounded-[8px] flex items-center justify-center transition-colors ${
                    active
                      ? "bg-raised text-prism border border-prism/35"
                      : "text-ink-2 hover:text-bone hover:bg-white/[0.05] border border-transparent"
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" strokeWidth={1.65} />
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex flex-col items-center gap-1.5">
          {pwaInstall.canInstall && (
            <button
              type="button"
              onClick={() => void handleInstallAction()}
              aria-label="Install PRISM"
              title="Install PRISM"
              className="w-11 h-11 rounded-[8px] border border-white/10 text-prism hover:bg-prism/10 flex items-center justify-center transition-colors"
            >
              <Download className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Expand sidebar"
            title="Expand sidebar"
            className="w-11 h-11 rounded-[8px] text-ink-3 hover:text-bone hover:bg-white/[0.05] flex items-center justify-center transition-colors"
          >
            <Menu className="w-4 h-4" />
          </button>
        </div>
      </nav>

      {/* Desktop (lg+) sidebar + Tablet expanded slide-over drawer */}
      <aside
        className={`no-print fixed inset-y-0 left-0 z-40 w-60 max-w-[85vw] overflow-y-auto border-r border-white/[0.08] bg-[#0c0e11] flex flex-col justify-between transition-transform prism-safe-top prism-safe-bottom lg:sticky lg:top-0 lg:h-dvh lg:shrink-0 lg:translate-x-0 lg:pointer-events-auto lg:pt-0 lg:pb-0 ${
          mobileMenuOpen ? "translate-x-0 pointer-events-auto" : "-translate-x-full pointer-events-none"
        }`}
      >
        <div className="p-4 space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-md border border-white/10 bg-[#08090a] p-1 flex items-center justify-center shrink-0">
                <PrismLogoMark className="w-full h-full" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold tracking-[-0.04em] text-slate-100 leading-none">
                  prism
                </div>
                <div className="text-[10px] text-slate-400 mt-1 leading-tight truncate">
                  Packet Replay Intel &amp; Scrim Metrics
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="lg:hidden min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-md text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {authEnabled && activeTeam && (
            <div className="rounded-md border border-white/10 bg-[#08090a] p-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-medium text-slate-500">Team Workspace</span>
                <span className="inline-flex items-center gap-1 rounded bg-prism/15 border border-prism/30 px-1.5 py-0.5 text-[10px] font-medium text-prism-soft">
                  {profile?.isPlatformAdmin && <Shield className="w-2.5 h-2.5" />}
                  {roleLabel}
                </span>
              </div>
              {teams.length > 1 ? (
                <div className="flex items-center gap-2 min-w-0">
                  <TeamLogoBadge
                    name={activeTeam.name}
                    clanTag={activeTeam.clanTag}
                    logoUrl={activeTeam.logoUrl}
                    size="sm"
                  />
                  <PrismSelect
                    aria-label="Switch team workspace"
                    value={activeTeam.teamId}
                    onChange={(e) => setActiveTeam(e.target.value)}
                    className="flex-1 min-w-0 h-8 rounded border border-white/10 bg-[#101214] px-2 text-xs text-slate-100 focus:outline-none focus:border-prism/60"
                  >
                    {teams.map((t) => (
                      <option key={t.teamId} value={t.teamId}>
                        {t.clanTag ? `[${t.clanTag}] ` : ""}
                        {t.name}
                      </option>
                    ))}
                  </PrismSelect>
                </div>
              ) : (
                <div className="flex items-center gap-2 min-w-0">
                  <TeamLogoBadge
                    name={activeTeam.name}
                    clanTag={activeTeam.clanTag}
                    logoUrl={activeTeam.logoUrl}
                    size="sm"
                  />
                  <span className="text-xs font-medium text-slate-200 truncate">
                    {activeTeam.clanTag ? `[${activeTeam.clanTag}] ` : ""}
                    {activeTeam.name}
                  </span>
                </div>
              )}
            </div>
          )}

          <nav className="space-y-5">
            {navItems.map((sec) => (
              <div key={sec.group} className="space-y-1">
                <div className="px-2.5 text-[11px] font-medium text-slate-500">{sec.group}</div>
                {sec.items.map(({ id, label, Icon }) => {
                  const active = route.view === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => navigate(id)}
                      className={`relative w-full flex items-center gap-2.5 px-2.5 h-9 lg:h-8 rounded-[6px] text-xs font-medium transition-colors ${
                        active
                          ? "text-bone"
                          : "text-ink-2 hover:text-bone hover:bg-white/[0.04]"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="prism-sidebar-active"
                          transition={{ duration: 0.2, ease: TACTICAL_EASE }}
                          className="prism-active-surface absolute inset-0 rounded-[6px] pointer-events-none"
                        />
                      )}
                      <Icon className={`relative z-10 w-4 h-4 shrink-0 ${active ? "text-prism" : "text-ink-3"}`} strokeWidth={1.6} />
                      <span className="relative z-10">{id === "replay" && navigatingReplay ? "Opening Replay..." : label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-white/10 space-y-3 text-[11px] text-slate-400">
          {pwaInstall.canInstall && (
            <button
              type="button"
              onClick={() => void handleInstallAction()}
              className="w-full h-9 px-3 rounded-md border border-prism/35 bg-prism/10 hover:bg-prism/20 text-prism-hi text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              Install PRISM
            </button>
          )}
          {authEnabled && profile ? (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium text-slate-200 truncate">{profile.displayName}</div>
                <div className="text-slate-500 truncate">{profile.email ?? "Authenticated"}</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={openPasswordModal}
                  title="Set / Change Password"
                  aria-label="Set or change password"
                  className="shrink-0 p-1.5 rounded-md border border-white/10 text-slate-400 hover:text-prism-soft hover:border-prism/40 hover:bg-white/5 transition-colors"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void signOut()}
                  title="Sign out"
                  aria-label="Sign out"
                  className="shrink-0 p-1.5 rounded-md border border-white/10 text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="font-medium text-slate-300">Local-First Mode</div>
              <div className="text-slate-500">100% offline .bin decoder</div>
            </div>
          )}
        </div>
      </aside>

      <div
        className={`flex-1 flex flex-col min-w-0 ${
          isStudio
            ? "min-h-0 overflow-hidden"
            : isMobileReplayLocked
              ? "min-h-0 overflow-hidden lg:overflow-visible"
              : ""
        }`}
      >
        {/* Phone (<md) compact safe-area top bar (hidden during Replay where ReplayPage owns the single bar) */}
        {!isMobileReplayLocked && (
          <header className="no-print sticky top-0 z-20 md:hidden shrink-0 border-b border-white/[0.08] bg-[#0c0e11]/95 backdrop-blur-md prism-safe-top">
            <div className="h-12 px-3 flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-[6px] border border-white/10 bg-[#08090a] p-1 flex items-center justify-center shrink-0">
                  <PrismLogoMark className="w-full h-full" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold tracking-[-0.03em] text-bone leading-none truncate">
                    prism{activeTeam ? ` · ${activeTeam.clanTag ?? activeTeam.name}` : ""}
                  </div>
                  <div className="text-[11px] text-ink-3 leading-none mt-1 truncate">
                    {flatNavItems.find((n) => n.id === route.view)?.label ?? "Matches"}
                  </div>
                </div>
              </div>
              {authEnabled && profile && (
                <span className="inline-flex items-center gap-1 rounded bg-prism/12 border border-prism/25 px-2 py-0.5 text-[11px] font-medium text-prism-soft shrink-0">
                  {roleLabel}
                </span>
              )}
            </div>
          </header>
        )}

        <main
          className={
            isStudio
              ? "flex-1 min-h-0 w-full max-w-[1720px] mx-auto px-3 lg:px-4 py-2.5 flex flex-col overflow-hidden"
              : isMobileReplayLocked
                ? "flex-1 min-h-0 w-full px-0 py-0 flex flex-col overflow-hidden lg:block lg:overflow-visible lg:max-w-[1600px] lg:mx-auto lg:px-6 lg:py-5"
                : `flex-1 max-w-[1600px] w-full mx-auto px-3 sm:px-4 lg:px-6 py-3.5 lg:py-5 ${
                    showBottomTabBar ? "prism-bottom-nav-pad md:pb-5" : ""
                  }`
          }
        >
          <AnimatePresence mode="wait">
            <PageTransition
              key={`${activeTeam?.teamId ?? "local"}:${route.view}:${route.replayId ?? ""}`}
              className={
                isStudio
                  ? "flex-1 min-h-0 flex flex-col overflow-hidden"
                  : isMobileReplayLocked
                    ? "flex-1 min-h-0 flex flex-col overflow-hidden lg:block lg:overflow-visible"
                    : ""
              }
            >
          {route.view === "library" && (
            <LibraryPage
              onOpenReplay={(id) => navigate("replay", { replayId: id, timeMs: 0, replayTabMode: "replay" })}
              onOpenAnalysis={(id) => navigate("replay", { replayId: id, timeMs: 0, replayTabMode: "analysis" })}
            />
          )}
          {route.view === "replay" && route.replayId && (
            <ReplayPage
              replayId={route.replayId}
              initialTimeMs={route.timeMs}
              initialViewMode={route.replayTabMode}
              onViewModeChange={(mode) => {
                setRoute((prev) =>
                  prev.replayTabMode === mode ? prev : { ...prev, replayTabMode: mode },
                );
              }}
              onSelectReplay={(id) =>
                navigate("replay", {
                  replayId: id,
                  timeMs: 0,
                  replayTabMode: route.replayTabMode ?? "replay",
                })
              }
              onBackToLibrary={() => navigate("library")}
            />
          )}
          {route.view === "debrief" && (
            <DebriefPage
              onOpenReplay={(id, tMs = 0) =>
                navigate("replay", { replayId: id, timeMs: tMs, replayTabMode: "replay" })
              }
            />
          )}
          {route.view === "stats" && <StatsPage />}
          {route.view === "playbook" && <PlaybookPage />}
          {route.view === "team" && <TeamAdminPage />}
          {route.view === "admin" &&
            (isDeveloper ? (
              <PlatformAdminPage onOpenPointStudio={() => navigate("point-studio")} />
            ) : (
              <div className="rounded-lg border border-white/10 bg-[#101214] p-6 text-xs text-slate-300">
                Platform Admin is restricted to PRISM Developers.
              </div>
            ))}
          {route.view === "point-studio" &&
            (isDeveloper ? (
              <div className="flex-1 min-h-0 flex flex-col gap-2">
                {coarsePointer && (
                  <div className="no-print lg:hidden shrink-0 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    Point &amp; Site Studio is tuned for desktop or tablet landscape with a mouse or trackpad.
                  </div>
                )}
                <div className="flex-1 min-h-0 overflow-hidden">
                  <PointDrawerStudio />
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-white/10 bg-[#101214] p-6 text-xs text-slate-300">
                Point &amp; Site Studio is restricted to PRISM Platform Administrators.
              </div>
            ))}
          {route.view === "development" && <DevelopmentPage />}
            </PageTransition>
          </AnimatePresence>
        </main>
      </div>

      {/* Phone (<md) thumb-zone Bottom Tab Bar (5-slot max) */}
      {showBottomTabBar && (
        <nav
          aria-label="Primary navigation"
          data-testid="mobile-bottom-nav"
          className="no-print fixed inset-x-0 bottom-0 z-30 md:hidden border-t border-white/[0.09] bg-[#0c0e11]/95 backdrop-blur-md prism-safe-bottom prism-safe-x"
        >
          <div className="grid grid-cols-5 h-16 px-1">
            {primaryTabs.map(({ id, label, Icon }) => {
              const active = route.view === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => navigate(id)}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] rounded-[8px] transition-colors ${
                    active ? "text-prism" : "text-ink-3 active:text-bone"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="prism-mobile-tab"
                      transition={{ duration: 0.18, ease: TACTICAL_EASE }}
                      className="absolute top-0 left-3 right-3 h-[2px] rounded-full bg-prism"
                    />
                  )}
                  <Icon className="w-[19px] h-[19px]" strokeWidth={active ? 2 : 1.6} />
                  <span className="text-[11px] font-medium leading-none truncate max-w-full px-0.5">
                    {id === "replay" && navigatingReplay ? "..." : label}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMoreSheetOpen(true)}
              data-testid="mobile-more-tab-btn"
              aria-expanded={moreSheetOpen}
              className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] rounded-[8px] transition-colors ${
                moreSheetOpen || isMoreRouteActive ? "text-prism" : "text-ink-3 active:text-bone"
              }`}
            >
              {(moreSheetOpen || isMoreRouteActive) && (
                <span className="absolute top-0 left-3 right-3 h-[2px] rounded-full bg-prism" />
              )}
              <MoreHorizontal className="w-[19px] h-[19px]" strokeWidth={1.8} />
              <span className="text-[11px] font-medium leading-none">More</span>
            </button>
          </div>
        </nav>
      )}

      {/* Mobile "More" navigation & account sheet */}
      <MobileSheet
        open={moreSheetOpen}
        onClose={() => setMoreSheetOpen(false)}
        title="Menu"
        subtitle={
          authEnabled && activeTeam
            ? `${activeTeam.clanTag ? `[${activeTeam.clanTag}] ` : ""}${activeTeam.name} · ${roleLabel}`
            : "Local-First Mode"
        }
        hideAbove="md"
        testId="mobile-more-sheet"
      >
        <div className="space-y-4">
          {authEnabled && teams.length > 1 && activeTeam && (
            <div className="space-y-1.5">
              <label htmlFor="mobile-team-switch" className="text-xs font-medium text-ink-3">
                Team workspace
              </label>
              <div className="flex items-center gap-2.5 min-w-0">
                <TeamLogoBadge
                  name={activeTeam.name}
                  clanTag={activeTeam.clanTag}
                  logoUrl={activeTeam.logoUrl}
                  size="md"
                />
                <PrismSelect
                  id="mobile-team-switch"
                  sheetTitle="Team workspace"
                  value={activeTeam.teamId}
                  onChange={(e) => {
                    setActiveTeam(e.target.value);
                    setMoreSheetOpen(false);
                  }}
                  className="flex-1 min-w-0 h-11 rounded-[8px] border border-white/12 bg-[#08090a] px-3 text-sm text-bone"
                >
                  {teams.map((t) => (
                    <option key={t.teamId} value={t.teamId}>
                      {t.clanTag ? `[${t.clanTag}] ` : ""}
                      {t.name}
                    </option>
                  ))}
                </PrismSelect>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            {(
              [
                { id: "playbook", label: "Playbook & Callouts", Icon: MapIcon },
                { id: "development", label: "Objectives & Mental", Icon: Target },
                { id: "team", label: "Team & Invites", Icon: Users },
                ...(isDeveloper
                  ? [
                      { id: "point-studio" as AppView, label: "Point & Site Studio", Icon: Crosshair },
                      { id: "admin" as AppView, label: "Platform Admin", Icon: Settings2 },
                    ]
                  : []),
              ] as Array<{
                id: AppView;
                label: string;
                Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
              }>
            ).map(({ id, label, Icon }) => {
              const active = route.view === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => navigate(id)}
                  className={`w-full h-12 px-3 rounded-[8px] border flex items-center gap-3 text-sm font-medium transition-colors ${
                    active
                      ? "border-prism/40 bg-prism/10 text-prism-hi"
                      : "border-white/[0.08] bg-[#08090a] text-bone active:bg-white/[0.06]"
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? "text-prism" : "text-ink-2"}`} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {pwaInstall.canInstall && (
            <button
              type="button"
              onClick={() => void handleInstallAction()}
              className="w-full h-11 px-3 rounded-[8px] bg-prism text-canvas text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              Install PRISM app
            </button>
          )}

          {authEnabled && profile && (
            <div className="pt-3 border-t border-white/[0.08] space-y-2">
              <div className="px-1">
                <div className="text-sm font-medium text-bone truncate">{profile.displayName}</div>
                <div className="text-xs text-ink-3 truncate">{profile.email ?? "Authenticated"}</div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMoreSheetOpen(false);
                    openPasswordModal();
                  }}
                  className="h-11 px-3 rounded-[8px] border border-white/10 bg-raised text-xs font-medium text-bone inline-flex items-center justify-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Password
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreSheetOpen(false);
                    void signOut();
                  }}
                  className="h-11 px-3 rounded-[8px] border border-white/10 bg-raised text-xs font-medium text-rose-200 inline-flex items-center justify-center gap-1.5"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign out
                </button>
              </div>
            </div>
          )}
        </div>
      </MobileSheet>

      <InstallInstructionsSheet
        open={installSheetOpen}
        onClose={() => setInstallSheetOpen(false)}
        isIos={pwaInstall.isIos}
      />

      <ModalDetent
        open={passwordModalOpen}
        onBackdropClick={closePasswordModal}
        ariaLabelledBy="prism-password-modal-title"
        maxWidthClass="max-w-sm"
      >
        <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg border border-prism/40 bg-prism/15 flex items-center justify-center text-prism shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h2
                    id="prism-password-modal-title"
                    className="text-sm font-semibold text-white leading-none"
                  >
                    Set / Change Password
                  </h2>
                  <p className="text-[11px] text-slate-400 mt-1 leading-none">
                    {profile?.email ?? "Update your PRISM login password"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closePasswordModal}
                aria-label="Close password modal"
                className="text-slate-400 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSavePassword(e)} className="space-y-3.5">
              <div className="space-y-1">
                <label htmlFor="prism-modal-new-password" className="text-xs text-slate-300">
                  New password
                </label>
                <input
                  id="prism-modal-new-password"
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
                <label htmlFor="prism-modal-confirm-password" className="text-xs text-slate-300">
                  Confirm password
                </label>
                <input
                  id="prism-modal-confirm-password"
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

              {passwordError && (
                <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  {passwordError}
                </div>
              )}
              {passwordSuccess && (
                <div className="rounded-md border border-prism/30 bg-prism/10 px-3 py-2 text-xs text-prism-hi">
                  {passwordSuccess}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={passwordBusy}
                  onClick={closePasswordModal}
                  className="h-8 px-3 rounded-md border border-white/10 bg-[#171a1f] hover:bg-[#1e2229] text-xs text-slate-200 transition-colors disabled:opacity-50"
                >
                  {passwordSuccess ? "Done" : "Cancel"}
                </button>
                <button
                  type="submit"
                  disabled={passwordBusy}
                  className="h-8 px-3.5 rounded-md bg-bone hover:bg-white text-canvas text-xs font-semibold inline-flex items-center gap-1.5 transition-colors active:scale-[0.98] disabled:opacity-50"
                >
                  {passwordBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  Update password
                </button>
              </div>
            </form>
        </div>
      </ModalDetent>
    </div>
  );
};

export const App: React.FC = () => {
  const { authEnabled, loading, session, teams, needsPasswordSetup } = useAuth();

  if (authEnabled && loading) {
    return (
      <div className="min-h-screen bg-[#08090a] text-slate-100 flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-6 h-6 text-prism animate-spin" />
        <div className="text-sm font-bold tracking-[-0.04em]">prism</div>
        <div className="text-xs text-slate-400">Loading workspace &amp; session...</div>
      </div>
    );
  }
  if (authEnabled && !session) {
    return <AuthGatePage />;
  }
  if (authEnabled && session && needsPasswordSetup) {
    return <AuthGatePage />;
  }
  if (authEnabled && teams.length === 0) {
    return <JoinTeamPage />;
  }

  return (
    <MotionConfig reducedMotion="user">
      <PrismToastProvider>
        <PrismDialogProvider>
          <GlobalLoadingProvider>
            <AppShell />
          </GlobalLoadingProvider>
        </PrismDialogProvider>
      </PrismToastProvider>
    </MotionConfig>
  );
};

export default App;
