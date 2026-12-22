import React from "react";
import type { GameMode, TeamId } from "@codm/replay-parser";
import { ChevronUp, Crosshair, Eye, X } from "lucide-react";
import type { BroadcastPlayerSnapshot } from "../../lib/broadcastHud";
import { ScorestreakIcon, WeaponSilhouette } from "./WeaponSilhouette";

interface SelectedPlayerCardProps {
  snap: BroadcastPlayerSnapshot;
  displaySlot?: number;
  mode: GameMode;
  usTeam: TeamId;
  swapTeams: boolean;
  isFollowing: boolean;
  onToggleFollow: () => void;
  onClose?: () => void;
  gunfightStats?: {
    shotsHit: number;
    headshotPct: number;
    avgBulletsToKill: number;
    avgTtkMs: number;
  } | null;
}

export const SelectedPlayerCard: React.FC<SelectedPlayerCardProps> = ({
  snap,
  displaySlot,
  mode,
  usTeam,
  swapTeams,
  isFollowing,
  onToggleFollow,
  onClose,
  gunfightStats,
}) => {
  const effectiveUs: TeamId = swapTeams ? (usTeam === 0 ? 1 : 0) : usTeam;
  const isUs = snap.team === effectiveUs;
  const slotNum = displaySlot ?? (snap.slot >= 0 ? snap.slot + 1 : 1);
  const op = snap.operatorSkill;

  return (
    <div
      data-testid="selected-player-broadcast-card"
      className="pointer-events-auto w-[265px] sm:w-[295px] prism-ticks rounded-[8px] border border-white/15 bg-surface/95 backdrop-blur-md shadow-2xl overflow-hidden text-xs"
    >
      {/* Top Banner Strip: Slot #, IGN, Kills + Follow Toggle */}
      <div
        className={`flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-white/10 ${
          isUs
            ? "bg-[#151910]"
            : "bg-[#22161a]"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`inline-flex items-center justify-center w-5 h-5 rounded text-[11px] font-mono font-bold shrink-0 ${
              isUs
                ? "bg-prism text-prism-ink"
                : "bg-rose-400 text-slate-950"
            }`}
          >
            {slotNum}
          </span>
          <span className="font-semibold text-slate-100 truncate text-sm">
            {snap.ign}
          </span>
          {!snap.alive && (
            <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/40 text-[9px] font-mono text-rose-300">
              DEAD
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-400/15 border border-amber-400/30 text-amber-300 font-mono font-bold text-[11px] tabular-nums">
            <Crosshair className="w-3 h-3" />
            {snap.kills}
          </span>

          <button
            type="button"
            onClick={onToggleFollow}
            data-testid="selected-player-follow-btn"
            title={isFollowing ? "Stop camera follow" : "Follow & zoom camera on this player"}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors ${
              isFollowing
                ? "border-amber-400/70 bg-amber-400/20 text-amber-200"
                : "border-white/15 bg-white/5 text-slate-300 hover:text-white hover:border-white/30"
            }`}
          >
            <Eye className="w-3 h-3" />
            {isFollowing ? "Following" : "Follow"}
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Hide selected player card"
              className="p-0.5 text-slate-400 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Body: Combo / Hill Time + HP + Weapon/Ammo + OS & Scorestreaks */}
      <div className="p-2.5 space-y-2">
        {/* Combo / Time / HP Row */}
        <div className="flex items-center justify-between gap-2 text-[11px] font-mono border-b border-white/10 pb-1.5">
          <div className="flex items-center gap-3">
            <span className="text-slate-300 tabular-nums">
              <span className="text-slate-500 mr-1">COMBO</span>
              <span className="text-white font-semibold">{snap.combo}</span>
            </span>
            {mode === "hardpoint" ? (
              <span className="text-slate-300 tabular-nums">
                <span className="text-slate-500 mr-1">TIME</span>
                <span className="text-prism-soft font-semibold">{snap.hillTimeSec}s</span>
              </span>
            ) : (
              <span className="text-slate-300 tabular-nums">
                <span className="text-slate-500 mr-1">K/D</span>
                <span className="text-slate-100 font-semibold">
                  {snap.kills}/{snap.deaths}
                </span>
              </span>
            )}
          </div>
          <span
            className={`tabular-nums font-semibold ${
              !snap.alive
                ? "text-rose-400"
                : snap.hp > 60
                  ? "text-emerald-400"
                  : snap.hp >= 30
                    ? "text-amber-300"
                    : "text-rose-400"
            }`}
          >
            {snap.alive ? `${snap.hp} HP` : "0 HP"}
          </span>
        </div>

        {/* Equipped Weapon + Live Ammo + Abilities Row */}
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <WeaponSilhouette
                category={snap.weaponCategory}
                className={`w-7 h-3 shrink-0 ${
                  op.state === "active"
                    ? "text-amber-300"
                    : isUs
                      ? "text-prism-soft"
                      : "text-rose-300"
                }`}
              />
              <span className="font-medium text-slate-100 truncate">
                {snap.weaponName}
              </span>
            </div>
            <div className="flex items-center gap-2 text-[10px] font-mono text-slate-400 tabular-nums">
              {snap.ammoInMag !== undefined ? (
                <span className="text-slate-200">
                  {snap.ammoInMag}
                  {snap.ammoReserve !== undefined ? `/${snap.ammoReserve}` : ""}
                </span>
              ) : (
                <span>{snap.weaponCategory}</span>
              )}
              {snap.lifeScore > 0 && (
                <span className="text-slate-400">· {snap.lifeScore} pts</span>
              )}
            </div>
          </div>

          {/* Right Side: Operator Skill Box + 3 Scorestreak Boxes */}
          <div className="flex items-center gap-1 shrink-0">
            {/* Operator Skill Charge Card */}
            <div
              title={`${op.name}${op.chargePct !== null ? ` (${op.chargePct}%)` : ""}`}
              className={`relative flex flex-col items-center justify-center px-1.5 py-1 rounded border min-w-[50px] ${
                op.state === "active"
                  ? "border-amber-400 bg-amber-400/20 text-amber-200"
                  : op.state === "ready"
                    ? "border-emerald-400/80 bg-emerald-500/20 text-emerald-200"
                    : "border-white/15 bg-[#08090a] text-slate-300"
              }`}
            >
              <span className="text-[9px] font-mono font-bold leading-none">
                {op.shortLabel}
              </span>
              <span className="mt-0.5 text-[9px] font-mono tabular-nums leading-none text-slate-300">
                {op.state === "active"
                  ? "ACTIVE"
                  : op.state === "ready"
                    ? "READY"
                    : op.chargePct !== null
                      ? `${op.chargePct}%`
                      : "OS"}
              </span>
              {op.chargePct !== null && op.state === "loading" && (
                <div className="mt-1 w-full h-0.5 rounded bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-amber-400"
                    style={{ width: `${Math.max(0, Math.min(100, op.chargePct))}%` }}
                  />
                </div>
              )}
            </div>

            {/* Scorestreaks (up to 3 slots) */}
            {(snap.scorestreaks.length > 0
              ? snap.scorestreaks
              : [null, null, null]
            ).map((st, idx) =>
              st ? (
                <div
                  key={st.itemId}
                  title={`${st.name} (${st.cost} pts) · ${st.state.toUpperCase()}`}
                  className={`flex flex-col items-center justify-center w-9 py-1 rounded border ${
                    st.state === "active"
                      ? "border-amber-400 bg-amber-400/20 text-amber-200"
                      : st.state === "ready"
                        ? "border-prism/80 bg-prism/20 text-prism-hi"
                        : st.state === "used"
                          ? "border-white/10 bg-[#08090a] text-slate-500 opacity-55"
                          : "border-white/10 bg-[#08090a] text-slate-400"
                  }`}
                >
                  <ScorestreakIcon itemId={st.itemId} className="w-3.5 h-3.5" />
                  <span className="mt-0.5 text-[8px] font-mono leading-none">
                    {st.shortLabel}
                  </span>
                </div>
              ) : (
                <div
                  key={`empty-${idx}`}
                  className="flex flex-col items-center justify-center w-8 py-1 rounded border border-white/5 bg-[#08090a]/60 text-[8px] font-mono text-slate-600"
                >
                  —
                </div>
              ),
            )}
          </div>
        </div>

        {/* Subtle Forensic Footer Line */}
        {(snap.player.profile?.deviceModel || gunfightStats) && (
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/5 text-[9px] font-mono text-slate-500 truncate">
            <span className="truncate">
              {snap.player.profile?.deviceModel ?? "Recorded Player"}
            </span>
            {gunfightStats && (
              <span className="shrink-0 text-slate-400 tabular-nums">
                {gunfightStats.headshotPct}% HS · {gunfightStats.avgTtkMs}ms TTK
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

/** Ultra-compact docked strip for mobile (<lg) directly above the timeline scrubber */
export const CompactSelectedPlayerStrip: React.FC<{
  snap: BroadcastPlayerSnapshot;
  displaySlot?: number;
  usTeam: TeamId;
  swapTeams: boolean;
  isFollowing: boolean;
  onToggleFollow: () => void;
  onExpand: () => void;
  onClose: () => void;
}> = ({
  snap,
  displaySlot,
  usTeam,
  swapTeams,
  isFollowing,
  onToggleFollow,
  onExpand,
  onClose,
}) => {
  const effectiveUs: TeamId = swapTeams ? (usTeam === 0 ? 1 : 0) : usTeam;
  const isUs = snap.team === effectiveUs;
  const slotNum = displaySlot ?? (snap.slot >= 0 ? snap.slot + 1 : 1);
  const hpPct = snap.alive ? Math.max(0, Math.min(100, snap.hp)) : 0;
  const op = snap.operatorSkill;

  return (
    <div
      data-testid="compact-selected-player-strip"
      className="lg:hidden flex items-center gap-2 px-2.5 py-1.5 border-t border-white/10 bg-surface text-xs"
    >
      <button
        type="button"
        onClick={onExpand}
        aria-label={`Expand ${snap.ign} card`}
        className="flex-1 min-w-0 flex items-center gap-2 text-left"
      >
        <span
          className={`inline-flex items-center justify-center w-5 h-5 rounded text-[10px] font-mono font-bold shrink-0 ${
            isUs ? "bg-prism text-prism-ink" : "bg-rose-400 text-slate-950"
          }`}
        >
          {slotNum}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-semibold text-bone truncate text-[12px]">{snap.ign}</span>
            <span className="text-[10px] font-mono text-ink-3 truncate">{snap.weaponName}</span>
            {op.state === "active" && (
              <span className="px-1 rounded border border-amber-400/70 bg-amber-400/20 text-[8px] font-mono text-amber-200 shrink-0">
                OS!
              </span>
            )}
            {op.state === "ready" && (
              <span className="px-1 rounded border border-emerald-400/70 bg-emerald-500/20 text-[8px] font-mono text-emerald-200 shrink-0">
                100%
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5">
            <div className="flex-1 max-w-[90px] h-1 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full ${
                  !snap.alive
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
            <span className="text-[10px] font-mono tabular-nums text-ink-2">
              {snap.alive ? `${snap.hp} HP` : "DEAD"}
            </span>
            <span className="text-[10px] font-mono tabular-nums text-ink-3">
              {snap.kills}/{snap.deaths}
            </span>
          </div>
        </div>
        <ChevronUp className="w-3.5 h-3.5 text-ink-3 shrink-0" />
      </button>

      <button
        type="button"
        onClick={onToggleFollow}
        className={`inline-flex items-center gap-1 px-2 py-1 rounded-[5px] border text-[10px] font-medium shrink-0 ${
          isFollowing
            ? "border-amber-400/70 bg-amber-400/20 text-amber-200"
            : "border-white/15 bg-raised text-ink-2"
        }`}
      >
        <Eye className="w-3 h-3" />
        {isFollowing ? "Lock" : "Follow"}
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="Hide selected player strip"
        className="p-1 text-ink-3 hover:text-bone shrink-0"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
