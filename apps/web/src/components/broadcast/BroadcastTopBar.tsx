import React from "react";
import type { TeamId } from "@codm/replay-parser";
import { Skull } from "lucide-react";
import type { BroadcastPlayerSnapshot } from "../../lib/broadcastHud";
import { formatSignedMatchClockMs, type LiveMatchHudState } from "../../lib/telemetry";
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
      ? "border-teal-400 ring-1 ring-teal-400/50 bg-[#131d27]"
      : "border-rose-400 ring-1 ring-rose-400/50 bg-[#1d141b]"
    : "border-white/10 bg-[#10141b]/95 hover:border-white/25";

  const opState = snap.operatorSkill.state;
  const opPct = snap.operatorSkill.chargePct;

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={`broadcast-player-card-${snap.player.id}`}
      title={`${snap.ign} · ${snap.weaponName} · OS: ${snap.operatorSkill.name}${opPct !== null ? ` (${opPct}%)` : ""}`}
      className={`group relative flex flex-col justify-between rounded border px-2 py-1.5 text-left transition-all min-w-0 overflow-hidden ${accentBorder} ${
        dead ? "opacity-60" : ""
      }`}
    >
      {/* Top Row: Slot #, HP Bar, Live Kills */}
      <div className="flex items-center gap-1.5 w-full">
        <span
          className={`inline-flex items-center justify-center w-4 h-4 rounded text-[10px] font-mono font-bold shrink-0 ${
            isUs ? "bg-teal-500/20 text-teal-300 border border-teal-500/40" : "bg-rose-500/20 text-rose-300 border border-rose-500/40"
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
                    ? "bg-teal-400"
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
                ? "text-teal-300/90"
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
              ? "border-amber-400 bg-amber-400/25 text-amber-200 animate-pulse"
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
                    ? "border-amber-400 bg-amber-400/25 text-amber-200 animate-pulse"
                    : st.state === "ready"
                      ? "border-teal-400 bg-teal-400/20 text-teal-200"
                      : st.state === "used"
                        ? "border-white/10 bg-white/5 text-slate-500 opacity-50"
                        : "border-white/10 bg-[#0b0d11] text-slate-500"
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

  return (
    <div
      data-testid="broadcast-top-bar"
      className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr] gap-2 items-stretch rounded-lg border border-white/10 bg-[#0b0d11]/95 p-2 shadow-lg"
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
      <div className="flex flex-col items-center justify-center rounded-md border border-white/15 bg-gradient-to-b from-[#161c26] to-[#0f131a] px-4 py-1.5 min-w-[210px] shrink-0">
        <div className="text-[9px] font-mono uppercase tracking-widest text-slate-400">
          Match Time {formatSignedMatchClockMs(timeMs, liveStartMs)} · {modeLabel}
        </div>
        <div className="mt-0.5 flex items-center justify-center gap-3 w-full">
          <div className="text-center min-w-[38px]">
            <span className="text-xl font-bold font-mono tabular-nums text-teal-400">
              {usScore}
            </span>
            {usLives !== undefined && (
              <div className="text-[9px] font-mono text-teal-300/80">{usLives}♥</div>
            )}
          </div>

          <div className="flex flex-col items-center px-2 border-x border-white/10">
            <span className="text-[8px] font-mono uppercase tracking-wider text-slate-400">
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
  );
};
