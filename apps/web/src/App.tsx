import React, { useCallback, useEffect, useState } from "react";
import {
  Award,
  BarChart3,
  Crosshair,
  FolderKanban,
  Map as MapIcon,
  Menu,
  Play,
  Target,
  X,
} from "lucide-react";
import {
  GlobalLoadingProvider,
  TopProgressBar,
  useGlobalLoadingActive,
  useGlobalLoadingIndicator,
} from "./components/LoadingUI";
import { fetchReplays } from "./lib/api";
import { DebriefPage } from "./pages/DebriefPage";
import { DevelopmentPage } from "./pages/DevelopmentPage";
import { LibraryPage } from "./pages/LibraryPage";
import { PlaybookPage } from "./pages/PlaybookPage";
import { PointDrawerStudio } from "./components/PointDrawerStudio";
import { ReplayPage } from "./pages/ReplayPage";
import { StatsPage } from "./pages/StatsPage";

export type AppView = "library" | "replay" | "debrief" | "stats" | "playbook" | "point-studio" | "development";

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
  if (pathname.startsWith("/point-studio")) {
    return { view: "point-studio", replayId: null, timeMs: 0 };
  }
  if (pathname.startsWith("/development")) {
    return { view: "development", replayId: null, timeMs: 0 };
  }
  return { view: "library", replayId: null, timeMs: 0 };
}

const AppShell: React.FC = () => {
  const [route, setRoute] = useState<RouteState>(() => parseLocation());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [navigatingReplay, setNavigatingReplay] = useState(false);
  const globalLoading = useGlobalLoadingActive();
  useGlobalLoadingIndicator("app-nav", navigatingReplay);

  useEffect(() => {
    const onPopState = () => setRoute(parseLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((view: AppView, opts?: { replayId?: string; timeMs?: number; replayTabMode?: "replay" | "analysis" }) => {
    setMobileMenuOpen(false);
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
      fetchReplays({ includeTraining: true })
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
      "point-studio": "/point-studio",
      development: "/development",
    };
    if (typeof window !== "undefined") {
      window.history.pushState({}, "", urlMap[view]);
    }
    setRoute((prev) => ({ ...prev, view, timeMs: 0 }));
  }, [route.replayId]);

  const navItems: Array<{
    group: string;
    items: Array<{ id: AppView; label: string; Icon: React.ComponentType<{ className?: string }> }>;
  }> = [
    {
      group: "My Game",
      items: [
        { id: "library", label: "Matches", Icon: FolderKanban },
        { id: "replay", label: "2D Replay", Icon: Play },
        { id: "debrief", label: "Debrief", Icon: Award },
        { id: "stats", label: "My Stats", Icon: BarChart3 },
        { id: "development", label: "Objectives & Mental", Icon: Target },
      ],
    },
    {
      group: "Prep",
      items: [
        { id: "playbook", label: "Playbook & Callouts", Icon: MapIcon },
        { id: "point-studio", label: "Point & Site Studio", Icon: Crosshair },
      ],
    },
  ];

  const isStudio = route.view === "point-studio";

  return (
    <div
      className={`${
        isStudio ? "h-screen overflow-hidden" : "min-h-screen"
      } bg-[#0b0d11] text-slate-100 flex`}
    >
      <TopProgressBar active={globalLoading || navigatingReplay} />
      <aside
        className={`no-print fixed inset-y-0 left-0 z-40 w-56 border-r border-white/10 bg-[#12161d] flex flex-col justify-between transition-transform lg:static lg:translate-x-0 ${
          mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="p-4 space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-md border border-teal-500/40 bg-teal-500/15 flex items-center justify-center shrink-0">
                <Crosshair className="w-4 h-4 text-teal-400" />
              </div>
              <div>
                <div className="text-sm font-semibold tracking-tight text-slate-100 leading-none">
                  CODM Tactical
                </div>
                <div className="text-[11px] text-slate-400 mt-1 leading-none">
                  Garena Scrim Lab
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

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
                      className={`w-full flex items-center gap-2.5 px-2.5 h-8 rounded-md text-xs font-medium transition-colors ${
                        active
                          ? "bg-white/10 text-white"
                          : "text-slate-400 hover:text-slate-100 hover:bg-white/5"
                      }`}
                    >
                      <Icon className={`w-4 h-4 ${active ? "text-teal-400" : "text-slate-500"}`} />
                      <span>{id === "replay" && navigatingReplay ? "Opening Replay..." : label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-white/10 text-[11px] text-slate-400 space-y-1">
          <div className="font-medium text-slate-300">Local-First Mode</div>
          <div className="text-slate-500">100% offline .bin decoder</div>
        </div>
      </aside>

      <div className={`flex-1 flex flex-col min-w-0 ${isStudio ? "min-h-0 overflow-hidden" : ""}`}>
        <header className="no-print lg:hidden shrink-0 flex items-center justify-between border-b border-white/10 bg-[#12161d] px-4 h-12">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="text-slate-300 hover:text-white inline-flex items-center gap-2 text-xs font-medium"
          >
            <Menu className="w-4 h-4" />
            Menu
          </button>
          <span className="text-xs font-semibold text-slate-100">CODM Tactical</span>
        </header>

        <main
          className={
            isStudio
              ? "flex-1 min-h-0 w-full max-w-[1720px] mx-auto px-3 lg:px-4 py-2.5 flex flex-col overflow-hidden"
              : "flex-1 max-w-[1600px] w-full mx-auto px-4 lg:px-6 py-4 lg:py-5"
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
          {route.view === "point-studio" && <PointDrawerStudio />}
          {route.view === "development" && <DevelopmentPage />}
        </main>
      </div>
    </div>
  );
};

export const App: React.FC = () => (
  <GlobalLoadingProvider>
    <AppShell />
  </GlobalLoadingProvider>
);

export default App;
