import { isCompetitiveMapId } from "./registries/index.js";
import type { GameMode, TeamId } from "./types.js";

export type ReplayRejectReason = "non_custom_room" | "too_short" | "tiny_lobby";
export type ReplayQualityFlag = "zero_zero_draw" | "non_comp_map" | "small_lobby" | "unfinished";
export type ReplayFlagOverride = "keep" | "flagged";

export const MIN_REPLAY_DURATION_MS = 120_000;
export const MIN_REJECT_HUMAN_PLAYERS = 6;
export const MIN_FULL_LOBBY_HUMAN_PLAYERS = 8;
export const MIN_FULL_TEAM_HUMAN_PLAYERS = 4;

export interface ReplayQualityInput {
  mapId: number;
  mode: GameMode;
  roomType?: "custom" | "ranked" | "training";
  durationMs: number;
  liveStartMs?: number;
  finalScore: [number, number];
  scoreLimit?: number;
  timeLimitSec?: number;
  players: Array<{ team: TeamId; isBot?: boolean; isSpectator?: boolean }>;
}

export interface ReplayQualityResult {
  rejectReasons: ReplayRejectReason[];
  qualityFlags: ReplayQualityFlag[];
  humanPlayerCount: number;
  team0Humans: number;
  team1Humans: number;
  isCompetitiveMap: boolean;
  message?: string;
}

const REASON_LABELS: Record<ReplayRejectReason | ReplayQualityFlag, string> = {
  non_custom_room: "Non-custom room",
  too_short: "Under 2 minutes",
  tiny_lobby: "Tiny / 1v1 lobby (<6 players)",
  zero_zero_draw: "0–0 draw",
  non_comp_map: "Non-comp map",
  small_lobby: "Small lobby (<8 or <4/team)",
  unfinished: "Unfinished / early quit",
};

export function formatQualityReasonLabel(code: ReplayRejectReason | ReplayQualityFlag | string): string {
  return REASON_LABELS[code as ReplayRejectReason | ReplayQualityFlag] ?? code;
}

export function isReplayEffectivelyFlagged(
  qualityFlags: readonly string[] | null | undefined,
  flagOverride: ReplayFlagOverride | null | undefined,
): boolean {
  if (flagOverride === "keep") return false;
  if (flagOverride === "flagged") return true;
  return Boolean(qualityFlags && qualityFlags.length > 0);
}

function isMatchUnfinished(input: ReplayQualityInput): boolean {
  const s0 = Number(input.finalScore?.[0] ?? 0);
  const s1 = Number(input.finalScore?.[1] ?? 0);
  const maxScore = Math.max(s0, s1);
  // Avoid double-flagging pure 0-0 draws as unfinished; zero_zero_draw already describes them clearly.
  if (s0 === 0 && s1 === 0) return false;

  const scoreLimit = Number(input.scoreLimit ?? 0);
  const timeLimitSec = Number(input.timeLimitSec ?? 0);
  const durationMs = Math.max(0, Number(input.durationMs ?? 0));
  const liveStartMs = Math.max(0, Number(input.liveStartMs ?? 0));
  const liveDurationMs = Math.max(0, durationMs - liveStartMs);

  if (input.mode === "hardpoint") {
    const targetScore = scoreLimit >= 50 ? scoreLimit : 250;
    if (maxScore >= targetScore) return false;
    // Allow valid timer-expired Hardpoint matches (e.g. 210–180 when timeLimitSec runs out).
    if (timeLimitSec > 0 && liveDurationMs >= (timeLimitSec - 15) * 1000) {
      return false;
    }
    return true;
  }

  if (input.mode === "snd") {
    const targetScore = scoreLimit >= 3 ? scoreLimit : 6;
    return maxScore < targetScore;
  }

  if (input.mode === "control") {
    const targetScore = scoreLimit >= 2 ? scoreLimit : 3;
    return maxScore < targetScore;
  }

  return false;
}

/**
 * Classifies a parsed replay (or summary metadata) into:
 * - rejectReasons: hard-blocked at import (never stored)
 * - qualityFlags: stored but flagged/hidden by default until overridden or deleted
 */
export function classifyReplayQuality(input: ReplayQualityInput): ReplayQualityResult {
  const rejectReasons: ReplayRejectReason[] = [];
  const qualityFlags: ReplayQualityFlag[] = [];

  const resolvedRoomType =
    input.roomType ?? (input.mode === "training" ? "training" : "custom");
  if (resolvedRoomType !== "custom") {
    rejectReasons.push("non_custom_room");
  }

  const durationMs = Math.max(0, Number(input.durationMs ?? 0));
  if (durationMs < MIN_REPLAY_DURATION_MS) {
    rejectReasons.push("too_short");
  }

  let team0Humans = 0;
  let team1Humans = 0;
  for (const p of input.players ?? []) {
    if (p.isSpectator || p.isBot) continue;
    if (p.team === 0) team0Humans += 1;
    else if (p.team === 1) team1Humans += 1;
  }
  const humanPlayerCount = team0Humans + team1Humans;
  if (humanPlayerCount < MIN_REJECT_HUMAN_PLAYERS) {
    rejectReasons.push("tiny_lobby");
  }

  const s0 = Number(input.finalScore?.[0] ?? 0);
  const s1 = Number(input.finalScore?.[1] ?? 0);
  if (s0 === 0 && s1 === 0) {
    qualityFlags.push("zero_zero_draw");
  }

  const isCompetitiveMap = isCompetitiveMapId(input.mapId);
  if (!isCompetitiveMap) {
    qualityFlags.push("non_comp_map");
  }

  if (
    humanPlayerCount >= MIN_REJECT_HUMAN_PLAYERS &&
    (humanPlayerCount < MIN_FULL_LOBBY_HUMAN_PLAYERS ||
      Math.min(team0Humans, team1Humans) < MIN_FULL_TEAM_HUMAN_PLAYERS)
  ) {
    qualityFlags.push("small_lobby");
  }

  if (isMatchUnfinished(input)) {
    qualityFlags.push("unfinished");
  }

  let message: string | undefined;
  if (rejectReasons.length > 0) {
    if (rejectReasons.length === 1 && rejectReasons[0] === "non_custom_room") {
      message = `Only Custom Room competitive scrim replays are accepted (${resolvedRoomType} matches are excluded).`;
    } else {
      const details = rejectReasons.map((r) => {
        if (r === "non_custom_room") return `${resolvedRoomType} room (not Custom Room)`;
        if (r === "too_short") return `duration ${Math.round(durationMs / 1000)}s (<2m)`;
        return `${humanPlayerCount} human players (<${MIN_REJECT_HUMAN_PLAYERS}, e.g. 1v1/warmup)`;
      });
      message = `Replay rejected: ${details.join(", ")}.`;
    }
  }

  return {
    rejectReasons,
    qualityFlags,
    humanPlayerCount,
    team0Humans,
    team1Humans,
    isCompetitiveMap,
    ...(message ? { message } : {}),
  };
}
