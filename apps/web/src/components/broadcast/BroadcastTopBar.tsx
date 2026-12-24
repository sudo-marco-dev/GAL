import React, { useState } from "react";
import type { TeamId } from "@codm/replay-parser";
import { Skull, Users } from "lucide-react";
import type { BroadcastPlayerSnapshot } from "../../lib/broadcastHud";
import { formatSignedMatchClockMs, type LiveMatchHudState } from "../../lib/telemetry";
import { MobileSheet } from "../MotionPrimitives";
import { ScorestreakIcon, WeaponSilhouette } from "./WeaponSilhouette";

interface BroadcastTopBarProps {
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
  usTeam?: TeamId;
  swapTeams: boolean;
  selectedPlayerId: string | null;
  onSelectPlayer: (playerId: string) => void;
}

function compactWeaponLabel(name: string): string {
  if (name === "Switchblade X9") return "Switchblade";
  if (name === "Assault Rifle") return "AR";
  if (name === "Sniper Rifle") return "Sniper";
  if (name === "Operator Skill") return "OS";
  return name.length > 13 ? `${name.slice(0, 12)}…` : name;
}

const PlayerSlotCard: React.FC<{
  snap: BroadcastPlayerSnapshot;
  displaySlot: number;
  side: "us" | "opp";
  selected: boolean;
  onClick: () => void;
}> = ({ snap, displaySlot, side, selected, onClick }) => {
  const isUs = side === "us";
  const dead = !snap.alive;
  const hpPct = dead ? 0 : Math.max(0, Math.min(100, snap.hp));

  const accentBorder = selected
    ? isUs
      ? "border-prism ring-1 ring-prism/50 bg-[#141910]"
      : "border-rose-400 ring-1 ring-rose-400/50 bg-[#1d141b]"
    : "border-white/10 bg-[#101214]/95 hover:border-white/25";

  const opState = snap.operatorSkill.state;
  const opPct = snap.operatorSkill.chargePct;

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={`broadcast-player-card-${snap.player.id}`}
      title={`${snap.ign} · ${snap.weaponName} · OS: ${snap.operatorSkill.name}${opPct !== null ? ` (${opPct}%)` : ""}`}
      className={`group relative flex flex-col justify-between rounded-[6px] border px-2 py-1.5 text-left transition-[border-color,background-color,opacity] duration-150 min-w-0 overflow-hidden ${accentBorder} ${
        dead ? "opacity-60" : ""
      }`}
    >
      {/* Top Row: Slot #, HP Bar, Live Kills */}
      <div className="flex items-center gap-1.5 w-full">
        <span
          className={`inline-flex items-center justify-center w-4 h-4 rounded text-[10px] font-mono font-bold shrink-0 ${
            isUs ? "bg-prism/20 text-prism-soft border border-prism/40" : "bg-rose-500/20 text-rose-300 border border-rose-500/40"
          }`}
        >
          {displaySlot}
        </span>

        {/* Live HP bar */}
        <div className="flex-1 h-1.5 rounded-full bg-slate-800/90 overflow-hidden">
          <div
            className={`h-full transition-all duration-100 ${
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

        {dead ? (
          <Skull className="w-3 h-3 text-slate-400 shrink-0" />
        ) : (
          <span className="text-[10px] font-mono font-semibold text-slate-100 tabular-nums shrink-0">
            {snap.kills}K
          </span>
        )}
      </div>

      {/* Middle Row: IGN */}
      <div className="mt-1 flex items-center justify-between gap-1">
        <span
          className={`text-[11px] font-semibold truncate leading-tight ${
            dead ? "text-slate-400 line-through decoration-slate-600" : "text-slate-100"
          }`}
        >
          {snap.ign}
        </span>
        {dead && (
          <span className="text-[9px] font-mono text-slate-400 tabular-nums shrink-0">
            {snap.kills}K
          </span>
        )}
      </div>

      {/* Bottom Row 1: Weapon silhouette + short gun name */}
      <div
        className="mt-1 flex items-center gap-1 border-t border-white/5 pt-1 min-w-0 text-slate-300"
        title={snap.weaponName}
      >
        <WeaponSilhouette
          category={snap.weaponCategory}
          className={`w-4 h-2.5 shrink-0 ${
            opState === "active"
              ? "text-amber-300"
              : isUs
                ? "text-prism-soft/90"
                : "text-rose-300/90"
          }`}
        />
        <span className="text-[9px] font-mono text-slate-300 truncate">
          {compactWeaponLabel(snap.weaponName)}
        </span>
      </div>

      {/* Bottom Row 2: Operator Skill charge badge + Scorestreak mini icons */}
      <div className="mt-0.5 flex items-center justify-between gap-1 min-w-0">
        <span
          data-testid={`op-badge-${snap.player.id}`}
          title={`${snap.operatorSkill.name}: ${
            opState === "active"
              ? "Active"
              : opState === "ready"
                ? "Ready"
                : opPct !== null
                  ? `${opPct}%`
                  : "Equipped"
          }`}
          className={`inline-flex items-center justify-center px-1 py-0.5 rounded text-[8px] font-mono font-semibold leading-none tabular-nums border shrink-0 ${
            opState === "active"
              ? "border-amber-400 bg-amber-400/20 text-amber-200"
              : opState === "ready"
                ? "border-emerald-400/80 bg-emerald-500/20 text-emerald-200"
                : opPct !== null
                  ? "border-white/15 bg-white/5 text-slate-200"
                  : "border-white/10 bg-transparent text-slate-500"
          }`}
        >
          {opState === "active"
            ? "OS!"
            : opState === "ready"
              ? "100%"
              : opPct !== null
                ? `${opPct}%`
                : snap.operatorSkill.shortLabel}
        </span>

        {snap.scorestreaks.length > 0 && (
          <div className="flex items-center gap-0.5 shrink-0">
            {snap.scorestreaks.slice(0, 3).map((st) => (
              <span
                key={st.itemId}
                title={`${st.name} (${st.cost} pts) · ${st.state.toUpperCase()}`}
                className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded border ${
                  st.state === "active"
                    ? "border-amber-400 bg-amber-400/20 text-amber-200"
                    : st.state === "ready"
                      ? "border-prism bg-prism/20 text-prism-hi"
                      : st.state === "used"
                        ? "border-white/10 bg-white/5 text-slate-500 opacity-50"
                        : "border-white/10 bg-[#08090a] text-slate-500"
                }`}
              >
                <ScorestreakIcon itemId={st.itemId} className="w-2.5 h-2.5" />
              </span>
            ))}
          </div>
        )}
      </div>
    </button>
  );
};

export const BroadcastTopBar: React.FC<BroadcastTopBarProps> = ({
  snapshots,
  orderedPlayers,
  liveHud,
  timeMs,
  liveStartMs,
  targetScore,
  modeLabel,
  usTeam = 0,
  swapTeams,
  selectedPlayerId,
  onSelectPlayer,
}) => {
  const effectiveUs: TeamId = swapTeams ? (usTeam === 0 ? 1 : 0) : usTeam;
  const usScore = effectiveUs === 1 ? liveHud.score1 : liveHud.score0;
  const oppScore = effectiveUs === 1 ? liveHud.score0 : liveHud.score1;
  const usLives = effectiveUs === 1 ? liveHud.lives1 : liveHud.lives0;
  const oppLives = effectiveUs === 1 ? liveHud.lives0 : liveHud.lives1;
  const [playersSheetOpen, setPlayersSheetOpen] = useState(false);

  return (
    <>
      {/* Mobile (<lg) ultra-compact single-row live score pill */}
      <div className="lg:hidden shrink-0 flex items-center justify-between gap-2 border-b border-white/[0.08] bg-sidebar px-2.5 h-11 replay-landscape-bar text-xs">
        <div className="flex items-center gap-2 min-w-0 font-mono tabular-nums">
          <span className="inline-flex items-center gap-1">
            <span className="text-[11px] text-ink-3">US</span>
            <span className="text-sm font-bold text-prism">{usScore}</span>
            {usLives !== undefined && (
              <span className="text-[11px] text-prism-soft/85">{usLives}♥</span>
            )}
          </span>
          <span className="text-white/20">·</span>
          <span className="inline-flex items-center gap-1">
            <span className="text-sm font-bold text-rose-400">{oppScore}</span>
            <span className="text-[11px] text-ink-3">OPP</span>
            {oppLives !== undefined && (
              <span className="text-[11px] text-rose-300/85">{oppLives}♥</span>
            )}
          </span>
        </div>

        <div className="flex items-center gap-1.5 min-w-0 font-mono text-[11px]">
          <span
            className={`font-semibold truncate ${
              liveHud.isContested
                ? "text-amber-300"
                : liveHud.isRotating
                  ? "text-sky-300"
                  : "text-bone"
            }`}
          >
            {liveHud.phaseLabel}
          </span>
          <span className="text-ink-3 tabular-nums shrink-0">
            {formatSignedMatchClockMs(timeMs, liveStartMs)}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setPlayersSheetOpen(true)}
          data-testid="mobile-players-sheet-btn"
          className="inline-flex items-center gap-1 rounded-[6px] border border-white/12 bg-raised px-2.5 h-9 text-[11px] font-medium text-bone shrink-0"
        >
          <Users className="w-3.5 h-3.5 text-prism" />
          <span>Players</span>
        </button>
      </div>

      <MobileSheet
        open={playersSheetOpen}
        onClose={() => setPlayersSheetOpen(false)}
        title="Live Roster"
        subtitle={`${modeLabel} · ${formatSignedMatchClockMs(timeMs, liveStartMs)} · Target ${targetScore}`}
        testId="mobile-players-sheet"
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="text-[11px] font-mono text-prism">
              Us · {usScore}{usLives !== undefined ? ` (${usLives}♥)` : ""}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {orderedPlayers.us.slice(0, 5).map((pid, idx) => {
                const snap = snapshots.get(pid);
                if (!snap) return null;
                return (
                  <PlayerSlotCard
                    key={pid}
                    snap={snap}
                    displaySlot={idx + 1}
                    side="us"
                    selected={selectedPlayerId === pid}
                    onClick={() => {
                      onSelectPlayer(pid);
                      setPlayersSheetOpen(false);
                    }}
                  />
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-mono text-rose-400">
              Opponent · {oppScore}{oppLives !== undefined ? ` (${oppLives}♥)` : ""}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {orderedPlayers.opp.slice(0, 5).map((pid, idx) => {
                const snap = snapshots.get(pid);
                if (!snap) return null;
                return (
                  <PlayerSlotCard
                    key={pid}
                    snap={snap}
                    displaySlot={idx + 1}
                    side="opp"
                    selected={selectedPlayerId === pid}
                    onClick={() => {
                      onSelectPlayer(pid);
                      setPlayersSheetOpen(false);
                    }}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </MobileSheet>

      {/* Desktop (lg+) full 10-card Broadcast Top Bar */}
      <div
        data-testid="broadcast-top-bar"
        className="hidden lg:grid lg:grid-cols-[1fr_auto_1fr] gap-2 items-stretch rounded-lg border border-white/10 bg-[#08090a]/95 p-2 shadow-lg max-w-full overflow-hidden"
      >
      {/* Top-Left: Team A (5 Player Cards) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 min-w-0">
        {orderedPlayers.us.slice(0, 5).map((pid, idx) => {
          const snap = snapshots.get(pid);
          if (!snap) return null;
          return (
            <PlayerSlotCard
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

      {/* Top-Center: Broadcast Scoreboard */}
      <div className="flex flex-col items-center justify-center rounded-md border border-white/10 bg-[#101214] px-3 sm:px-4 py-1.5 min-w-0 lg:min-w-[210px] shrink-0">
        <div className="text-[10px] font-mono text-[#a0a6b2] tabular-nums">
          Match time {formatSignedMatchClockMs(timeMs, liveStartMs)} · {modeLabel}
        </div>
        <div className="mt-0.5 flex items-center justify-center gap-3 w-full">
          <div className="text-center min-w-[38px]">
            <span className="text-xl font-bold font-mono tabular-nums text-prism">
              {usScore}
            </span>
            {usLives !== undefined && (
              <div className="text-[9px] font-mono text-prism-soft/80">{usLives}♥</div>
            )}
          </div>

          <div className="flex flex-col items-center px-2 border-x border-white/10">
            <span className="text-[9px] font-mono text-[#a0a6b2]">
              Target
            </span>
            <span className="text-xs font-mono font-bold text-slate-100 tabular-nums">
              {targetScore}
            </span>
          </div>

          <div className="text-center min-w-[38px]">
            <span className="text-xl font-bold font-mono tabular-nums text-rose-400">
              {oppScore}
            </span>
            {oppLives !== undefined && (
              <div className="text-[9px] font-mono text-rose-300/80">{oppLives}♥</div>
            )}
          </div>
        </div>

        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] font-mono">
          <span
            className={`font-semibold ${
              liveHud.isContested
                ? "text-amber-300"
                : liveHud.isRotating
                  ? "text-sky-300"
                  : "text-slate-100"
            }`}
          >
            {liveHud.phaseLabel}
          </span>
          <span className="text-slate-500">·</span>
          <span className="text-slate-300 tabular-nums">{liveHud.subLabel}</span>
        </div>
      </div>

      {/* Top-Right: Team B (5 Player Cards) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 min-w-0">
        {orderedPlayers.opp.slice(0, 5).map((pid, idx) => {
          const snap = snapshots.get(pid);
          if (!snap) return null;
          return (
            <PlayerSlotCard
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
      </div>
    </>
  );
};
