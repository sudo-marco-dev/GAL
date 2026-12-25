import React, { useCallback, useEffect, useRef, useState } from "react";
import { OBJECTIVE_METRIC_DEFS } from "@codm/analytics";
import { Activity, Brain, CheckCircle2, Plus, Target, Trash2 } from "lucide-react";
import {
  InlineErrorBanner,
  isAbortError,
  SkeletonBlock,
  UpdatingBadge,
  useGlobalLoadingIndicator,
} from "../components/LoadingUI";
import {
  createObjective,
  deleteMentalLog,
  deleteObjective,
  fetchMentalDashboard,
  fetchObjectives,
  saveMentalLog,
  updateObjective,
  type EvaluatedObjective,
  type MentalDashboardResponse,
  type ObjectiveMetricKey,
} from "../lib/api";
import { PrismSelect } from "../components/PrismSelect";
import { PrismDatePicker } from "../components/PrismDatePicker";

const METRIC_LABELS: Record<ObjectiveMetricKey, string> = {
  untraded_isolated_pct: "Untraded Isolated Deaths (%)",
  utility_pressure_pct: "Utility Direct+Pressure (%)",
  no_gun_deaths: "No-Gun Deaths (/map)",
  hp_3rd_arrival_sec: "HP 3rd-Player Arrival (sec)",
  snd_first_blood_win_pct: "S&D First-Blood Win (%)",
  match_rating: "Match Rating (1.00 = Avg)",
  kd: "K/D Ratio",
  late_rotations_pct: "Late Rotations (%)",
  died_rotating_pct: "Died Rotating (%)",
  caught_sprinting_pct: "Caught Sprinting (%)",
  nade_void_pct: "Wasted Utility (%)",
  trades_per_map: "Trades (/map)",
  duel_close_pct: "Close-Range Duel Win (%)",
  duel_mid_pct: "Mid-Range Duel Win (%)",
  skill_wasted: "Operator Skill Zero-Value Uses",
};

export const DevelopmentPage: React.FC = () => {
  const [objectives, setObjectives] = useState<EvaluatedObjective[]>([]);
  const [mental, setMental] = useState<MentalDashboardResponse | null>(null);

  // Objective creation state
  const [objTitle, setObjTitle] = useState("");
  const [metricKey, setMetricKey] = useState<ObjectiveMetricKey>("untraded_isolated_pct");
  const [comparator, setComparator] = useState<"lte" | "gte">("lte");
  const [targetValue, setTargetValue] = useState<string>("30");
  const [scopeMode, setScopeMode] = useState<"all" | "hardpoint" | "snd" | "control">("all");

  // Mental check-in state (local calendar YYYY-MM-DD to align with <input type="date">)
  const [loggedDate, setLoggedDate] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const [energy, setEnergy] = useState(7);
  const [sleep, setSleep] = useState(7);
  const [stress, setStress] = useState(4);
  const [mood, setMood] = useState(7);
  const [mentalNotes, setMentalNotes] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submittingObj, setSubmittingObj] = useState(false);
  const [savingMental, setSavingMental] = useState(false);
  const fetchAbortRef = useRef<AbortController | null>(null);

  useGlobalLoadingIndicator("development-fetch", initialLoading || isRefreshing);

  const loadAll = useCallback(async () => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setIsRefreshing(true);
    setLoadError(null);
    try {
      const [oRes, mRes] = await Promise.all([
        fetchObjectives({ signal: controller.signal }),
        fetchMentalDashboard({ signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      setObjectives(oRes.objectives);
      setMental(mRes);
      setInitialLoading(false);
    } catch (err) {
      if (isAbortError(err)) return;
      setLoadError(err instanceof Error ? err.message : "Failed to load objectives & mental logs");
      setInitialLoading(false);
    } finally {
      if (fetchAbortRef.current === controller) {
        setIsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    loadAll();
    return () => fetchAbortRef.current?.abort();
  }, [loadAll]);

  const handleAddObjective = async (e: React.FormEvent) => {
    e.preventDefault();
    const numTarget = Number(targetValue);
    if (!objTitle.trim() || !Number.isFinite(numTarget)) return;
    setSubmittingObj(true);
    try {
      await createObjective({
        title: objTitle.trim(),
        metricKey,
        comparator,
        targetValue: numTarget,
        scopeMode,
      });
      setObjTitle("");
      setStatusMsg("Created personal objective (evaluated automatically against your last 5 maps).");
      await loadAll();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to create objective");
    } finally {
      setSubmittingObj(false);
    }
  };

  const handleSaveMental = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingMental(true);
    try {
      await saveMentalLog({
        loggedDate,
        energy,
        sleep,
        stress,
        mood,
        notes: mentalNotes.trim() || null,
      });
      setMentalNotes("");
      setStatusMsg(`Saved Mental Check-in for ${loggedDate}.`);
      await loadAll();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to save mental check-in");
    } finally {
      setSavingMental(false);
    }
  };

  const pairedSeries = (mental?.correlationSeries ?? []).slice(-12);

  return (
    <div className="space-y-6">
      {statusMsg && (
        <div className="rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 flex justify-between">
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg(null)} className="text-slate-400 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      {loadError && (
        <InlineErrorBanner
          message={loadError}
          onRetry={loadAll}
          onDismiss={() => setLoadError(null)}
        />
      )}

      {/* 1. Personal Objectives Rolling 5-Map Tracker */}
      <div className="rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Target className="w-4 h-4 text-prism" />
              Personal Objectives (Rolling 5-Map Tracker)
            </h1>
            <p className="text-xs text-slate-400">
              Goals are evaluated automatically from your decoded scrim replays after every import.
            </p>
          </div>
          {!initialLoading && isRefreshing && <UpdatingBadge />}
        </div>

        <form onSubmit={handleAddObjective} className="grid grid-cols-1 md:grid-cols-6 gap-2 text-xs">
          <input
            type="text"
            placeholder="Objective title (e.g. Stay tradeable)"
            value={objTitle}
            onChange={(e) => setObjTitle(e.target.value)}
            className="md:col-span-2 rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
          />
          <PrismSelect
            aria-label="Objective metric"
            value={metricKey}
            onChange={(e) => {
              const k = e.target.value as ObjectiveMetricKey;
              setMetricKey(k);
              const def = OBJECTIVE_METRIC_DEFS[k];
              if (def) {
                setComparator(def.comparator);
                setTargetValue(String(def.defaultTarget));
                setScopeMode(def.scopeMode);
              }
            }}
            className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
          >
            {Object.entries(METRIC_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </PrismSelect>
          <div className="flex gap-1">
            <PrismSelect
              aria-label="Comparator"
              value={comparator}
              onChange={(e) => setComparator(e.target.value as "lte" | "gte")}
              className="w-16 rounded border border-white/[0.08] bg-[#08090a] px-1.5 py-1.5 text-slate-200 font-mono"
            >
              <option value="lte">&lt;=</option>
              <option value="gte">&gt;=</option>
            </PrismSelect>
            <input
              type="number"
              step="0.1"
              aria-label="Target value"
              value={targetValue}
              onChange={(e) => setTargetValue(e.target.value)}
              className="flex-1 rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200 font-mono"
            />
          </div>
          <PrismSelect
            aria-label="Scope mode"
            value={scopeMode}
            onChange={(e) => setScopeMode(e.target.value as typeof scopeMode)}
            className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1.5 text-slate-200"
          >
            <option value="all">All Modes</option>
            <option value="hardpoint">Hardpoint</option>
            <option value="snd">S&amp;D</option>
            <option value="control">Control</option>
          </PrismSelect>
          <button
            type="submit"
            disabled={submittingObj || !objTitle.trim()}
            className="inline-flex items-center justify-center gap-1 rounded bg-prism text-slate-950 font-semibold px-3 py-1.5 hover:bg-prism disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            {submittingObj ? "Adding..." : "Add Goal"}
          </button>
        </form>

        <div className={`grid grid-cols-1 md:grid-cols-2 gap-3 transition-opacity ${!initialLoading && isRefreshing ? "opacity-60" : ""}`}>
          {initialLoading ? (
            <>
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
            </>
          ) : objectives.length === 0 ? (
            <div className="md:col-span-2 text-xs text-slate-400 py-4 text-center border border-dashed border-white/[0.08] rounded">
              No personal objectives yet. Create one above to start tracking your last 5 maps automatically.
            </div>
          ) : (
            objectives.map((obj) => (
              <div
                key={obj.id}
                className="rounded border border-white/[0.08] bg-[#171a1f] p-3 space-y-2 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                      <CheckCircle2 className={`w-3.5 h-3.5 ${obj.active ? "text-prism" : "text-slate-500"}`} />
                      {obj.title}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                      {METRIC_LABELS[obj.metricKey]} {obj.comparator === "lte" ? "<=" : ">="} {obj.targetValue} ·{" "}
                      {obj.scopeMode.toUpperCase()}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        await updateObjective(obj.id, { active: !obj.active });
                        await loadAll();
                      }}
                      className="px-2 py-0.5 rounded border border-white/[0.08] bg-[#08090a] text-[10px] text-slate-300"
                    >
                      {obj.active ? "Pause" : "Resume"}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete objective ${obj.id}`}
                      onClick={async () => {
                        await deleteObjective(obj.id);
                        await loadAll();
                      }}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Rolling 5-Map Dots */}
                <div className="flex items-center justify-between pt-1 border-t border-white/[0.08]">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">Last {obj.evaluatedMaps} maps:</span>
                    {obj.points.length === 0 ? (
                      <span className="text-[11px] text-slate-500">No matching maps yet</span>
                    ) : (
                      obj.points.map((pt) => (
                        <span
                          key={pt.replayId}
                          title={`${pt.mapName} (${pt.mode}): ${pt.value}`}
                          className={`inline-flex items-center px-1.5 py-0.5 rounded font-mono text-[10px] ${
                            pt.met
                              ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                              : "bg-rose-500/20 text-rose-300 border border-rose-500/40"
                          }`}
                        >
                          {pt.value}
                        </span>
                      ))
                    )}
                  </div>
                  <span className="font-mono tabular-nums text-slate-200">
                    {obj.metCount}/{obj.evaluatedMaps} hit
                    {obj.currentAvg !== null ? ` · avg ${obj.currentAvg}` : ""}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 2. Daily Mental Check-in & Readiness x Match Rating */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <form
          onSubmit={handleSaveMental}
          className="lg:col-span-5 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 text-xs"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Brain className="w-4 h-4 text-amber-400" />
              Daily Mental Check-in
            </h2>
            <PrismDatePicker
              aria-label="Check-in date"
              sheetTitle="Check-in date"
              allowClear={false}
              value={loggedDate}
              onChange={(e) => setLoggedDate(e.target.value)}
              className="rounded border border-white/[0.08] bg-[#08090a] px-2 py-1 text-slate-200 font-mono min-w-[132px]"
            />
          </div>

          {(
            [
              { label: "Energy", val: energy, set: setEnergy, accent: "text-prism-soft" },
              { label: "Sleep Quality", val: sleep, set: setSleep, accent: "text-emerald-300" },
              { label: "Stress (1=Calm, 10=Tilted)", val: stress, set: setStress, accent: "text-rose-300" },
              { label: "Mood / Focus", val: mood, set: setMood, accent: "text-amber-300" },
            ] as const
          ).map((slider) => (
            <div key={slider.label} className="space-y-1">
              <div className="flex justify-between font-mono">
                <span className="text-slate-300">{slider.label}</span>
                <span className={slider.accent}>{slider.val}/10</span>
              </div>
              <input
                type="range"
                min={1}
                max={10}
                value={slider.val}
                onChange={(e) => slider.set(Number(e.target.value))}
                className="w-full accent-prism"
              />
            </div>
          ))}

          <input
            type="text"
            placeholder="Quick note (warmup, tilt trigger, focus cue)..."
            value={mentalNotes}
            onChange={(e) => setMentalNotes(e.target.value)}
            className="w-full rounded border border-white/[0.08] bg-[#08090a] px-2.5 py-1.5 text-slate-200"
          />

          <button
            type="submit"
            disabled={savingMental}
            className="w-full py-2 rounded bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 disabled:opacity-50"
          >
            {savingMental ? "Saving..." : "Log Daily Check-in"}
          </button>
        </form>

        <div className={`lg:col-span-7 rounded-lg border border-white/[0.08] bg-[#101214] p-4 space-y-3 text-xs transition-opacity ${!initialLoading && isRefreshing ? "opacity-60" : ""}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Activity className="w-4 h-4 text-emerald-400" />
              7-Day Rolling Readiness &times; Match Rating
            </h2>
            {mental?.correlationR !== null && mental?.correlationR !== undefined && (
              <span className="px-2 py-0.5 rounded bg-prism/15 border border-prism/40 font-mono text-prism-soft">
                Pearson r = {mental.correlationR.toFixed(2)}
              </span>
            )}
          </div>

          {initialLoading ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                <SkeletonBlock className="h-14 w-full" />
                <SkeletonBlock className="h-14 w-full" />
                <SkeletonBlock className="h-14 w-full" />
                <SkeletonBlock className="h-14 w-full" />
                <SkeletonBlock className="h-14 w-full" />
              </div>
              <SkeletonBlock className="h-24 w-full" />
            </div>
          ) : mental?.rolling7d ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 font-mono tabular-nums">
              <div className="rounded bg-[#171a1f] border border-white/[0.08] p-2">
                <div className="text-[10px] text-slate-400">Readiness</div>
                <div className="text-base font-bold text-prism-soft">{mental.rolling7d.avgReadiness}</div>
              </div>
              <div className="rounded bg-[#171a1f] border border-white/[0.08] p-2">
                <div className="text-[10px] text-slate-400">Energy</div>
                <div className="text-base font-bold text-slate-100">{mental.rolling7d.avgEnergy}</div>
              </div>
              <div className="rounded bg-[#171a1f] border border-white/[0.08] p-2">
                <div className="text-[10px] text-slate-400">Sleep</div>
                <div className="text-base font-bold text-emerald-300">{mental.rolling7d.avgSleep}</div>
              </div>
              <div className="rounded bg-[#171a1f] border border-white/[0.08] p-2">
                <div className="text-[10px] text-slate-400">Stress</div>
                <div className="text-base font-bold text-rose-300">{mental.rolling7d.avgStress}</div>
              </div>
              <div className="rounded bg-[#171a1f] border border-white/[0.08] p-2">
                <div className="text-[10px] text-slate-400">Mood</div>
                <div className="text-base font-bold text-amber-300">{mental.rolling7d.avgMood}</div>
              </div>
            </div>
          ) : (
            <div className="text-slate-400">Log your first check-in on the left to build your readiness baseline.</div>
          )}

          {pairedSeries.length > 0 && (
            <div className="space-y-1.5 max-h-60 overflow-y-auto pt-1">
              {pairedSeries.map((row) => (
                <div
                  key={row.loggedDate}
                  className="flex items-center justify-between rounded border border-white/[0.08] bg-[#171a1f] px-3 py-1.5 font-mono tabular-nums"
                >
                  <span className="text-slate-300">{row.loggedDate}</span>
                  <div className="flex items-center gap-3">
                    <span className="text-prism-soft">Readiness {row.readiness.toFixed(1)}</span>
                    <span className="text-slate-400">
                      (E{row.energy}/S{row.sleep}/St{row.stress}/M{row.mood})
                    </span>
                    <span className={row.avgMatchRating !== null ? "text-amber-300" : "text-slate-500"}>
                      {row.avgMatchRating !== null
                        ? `MR ${row.avgMatchRating.toFixed(2)} (${row.matchCount})`
                        : "No matches logged"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {(mental?.logs.length ?? 0) > 0 && (
            <div className="pt-2 border-t border-white/[0.08] flex flex-wrap gap-1.5">
              {mental!.logs.slice(0, 7).map((l) => (
                <span
                  key={l.id}
                  className="inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-[#08090a] px-2 py-0.5 text-[11px] font-mono text-slate-300"
                >
                  {l.loggedDate}
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteMentalLog(l.id);
                      await loadAll();
                    }}
                    className="text-slate-500 hover:text-rose-400"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
