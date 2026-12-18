import { lookupWeapon, type GameMode, type MatchReplayV1, type TeamId } from "@codm/replay-parser";
import { analyzeGunfights } from "./gunfights.js";
import { analyzeHardpoint } from "./hardpoint.js";
import { analyzeMatchRating } from "./rating.js";
import { analyzeSnD } from "./snd.js";
import { round2, shouldIncludeBots } from "./utils.js";

export type ScoutingConfidence = "solid" | "to_confirm" | "first_lead";

export interface ScoutingMapBreakdown {
  mapId: number;
  mapName: string;
  mode: GameMode;
  matches: number;
  focusWins: number;
  focusLosses: number;
  winRatePct: number;
  avgFocusScore: number;
  avgOppScore: number;
}

export interface ScoutingOpeningRoute {
  replayHash: string;
  mapId: number;
  mapName: string;
  roundLabel: string;
  playerId: string;
  ign: string;
  points: Array<{ tOffsetMs: number; x: number; z: number }>;
}

export interface ScoutingPlayerThreat {
  playerId: string;
  ign: string;
  matches: number;
  avgRating: number;
  kills: number;
  deaths: number;
  kd: number;
  primaryWeapons: string[];
  preferredLethal?: string;
  preferredTactical?: string;
  deviceModel?: string;
  osVersion?: string;
  gpu?: string;
  accountBind?: string;
  clan?: string;
  mpRankPoints?: number;
  minPingMs?: number;
  weaponMastery?: string;
}

export interface OpponentScoutingReport {
  opponentKey: string;
  displayName: string;
  matchesAnalyzed: number;
  focusWins: number;
  focusLosses: number;
  focusWinRatePct: number;
  confidence: ScoutingConfidence;
  threeLineGamePlan: string[];
  mapBreakdown: ScoutingMapBreakdown[];
  opening25sRoutes: ScoutingOpeningRoute[];
  standoutPlayers: ScoutingPlayerThreat[];
  setupTendencies: {
    avgHpFirstArrivalSec: number | null;
    avgHpThirdArrivalSec: number | null;
    sndFirstBloodRatePct: number | null;
    sndOpeningElimRounds: number;
  };
}

export interface ScoutingAnalysis {
  totalMatches: number;
  opponents: OpponentScoutingReport[];
}

export interface AnalyzeScoutingOptions {
  focusTeam?: TeamId;
  focusPlayerIds?: string[];
  focusClanTag?: string;
  opponentKey?: string;
  mapId?: number;
  includeBots?: boolean;
}

export function normalizeIgn(raw: string): string {
  return raw.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function extractClanTag(ign: string): string | null {
  const clean = normalizeIgn(ign);
  const bracket = clean.match(/^\[([A-Za-z0-9_-]{2,8})\]/);
  if (bracket) return bracket[1];
  const parts = clean.split(" ");
  if (parts.length >= 2 && parts[0].length >= 2 && parts[0].length <= 8) {
    return parts[0];
  }
  return null;
}

function identifyTeamsForScouting(
  replay: MatchReplayV1,
  options?: AnalyzeScoutingOptions,
): { focusTeam: TeamId; oppTeam: TeamId; opponentKey: string; opponentDisplay: string } {
  let focusTeam: TeamId = options?.focusTeam ?? 0;
  if (options?.focusTeam === undefined) {
    if (options?.focusPlayerIds && options.focusPlayerIds.length > 0) {
      const wanted = new Set(options.focusPlayerIds);
      let t0 = 0;
      let t1 = 0;
      for (const p of replay.players) {
        if (!p.isSpectator && wanted.has(p.id)) {
          if (p.team === 0) t0++;
          else t1++;
        }
      }
      if (t0 !== t1) {
        focusTeam = t0 > t1 ? 0 : 1;
      } else if (t0 > 0) {
        focusTeam = 0;
      } else {
        const pov = replay.players.find(
          (p) => !p.isSpectator && (p.isPov || replay.meta.povPlayerIds.includes(p.id)),
        );
        if (pov) focusTeam = pov.team;
      }
    } else if (options?.focusClanTag) {
      const targetClan = options.focusClanTag.toLowerCase();
      const matchP = replay.players.find(
        (p) => !p.isSpectator && normalizeIgn(p.ign).toLowerCase().includes(targetClan),
      );
      if (matchP) focusTeam = matchP.team;
    } else {
      const pov = replay.players.find(
        (p) => !p.isSpectator && (p.isPov || replay.meta.povPlayerIds.includes(p.id)),
      );
      if (pov) focusTeam = pov.team;
    }
  }
  const oppTeam: TeamId = focusTeam === 0 ? 1 : 0;
  const oppPlayers = replay.players.filter((p) => !p.isSpectator && !p.isBot && p.team === oppTeam);

  // Detect shared clan prefix among opponent players
  const tagCounts = new Map<string, number>();
  for (const p of oppPlayers) {
    if (p.clan && normalizeIgn(p.clan).length >= 2) {
      const tag = normalizeIgn(p.clan);
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
    const inferred = extractClanTag(p.ign);
    if (inferred) {
      tagCounts.set(inferred, (tagCounts.get(inferred) ?? 0) + 1);
    }
  }

  let bestTag: string | null = null;
  let bestCount = 0;
  for (const [tag, cnt] of tagCounts.entries()) {
    if (cnt >= 2 && cnt > bestCount) {
      bestTag = tag;
      bestCount = cnt;
    }
  }

  if (bestTag) {
    return {
      focusTeam,
      oppTeam,
      opponentKey: `clan:${bestTag.toLowerCase()}`,
      opponentDisplay: `${bestTag} Squad`,
    };
  }

  const sortedIgns = oppPlayers.map((p) => normalizeIgn(p.ign)).sort();
  if (sortedIgns.length > 0) {
    const sig = sortedIgns.slice(0, 3).join("|").toLowerCase();
    return {
      focusTeam,
      oppTeam,
      opponentKey: `roster:${sig}`,
      opponentDisplay: sortedIgns.slice(0, 2).join(", "),
    };
  }

  return {
    focusTeam,
    oppTeam,
    opponentKey: "unknown-opponent",
    opponentDisplay: "Opponent Squad",
  };
}

function confidenceLabel(n: number): ScoutingConfidence {
  if (n >= 5) return "solid";
  if (n >= 2) return "to_confirm";
  return "first_lead";
}

export function analyzeScouting(
  replays: MatchReplayV1[],
  options?: AnalyzeScoutingOptions,
): ScoutingAnalysis {
  const nonTraining = replays.filter((r) => r.meta.mode !== "training");
  const filteredByMap =
    options?.mapId !== undefined
      ? nonTraining.filter((r) => r.meta.mapId === options.mapId)
      : nonTraining;

  const groups = new Map<
    string,
    {
      opponentKey: string;
      displayName: string;
      entries: Array<{ replay: MatchReplayV1; focusTeam: TeamId; oppTeam: TeamId }>;
    }
  >();

  for (const replay of filteredByMap) {
    const id = identifyTeamsForScouting(replay, options);
    if (options?.opponentKey && id.opponentKey !== options.opponentKey) continue;
    let grp = groups.get(id.opponentKey);
    if (!grp) {
      grp = {
        opponentKey: id.opponentKey,
        displayName: id.opponentDisplay,
        entries: [],
      };
      groups.set(id.opponentKey, grp);
    }
    grp.entries.push({ replay, focusTeam: id.focusTeam, oppTeam: id.oppTeam });
  }

  const opponents: OpponentScoutingReport[] = [];

  for (const grp of groups.values()) {
    const n = grp.entries.length;
    const confidence = confidenceLabel(n);
    let focusWins = 0;
    let focusLosses = 0;

    const mapAgg = new Map<
      string,
      {
        mapId: number;
        mapName: string;
        mode: GameMode;
        matches: number;
        focusWins: number;
        focusLosses: number;
        sumFocusScore: number;
        sumOppScore: number;
      }
    >();

    const threatMap = new Map<
      string,
      {
        playerId: string;
        ign: string;
        matches: number;
        sumRating: number;
        kills: number;
        deaths: number;
        weaponKills: Map<number, number>;
        lethals: Map<number, number>;
        tacticals: Map<number, number>;
      }
    >();

    const opening25sRoutes: ScoutingOpeningRoute[] = [];
    const hpFirstArrivals: number[] = [];
    const hpThirdArrivals: number[] = [];
    let sndRoundsTotal = 0;
    let sndOppFirstBloods = 0;

    for (const { replay, focusTeam, oppTeam } of grp.entries) {
      const includeBots = shouldIncludeBots(replay, options?.includeBots);
      const fs = replay.meta.finalScore[focusTeam] ?? 0;
      const os = replay.meta.finalScore[oppTeam] ?? 0;
      const won = fs > os;
      if (won) focusWins += 1;
      else if (os > fs) focusLosses += 1;

      const mKey = `${replay.meta.mapId}:${replay.meta.mode}`;
      const ma = mapAgg.get(mKey) ?? {
        mapId: replay.meta.mapId,
        mapName: replay.meta.mapName,
        mode: replay.meta.mode,
        matches: 0,
        focusWins: 0,
        focusLosses: 0,
        sumFocusScore: 0,
        sumOppScore: 0,
      };
      ma.matches += 1;
      if (won) ma.focusWins += 1;
      else if (os > fs) ma.focusLosses += 1;
      ma.sumFocusScore += fs;
      ma.sumOppScore += os;
      mapAgg.set(mKey, ma);

      const rating = analyzeMatchRating(replay, { includeBots });
      const gunfights = analyzeGunfights(replay, { includeBots });
      const gfById = new Map(gunfights.players.map((p) => [p.playerId, p]));

      const oppPlayers = replay.players.filter(
        (p) => !p.isSpectator && (includeBots || !p.isBot) && p.team === oppTeam,
      );
      const oppIds = new Set(oppPlayers.map((p) => p.id));

      for (const p of oppPlayers) {
        const cleanIgn = normalizeIgn(p.ign);
        const key = cleanIgn.toLowerCase();
        const gf = gfById.get(p.id);
        const rat = rating.players.find((r) => r.playerId === p.id);
        let t = threatMap.get(key) as
          | {
              playerId: string;
              ign: string;
              matches: number;
              sumRating: number;
              kills: number;
              deaths: number;
              weaponKills: Map<number, number>;
              lethals: Map<number, number>;
              tacticals: Map<number, number>;
              deviceModel?: string;
              osVersion?: string;
              gpu?: string;
              accountBind?: string;
              clan?: string;
              mpRankPoints?: number;
              minPingMs?: number;
              weaponMastery?: string;
            }
          | undefined;
        if (!t) {
          t = {
            playerId: p.id,
            ign: cleanIgn,
            matches: 0,
            sumRating: 0,
            kills: 0,
            deaths: 0,
            weaponKills: new Map(),
            lethals: new Map(),
            tacticals: new Map(),
          };
          threatMap.set(key, t);
        }
        t.matches += 1;
        t.sumRating += rat?.rating ?? 1.0;
        t.kills += gf?.kills ?? p.stats.kills;
        t.deaths += gf?.deaths ?? p.stats.deaths;
        if (p.profile) {
          if (p.profile.deviceModel) t.deviceModel = p.profile.deviceModel;
          if (p.profile.osVersion) t.osVersion = p.profile.osVersion;
          if (p.profile.gpu) t.gpu = p.profile.gpu;
          if (p.profile.accountBind && p.profile.accountBind !== "none") {
            t.accountBind = p.profile.accountBind;
          }
          if (p.profile.clan || p.clan) t.clan = p.profile.clan || p.clan;
          if (p.profile.mpRankPoints) t.mpRankPoints = p.profile.mpRankPoints;
          if (p.profile.minPingMs) t.minPingMs = p.profile.minPingMs;
          if (p.profile.weaponMastery?.customName) {
            t.weaponMastery = p.profile.weaponMastery.customName;
          }
        }
      }

      // Tally opponent weapons & utility loadouts
      for (const ev of replay.events) {
        if (ev.type === "kill" && ev.actorId && oppIds.has(ev.actorId) && ev.weaponId && ev.weaponId > 0) {
          const pl = replay.players.find((x) => x.id === ev.actorId);
          if (pl) {
            const tr = threatMap.get(normalizeIgn(pl.ign).toLowerCase());
            if (tr) tr.weaponKills.set(ev.weaponId, (tr.weaponKills.get(ev.weaponId) ?? 0) + 1);
          }
        }
      }
      for (const preset of replay.loadoutPresets ?? []) {
        if (!oppIds.has(preset.playerId)) continue;
        const pl = replay.players.find((x) => x.id === preset.playerId);
        const tr = pl ? threatMap.get(normalizeIgn(pl.ign).toLowerCase()) : undefined;
        if (tr) {
          if (preset.primaryId) tr.weaponKills.set(preset.primaryId, tr.weaponKills.get(preset.primaryId) ?? 0);
          if (preset.lethalId) tr.lethals.set(preset.lethalId, (tr.lethals.get(preset.lethalId) ?? 0) + 1);
          if (preset.tacticalId) tr.tacticals.set(preset.tacticalId, (tr.tacticals.get(preset.tacticalId) ?? 0) + 1);
        }
      }

      // Opening 25s routes for first round / match start
      const routeStartMs = replay.rounds[0]?.startMs ?? replay.ticks[0]?.tMs ?? 0;
      const routeEndMs = routeStartMs + 25_000;
      const routePts = new Map<string, Array<{ tOffsetMs: number; x: number; z: number }>>();
      let lastSampledMs = -Infinity;
      for (const tk of replay.ticks) {
        if (tk.tMs < routeStartMs) continue;
        if (tk.tMs > routeEndMs) break;
        if (tk.tMs - lastSampledMs < 2000) continue;
        lastSampledMs = tk.tMs;
        for (const ent of tk.entities) {
          if (!ent.alive || !oppIds.has(ent.playerId)) continue;
          let arr = routePts.get(ent.playerId);
          if (!arr) {
            arr = [];
            routePts.set(ent.playerId, arr);
          }
          arr.push({ tOffsetMs: tk.tMs - routeStartMs, x: round2(ent.x), z: round2(ent.z) });
        }
      }
      for (const [pid, pts] of routePts.entries()) {
        if (pts.length >= 2) {
          const pl = oppPlayers.find((x) => x.id === pid);
          opening25sRoutes.push({
            replayHash: replay.meta.replayHash,
            mapId: replay.meta.mapId,
            mapName: replay.meta.mapName,
            roundLabel: replay.rounds[0]?.label ?? "Opening 25s",
            playerId: pid,
            ign: pl ? normalizeIgn(pl.ign) : pid,
            points: pts,
          });
        }
      }

      if (replay.meta.mode === "hardpoint") {
        const hp = analyzeHardpoint(replay, { includeBots });
        if (hp.avgFirstArrivalMs[oppTeam] !== null) hpFirstArrivals.push(hp.avgFirstArrivalMs[oppTeam]!);
        if (hp.avgThirdArrivalMs[oppTeam] !== null) hpThirdArrivals.push(hp.avgThirdArrivalMs[oppTeam]!);
      } else if (replay.meta.mode === "snd") {
        const snd = analyzeSnD(replay, { includeBots });
        sndRoundsTotal += snd.rounds.length;
        sndOppFirstBloods += snd.firstBloodByTeam[oppTeam];
      }
    }

    const standoutPlayers: ScoutingPlayerThreat[] = Array.from(threatMap.values())
      .map((t) => {
        const ext = t as typeof t & {
          deviceModel?: string;
          osVersion?: string;
          gpu?: string;
          accountBind?: string;
          clan?: string;
          mpRankPoints?: number;
          minPingMs?: number;
          weaponMastery?: string;
        };
        const topWeapons = Array.from(t.weaponKills.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2)
          .map(([wid]) => lookupWeapon(wid).name);
        const topLethal = Array.from(t.lethals.entries()).sort((a, b) => b[1] - a[1])[0];
        const topTact = Array.from(t.tacticals.entries()).sort((a, b) => b[1] - a[1])[0];
        return {
          playerId: t.playerId,
          ign: t.ign,
          matches: t.matches,
          avgRating: round2(t.sumRating / Math.max(1, t.matches)),
          kills: t.kills,
          deaths: t.deaths,
          kd: t.deaths > 0 ? round2(t.kills / t.deaths) : t.kills,
          primaryWeapons: topWeapons,
          preferredLethal: topLethal ? lookupWeapon(topLethal[0]).name : undefined,
          preferredTactical: topTact ? lookupWeapon(topTact[0]).name : undefined,
          ...(ext.deviceModel ? { deviceModel: ext.deviceModel } : {}),
          ...(ext.osVersion ? { osVersion: ext.osVersion } : {}),
          ...(ext.gpu ? { gpu: ext.gpu } : {}),
          ...(ext.accountBind ? { accountBind: ext.accountBind } : {}),
          ...(ext.clan ? { clan: ext.clan } : {}),
          ...(ext.mpRankPoints !== undefined ? { mpRankPoints: ext.mpRankPoints } : {}),
          ...(ext.minPingMs !== undefined ? { minPingMs: ext.minPingMs } : {}),
          ...(ext.weaponMastery ? { weaponMastery: ext.weaponMastery } : {}),
        };
      })
      .sort((a, b) => b.avgRating - a.avgRating || b.kd - a.kd);

    const mapBreakdown: ScoutingMapBreakdown[] = Array.from(mapAgg.values())
      .map((m) => ({
        mapId: m.mapId,
        mapName: m.mapName,
        mode: m.mode,
        matches: m.matches,
        focusWins: m.focusWins,
        focusLosses: m.focusLosses,
        winRatePct: m.matches > 0 ? round2((m.focusWins / m.matches) * 100) : 0,
        avgFocusScore: round2(m.sumFocusScore / Math.max(1, m.matches)),
        avgOppScore: round2(m.sumOppScore / Math.max(1, m.matches)),
      }))
      .sort((a, b) => b.matches - a.matches);

    const avgFirstSec =
      hpFirstArrivals.length > 0
        ? round2(hpFirstArrivals.reduce((s, v) => s + v, 0) / hpFirstArrivals.length / 1000)
        : null;
    const avgThirdSec =
      hpThirdArrivals.length > 0
        ? round2(hpThirdArrivals.reduce((s, v) => s + v, 0) / hpThirdArrivals.length / 1000)
        : null;
    const sndFbRate =
      sndRoundsTotal > 0 ? round2((sndOppFirstBloods / sndRoundsTotal) * 100) : null;

    const star = standoutPlayers[0];
    const bestOppMap = [...mapBreakdown].sort((a, b) => a.winRatePct - b.winRatePct)[0];
    const threeLineGamePlan: string[] = [
      star
        ? `Respect ${star.ign} (${star.avgRating.toFixed(2)} MR, ${star.kd.toFixed(2)} K/D${star.primaryWeapons[0] ? ` on ${star.primaryWeapons[0]}` : ""}) — track their lane early (${star.matches}/${n} matches, ${confidence}).`
        : `Track opponent entry timings across the opening 25s (${n}/${n} matches, ${confidence}).`,
      avgThirdSec !== null
        ? avgThirdSec <= 2.5
          ? `Opponent 3-man rotates quickly (+${avgThirdSec}s avg); stack early P1->P2 anchor lanes instead of over-challing old hill (${hpThirdArrivals.length}/${n} HP maps).`
          : `Opponent 3-man setup arrives at +${avgThirdSec}s avg; pre-rotate 12s before unlock to punish staggered breaks (${hpThirdArrivals.length}/${n} HP maps).`
        : sndFbRate !== null
          ? `Opponent secures First Blood in ${sndFbRate}% of S&D rounds (${sndOppFirstBloods}/${sndRoundsTotal} rounds); trade mid/site peeks in pairs (${confidence}).`
          : `Hold crossfires on primary choke lanes during the opening 25s break (${n}/${n} matches).`,
      bestOppMap
        ? `Prioritize ${bestOppMap.mapName} (${bestOppMap.mode.toUpperCase()}): focus team is ${bestOppMap.focusWins}-${bestOppMap.focusLosses} (${bestOppMap.winRatePct}% WR across ${bestOppMap.matches} map${bestOppMap.matches > 1 ? "s" : ""}).`
        : `Review map pool vetoes once >= 2 matches are logged against this squad.`,
    ];

    opponents.push({
      opponentKey: grp.opponentKey,
      displayName: grp.displayName,
      matchesAnalyzed: n,
      focusWins,
      focusLosses,
      focusWinRatePct: n > 0 ? round2((focusWins / n) * 100) : 0,
      confidence,
      threeLineGamePlan,
      mapBreakdown,
      opening25sRoutes: opening25sRoutes.slice(0, 25),
      standoutPlayers,
      setupTendencies: {
        avgHpFirstArrivalSec: avgFirstSec,
        avgHpThirdArrivalSec: avgThirdSec,
        sndFirstBloodRatePct: sndFbRate,
        sndOpeningElimRounds: sndOppFirstBloods,
      },
    });
  }

  opponents.sort((a, b) => b.matchesAnalyzed - a.matchesAnalyzed);

  return {
    totalMatches: filteredByMap.length,
    opponents,
  };
}
