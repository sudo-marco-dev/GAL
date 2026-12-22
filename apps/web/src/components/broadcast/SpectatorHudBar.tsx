import React from "react";
import type { TeamId } from "@codm/replay-parser";
import { Skull, X } from "lucide-react";
import type { BroadcastPlayerSnapshot } from "../../lib/broadcastHud";
import { formatSignedMatchClockMs, type LiveMatchHudState } from "../../lib/telemetry";
import { ScorestreakIcon, WeaponSilhouette } from "./WeaponSilhouette";

export interface SpectatorHudBarProps {
  snapshots: Map<string, BroadcastPlayerSnapshot>;
  orderedPlayers: {
    us: string[];
    opp: string[];
  };
  liveHud: LiveMatchHudState;
  timeMs: number;
  liveStartMs: number;
  targetScore: number;
  modeLabel: string;
  usTeam: TeamId;
  swapTeams: boolean;
  selectedPlayerId: string | null;
  onSelectPlayer: (playerId: string) => void;
  onExitFullscreen: () => void;
}

const SpectatorTile: React.FC<{
  snap: BroadcastPlayerSnapshot;
  displaySlot: number;
  side: "us" | "opp";
  selected: boolean;
  onClick: () => void;
}> = ({ snap, displaySlot, side, selected, onClick }) => {
  const isUs = side === "us";
  const dead = !snap.alive;
  const hpPct = dead ? 0 : Math.max(0, Math.min(100, snap.hp));
  const op = snap.operatorSkill;

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={`spectator-tile-${snap.player.id}`}
      title={`${snap.ign} · ${snap.weaponName} · OS: ${op.name}${op.chargePct !== null ? ` (${op.chargePct}%)` : ""}`}
      className={`relative flex flex-col justify-between min-w-0 h-[44px] px-1 lg:px-1.5 py-1 rounded-[4px] border text-left overflow-hidden transition-[border-color,background-color,opacity] ${
        selected
          ? isUs
            ? "border-prism bg-[#141910] ring-1 ring-prism/50"
            : "border-rose-400 bg-[#22161a] ring-1 ring-rose-400/50"
          : "border-white/10 bg-[#0c0e11]/90 hover:border-white/25"
      } ${dead ? "opacity-45 grayscale" : ""}`}
    >
      {/* Top edge HP bar */}
      <div className="absolute top-0 left-0 right-0 h-[2px] bg-white/10">
        <div
          className={`h-full transition-[width] duration-100 ${
            dead
              ? "bg-slate-600"
              : hpPct > 55
                ? isUs
                  ? "bg-prism"
                  : "bg-rose-400"
                : hpPct >= 28
                  ? "bg-amber-400"
                  : "bg-red-500"
          }`}
          style={{ width: `${hpPct}%` }}
        />
      </div>

      {/* Row 1: Slot # + IGN + Kills / Skull */}
      <div className="flex items-center gap-1 min-w-0 pt-0.5">
        <span
          className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded-[2px] text-[9px] font-mono font-bold shrink-0 ${
            isUs
              ? "bg-prism/20 text-prism border border-prism/40"
              : "bg-rose-500/20 text-rose-300 border border-rose-500/40"
          }`}
        >
          {displaySlot}
        </span>
        <span
          className={`text-[10px] font-semibold truncate flex-1 leading-none ${
            dead ? "text-ink-3 line-through" : "text-bone"
          }`}
        >
          {snap.ign}
        </span>
        {dead ? (
          <Skull className="w-2.5 h-2.5 text-ink-3 shrink-0" />
        ) : (
          <span className="text-[9px] font-mono font-semibold tabular-nums text-bone shrink-0">
            {snap.kills}
          </span>
        )}
      </div>

      {/* Row 2: Weapon silhouette + OS% badge + 3 scorestreak mini pips */}
      <div className="flex items-center justify-between gap-1 min-w-0">
        <div className="flex items-center gap-1 min-w-0">
          <WeaponSilhouette
            category={snap.weaponCategory}
            className={`w-3.5 h-2 shrink-0 ${
              op.state === "active"
                ? "text-amber-300"
                : isUs
                  ? "text-prism-soft/90"
                  : "text-rose-300/90"
            }`}
          />
          <span
            className={`inline-flex items-center px-1 rounded-[2px] text-[7.5px] font-mono font-bold leading-[12px] tabular-nums border shrink-0 ${
              op.state === "active"
                ? "border-amber-400 bg-amber-400/20 text-amber-200"
                : op.state === "ready"
                  ? "border-emerald-400/80 bg-emerald-500/20 text-emerald-200"
                  : "border-white/12 bg-black/40 text-ink-2"
            }`}
          >
            {op.state === "active"
              ? "OS!"
              : op.state === "ready"
                ? "100%"
                : op.chargePct !== null
                  ? `${op.chargePct}%`
                  : op.shortLabel}
          </span>
        </div>

        {snap.scorestreaks.length > 0 && (
          <div className="hidden sm:flex items-center gap-[2px] shrink-0">
            {snap.scorestreaks.slice(0, 3).map((st) => (
              <span
                key={st.itemId}
                title={`${st.name} (${st.state.toUpperCase()})`}
                className={`inline-flex items-center justify-center w-3 h-3 rounded-[2px] border ${
                  st.state === "active"
                    ? "border-amber-400 bg-amber-400/25 text-amber-200"
                    : st.state === "ready"
                      ? "border-prism bg-prism/20 text-prism"
                      : st.state === "used"
                        ? "border-white/5 bg-transparent text-ink-3 opacity-40"
                        : "border-white/10 bg-[#08090a] text-ink-3"
                }`}
              >
                <ScorestreakIcon itemId={st.itemId} className="w-2 h-2" />
              </span>
            ))}
          </div>
        )}
      </div>
    </button>
  );
};

export const SpectatorHudBar: React.FC<SpectatorHudBarProps> = ({
  snapshots,
  orderedPlayers,
  liveHud,
  timeMs,
  liveStartMs,
  targetScore,
  modeLabel,
  usTeam,
  swapTeams,
  selectedPlayerId,
  onSelectPlayer,
  onExitFullscreen,
}) => {
  const effectiveUs: TeamId = swapTeams ? (usTeam === 0 ? 1 : 0) : usTeam;
  const usScore = effectiveUs === 1 ? liveHud.score1 : liveHud.score0;
  const oppScore = effectiveUs === 1 ? liveHud.score0 : liveHud.score1;
  const usLives = effectiveUs === 1 ? liveHud.lives1 : liveHud.lives0;
  const oppLives = effectiveUs === 1 ? liveHud.lives0 : liveHud.lives1;

  return (
    <div
      data-testid="spectator-hud-bar"
      className="shrink-0 w-full border-b border-white/10 bg-[#08090a]/92 backdrop-blur-md px-2 py-1 z-30"
    >
      {/* Wide / Landscape Spectator Broadcast Bar (>=640px) */}
      <div className="hidden sm:grid grid-cols-[1fr_auto_1fr_auto] items-center gap-1 min-w-0">
        {/* Left: Team A (5 tiles) */}
        <div className="grid grid-cols-5 gap-1 min-w-0">
          {orderedPlayers.us.slice(0, 5).map((pid, idx) => {
            const snap = snapshots.get(pid);
            if (!snap) return null;
            return (
              <SpectatorTile
                key={pid}
                snap={snap}
                displaySlot={idx + 1}
                side="us"
                selected={selectedPlayerId === pid}
                onClick={() => onSelectPlayer(pid)}
              />
            );
          })}
        </div>

        {/* Center: Broadcast Scorebug */}
        <div className="flex flex-col items-center justify-center rounded-[4px] border border-white/12 bg-surface px-2 h-[44px] min-w-[118px] lg:min-w-[144px] shrink-0">
          <div className="text-[8px] font-mono text-ink-3 leading-none tabular-nums">
            {formatSignedMatchClockMs(timeMs, liveStartMs)} · {modeLabel.toUpperCase()}
          </div>
          <div className="flex items-center justify-center gap-2 mt-0.5 leading-none">
            <span className="text-base font-bold font-mono tabular-nums text-prism">
              {usScore}
              {usLives !== undefined && (
                <span className="text-[8px] ml-0.5 text-prism-soft/80">{usLives}♥</span>
              )}
            </span>
            <span className="text-[8px] font-mono text-ink-3 px-1.5 border-x border-white/10 leading-tight text-center">
              TGT {targetScore}
            </span>
            <span className="text-base font-bold font-mono tabular-nums text-rose-400">
              {oppScore}
              {oppLives !== undefined && (
                <span className="text-[8px] ml-0.5 text-rose-300/80">{oppLives}♥</span>
              )}
            </span>
          </div>
          <div className="text-[8.5px] font-mono leading-none mt-0.5 flex items-center gap-1 tabular-nums">
            <span
              className={
                liveHud.isContested
                  ? "text-amber-300 font-semibold"
                  : liveHud.isRotating
                    ? "text-sky-300 font-semibold"
                    : "text-bone"
              }
            >
              {liveHud.phaseLabel}
            </span>
            <span className="text-ink-3">{liveHud.subLabel}</span>
          </div>
        </div>

        {/* Right: Team B (5 tiles) */}
        <div className="grid grid-cols-5 gap-1 min-w-0">
          {orderedPlayers.opp.slice(0, 5).map((pid, idx) => {
            const snap = snapshots.get(pid);
            if (!snap) return null;
            return (
              <SpectatorTile
                key={pid}
                snap={snap}
                displaySlot={idx + 1}
                side="opp"
                selected={selectedPlayerId === pid}
                onClick={() => onSelectPlayer(pid)}
              />
            );
          })}
        </div>

        {/* Exit Fullscreen */}
        <button
          type="button"
          onClick={onExitFullscreen}
          aria-label="Exit fullscreen"
          title="Exit fullscreen (Esc)"
          data-testid="spectator-exit-fs-btn"
          className="h-[44px] w-8 inline-flex items-center justify-center rounded-[4px] border border-white/12 bg-raised text-ink-2 hover:text-bone hover:border-white/25 shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Narrow Portrait Fullscreen Fallback (<640px) — Scorebug + mini HP/OS pips */}
      <div className="flex sm:hidden items-center justify-between gap-2 h-[38px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="flex gap-0.5 shrink-0">
            {orderedPlayers.us.slice(0, 5).map((pid) => {
              const s = snapshots.get(pid);
              if (!s) return null;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => onSelectPlayer(pid)}
                  aria-label={s.ign}
                  className={`w-2.5 h-5 rounded-[2px] border border-white/10 overflow-hidden flex items-end bg-black/50 ${
                    !s.alive ? "opacity-35" : ""
                  }`}
                >
                  <span
                    className={`w-full block ${
                      s.operatorSkill.state === "active"
                        ? "bg-amber-400"
                        : "bg-prism"
                    }`}
                    style={{ height: `${s.alive ? Math.max(10, s.hp) : 0}%` }}
                  />
                </button>
              );
            })}
          </div>
          <span className="font-mono text-sm font-bold tabular-nums text-prism">{usScore}</span>
        </div>

        <div className="text-center font-mono leading-tight shrink-0">
          <div className="text-[9px] text-bone font-semibold">
            {liveHud.phaseLabel} · {liveHud.subLabel}
          </div>
          <div className="text-[8.5px] text-ink-3 tabular-nums">
            {formatSignedMatchClockMs(timeMs, liveStartMs)} · TGT {targetScore}
          </div>
        </div>

        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-mono text-sm font-bold tabular-nums text-rose-400">{oppScore}</span>
          <div className="flex gap-0.5 shrink-0">
            {orderedPlayers.opp.slice(0, 5).map((pid) => {
              const s = snapshots.get(pid);
              if (!s) return null;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => onSelectPlayer(pid)}
                  aria-label={s.ign}
                  className={`w-2.5 h-5 rounded-[2px] border border-white/10 overflow-hidden flex items-end bg-black/50 ${
                    !s.alive ? "opacity-35" : ""
                  }`}
                >
                  <span
                    className={`w-full block ${
                      s.operatorSkill.state === "active"
                        ? "bg-amber-400"
                        : "bg-rose-400"
                    }`}
                    style={{ height: `${s.alive ? Math.max(10, s.hp) : 0}%` }}
                  />
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={onExitFullscreen}
            aria-label="Exit fullscreen"
            data-testid="spectator-exit-fs-btn"
            className="p-1.5 rounded-[4px] border border-white/12 bg-raised text-ink-2 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
