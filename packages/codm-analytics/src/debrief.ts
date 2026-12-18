import type { GameMode, MatchReplayV1, TeamId } from "@codm/replay-parser";
import { analyzeControl } from "./control.js";
import { analyzeGunfights } from "./gunfights.js";
import { analyzeHardpoint } from "./hardpoint.js";
import { analyzeMapControl } from "./mapControl.js";
import { analyzeMatchRating, type GsnRatingFactors, type MatchRatingAnalysis, type PlayerMatchRating } from "./rating.js";
import { analyzeSnD } from "./snd.js";
import { analyzeSpawnRelay } from "./spawns.js";
import { analyzeUtility } from "./utility.js";
import {
  getCachedReplayAnalysis,
  type ObjectiveMetricKey,
  type ReplayInputEntry,
} from "./playerStats.js";
import { round2, shouldIncludeBots } from "./utils.js";

export interface DebriefInsight {
  title: string;
  detail: string;
  metric?: string;
  tMs?: number;
}

export interface DebriefMoment {
  tMs: number;
  timeLabel: string;
  kind: "swing" | "clutch" | "first_blood" | "multikill" | "utility" | "rotation";
  team?: TeamId;
  title: string;
  detail: string;
}

export interface MatchDebrief {
  replayHash: string;
  mapId: number;
  mapName: string;
  mode: GameMode;
  durationMs: number;
  focusTeam: TeamId;
  focusScore: number;
  opponentScore: number;
  teamWon: boolean | null;
  headline: string;
  whatWorked: DebriefInsight[];
  toFix: DebriefInsight[];
  nextSessionGoal: string;
  biggestSwing: DebriefMoment | null;
  keyMoments: DebriefMoment[];
  topRatedPlayer: PlayerMatchRating | null;
  ratingSummary: MatchRatingAnalysis;
  quickFacts: Record<string, string | number>;
}

export interface AnalyzeDebriefOptions {
  focusTeam?: TeamId;
  includeBots?: boolean;
}

export function formatClockMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function detectFocusTeam(replay: MatchReplayV1, explicitTeam?: TeamId): TeamId {
  if (explicitTeam !== undefined) return explicitTeam;
  for (const povId of replay.meta.povPlayerIds) {
    const p = replay.players.find((pl) => pl.id === povId);
    if (p && !p.isSpectator) return p.team;
  }
  const pov = replay.players.find((pl) => pl.isPov && !pl.isSpectator);
  return pov?.team ?? 0;
}

export function analyzeMatchDebrief(
  replay: MatchReplayV1,
  options?: AnalyzeDebriefOptions,
): MatchDebrief {
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const focusTeam = detectFocusTeam(replay, options?.focusTeam);
  const oppTeam: TeamId = focusTeam === 0 ? 1 : 0;

  const focusScore = replay.meta.finalScore[focusTeam] ?? 0;
  const opponentScore = replay.meta.finalScore[oppTeam] ?? 0;
  const teamWon = focusScore === opponentScore ? null : focusScore > opponentScore;
  const modeLabel =
    replay.meta.mode === "snd"
      ? "Search & Destroy"
      : replay.meta.mode === "hardpoint"
        ? "Hardpoint"
        : replay.meta.mode === "control"
          ? "Control"
          : replay.meta.mode.toUpperCase();
  const verdict = teamWon === null ? "Draw" : teamWon ? "Win" : "Loss";
  const hasModeSuffix = replay.meta.mapName.toLowerCase().includes(modeLabel.toLowerCase());
  const headline = hasModeSuffix
    ? `${verdict} ${focusScore}-${opponentScore} on ${replay.meta.mapName}`
    : `${verdict} ${focusScore}-${opponentScore} on ${replay.meta.mapName} (${modeLabel})`;

  const gunfights = analyzeGunfights(replay, { includeBots });
  const utility = analyzeUtility(replay, { includeBots });
  const ratingSummary = analyzeMatchRating(replay, { includeBots });
  const mapControl = analyzeMapControl(replay, { focusTeam, includeBots });
  const spawnRelay = replay.meta.mode === "hardpoint" ? analyzeSpawnRelay(replay, { includeBots }) : null;

  const focusGf = gunfights.teams[focusTeam];
  const oppGf = gunfights.teams[oppTeam];
  const focusUt = utility.teams[focusTeam];
  const oppUt = utility.teams[oppTeam];

  const whatWorked: DebriefInsight[] = [];
  const toFix: DebriefInsight[] = [];
  const keyMoments: DebriefMoment[] = [];
  const quickFacts: Record<string, string | number> = {
    focusKd: focusGf.kd,
    opponentKd: oppGf.kd,
    focusTrades: focusGf.trades,
    focusUntradedIsolated: focusGf.untradedIsolatedDeaths,
    focusNoGunDeaths: focusGf.noGunDeaths,
    focusCaughtSprintingDeaths: focusGf.whyYouDied.caughtSprinting,
    focusShotsHit: focusGf.shotsHit,
    focusHeadshotPct: focusGf.headshotPct,
    focusWeaponDamage: focusGf.weaponDamage,
    focusWeakEscapes: focusGf.weakEscapes,
    focusMapControlPct: mapControl.teamSharePct[focusTeam],
    ...(spawnRelay ? { focusSpawnFavorPct: spawnRelay.spawnsFavorPct[focusTeam] } : {}),
    focusUtilityPressurePct: focusUt.pressurePct,
    focusTrophyIntercepts: focusUt.trophyIntercepts,
  };

  let biggestSwing: DebriefMoment | null = null;
  let nextSessionGoal = "Maintain >55% utility pressure and cut untraded isolated deaths below 25% of team deaths.";

  // 1. Mode-specific diagnostics
  if (replay.meta.mode === "hardpoint") {
    const hp = analyzeHardpoint(replay, { includeBots });
    const firstArr = hp.avgFirstArrivalMs[focusTeam];
    const thirdArr = hp.avgThirdArrivalMs[focusTeam];
    quickFacts.hillTimeSec = Math.round(hp.totalHillTimeMs[focusTeam] / 1000);
    quickFacts.oppHillTimeSec = Math.round(hp.totalHillTimeMs[oppTeam] / 1000);
    quickFacts.contestedSec = Math.round(hp.totalContestedMs / 1000);
    if (thirdArr !== null) quickFacts.avg3rdArrivalSec = round2(thirdArr / 1000);

    // Best & worst rotation by point differential
    const sortedByDiff = [...hp.rotations].sort(
      (a, b) =>
        b.pointsScored[focusTeam] -
        b.pointsScored[oppTeam] -
        (a.pointsScored[focusTeam] - a.pointsScored[oppTeam]),
    );
    const bestRot = sortedByDiff[0];
    const worstRot = sortedByDiff[sortedByDiff.length - 1];

    if (bestRot) {
      const diff = bestRot.pointsScored[focusTeam] - bestRot.pointsScored[oppTeam];
      if (diff >= 10) {
        whatWorked.push({
          title: `Strong ${bestRot.label} hill control`,
          detail: `Outscored opponent ${bestRot.pointsScored[focusTeam]}-${bestRot.pointsScored[oppTeam]} (+${diff}) with ${Math.round(bestRot.hillTimeMs[focusTeam] / 1000)}s hill time.`,
          metric: `+${diff} pts`,
          tMs: bestRot.unlockMs,
        });
      }
      keyMoments.push({
        tMs: bestRot.unlockMs,
        timeLabel: formatClockMs(bestRot.unlockMs),
        kind: "rotation",
        team: focusTeam,
        title: `Best Rotation: ${bestRot.label}`,
        detail: `Focus team scored +${bestRot.pointsScored[focusTeam]} vs ${bestRot.pointsScored[oppTeam]}.`,
      });
    }

    if (worstRot) {
      const wDiff = worstRot.pointsScored[focusTeam] - worstRot.pointsScored[oppTeam];
      const arrival3 = worstRot.arrivals[focusTeam].thirdPlayerOffsetMs;
      if (wDiff <= -10) {
        toFix.push({
          title: `Bleed on ${worstRot.label}`,
          detail: `Lost ${worstRot.label} ${worstRot.pointsScored[focusTeam]}-${worstRot.pointsScored[oppTeam]} (${wDiff})${arrival3 !== null ? `; 3rd player arrived at ${arrival3 >= 0 ? "+" : ""}${round2(arrival3 / 1000)}s` : ""}.`,
          metric: `${wDiff} pts`,
          tMs: worstRot.startMs,
        });
      }
      if (!biggestSwing || Math.abs(wDiff) >= 15) {
        const swingRot =
          bestRot && Math.abs(bestRot.pointsScored[focusTeam] - bestRot.pointsScored[oppTeam]) > Math.abs(wDiff)
            ? bestRot
            : worstRot;
        const sDiff = swingRot.pointsScored[focusTeam] - swingRot.pointsScored[oppTeam];
        biggestSwing = {
          tMs: swingRot.unlockMs,
          timeLabel: formatClockMs(swingRot.unlockMs),
          kind: "swing",
          team: sDiff >= 0 ? focusTeam : oppTeam,
          title: `Biggest Hill Swing: ${swingRot.label} (${sDiff >= 0 ? "+" : ""}${sDiff} pts)`,
          detail: `Score swung ${swingRot.pointsScored[focusTeam]}-${swingRot.pointsScored[oppTeam]} across ${Math.round((swingRot.endMs - swingRot.startMs) / 1000)}s.`,
        };
      }
    }

    if (firstArr !== null && firstArr <= 2000) {
      whatWorked.push({
        title: "Decisive early anchor rotations",
        detail: `First player reached upcoming hills at ${firstArr >= 0 ? "+" : ""}${round2(firstArr / 1000)}s on average.`,
        metric: `${round2(firstArr / 1000)}s avg`,
      });
    } else if (thirdArr !== null && thirdArr > 4000) {
      toFix.push({
        title: "Slow 3-man hill collapses",
        detail: `Average 3rd-player arrival was +${round2(thirdArr / 1000)}s after hill unlock, conceding setup.`,
        metric: `+${round2(thirdArr / 1000)}s`,
      });
      nextSessionGoal = `Rotate earlier so the 3rd player reaches hill <= +2.0s after unlock (down from +${round2(thirdArr / 1000)}s).`;
    }
  } else if (replay.meta.mode === "snd") {
    const snd = analyzeSnD(replay, { includeBots });
    const fbWins = snd.firstBloodWinRate[focusTeam];
    const fbCount = snd.firstBloodByTeam[focusTeam];
    const oppFbCount = snd.firstBloodByTeam[oppTeam];
    quickFacts.firstBloods = fbCount;
    quickFacts.firstBloodWinPct = fbWins;
    quickFacts.clutchesWon = snd.clutches.filter((c) => c.team === focusTeam && c.won).length;

    if (fbWins >= 65 && fbCount > 0) {
      whatWorked.push({
        title: "High First-Blood conversion",
        detail: `Converted ${fbWins}% of rounds when securing opening pick (${fbCount} opening kills).`,
        metric: `${fbWins}%`,
      });
    } else if (oppFbCount > fbCount) {
      toFix.push({
        title: "Conceding opening duels",
        detail: `Opponent took ${oppFbCount} of ${fbCount + oppFbCount} First Bloods, forcing man-down retakes.`,
        metric: `${fbCount}-${oppFbCount} FB`,
      });
      nextSessionGoal = `Win >= 50% of opening picks on S&D by double-peeking defaults rather than solo-challenging.`;
    }

    for (const c of snd.clutches) {
      if (c.won) {
        keyMoments.push({
          tMs: c.tMs,
          timeLabel: formatClockMs(c.tMs),
          kind: "clutch",
          team: c.team,
          title: `${c.ign} won ${c.label} clutch (${c.roundLabel})`,
          detail: `Stabilized a ${c.label} situation to close ${c.roundLabel}.`,
        });
      }
    }
    const clutchSwing = snd.clutches.find((c) => c.won);
    if (clutchSwing) {
      biggestSwing = {
        tMs: clutchSwing.tMs,
        timeLabel: formatClockMs(clutchSwing.tMs),
        kind: "clutch",
        team: clutchSwing.team,
        title: `${clutchSwing.roundLabel}: ${clutchSwing.ign} ${clutchSwing.label} Clutch`,
        detail: `Clutch win shifted round momentum in ${replay.meta.mapName}.`,
      };
    } else if (snd.rounds.length > 0 && snd.rounds[0].firstBlood) {
      const fb = snd.rounds[0].firstBlood;
      biggestSwing = {
        tMs: fb.tMs,
        timeLabel: formatClockMs(fb.tMs),
        kind: "first_blood",
        team: fb.killerTeam,
        title: `Opening Pick: ${fb.killerIgn ?? "Player"} -> ${fb.victimIgn ?? "Target"}`,
        detail: `First Blood in ${snd.rounds[0].label}.`,
      };
    }
  } else if (replay.meta.mode === "control") {
    const ctrl = analyzeControl(replay, { includeBots });
    quickFacts.livesUsed = ctrl.totalLivesUsed[focusTeam];
    quickFacts.oppLivesUsed = ctrl.totalLivesUsed[oppTeam];
    if (ctrl.totalLivesUsed[focusTeam] < ctrl.totalLivesUsed[oppTeam]) {
      whatWorked.push({
        title: "Disciplined life trading",
        detail: `Used ${ctrl.totalLivesUsed[focusTeam]} lives vs opponent's ${ctrl.totalLivesUsed[oppTeam]}.`,
        metric: `-${ctrl.totalLivesUsed[oppTeam] - ctrl.totalLivesUsed[focusTeam]} lives`,
      });
    } else {
      toFix.push({
        title: "High life burn rate",
        detail: `Burned ${ctrl.totalLivesUsed[focusTeam]} team lives vs opponent's ${ctrl.totalLivesUsed[oppTeam]}.`,
        metric: `${ctrl.totalLivesUsed[focusTeam]} lives`,
      });
    }
  }

  // 2. Gunfight & Trade insights
  const isolatedPct =
    focusGf.deaths > 0 ? round2((focusGf.untradedIsolatedDeaths / focusGf.deaths) * 100) : 0;
  const tradePct = focusGf.deaths > 0 ? round2((focusGf.tradedDeaths / focusGf.deaths) * 100) : 0;
  if (tradePct >= 30 || focusGf.trades >= 12) {
    whatWorked.push({
      title: "Strong buddy spacing & refrags",
      detail: `Secured ${focusGf.trades} trade kills (${tradePct}% of team deaths immediately refragged).`,
      metric: `${focusGf.trades} trades`,
    });
  }
  if (isolatedPct >= 38 && focusGf.untradedIsolatedDeaths >= 8) {
    toFix.push({
      title: "Untraded isolated deaths",
      detail: `${focusGf.untradedIsolatedDeaths} deaths (${isolatedPct}%) happened >12m from any teammate without a trade within 3s.`,
      metric: `${isolatedPct}%`,
    });
    nextSessionGoal = `Cut untraded isolated deaths from ${focusGf.untradedIsolatedDeaths} (${isolatedPct}%) to <= ${Math.max(4, Math.round(focusGf.untradedIsolatedDeaths * 0.7))}.`;
  }
  if (focusGf.noGunDeaths >= 4) {
    toFix.push({
      title: "Caught holding utility/melee (No-Gun Deaths)",
      detail: `Died ${focusGf.noGunDeaths} times while holding a tactical, lethal, or melee instead of primary weapon.`,
      metric: `${focusGf.noGunDeaths} deaths`,
    });
  }

  // 3. Utility & Trophy insights
  if (focusUt.throwsTotal > 0) {
    if (focusUt.trophyIntercepts >= 3) {
      whatWorked.push({
        title: "Active Trophy System denials",
        detail: `Trophy Systems intercepted ${focusUt.trophyIntercepts} incoming enemy projectiles on objective setups.`,
        metric: `${focusUt.trophyIntercepts} denied`,
      });
    }
    if (focusUt.pressurePct >= 55) {
      whatWorked.push({
        title: "Purposeful utility usage",
        detail: `${focusUt.pressurePct}% of ${focusUt.throwsTotal} utility throws landed Direct hits or Pressure on active zones.`,
        metric: `${focusUt.pressurePct}%`,
      });
    } else if (focusUt.wasted >= 8 && focusUt.pressurePct < 45) {
      toFix.push({
        title: "Low utility conversion",
        detail: `${focusUt.wasted} of ${focusUt.throwsTotal} throws (${round2((focusUt.wasted / focusUt.throwsTotal) * 100)}%) missed enemies or active zones.`,
        metric: `${focusUt.pressurePct}% eff`,
      });
    }
    if (oppUt.trophyIntercepts >= 3 && focusUt.intercepted >= 3) {
      toFix.push({
        title: "Throwing into active Trophy Systems",
        detail: `${focusUt.intercepted} focus-team throws were eaten by opposing Trophies without EMP/baiting first.`,
        metric: `${focusUt.intercepted} eaten`,
      });
    }
  }

  // Fallback bullets if a match had sparse metrics
  if (whatWorked.length === 0) {
    const top = ratingSummary.players.find((p) => p.team === focusTeam) ?? ratingSummary.players[0];
    if (top) {
      whatWorked.push({
        title: `Standout impact from ${top.ign}`,
        detail: `Posted ${top.rating.toFixed(2)} Match Rating (${top.effectiveKills} eff kills / ${top.deaths} deaths).`,
        metric: `${top.rating.toFixed(2)} MR`,
      });
    }
  }
  if (toFix.length === 0) {
    toFix.push({
      title: "Tighten post-plant / post-break spacing",
      detail: `Focus team recorded ${focusGf.kd.toFixed(2)} K/D with ${focusGf.untradedIsolatedDeaths} untraded isolated deaths.`,
      metric: `${focusGf.kd.toFixed(2)} K/D`,
    });
  }

  // 4. Find key multi-kill & biggest 20s kill-swing moments
  const kills = replay.events
    .filter((e) => e.type === "kill")
    .sort((a, b) => a.tMs - b.tMs);

  let bestSwingDiff = 0;
  let bestSwingStart = 0;
  let bestSwingKillsFocus = 0;
  let bestSwingKillsOpp = 0;

  for (let i = 0; i < kills.length; i++) {
    const startMs = kills[i].tMs;
    const endMs = startMs + 20_000;
    let kf = 0;
    let ko = 0;
    for (let j = i; j < kills.length && kills[j].tMs <= endMs; j++) {
      if (kills[j].team === focusTeam) kf += 1;
      else if (kills[j].team === oppTeam) ko += 1;
    }
    const net = kf - ko;
    if (Math.abs(net) > Math.abs(bestSwingDiff)) {
      bestSwingDiff = net;
      bestSwingStart = startMs;
      bestSwingKillsFocus = kf;
      bestSwingKillsOpp = ko;
    }
  }

  if (!biggestSwing && bestSwingDiff !== 0) {
    biggestSwing = {
      tMs: bestSwingStart,
      timeLabel: formatClockMs(bestSwingStart),
      kind: "swing",
      team: bestSwingDiff > 0 ? focusTeam : oppTeam,
      title: `Biggest Fight Swing (${bestSwingDiff > 0 ? "+" : ""}${bestSwingDiff} kills in 20s)`,
      detail: `Focus team traded ${bestSwingKillsFocus} for ${bestSwingKillsOpp} starting at ${formatClockMs(bestSwingStart)}.`,
    };
  }

  // Detect player 3+ kill streaks inside 12s
  const killsByPlayer = new Map<string, typeof kills>();
  for (const k of kills) {
    if (!k.actorId) continue;
    let list = killsByPlayer.get(k.actorId);
    if (!list) {
      list = [];
      killsByPlayer.set(k.actorId, list);
    }
    list.push(k);
  }
  const candidateMoments: DebriefMoment[] = [];
  for (const [playerId, list] of killsByPlayer.entries()) {
    const p = replay.players.find((pl) => pl.id === playerId);
    for (let i = 0; i < list.length; i++) {
      let endIdx = i;
      while (endIdx + 1 < list.length && list[endIdx + 1].tMs - list[i].tMs <= 12_000) {
        endIdx += 1;
      }
      const streak = endIdx - i + 1;
      if (streak >= 3) {
        candidateMoments.push({
          tMs: list[i].tMs,
          timeLabel: formatClockMs(list[i].tMs),
          kind: "multikill",
          team: p?.team,
          title: `${p?.ign ?? playerId} ${streak}x Kill Spree`,
          detail: `${streak} eliminations within ${round2((list[endIdx].tMs - list[i].tMs) / 1000)}s.`,
        });
        i = endIdx;
      }
    }
  }

  for (const ue of utility.events) {
    if (ue.impact === "Direct" && ue.killsWithinWindow >= 1) {
      candidateMoments.push({
        tMs: ue.spawnMs,
        timeLabel: formatClockMs(ue.spawnMs),
        kind: "utility",
        team: ue.team,
        title: `${ue.ownerIgn ?? "Player"} ${ue.itemName} (${ue.killsWithinWindow} kill${ue.killsWithinWindow > 1 ? "s" : ""})`,
        detail: ue.impactReason,
      });
    }
  }

  // Deduplicate moments within 10s window and keep top 7
  const merged = [...keyMoments, ...candidateMoments].sort((a, b) => a.tMs - b.tMs);
  const dedupedMoments: DebriefMoment[] = [];
  for (const m of merged) {
    if (dedupedMoments.some((prev) => Math.abs(prev.tMs - m.tMs) < 10_000 && prev.kind === m.kind)) {
      continue;
    }
    dedupedMoments.push(m);
    if (dedupedMoments.length >= 7) break;
  }

  const topRatedPlayer = ratingSummary.players[0] ?? null;

  return {
    replayHash: replay.meta.replayHash,
    mapId: replay.meta.mapId,
    mapName: replay.meta.mapName,
    mode: replay.meta.mode,
    durationMs: replay.meta.durationMs,
    focusTeam,
    focusScore,
    opponentScore,
    teamWon,
    headline,
    whatWorked: whatWorked.slice(0, 3),
    toFix: toFix.slice(0, 3),
    nextSessionGoal,
    biggestSwing,
    keyMoments: dedupedMoments,
    topRatedPlayer,
    ratingSummary,
    quickFacts,
  };
}

export function formatDebriefMarkdown(debrief: MatchDebrief): string {
  const lines: string[] = [
    `# ${debrief.headline}`,
    "",
    `- **Replay Hash**: \`${debrief.replayHash}\``,
    `- **Duration**: ${formatClockMs(debrief.durationMs)}`,
    `- **Focus Team**: Team ${debrief.focusTeam + 1}`,
  ];
  if (debrief.topRatedPlayer) {
    lines.push(
      `- **MVP**: ${debrief.topRatedPlayer.ign} (${debrief.topRatedPlayer.rating.toFixed(2)} Match Rating, ${debrief.topRatedPlayer.effectiveKills}/${debrief.topRatedPlayer.deaths})`,
    );
  }
  lines.push("", "## What Worked");
  for (const item of debrief.whatWorked) {
    lines.push(`- **${item.title}**${item.metric ? ` (${item.metric})` : ""}: ${item.detail}`);
  }
  lines.push("", "## To Fix");
  for (const item of debrief.toFix) {
    lines.push(`- **${item.title}**${item.metric ? ` (${item.metric})` : ""}: ${item.detail}`);
  }
  lines.push("", `## Next Session Goal`, `> ${debrief.nextSessionGoal}`, "");

  if (debrief.biggestSwing) {
    lines.push(
      "## Biggest Swing",
      `- **[${debrief.biggestSwing.timeLabel}] ${debrief.biggestSwing.title}**: ${debrief.biggestSwing.detail}`,
      "",
    );
  }
  if (debrief.keyMoments.length > 0) {
    lines.push("## Key Moments");
    for (const m of debrief.keyMoments) {
      lines.push(`- **[${m.timeLabel}] ${m.title}**: ${m.detail}`);
    }
    lines.push("");
  }
  lines.push("## Match Rating Leaderboard (1.00 = Lobby Avg)", "", "| Rank | Player | Team | Rating | Eff K / D | Adj K/D |");
  lines.push("|---:|---|---|---:|---:|---:|");
  for (const p of debrief.ratingSummary.players) {
    lines.push(
      `| ${p.rank} | ${p.ign} | T${p.team + 1} | ${p.rating.toFixed(2)} | ${p.effectiveKills}/${p.deaths} | ${p.adjustedKd.toFixed(2)} |`,
    );
  }
  lines.push("", `_${debrief.ratingSummary.formulaDescription}_`, "");
  return lines.join("\n");
}

export interface SessionDebriefClip {
  replayId: string;
  mapName: string;
  tMs: number;
  timeLabel: string;
}

export interface SessionDebriefObjectiveSuggestion {
  metricKey: ObjectiveMetricKey;
  targetValue: number;
  comparator: "lte" | "gte";
  scopeMode: "all" | "hardpoint" | "snd" | "control";
  title: string;
}

export interface SessionDebriefActionItem {
  title: string;
  tip: string;
  metricText?: string;
  suggestObjective?: SessionDebriefObjectiveSuggestion;
  clips: SessionDebriefClip[];
}

export interface SessionRotationCell {
  label: string;
  cycle: number;
  status: "ok" | "late" | "died" | "deep" | "na";
  arrivalSec: number | null;
}

export interface SessionDebriefMapRow {
  replayId: string;
  recordedAt: number;
  mapId: number;
  mapName: string;
  mode: GameMode;
  opponent: string;
  scoreLabel: string;
  outcome: "W" | "L" | "D";
  rating: number;
  kills: number;
  deaths: number;
  damage: number;
  hillTimeSec: number | null;
  sndAdr: number | null;
  lateCount: number;
  totalRotations: number;
  noGunDeaths: number;
  strongestFactor: string | null;
  weakestFactor: string | null;
  rotationGrid: SessionRotationCell[];
}

export interface SessionDebriefResult {
  mapsCount: number;
  wins: number;
  losses: number;
  draws: number;
  focusPlayerId: string | null;
  focusIgn: string;
  availablePlayers: Array<{ playerId: string; ign: string; maps: number; isPov: boolean }>;
  kpis: {
    rating: number;
    ratingDelta: number | null;
    ratingFactors: GsnRatingFactors;
    kills: number;
    deaths: number;
    kd: number;
    kdDelta: number | null;
    dmgPerMap: number | null;
    sndAdr: number | null;
    hillTimeSecPerMap: number | null;
    hillTimeDeltaSec: number | null;
    deathsTradedPct: number | null;
    avgAliveSecPerLife: number | null;
    hasHp: boolean;
    hasSnd: boolean;
  };
  verdict: {
    summaryLine: string;
    bestFactor: { key: string; label: string; value: number } | null;
    weakestFactor: { key: string; label: string; value: number } | null;
    comparedMaps: number;
  };
  whatWorked: Array<{ title: string; detail: string; metric?: string }>;
  focusNext: SessionDebriefActionItem[];
  whyYouDied: {
    totalDeaths: number;
    rows: Array<{
      key: "alone" | "caughtSprinting" | "mateNearDidntTrade" | "onObjective" | "noGun" | "spawn";
      label: string;
      count: number;
      pct: number;
      lobbyPct: number | null;
      tone: "bad" | "ok" | "dim";
    }>;
    tradedPct: number;
    killedMostlyBy: Array<{ category: string; count: number }>;
  };
  yourFights: {
    duels: Array<{ bucket: "<10m" | "10-25m" | ">25m"; label: string; wins: number; losses: number; winPct: number }>;
    killCategories: Array<{ category: string; sharePct: number }>;
    topWeapon: { name: string; kills: number } | null;
  };
  hillPositioning: {
    onPct: number;
    edge8mPct: number;
    awayPct: number;
    contestedSecPerMap: number;
  } | null;
  mapByMap: SessionDebriefMapRow[];
  mechanics?: {
    slidesPerMap: number;
    jumpsPerMap: number;
    pronesPerMap: number;
    crouchesPerMap: number;
    mantlesPerMap: number;
    distancePerMapM: number;
    avgBulletsToKill: number | null;
    avgTtkMs: number | null;
  };
  playerCards: Array<{
    playerId: string;
    ign: string;
    maps: number;
    rating: number;
    kills: number;
    deaths: number;
    kd: number;
    hillTimeSec: number;
    slides: number;
    jumps: number;
    avgTtkMs: number | null;
    goodNotes: string[];
    fixNotes: string[];
  }>;
}

const FACTOR_LABELS: Record<keyof GsnRatingFactors, string> = {
  kills: "Kills",
  dmg: "Damage",
  surv: "Survival",
  assists: "Assists",
  trades: "Trades",
  obj: "Objective",
  open: "Opening duels",
  util: "Utility",
  rot: "Rotation cuts",
};

export function analyzeSessionDebrief(
  entries: ReplayInputEntry[],
  options?: {
    focusPlayerId?: string;
    baselineEntries?: ReplayInputEntry[];
    includeBots?: boolean;
  },
): SessionDebriefResult {
  const ordered = [...entries].sort((a, b) => a.recordedAt - b.recordedAt);
  const availMap = new Map<string, { playerId: string; ign: string; maps: number; isPov: boolean }>();

  for (const entry of ordered) {
    const r = entry.replay;
    const fTeam = detectFocusTeam(r);
    for (const p of r.players) {
      if (p.isSpectator || p.isBot || p.team !== fTeam) continue;
      const prev = availMap.get(p.id) ?? { playerId: p.id, ign: p.ign, maps: 0, isPov: false };
      prev.maps += 1;
      if (r.meta.povPlayerIds.includes(p.id) || p.isPov) prev.isPov = true;
      if (p.ign && !prev.ign.startsWith("[")) prev.ign = p.ign;
      availMap.set(p.id, prev);
    }
  }

  const availablePlayers = Array.from(availMap.values()).sort(
    (a, b) => Number(b.isPov) - Number(a.isPov) || b.maps - a.maps || a.ign.localeCompare(b.ign),
  );

  const focusPlayerId =
    options?.focusPlayerId && availMap.has(options.focusPlayerId) ? options.focusPlayerId : null;
  const focusIgn = focusPlayerId
    ? availMap.get(focusPlayerId)?.ign ?? focusPlayerId
    : "Team Overview";

  const evaluateAggregate = (targetEntries: ReplayInputEntry[], playerFilterId: string | null) => {
    let wins = 0,
      losses = 0,
      draws = 0,
      kills = 0,
      deaths = 0,
      tradedDeaths = 0,
      trades = 0,
      hpMaps = 0,
      sndMaps = 0,
      dmgHpSum = 0,
      sndDmgSum = 0,
      sndRounds = 0,
      hillTimeMs = 0,
      onMs = 0,
      edgeMs = 0,
      awayMs = 0,
      contestedMs = 0,
      aliveMs = 0,
      livesTotal = 0,
      ratingSum = 0,
      ratingN = 0,
      rotTotal = 0,
      rotLate = 0,
      rotDied = 0,
      noGunDeaths = 0,
      skillUses = 0,
      skillKills = 0,
      skillWasted = 0,
      nadeThrown = 0,
      nadeVoid = 0,
      trophyStops = 0,
      clutchesWon = 0,
      slides = 0,
      jumps = 0,
      prones = 0,
      crouches = 0,
      mantles = 0,
      distanceM = 0,
      btkSum = 0,
      btkN = 0,
      ttkSum = 0,
      ttkN = 0;

    const factorSums: GsnRatingFactors = {
      kills: 0,
      dmg: 0,
      surv: 0,
      assists: 0,
      trades: 0,
      obj: 0,
      open: 0,
      util: 0,
      rot: 0,
    };
    const whyCounts = {
      spawn: 0,
      noGun: 0,
      caughtSprinting: 0,
      alone: 0,
      onObjective: 0,
      mateNearDidntTrade: 0,
    };
    const lobWhyTotals = { alone: 0, caughtSprinting: 0, deaths: 0 };
    const killedByCat = new Map<string, number>();
    const killCat = new Map<string, number>();
    const weaponKillsMap = new Map<string, { name: string; kills: number }>();
    const duelRec = {
      "<10m": { wins: 0, losses: 0 },
      "10-25m": { wins: 0, losses: 0 },
      ">25m": { wins: 0, losses: 0 },
    };
    const rotDeathClips: SessionDebriefClip[] = [];
    const sprintClips: SessionDebriefClip[] = [];
    const isolatedClips: SessionDebriefClip[] = [];
    const noGunClips: SessionDebriefClip[] = [];
    const mapRows: SessionDebriefMapRow[] = [];

    for (const entry of targetEntries) {
      const r = entry.replay;
      const bundle = entry.precomputed ?? getCachedReplayAnalysis(r, options?.includeBots);
      const focusP = playerFilterId
        ? r.players.find((pl) => !pl.isSpectator && pl.id === playerFilterId)
        : undefined;
      if (playerFilterId && !focusP) continue;

      const fTeam = focusP ? focusP.team : detectFocusTeam(r);
      const oTeam: TeamId = fTeam === 0 ? 1 : 0;
      const myScore = r.meta.finalScore[fTeam];
      const oppScore = r.meta.finalScore[oTeam];
      const outcome: "W" | "L" | "D" = myScore > oppScore ? "W" : myScore < oppScore ? "L" : "D";
      if (outcome === "W") wins += 1;
      else if (outcome === "L") losses += 1;
      else draws += 1;

      const targetPlayers = playerFilterId
        ? bundle.gunfights.players.filter((gp) => gp.playerId === playerFilterId)
        : bundle.gunfights.players.filter((gp) => gp.team === fTeam && !gp.isBot);

      // Lobby comparison (everyone NOT in targetPlayers)
      const targetIdSet = new Set(targetPlayers.map((tp) => tp.playerId));
      for (const gp of bundle.gunfights.players) {
        if (!targetIdSet.has(gp.playerId)) {
          lobWhyTotals.deaths += gp.deaths;
          lobWhyTotals.alone += gp.whyYouDiedExclusive.alone;
          lobWhyTotals.caughtSprinting += gp.whyYouDiedExclusive.caughtSprinting;
        }
      }

      let mapKills = 0,
        mapDeaths = 0,
        mapDmg = 0,
        mapNoGun = 0;
      for (const gp of targetPlayers) {
        mapKills += gp.kills;
        mapDeaths += gp.deaths;
        mapDmg += gp.damage;
        mapNoGun += gp.noGunDeaths;
        kills += gp.kills;
        deaths += gp.deaths;
        tradedDeaths += gp.tradedDeaths;
        trades += gp.trades;
        noGunDeaths += gp.noGunDeaths;
        aliveMs += gp.aliveMsTotal;
        slides += gp.slides;
        jumps += gp.jumps;
        prones += gp.prones;
        crouches += gp.crouches;
        mantles += gp.mantles;
        distanceM += gp.distanceM;
        if (gp.avgBulletsToKill !== null) {
          btkSum += gp.avgBulletsToKill;
          btkN += 1;
        }
        if (gp.avgTtkMs !== null) {
          ttkSum += gp.avgTtkMs;
          ttkN += 1;
        }
        livesTotal += Math.max(1, gp.deaths + 1);
        whyCounts.spawn += gp.whyYouDiedExclusive.spawn;
        whyCounts.noGun += gp.whyYouDiedExclusive.noGun;
        whyCounts.caughtSprinting += gp.whyYouDiedExclusive.caughtSprinting;
        whyCounts.alone += gp.whyYouDiedExclusive.alone;
        whyCounts.onObjective += gp.whyYouDiedExclusive.onObjective;
        whyCounts.mateNearDidntTrade += gp.whyYouDiedExclusive.mateNearDidntTrade;

        for (const db of ["<10m", "10-25m", ">25m"] as const) {
          duelRec[db].wins += gp.duelRecordByDistance[db].wins;
          duelRec[db].losses += gp.duelRecordByDistance[db].losses;
        }
        for (const [cat, cnt] of Object.entries(gp.killedByCategories)) {
          killedByCat.set(cat, (killedByCat.get(cat) ?? 0) + cnt);
        }
        for (const pw of gp.perWeaponStats) {
          if (pw.kills > 0) {
            killCat.set(pw.category, (killCat.get(pw.category) ?? 0) + pw.kills);
            if (!["Lethal", "Smoke", "Tactical", "Trophy", "Operator", "Scorestreak"].includes(pw.category)) {
              const wk = weaponKillsMap.get(pw.name) ?? { name: pw.name, kills: 0 };
              wk.kills += pw.kills;
              weaponKillsMap.set(pw.name, wk);
            }
          }
        }
        for (const dc of gp.deathClips) {
          const seekMs = Math.max(0, dc.tMs - 6000);
          const clip: SessionDebriefClip = {
            replayId: entry.replayId,
            mapName: r.meta.mapName,
            tMs: seekMs,
            timeLabel: formatClockMs(Math.max(0, seekMs - (r.meta.liveStartMs ?? 0))),
          };
          if (dc.reason === "caughtSprinting" && sprintClips.length < 4) sprintClips.push(clip);
          if (dc.reason === "alone" && isolatedClips.length < 4) isolatedClips.push(clip);
          if (dc.reason === "noGun" && noGunClips.length < 4) noGunClips.push(clip);
        }
      }

      // Rating for player or team average
      const rPlayers = playerFilterId
        ? bundle.rating.players.filter((rp) => rp.playerId === playerFilterId)
        : bundle.rating.players.filter((rp) => rp.team === fTeam && !rp.isBot);
      const mapRating =
        rPlayers.length > 0 ? round2(rPlayers.reduce((s, rp) => s + rp.rating, 0) / rPlayers.length) : 1.0;
      ratingSum += mapRating;
      ratingN += 1;
      const mapFactors: GsnRatingFactors = {
        kills: 0,
        dmg: 0,
        surv: 0,
        assists: 0,
        trades: 0,
        obj: 0,
        open: 0,
        util: 0,
        rot: 0,
      };
      if (rPlayers.length > 0) {
        for (const fk of Object.keys(factorSums) as Array<keyof GsnRatingFactors>) {
          const mv = rPlayers.reduce((s, rp) => s + rp.factors[fk], 0) / rPlayers.length;
          mapFactors[fk] = round2(mv);
          factorSums[fk] += mv;
        }
      }

      // Utility & Skill aggregates
      for (const ue of bundle.utility.events) {
        const matchOwner = playerFilterId ? ue.ownerId === playerFilterId : ue.team === fTeam;
        if (ue.impact === "Intercepted" && (playerFilterId ? ue.interceptedByIgn === focusIgn : ue.team === oTeam)) {
          trophyStops += 1;
        }
        if (!matchOwner) continue;
        if (ue.kind === "operator") {
          skillUses += 1;
          skillKills += ue.killsWithinWindow;
          if (ue.impact === "Wasted") skillWasted += 1;
        } else if (ue.kind === "lethal" || ue.kind === "smoke" || ue.kind === "tactical" || ue.kind === "trophy") {
          nadeThrown += 1;
          if (ue.impact === "Wasted") nadeVoid += 1;
        }
      }

      let mapHillSec: number | null = null;
      let mapSndAdr: number | null = null;
      let mapLate = 0;
      let mapRots = 0;
      const rotationGrid: SessionRotationCell[] = [];

      if (r.meta.mode === "hardpoint" && bundle.hardpoint) {
        hpMaps += 1;
        dmgHpSum += mapDmg;
        contestedMs += bundle.hardpoint.totalContestedMs;
        const presList = (bundle.hardpoint.playerZonePresence ?? []).filter((pz) =>
          playerFilterId ? pz.playerId === playerFilterId : pz.team === fTeam,
        );
        const hMs = presList.reduce((s, z) => s + z.onHillMs, 0);
        const eMs = presList.reduce((s, z) => s + z.edgeMs, 0);
        const aMs = presList.reduce((s, z) => s + z.outsideMs, 0);
        hillTimeMs += hMs;
        onMs += hMs;
        edgeMs += eMs;
        awayMs += aMs;
        mapHillSec = Math.round((presList.length > 0 ? hMs / presList.length : 0) / 1000);

        const rots = bundle.hardpoint.rotations;
        for (let ri = 0; ri < rots.length; ri++) {
          const rot = rots[ri];
          if (ri === 0) {
            rotationGrid.push({ label: rot.label, cycle: rot.cycle, status: "ok", arrivalSec: 0 });
            continue;
          }
          mapRots += 1;
          rotTotal += 1;
          if (playerFilterId) {
            const arr = rot.arrivals[fTeam];
            const died = rot.lateRotationReasons[playerFilterId] === "died_on_route";
            const late = Boolean(rot.lateRotationReasons[playerFilterId]);
            if (late) {
              rotLate += 1;
              mapLate += 1;
            }
            if (died) {
              rotDied += 1;
              if (rotDeathClips.length < 4) {
                const seekMs = Math.max(0, rot.startMs);
                rotDeathClips.push({
                  replayId: entry.replayId,
                  mapName: r.meta.mapName,
                  tMs: seekMs,
                  timeLabel: formatClockMs(Math.max(0, seekMs - (r.meta.liveStartMs ?? 0))),
                });
              }
            }
            const status: SessionRotationCell["status"] = died ? "died" : late ? "late" : "ok";
            rotationGrid.push({
              label: rot.label,
              cycle: rot.cycle,
              status,
              arrivalSec:
                arr.firstPlayerOffsetMs !== null ? round2(arr.firstPlayerOffsetMs / 1000) : null,
            });
          } else {
            const teamLate = rot.lateRotations.filter((l) => l.team === fTeam);
            const lateHere = teamLate.length > 1;
            const diedHere = teamLate.some((l) => l.reason === "died_on_route");
            if (lateHere) {
              rotLate += 1;
              mapLate += 1;
            }
            if (diedHere) rotDied += 1;
            rotationGrid.push({
              label: rot.label,
              cycle: rot.cycle,
              status: diedHere ? "died" : lateHere ? "late" : "ok",
              arrivalSec:
                rot.arrivals[fTeam].thirdPlayerOffsetMs !== null
                  ? round2(rot.arrivals[fTeam].thirdPlayerOffsetMs! / 1000)
                  : null,
            });
          }
        }
      } else if (r.meta.mode === "snd" && bundle.snd) {
        sndMaps += 1;
        sndDmgSum += mapDmg;
        const rLen = Math.max(1, bundle.snd.rounds.length);
        sndRounds += rLen;
        mapSndAdr = Math.round(mapDmg / Math.max(1, targetPlayers.length) / rLen);
        for (const cl of bundle.snd.clutches) {
          if (cl.won && (playerFilterId ? cl.playerId === playerFilterId : cl.team === fTeam)) {
            clutchesWon += 1;
          }
        }
      }

      const relevantFactorKeys: Array<keyof GsnRatingFactors> =
        r.meta.mode === "hardpoint"
          ? ["kills", "dmg", "surv", "assists", "trades", "obj", "util", "rot"]
          : ["kills", "dmg", "surv", "assists", "trades", "open", "obj", "util"];
      const fSorted = relevantFactorKeys
        .map((k) => ({ key: k, label: FACTOR_LABELS[k], value: mapFactors[k] }))
        .sort((a, b) => b.value - a.value);
      const strongest = fSorted[0] && fSorted[0].value >= 1.1 ? `+ ${fSorted[0].label}` : null;
      const weakest =
        fSorted[fSorted.length - 1] && fSorted[fSorted.length - 1].value < 0.9
          ? `− ${fSorted[fSorted.length - 1].label}`
          : null;

      mapRows.push({
        replayId: entry.replayId,
        recordedAt: entry.recordedAt,
        mapId: r.meta.mapId,
        mapName: r.meta.mapName,
        mode: r.meta.mode,
        opponent: entry.opponent || "Unknown",
        scoreLabel: `${myScore}–${oppScore}`,
        outcome,
        rating: mapRating,
        kills: mapKills,
        deaths: mapDeaths,
        damage: mapDmg,
        hillTimeSec: mapHillSec,
        sndAdr: mapSndAdr,
        lateCount: mapLate,
        totalRotations: mapRots,
        noGunDeaths: mapNoGun,
        strongestFactor: strongest,
        weakestFactor: weakest,
        rotationGrid,
      });
    }

    const avgRating = ratingN > 0 ? round2(ratingSum / ratingN) : 1.0;
    const avgFactors: GsnRatingFactors = {
      kills: ratingN > 0 ? round2(factorSums.kills / ratingN) : 1,
      dmg: ratingN > 0 ? round2(factorSums.dmg / ratingN) : 1,
      surv: ratingN > 0 ? round2(factorSums.surv / ratingN) : 1,
      assists: ratingN > 0 ? round2(factorSums.assists / ratingN) : 1,
      trades: ratingN > 0 ? round2(factorSums.trades / ratingN) : 1,
      obj: ratingN > 0 ? round2(factorSums.obj / ratingN) : 1,
      open: ratingN > 0 ? round2(factorSums.open / ratingN) : 1,
      util: ratingN > 0 ? round2(factorSums.util / ratingN) : 1,
      rot: ratingN > 0 ? round2(factorSums.rot / ratingN) : 1,
    };
    const kd = deaths > 0 ? round2(kills / deaths) : kills;
    const hillTimeSecPerMap =
      hpMaps > 0 ? Math.round(hillTimeMs / 1000 / hpMaps / (playerFilterId ? 1 : 5)) : null;

    return {
      wins,
      losses,
      draws,
      kills,
      deaths,
      kd,
      avgRating,
      avgFactors,
      hpMaps,
      sndMaps,
      dmgPerMap: hpMaps > 0 ? Math.round(dmgHpSum / hpMaps / (playerFilterId ? 1 : 5)) : null,
      sndAdr: sndRounds > 0 ? Math.round(sndDmgSum / (playerFilterId ? 1 : 5) / sndRounds) : null,
      hillTimeSecPerMap,
      deathsTradedPct: deaths >= 6 ? Math.round((tradedDeaths / deaths) * 100) : null,
      avgAliveSecPerLife:
        livesTotal >= 5 && aliveMs > 0 ? Math.round(aliveMs / 1000 / livesTotal) : null,
      trades,
      whyCounts,
      lobWhyTotals,
      killedByCat,
      killCat,
      weaponKillsMap,
      duelRec,
      onMs,
      edgeMs,
      awayMs,
      contestedSecPerMap: hpMaps > 0 ? Math.round(contestedMs / 1000 / hpMaps) : 0,
      rotTotal,
      rotLate,
      rotDied,
      noGunDeaths,
      skillUses,
      skillKills,
      skillWasted,
      nadeThrown,
      nadeVoid,
      trophyStops,
      clutchesWon,
      slides,
      jumps,
      prones,
      crouches,
      mantles,
      distanceM,
      avgBulletsToKill: btkN > 0 ? round2(btkSum / btkN) : null,
      avgTtkMs: ttkN > 0 ? Math.round(ttkSum / ttkN) : null,
      rotDeathClips,
      sprintClips,
      isolatedClips,
      noGunClips,
      mapRows,
    };
  };

  const cur = evaluateAggregate(ordered, focusPlayerId);
  const baseEntries = (options?.baselineEntries ?? []).slice(-15);
  const base = baseEntries.length >= 3 ? evaluateAggregate(baseEntries, focusPlayerId) : null;

  // Determine Best & Weakest Rating Factors across the active modes
  const factorCandidates: Array<{ key: keyof GsnRatingFactors; label: string; value: number }> = (
    ["kills", "dmg", "surv", "assists", "trades", ...(cur.hpMaps > 0 ? ["obj", "rot"] : ["open"]), "util"] as Array<
      keyof GsnRatingFactors
    >
  ).map((k) => ({ key: k, label: FACTOR_LABELS[k], value: cur.avgFactors[k] }));
  const sortedFactors = [...factorCandidates].sort((a, b) => b.value - a.value);
  const bestFactor = sortedFactors[0] ?? null;
  const weakestFactor = sortedFactors[sortedFactors.length - 1] ?? null;

  const verdictIntro =
    cur.avgRating >= 1.15
      ? "A strong session: you carried more than your share."
      : cur.avgRating >= 0.95
        ? "A solid session, at the level of the lobby or above."
        : cur.avgRating >= 0.8
          ? "A session below your level."
          : "A hard session.";
  const summaryLine = `${verdictIntro}${bestFactor ? ` Best: ${bestFactor.label} (${bestFactor.value.toFixed(2)}×).` : ""}${weakestFactor ? ` Weakest: ${weakestFactor.label} (${weakestFactor.value.toFixed(2)}×).` : ""}`;

  // Build "What you did well"
  const whatWorked: Array<{ title: string; detail: string; metric?: string }> = [];
  for (const f of sortedFactors.slice(0, 2)) {
    if (f.value >= 1.15) {
      whatWorked.push({
        title: `Standout ${f.label}`,
        detail: `${f.label} outperformed the lobby baseline (${f.value.toFixed(2)}× lobby avg).`,
        metric: `${f.value.toFixed(2)}×`,
      });
    }
  }
  const duelRows = (
    [
      { bucket: "<10m" as const, label: "Close (< 10 m)" },
      { bucket: "10-25m" as const, label: "Mid (10–25 m)" },
      { bucket: ">25m" as const, label: "Long (> 25 m)" },
    ]
  ).map((d) => {
    const w = cur.duelRec[d.bucket].wins;
    const l = cur.duelRec[d.bucket].losses;
    const tot = w + l;
    return {
      bucket: d.bucket,
      label: d.label,
      wins: w,
      losses: l,
      winPct: tot > 0 ? Math.round((w / tot) * 100) : 0,
    };
  });
  const bestDuel = [...duelRows]
    .filter((d) => d.wins + d.losses >= 6 && d.winPct >= 60)
    .sort((a, b) => b.winPct - a.winPct)[0];
  if (bestDuel) {
    whatWorked.push({
      title: `Winning ${bestDuel.label.toLowerCase()} duels`,
      detail: `${bestDuel.wins} won vs ${bestDuel.losses} lost (${bestDuel.winPct}% win rate).`,
      metric: `${bestDuel.winPct}%`,
    });
  }
  if ((cur.deathsTradedPct ?? 0) >= 45) {
    whatWorked.push({
      title: "Tight teammate trading",
      detail: `${cur.deathsTradedPct}% of deaths were avenged within 3 s.`,
      metric: `${cur.deathsTradedPct}%`,
    });
  }
  if (cur.trophyStops >= 2) {
    whatWorked.push({
      title: "Active Trophy protection",
      detail: `Trophy systems denied ${cur.trophyStops} enemy projectiles.`,
      metric: `${cur.trophyStops} stops`,
    });
  }
  if (cur.clutchesWon > 0) {
    whatWorked.push({
      title: "Clutch poise in S&D",
      detail: `Converted ${cur.clutchesWon} 1vX clutch scenario${cur.clutchesWon > 1 ? "s" : ""}.`,
      metric: `${cur.clutchesWon} won`,
    });
  }
  if (cur.rotTotal >= 4 && Math.round((cur.rotLate / cur.rotTotal) * 100) <= 10) {
    whatWorked.push({
      title: "Crisp Hardpoint rotations",
      detail: `Late on only ${cur.rotLate}/${cur.rotTotal} transitions after P1.`,
      metric: `${Math.round((cur.rotLate / cur.rotTotal) * 100)}% late`,
    });
  }
  if (whatWorked.length === 0) {
    whatWorked.push({
      title: "Steady team output",
      detail: `Posted ${cur.kd.toFixed(2)} K/D across ${cur.mapRows.length} map(s) with ${cur.trades} trade kills.`,
      metric: `${cur.kd.toFixed(2)} K/D`,
    });
  }

  // Build "Your focus for next time" with Make it an objective + clip links
  const focusNext: SessionDebriefActionItem[] = [];
  const rotDiedPct = cur.rotTotal > 0 ? Math.round((cur.rotDied / cur.rotTotal) * 100) : 0;
  const rotLatePct = cur.rotTotal > 0 ? Math.round((cur.rotLate / cur.rotTotal) * 100) : 0;
  const mapsDenom = Math.max(1, cur.mapRows.length);
  const noGunPerMap = round2(cur.noGunDeaths / mapsDenom);
  const sprPct = cur.deaths > 0 ? Math.round((cur.whyCounts.caughtSprinting / cur.deaths) * 100) : 0;
  const lobSprPct =
    cur.lobWhyTotals.deaths > 0 ? Math.round((cur.lobWhyTotals.caughtSprinting / cur.lobWhyTotals.deaths) * 100) : null;
  const isoPct = cur.deaths > 0 ? Math.round((cur.whyCounts.alone / cur.deaths) * 100) : 0;
  const lobIsoPct =
    cur.lobWhyTotals.deaths > 0 ? Math.round((cur.lobWhyTotals.alone / cur.lobWhyTotals.deaths) * 100) : null;
  const nadeVoidPct = cur.nadeThrown > 0 ? Math.round((cur.nadeVoid / cur.nadeThrown) * 100) : 0;
  const skillWastedPerMap = round2(cur.skillWasted / mapsDenom);

  if (rotDiedPct >= 30 && cur.rotTotal >= 3) {
    focusNext.push({
      title: `Died during the rotation: ${rotDiedPct}% (aim for <= 20%)`,
      tip: "Rotate in pairs and stay off long main lanes during the -10s transit window.",
      metricText: `${rotDiedPct}%`,
      suggestObjective: {
        metricKey: "died_rotating_pct",
        targetValue: 20,
        comparator: "lte",
        scopeMode: "hardpoint",
        title: "Cut rotation deaths to <= 20%",
      },
      clips: cur.rotDeathClips,
    });
  } else if (rotLatePct >= 35 && cur.rotTotal >= 3) {
    focusNext.push({
      title: `Late to new hills: ${rotLatePct}% (aim for <= 25%)`,
      tip: "Detach earlier from draining hills (15 s left) when your team already holds spawn side.",
      metricText: `${rotLatePct}%`,
      suggestObjective: {
        metricKey: "late_rotations_pct",
        targetValue: 25,
        comparator: "lte",
        scopeMode: "hardpoint",
        title: "Reach hills on time (<= 25% late)",
      },
      clips: cur.rotDeathClips,
    });
  }
  if (noGunPerMap >= 1.5) {
    const tgt = Math.max(0, Math.floor(noGunPerMap) - 1);
    focusNext.push({
      title: `Deaths without a gun ready: ${noGunPerMap.toFixed(1)}/map (aim for <= ${tgt})`,
      tip: "Clear the lane or step behind cover before pulling Trophy, Tactical, or Lethals.",
      metricText: `${noGunPerMap.toFixed(1)}/map`,
      suggestObjective: {
        metricKey: "no_gun_deaths",
        targetValue: tgt,
        comparator: "lte",
        scopeMode: "all",
        title: `Keep no-gun deaths <= ${tgt}/map`,
      },
      clips: cur.noGunClips,
    });
  }
  if (cur.deaths >= 6 && (sprPct >= 35 || (lobSprPct !== null && sprPct >= lobSprPct + 12))) {
    focusNext.push({
      title: `Caught sprinting: ${sprPct}% of deaths${lobSprPct !== null ? ` (lobby ${lobSprPct}%)` : ""}`,
      tip: "Pre-aim common headglitches and break sprint earlier before crossing choke points.",
      metricText: `${sprPct}%`,
      suggestObjective: {
        metricKey: "caught_sprinting_pct",
        targetValue: 25,
        comparator: "lte",
        scopeMode: "all",
        title: "Reduce caught-sprinting deaths <= 25%",
      },
      clips: cur.sprintClips,
    });
  }
  if (cur.deaths >= 8 && (isoPct >= 65 || (lobIsoPct !== null && isoPct >= lobIsoPct + 12))) {
    focusNext.push({
      title: `Died alone, nobody to trade: ${isoPct}% (aim for <= 45%)`,
      tip: "Anchor within 15 m of a bait-and-switch partner so lost duels are immediately traded.",
      metricText: `${isoPct}%`,
      suggestObjective: {
        metricKey: "untraded_isolated_pct",
        targetValue: 45,
        comparator: "lte",
        scopeMode: "all",
        title: "Keep isolated untraded deaths <= 45%",
      },
      clips: cur.isolatedClips,
    });
  }
  if (nadeVoidPct >= 40 && cur.nadeThrown >= 6) {
    focusNext.push({
      title: `Utility in the void: ${nadeVoidPct}% (aim for <= 30%)`,
      tip: "Save lethals/smokes for live hill breaks, pinch routes, or post-plant lineups.",
      metricText: `${nadeVoidPct}%`,
      suggestObjective: {
        metricKey: "nade_void_pct",
        targetValue: 30,
        comparator: "lte",
        scopeMode: "all",
        title: "Cut wasted utility below 30%",
      },
      clips: [],
    });
  }
  if (skillWastedPerMap >= 1) {
    focusNext.push({
      title: `Operator skill wasted: ${skillWastedPerMap.toFixed(1)}/map`,
      tip: "Trigger Operator skills when team pressure aligns on an active hill or bomb site.",
      metricText: `${skillWastedPerMap.toFixed(1)}/map`,
      suggestObjective: {
        metricKey: "skill_wasted",
        targetValue: 0,
        comparator: "lte",
        scopeMode: "all",
        title: "Zero wasted Operator skills",
      },
      clips: [],
    });
  }
  const worstDuel = [...duelRows]
    .filter((d) => d.wins + d.losses >= 6 && d.winPct <= 38)
    .sort((a, b) => a.winPct - b.winPct)[0];
  if (worstDuel && focusNext.length < 4) {
    focusNext.push({
      title: `${worstDuel.label} duels struggling (${worstDuel.wins}–${worstDuel.losses}, ${worstDuel.winPct}%)`,
      tip:
        worstDuel.bucket === "<10m"
          ? "Tighten crosshair placement & slide-peek angles on tight hill breaks."
          : "Re-scope longer angles or trade off a teammate before wide-swinging.",
      metricText: `${worstDuel.winPct}%`,
      suggestObjective:
        worstDuel.bucket === "<10m" || worstDuel.bucket === "10-25m"
          ? {
              metricKey: worstDuel.bucket === "<10m" ? "duel_close_pct" : "duel_mid_pct",
              targetValue: 50,
              comparator: "gte",
              scopeMode: "all",
              title: `Win >= 50% of ${worstDuel.label} duels`,
            }
          : undefined,
      clips: [],
    });
  }
  if (focusNext.length === 0) {
    focusNext.push({
      title: "Keep pushing overall rating above 1.05",
      tip: `Strengthen your weakest factor (${weakestFactor?.label ?? "Rating"} at ${(weakestFactor?.value ?? 1).toFixed(2)}×) on the next scrim block.`,
      metricText: `${cur.avgRating.toFixed(2)} MR`,
      suggestObjective: {
        metricKey: "match_rating",
        targetValue: 1.05,
        comparator: "gte",
        scopeMode: "all",
        title: "Average >= 1.05 Match Rating",
      },
      clips: [],
    });
  }

  // Why you died table sorted by count desc
  const denomD = Math.max(1, cur.deaths);
  const whyRows: SessionDebriefResult["whyYouDied"]["rows"] = (
    [
      {
        key: "alone" as const,
        label: "Alone, nobody to trade",
        count: cur.whyCounts.alone,
        lobbyPct: lobIsoPct,
      },
      {
        key: "caughtSprinting" as const,
        label: "Caught sprinting",
        count: cur.whyCounts.caughtSprinting,
        lobbyPct: lobSprPct,
      },
      {
        key: "mateNearDidntTrade" as const,
        label: "Lost a duel with a teammate near",
        count: cur.whyCounts.mateNearDidntTrade,
        lobbyPct: null,
      },
      {
        key: "onObjective" as const,
        label: "Fighting on the hill",
        count: cur.whyCounts.onObjective,
        lobbyPct: null,
      },
      {
        key: "noGun" as const,
        label: "No gun ready (utility / melee)",
        count: cur.whyCounts.noGun,
        lobbyPct: null,
      },
      {
        key: "spawn" as const,
        label: "Spawn-killed (<= 5 s)",
        count: cur.whyCounts.spawn,
        lobbyPct: null,
      },
    ] as const
  )
    .filter((r) => r.count > 0)
    .map((r) => {
      const pct = Math.round((r.count / denomD) * 100);
      const tone: "bad" | "ok" | "dim" =
        r.key === "onObjective" || r.key === "spawn"
          ? "dim"
          : pct >= 30 || (r.lobbyPct !== null && pct >= r.lobbyPct + 8)
            ? "bad"
            : "ok";
      return { ...r, pct, tone };
    })
    .sort((a, b) => b.count - a.count);

  const totalKillCat = Array.from(cur.killCat.values()).reduce((s, v) => s + v, 0);
  const killCategories = Array.from(cur.killCat.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([category, count]) => ({
      category,
      sharePct: totalKillCat > 0 ? Math.round((count / totalKillCat) * 100) : 0,
    }));
  const topWeapon =
    Array.from(cur.weaponKillsMap.values()).sort((a, b) => b.kills - a.kills)[0] ?? null;

  const hillTotalMs = cur.onMs + cur.edgeMs + cur.awayMs;
  const hillPositioning =
    cur.hpMaps > 0 && hillTotalMs > 0
      ? {
          onPct: Math.round((cur.onMs / hillTotalMs) * 100),
          edge8mPct: Math.round((cur.edgeMs / hillTotalMs) * 100),
          awayPct: Math.round((cur.awayMs / hillTotalMs) * 100),
          contestedSecPerMap: cur.contestedSecPerMap,
        }
      : null;

  // Per-player coach cards across the focus team in this session
  const playerCards = availablePlayers.map((ap) => {
    const sub = evaluateAggregate(ordered, ap.playerId);
    const gfSum = sub.kills;
    const dSum = sub.deaths;
    const goodNotes: string[] = [];
    const fixNotes: string[] = [];
    if (sub.avgRating >= 1.15) goodNotes.push(`Rating ${sub.avgRating.toFixed(2)} (${sub.kd.toFixed(2)} K/D)`);
    if ((sub.deathsTradedPct ?? 0) >= 45) goodNotes.push(`${sub.deathsTradedPct}% deaths traded`);
    if (sub.hillTimeSecPerMap !== null && sub.hillTimeSecPerMap >= 75) {
      goodNotes.push(`${formatClockMs(sub.hillTimeSecPerMap * 1000)}/map on hill`);
    }
    if (sub.rotTotal >= 3 && Math.round((sub.rotLate / sub.rotTotal) * 100) >= 35) {
      fixNotes.push(`Late on ${Math.round((sub.rotLate / sub.rotTotal) * 100)}% of rotations`);
    }
    if (dSum >= 6 && Math.round((sub.whyCounts.caughtSprinting / dSum) * 100) >= 35) {
      fixNotes.push(`Caught sprinting ${Math.round((sub.whyCounts.caughtSprinting / dSum) * 100)}%`);
    }
    if (sub.noGunDeaths >= 2) {
      fixNotes.push(`${sub.noGunDeaths} no-gun deaths`);
    }
    return {
      playerId: ap.playerId,
      ign: ap.ign,
      maps: ap.maps,
      rating: sub.avgRating,
      kills: gfSum,
      deaths: dSum,
      kd: sub.kd,
      hillTimeSec: sub.hillTimeSecPerMap ?? 0,
      slides: sub.slides,
      jumps: sub.jumps,
      avgTtkMs: sub.avgTtkMs,
      goodNotes: goodNotes.slice(0, 2),
      fixNotes: fixNotes.slice(0, 2),
    };
  });

  const mechMapsDenom = Math.max(1, cur.mapRows.length * (focusPlayerId ? 1 : Math.max(1, Math.min(5, availablePlayers.length))));
  const mechanics = {
    slidesPerMap: round2(cur.slides / mechMapsDenom),
    jumpsPerMap: round2(cur.jumps / mechMapsDenom),
    pronesPerMap: round2(cur.prones / mechMapsDenom),
    crouchesPerMap: round2(cur.crouches / mechMapsDenom),
    mantlesPerMap: round2(cur.mantles / mechMapsDenom),
    distancePerMapM: Math.round(cur.distanceM / mechMapsDenom),
    avgBulletsToKill: cur.avgBulletsToKill,
    avgTtkMs: cur.avgTtkMs,
  };

  return {
    mapsCount: cur.mapRows.length,
    wins: cur.wins,
    losses: cur.losses,
    draws: cur.draws,
    focusPlayerId,
    focusIgn,
    availablePlayers,
    kpis: {
      rating: cur.avgRating,
      ratingDelta: base ? round2(cur.avgRating - base.avgRating) : null,
      ratingFactors: cur.avgFactors,
      kills: cur.kills,
      deaths: cur.deaths,
      kd: cur.kd,
      kdDelta: base ? round2(cur.kd - base.kd) : null,
      dmgPerMap: cur.dmgPerMap,
      sndAdr: cur.sndAdr,
      hillTimeSecPerMap: cur.hillTimeSecPerMap,
      hillTimeDeltaSec:
        base && cur.hillTimeSecPerMap !== null && base.hillTimeSecPerMap !== null
          ? cur.hillTimeSecPerMap - base.hillTimeSecPerMap
          : null,
      deathsTradedPct: cur.deathsTradedPct,
      avgAliveSecPerLife: cur.avgAliveSecPerLife,
      hasHp: cur.hpMaps > 0,
      hasSnd: cur.sndMaps > 0,
    },
    verdict: {
      summaryLine,
      bestFactor,
      weakestFactor,
      comparedMaps: base ? base.mapRows.length : 0,
    },
    whatWorked: whatWorked.slice(0, 4),
    focusNext: focusNext.slice(0, 4),
    whyYouDied: {
      totalDeaths: cur.deaths,
      rows: whyRows,
      tradedPct: cur.deathsTradedPct ?? 0,
      killedMostlyBy: Array.from(cur.killedByCat.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([category, count]) => ({ category, count })),
    },
    yourFights: {
      duels: duelRows,
      killCategories,
      topWeapon,
    },
    hillPositioning,
    mapByMap: cur.mapRows,
    mechanics,
    playerCards,
  };
}
