import type { GameMode, MatchReplayV1, TeamId } from "@codm/replay-parser";
import { analyzeControl } from "./control.js";
import { analyzeGunfights } from "./gunfights.js";
import { analyzeHardpoint } from "./hardpoint.js";
import { analyzeMapControl } from "./mapControl.js";
import { analyzeMatchRating, type MatchRatingAnalysis, type PlayerMatchRating } from "./rating.js";
import { analyzeSnD } from "./snd.js";
import { analyzeSpawnRelay } from "./spawns.js";
import { analyzeUtility } from "./utility.js";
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
