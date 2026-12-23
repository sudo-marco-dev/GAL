import { describe, expect, it } from "vitest";
import {
  classifyReplayQuality,
  formatQualityReasonLabel,
  isCompetitiveMapId,
  isReplayEffectivelyFlagged,
} from "../src/index.js";

function makePlayers(team0: number, team1: number, opts?: { bots?: number; spectators?: number }) {
  const players: Array<{ team: 0 | 1; isBot?: boolean; isSpectator?: boolean }> = [];
  for (let i = 0; i < team0; i++) players.push({ team: 0 });
  for (let i = 0; i < team1; i++) players.push({ team: 1 });
  for (let i = 0; i < (opts?.bots ?? 0); i++) players.push({ team: (i % 2) as 0 | 1, isBot: true });
  for (let i = 0; i < (opts?.spectators ?? 0); i++) players.push({ team: 0, isSpectator: true });
  return players;
}

describe("isCompetitiveMapId", () => {
  it("recognizes competitive scrim maps including alternate IDs and rejects training/unknown IDs", () => {
    expect(isCompetitiveMapId(269549687)).toBe(true); // Combine
    expect(isCompetitiveMapId(268500997)).toBe(true); // Tunisia
    expect(isCompetitiveMapId(268501013)).toBe(true); // Firing Range alt ID
    expect(isCompetitiveMapId(271712512)).toBe(false); // Training Range
    expect(isCompetitiveMapId(268763146)).toBe(false); // Screenshot unknown HP map
    expect(isCompetitiveMapId(275382338)).toBe(false); // Screenshot unknown S&D map
  });
});

describe("classifyReplayQuality", () => {
  it("passes clean 5v5 competitive scrim matches from screenshots", () => {
    // Combine Hardpoint WIN 250-81, 9m 18s
    const combine = classifyReplayQuality({
      mapId: 269549687,
      mode: "hardpoint",
      roomType: "custom",
      durationMs: (9 * 60 + 18) * 1000,
      finalScore: [250, 81],
      players: makePlayers(5, 5, { spectators: 1 }),
    });
    expect(combine.rejectReasons).toEqual([]);
    expect(combine.qualityFlags).toEqual([]);

    // Tunisia S&D LOSS 2-6, 8m 43s
    const tunisia = classifyReplayQuality({
      mapId: 268500997,
      mode: "snd",
      roomType: "custom",
      durationMs: (8 * 60 + 43) * 1000,
      finalScore: [2, 6],
      players: makePlayers(5, 5),
    });
    expect(tunisia.rejectReasons).toEqual([]);
    expect(tunisia.qualityFlags).toEqual([]);
  });

  it("hard-rejects ranked, training, very short (<2m), and tiny/1v1 (<6 human) lobbies", () => {
    const ranked = classifyReplayQuality({
      mapId: 269549687,
      mode: "hardpoint",
      roomType: "ranked",
      durationMs: 600_000,
      finalScore: [250, 200],
      players: makePlayers(5, 5),
    });
    expect(ranked.rejectReasons).toContain("non_custom_room");

    // Screenshot: Map #275382338 S&D 0m 33s DRAW 0-0
    const shortUnknown = classifyReplayQuality({
      mapId: 275382338,
      mode: "snd",
      roomType: "custom",
      durationMs: 33_000,
      finalScore: [0, 0],
      players: makePlayers(5, 5),
    });
    expect(shortUnknown.rejectReasons).toEqual(["too_short"]);
    expect(shortUnknown.qualityFlags).toEqual(["zero_zero_draw", "non_comp_map"]);

    // 1v1 lobby padded with bots/spectators
    const oneVOne = classifyReplayQuality({
      mapId: 268763146,
      mode: "hardpoint",
      roomType: "custom",
      durationMs: 314_000,
      finalScore: [0, 0],
      players: makePlayers(1, 1, { bots: 8, spectators: 2 }),
    });
    expect(oneVOne.rejectReasons).toEqual(["tiny_lobby"]);
    expect(oneVOne.humanPlayerCount).toBe(2);
    expect(oneVOne.qualityFlags).toEqual(["zero_zero_draw", "non_comp_map"]);
  });

  it("soft-flags 0-0 draws, non-comp maps, 6-7 human / unbalanced lobbies, and unfinished maps", () => {
    // Screenshot: Map #268763146 HP 5m 14s DRAW 0-0
    const hpZeroZero = classifyReplayQuality({
      mapId: 268763146,
      mode: "hardpoint",
      roomType: "custom",
      durationMs: (5 * 60 + 14) * 1000,
      finalScore: [0, 0],
      players: makePlayers(5, 5),
    });
    expect(hpZeroZero.rejectReasons).toEqual([]);
    expect(hpZeroZero.qualityFlags).toEqual(["zero_zero_draw", "non_comp_map"]);

    // 3v4 lobby
    const smallLobby = classifyReplayQuality({
      mapId: 269549687,
      mode: "hardpoint",
      roomType: "custom",
      durationMs: 500_000,
      finalScore: [250, 120],
      players: makePlayers(3, 4),
    });
    expect(smallLobby.rejectReasons).toEqual([]);
    expect(smallLobby.qualityFlags).toEqual(["small_lobby"]);

    // Unfinished HP, S&D, and Control
    const earlyHp = classifyReplayQuality({
      mapId: 269549687,
      mode: "hardpoint",
      roomType: "custom",
      durationMs: 240_000,
      finalScore: [120, 90],
      players: makePlayers(5, 5),
    });
    expect(earlyHp.qualityFlags).toEqual(["unfinished"]);

    const earlySnd = classifyReplayQuality({
      mapId: 268500997,
      mode: "snd",
      roomType: "custom",
      durationMs: 240_000,
      finalScore: [2, 1],
      players: makePlayers(5, 5),
    });
    expect(earlySnd.qualityFlags).toEqual(["unfinished"]);

    const earlyControl = classifyReplayQuality({
      mapId: 269549687,
      mode: "control",
      roomType: "custom",
      durationMs: 240_000,
      finalScore: [1, 0],
      players: makePlayers(5, 5),
    });
    expect(earlyControl.qualityFlags).toEqual(["unfinished"]);
  });

  it("respects timer-expired Hardpoint and explicit scoreLimit rules", () => {
    const timerHp = classifyReplayQuality({
      mapId: 269549687,
      mode: "hardpoint",
      roomType: "custom",
      durationMs: 630_000,
      liveStartMs: 30_000,
      timeLimitSec: 600,
      scoreLimit: 250,
      finalScore: [210, 180],
      players: makePlayers(5, 5),
    });
    expect(timerHp.qualityFlags).toEqual([]);

    // Explicit FT9 S&D ending 6-2 is unfinished when scoreLimit is 9
    const ft9Early = classifyReplayQuality({
      mapId: 268500997,
      mode: "snd",
      roomType: "custom",
      durationMs: 480_000,
      scoreLimit: 9,
      finalScore: [6, 2],
      players: makePlayers(5, 5),
    });
    expect(ft9Early.qualityFlags).toEqual(["unfinished"]);
  });

  it("computes effective flagged state with manual overrides and reason labels", () => {
    expect(isReplayEffectivelyFlagged([], null)).toBe(false);
    expect(isReplayEffectivelyFlagged(["zero_zero_draw"], null)).toBe(true);
    expect(isReplayEffectivelyFlagged(["zero_zero_draw"], "keep")).toBe(false);
    expect(isReplayEffectivelyFlagged([], "flagged")).toBe(true);
    expect(formatQualityReasonLabel("tiny_lobby")).toContain("1v1");
  });
});
