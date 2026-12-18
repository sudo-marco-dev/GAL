import {
  classifyUtilityKind,
  lookupWeapon,
  type MatchReplayV1,
  type PlayerLoadoutPreset,
  type TeamId,
  type UtilityKind,
  type UtilityProjectile,
} from "@codm/replay-parser";
import { dist2D, getActivePlayers, indexTicks, round2, shouldIncludeBots } from "./utils.js";

export type UtilityImpactClass = "Direct" | "Pressure" | "Intercepted" | "Wasted";

export interface ClassifiedUtilityEvent {
  objectId: number;
  itemId: number;
  itemName: string;
  kind: UtilityKind;
  ownerId?: string;
  ownerIgn?: string;
  team?: TeamId;
  spawnMs: number;
  detonateMs?: number;
  landMs?: number;
  spawnPos: { x: number; y: number; z: number };
  endPos: { x: number; y: number; z: number };
  impact: UtilityImpactClass;
  impactReason: string;
  killsWithinWindow: number;
  nearbyEnemiesCount: number;
  interceptedByTrophyId?: number;
  interceptedByIgn?: string;
}

export interface PlayerUtilitySummary {
  playerId: string;
  ign: string;
  team: TeamId;
  isBot: boolean;
  throwsTotal: number;
  lethals: number;
  smokes: number;
  tacticals: number;
  trophies: number;
  operators: number;
  scorestreaks: number;
  lethalTacticalTotal: number;
  operatorActivations: number;
  operatorKills: number;
  operatorNames: string[];
  scorestreakKills: number;
  scorestreakNames: string[];
  propScore: number;
  direct: number;
  pressure: number;
  intercepted: number;
  wasted: number;
  utilityKills: number;
  trophyDeployments: number;
  trophyIntercepts: number;
  pressurePct: number;
}

export interface TeamUtilitySummary {
  team: TeamId;
  throwsTotal: number;
  lethals: number;
  smokes: number;
  tacticals: number;
  trophies: number;
  operators: number;
  scorestreaks: number;
  lethalTacticalTotal: number;
  operatorActivations: number;
  operatorKills: number;
  operatorNames: string[];
  scorestreakKills: number;
  scorestreakNames: string[];
  propScore: number;
  direct: number;
  pressure: number;
  intercepted: number;
  wasted: number;
  utilityKills: number;
  trophyIntercepts: number;
  pressurePct: number;
}

export interface LoadoutMetaEntry {
  itemId: number;
  name: string;
  category: string;
  picks: number;
  kills: number;
  sharePct: number;
}

export interface PlayerLoadoutMetaSummary {
  playerId: string;
  ign: string;
  team: TeamId;
  presets: PlayerLoadoutPreset[];
  mostKilledWithId?: number;
  mostKilledWithName?: string;
}

export interface UtilityLoadoutMeta {
  primaryWeapons: LoadoutMetaEntry[];
  lethals: LoadoutMetaEntry[];
  tacticals: LoadoutMetaEntry[];
  perks: LoadoutMetaEntry[];
  playerPresets: PlayerLoadoutMetaSummary[];
}

export interface UtilityAnalysis {
  includeBots: boolean;
  totalProjectiles: number;
  events: ClassifiedUtilityEvent[];
  players: PlayerUtilitySummary[];
  teams: [TeamUtilitySummary, TeamUtilitySummary];
  loadoutMeta: UtilityLoadoutMeta;
}

export interface AnalyzeUtilityOptions {
  includeBots?: boolean;
  trophyRadiusM?: number;
  pressureRadiusM?: number;
  smokeRadiusM?: number;
}

const DEFAULT_TROPHY_RADIUS_M = 10.5;
const DEFAULT_PRESSURE_RADIUS_M = 10.0;
const DEFAULT_SMOKE_RADIUS_M = 12.0;
const TROPHY_MAX_LIFETIME_MS = 45_000;

function estimateCheckMs(proj: UtilityProjectile): number {
  if (proj.detonateMs !== undefined) return proj.detonateMs;
  if (proj.landMs !== undefined) return proj.landMs + (proj.kind === "smoke" ? 500 : 1200);
  if (proj.path && proj.path.length > 0) return proj.path[proj.path.length - 1].tMs;
  if (proj.kind === "smoke") return proj.spawnMs + 1_100;
  if (proj.kind === "tactical") return proj.spawnMs + 2_000;
  if (proj.kind === "lethal") return proj.spawnMs + 4_500;
  return proj.spawnMs + 3_000;
}

function getEndPos(proj: UtilityProjectile): { x: number; y: number; z: number } {
  if (proj.detonatePos) return proj.detonatePos;
  if (proj.path && proj.path.length > 0) {
    const last = proj.path[proj.path.length - 1];
    return { x: last.x, y: last.y, z: last.z };
  }
  if (proj.landPos) return proj.landPos;
  return proj.spawnPos;
}

function emptyTeamSummary(team: TeamId): TeamUtilitySummary {
  return {
    team,
    throwsTotal: 0,
    lethals: 0,
    smokes: 0,
    tacticals: 0,
    trophies: 0,
    operators: 0,
    scorestreaks: 0,
    lethalTacticalTotal: 0,
    operatorActivations: 0,
    operatorKills: 0,
    operatorNames: [],
    scorestreakKills: 0,
    scorestreakNames: [],
    propScore: 0,
    direct: 0,
    pressure: 0,
    intercepted: 0,
    wasted: 0,
    utilityKills: 0,
    trophyIntercepts: 0,
    pressurePct: 0,
  };
}

function findTickNear(ticks: MatchReplayV1["ticks"], targetMs: number, maxDeltaMs = 2500) {
  let lo = 0;
  let hi = ticks.length - 1;
  let bestIdx = -1;
  let bestDelta = Infinity;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const d = Math.abs(ticks[mid].tMs - targetMs);
    if (d < bestDelta) {
      bestDelta = d;
      bestIdx = mid;
    }
    if (ticks[mid].tMs < targetMs) lo = mid + 1;
    else if (ticks[mid].tMs > targetMs) hi = mid - 1;
    else break;
  }
  if (bestIdx >= 0 && bestDelta <= maxDeltaMs) return ticks[bestIdx];
  return undefined;
}

function getActiveHillNear(replay: MatchReplayV1, tMs: number): { x: number; z: number } | null {
  for (const r of replay.rounds) {
    if (tMs >= r.startMs && tMs <= r.endMs && r.hillCentroid) {
      return r.hillCentroid;
    }
  }
  const plants = replay.events.filter((e) => e.type === "bomb_plant" && Math.abs(e.tMs - tMs) <= 45_000);
  if (plants.length > 0 && plants[0].x !== undefined && plants[0].z !== undefined) {
    return { x: plants[0].x, z: plants[0].z };
  }
  return null;
}

function buildItemLabel(itemId: number, kind: UtilityKind): string {
  const entry = lookupWeapon(itemId);
  if (!entry.name.startsWith("Weapon #") && !entry.name.startsWith("Item #")) {
    return entry.name;
  }
  switch (kind) {
    case "lethal":
      return `Lethal #${itemId}`;
    case "smoke":
      return `Smoke #${itemId}`;
    case "tactical":
      return `Tactical #${itemId}`;
    case "trophy":
      return `Trophy #${itemId}`;
    case "scorestreak":
      return `Scorestreak #${itemId}`;
    case "operator":
      return `Operator #${itemId}`;
    case "launcher":
      return `Launcher #${itemId}`;
    default:
      return entry.name;
  }
}

export function analyzeUtility(
  replay: MatchReplayV1,
  options?: AnalyzeUtilityOptions,
): UtilityAnalysis {
  const includeBots = shouldIncludeBots(replay, options?.includeBots);
  const trophyRadiusM = options?.trophyRadiusM ?? DEFAULT_TROPHY_RADIUS_M;
  const pressureRadiusM = options?.pressureRadiusM ?? DEFAULT_PRESSURE_RADIUS_M;
  const smokeRadiusM = options?.smokeRadiusM ?? DEFAULT_SMOKE_RADIUS_M;

  const activePlayers = getActivePlayers(replay, includeBots);
  const playerById = new Map(activePlayers.map((p) => [p.id, p]));
  const allPlayerById = new Map(replay.players.map((p) => [p.id, p]));
  const indexed = indexTicks(replay);

  const playerSummaries = new Map<string, PlayerUtilitySummary>();
  for (const p of activePlayers) {
    playerSummaries.set(p.id, {
      playerId: p.id,
      ign: p.ign,
      team: p.team,
      isBot: Boolean(p.isBot),
      throwsTotal: 0,
      lethals: 0,
      smokes: 0,
      tacticals: 0,
      trophies: 0,
      operators: 0,
      scorestreaks: 0,
      lethalTacticalTotal: 0,
      operatorActivations: 0,
      operatorKills: 0,
      operatorNames: [],
      scorestreakKills: 0,
      scorestreakNames: [],
      propScore: 0,
      direct: 0,
      pressure: 0,
      intercepted: 0,
      wasted: 0,
      utilityKills: 0,
      trophyDeployments: 0,
      trophyIntercepts: 0,
      pressurePct: 0,
    });
  }

  const projectiles = (replay.utilityProjectiles ?? []).filter((p) => {
    if (!p.ownerId) return true;
    const owner = allPlayerById.get(p.ownerId);
    if (!owner) return true;
    if (owner.isSpectator) return false;
    if (!includeBots && owner.isBot) return false;
    return true;
  });

  // Identify trophies and their effective lifetimes (cut off when owner spawns again or throws next trophy)
  const trophies = projectiles
    .filter((p) => p.kind === "trophy")
    .sort((a, b) => a.spawnMs - b.spawnMs);

  const trophyIntervals = trophies.map((t, idx) => {
    let endMs = t.spawnMs + TROPHY_MAX_LIFETIME_MS;
    if (t.ownerId) {
      const nextSameOwner = trophies.slice(idx + 1).find((o) => o.ownerId === t.ownerId);
      if (nextSameOwner) endMs = Math.min(endMs, nextSameOwner.spawnMs);
      const ownerRespawn = replay.events.find(
        (e) => e.type === "spawn" && e.actorId === t.ownerId && e.tMs > t.spawnMs + 1500,
      );
      if (ownerRespawn) endMs = Math.min(endMs, ownerRespawn.tMs);
    }
    return {
      trophy: t,
      pos: t.landPos ?? t.spawnPos,
      startMs: t.spawnMs - 250,
      endMs,
      interceptCount: 0,
    };
  });

  const killEvents = replay.events
    .filter((e) => e.type === "kill")
    .sort((a, b) => a.tMs - b.tMs);

  // First classify all non-trophy projectiles so we know which enemy projectiles hit a trophy
  const tempEvents: ClassifiedUtilityEvent[] = [];
  for (const proj of projectiles) {
    if (proj.kind === "trophy") continue;
    const owner = proj.ownerId ? allPlayerById.get(proj.ownerId) : undefined;
    const team: TeamId | undefined = proj.team ?? owner?.team;
    const endPos = getEndPos(proj);
    const checkMs = estimateCheckMs(proj);

    // Check opposing trophy interception when a lethal/tactical/smoke lacks detonation or lands near trophy
    let interceptedBy: (typeof trophyIntervals)[number] | undefined;
    if (
      proj.detonateMs === undefined &&
      (proj.kind === "lethal" || proj.kind === "tactical" || proj.kind === "smoke" || proj.kind === "launcher")
    ) {
      const landOrSpawn = proj.landPos ?? endPos;
      for (const ti of trophyIntervals) {
        if (team !== undefined && ti.trophy.team !== undefined && ti.trophy.team === team) continue;
        if (proj.spawnMs >= ti.startMs && proj.spawnMs <= ti.endMs) {
          if (dist2D(landOrSpawn.x, landOrSpawn.z, ti.pos.x, ti.pos.z) <= trophyRadiusM) {
            interceptedBy = ti;
            break;
          }
        }
      }
    }

    // Check kills attributable to this utility projectile
    const killWinStart = proj.spawnMs;
    const killWinEnd =
      proj.kind === "scorestreak" || proj.kind === "operator"
        ? Math.max(checkMs + 3000, proj.spawnMs + 18_000)
        : checkMs + 3200;

    let matchingKills = 0;
    for (const k of killEvents) {
      if (k.tMs < killWinStart || k.tMs > killWinEnd) continue;
      if (proj.ownerId && k.actorId !== proj.ownerId) continue;

      const kKind = k.weaponId !== undefined ? classifyUtilityKind(k.weaponId) : "unknown";
      const posClose =
        k.x !== undefined && k.z !== undefined
          ? dist2D(k.x, k.z, endPos.x, endPos.z) <= (proj.kind === "scorestreak" ? 16 : 10)
          : false;
      const explicitTarget = proj.targetId !== undefined && k.targetId === proj.targetId;
      const sameKind =
        kKind === proj.kind ||
        (proj.kind === "lethal" && (kKind === "lethal" || kKind === "unknown")) ||
        (proj.kind === "scorestreak" && (kKind === "scorestreak" || k.weaponId === 0)) ||
        (proj.kind === "operator" && (kKind === "operator" || k.weaponId === 0));

      if (explicitTarget || (sameKind && posClose) || (kKind === proj.kind && k.weaponId === proj.itemId)) {
        matchingKills += 1;
      }
    }

    // Count nearby living enemies at checkMs
    const tick = findTickNear(indexed.ticks, checkMs, 2500);
    let nearbyEnemiesCount = 0;
    if (tick && team !== undefined) {
      const checkR = proj.kind === "smoke" ? smokeRadiusM : pressureRadiusM;
      for (const ent of tick.entities) {
        if (!ent.alive) continue;
        const p = allPlayerById.get(ent.playerId);
        if (!p || p.team === team || p.isSpectator) continue;
        if (!includeBots && p.isBot) continue;
        if (dist2D(ent.x, ent.z, endPos.x, endPos.z) <= checkR) {
          nearbyEnemiesCount += 1;
        }
      }
    }

    const activeObj = getActiveHillNear(replay, checkMs);
    const nearObjective = activeObj
      ? dist2D(endPos.x, endPos.z, activeObj.x, activeObj.z) <= (proj.kind === "smoke" ? 14 : 10)
      : false;

    let impact: UtilityImpactClass = "Wasted";
    let impactReason = "No enemies or active objective near utility radius";
    if (interceptedBy) {
      impact = "Intercepted";
      const tOwner = interceptedBy.trophy.ownerId
        ? allPlayerById.get(interceptedBy.trophy.ownerId)?.ign
        : undefined;
      impactReason = tOwner ? `Denied by ${tOwner}'s Trophy System` : "Denied by opposing Trophy System";
      interceptedBy.interceptCount += 1;
    } else if (matchingKills > 0) {
      impact = "Direct";
      impactReason = `${matchingKills} elimination${matchingKills > 1 ? "s" : ""} in utility window`;
    } else if (nearbyEnemiesCount > 0 || (proj.kind === "smoke" && nearObjective)) {
      impact = "Pressure";
      impactReason =
        nearbyEnemiesCount > 0
          ? `Pressured ${nearbyEnemiesCount} enemy player${nearbyEnemiesCount > 1 ? "s" : ""}`
          : "Covered active objective sightline";
    }

    const itemName = buildItemLabel(proj.itemId, proj.kind);
    tempEvents.push({
      objectId: proj.objectId,
      itemId: proj.itemId,
      itemName,
      kind: proj.kind,
      ownerId: proj.ownerId,
      ownerIgn: owner?.ign,
      team,
      spawnMs: proj.spawnMs,
      detonateMs: proj.detonateMs,
      landMs: proj.landMs,
      spawnPos: proj.spawnPos,
      endPos,
      impact,
      impactReason,
      killsWithinWindow: matchingKills,
      nearbyEnemiesCount,
      interceptedByTrophyId: interceptedBy?.trophy.objectId,
      interceptedByIgn: interceptedBy?.trophy.ownerId
        ? allPlayerById.get(interceptedBy.trophy.ownerId)?.ign
        : undefined,
    });
  }

  // Now classify trophies using their recorded intercept count + objective proximity
  for (const ti of trophyIntervals) {
    const proj = ti.trophy;
    const owner = proj.ownerId ? allPlayerById.get(proj.ownerId) : undefined;
    const team: TeamId | undefined = proj.team ?? owner?.team;
    const activeObj = getActiveHillNear(replay, proj.spawnMs + 2000);
    const nearObj = activeObj ? dist2D(ti.pos.x, ti.pos.z, activeObj.x, activeObj.z) <= 12 : false;

    let impact: UtilityImpactClass = "Wasted";
    let impactReason = "Trophy intercepted 0 projectiles away from objective";
    if (ti.interceptCount > 0) {
      impact = "Direct";
      impactReason = `Intercepted ${ti.interceptCount} enemy projectile${ti.interceptCount > 1 ? "s" : ""}`;
    } else if (nearObj) {
      impact = "Pressure";
      impactReason = "Anchored active objective zone";
    }

    tempEvents.push({
      objectId: proj.objectId,
      itemId: proj.itemId,
      itemName: buildItemLabel(proj.itemId, "trophy"),
      kind: "trophy",
      ownerId: proj.ownerId,
      ownerIgn: owner?.ign,
      team,
      spawnMs: proj.spawnMs,
      detonateMs: proj.detonateMs,
      landMs: proj.landMs,
      spawnPos: proj.spawnPos,
      endPos: ti.pos,
      impact,
      impactReason,
      killsWithinWindow: 0,
      nearbyEnemiesCount: ti.interceptCount,
    });

    if (proj.ownerId && playerSummaries.has(proj.ownerId)) {
      const ps = playerSummaries.get(proj.ownerId)!;
      ps.trophyIntercepts += ti.interceptCount;
    }
  }

  tempEvents.sort((a, b) => a.spawnMs - b.spawnMs);

  const teams: [TeamUtilitySummary, TeamUtilitySummary] = [
    emptyTeamSummary(0),
    emptyTeamSummary(1),
  ];

  for (const ev of tempEvents) {
    const teamSummary = ev.team !== undefined ? teams[ev.team] : undefined;
    const playerSummary = ev.ownerId ? playerSummaries.get(ev.ownerId) : undefined;

    if (playerSummary) {
      playerSummary.throwsTotal += 1;
      if (ev.kind === "lethal") playerSummary.lethals += 1;
      else if (ev.kind === "smoke") playerSummary.smokes += 1;
      else if (ev.kind === "tactical") playerSummary.tacticals += 1;
      else if (ev.kind === "trophy") {
        playerSummary.trophies += 1;
        playerSummary.trophyDeployments += 1;
      } else if (ev.kind === "operator") playerSummary.operators += 1;
      else if (ev.kind === "scorestreak") {
        playerSummary.scorestreaks += 1;
        if (!playerSummary.scorestreakNames.includes(ev.itemName)) {
          playerSummary.scorestreakNames.push(ev.itemName);
        }
      }

      if (ev.impact === "Direct") playerSummary.direct += 1;
      else if (ev.impact === "Pressure") playerSummary.pressure += 1;
      else if (ev.impact === "Intercepted") playerSummary.intercepted += 1;
      else playerSummary.wasted += 1;
      playerSummary.utilityKills += ev.killsWithinWindow;
    }

    if (teamSummary) {
      teamSummary.throwsTotal += 1;
      if (ev.kind === "lethal") teamSummary.lethals += 1;
      else if (ev.kind === "smoke") teamSummary.smokes += 1;
      else if (ev.kind === "tactical") teamSummary.tacticals += 1;
      else if (ev.kind === "trophy") teamSummary.trophies += 1;
      else if (ev.kind === "operator") teamSummary.operators += 1;
      else if (ev.kind === "scorestreak") {
        teamSummary.scorestreaks += 1;
        if (!teamSummary.scorestreakNames.includes(ev.itemName)) {
          teamSummary.scorestreakNames.push(ev.itemName);
        }
      }

      if (ev.impact === "Direct") teamSummary.direct += 1;
      else if (ev.impact === "Pressure") teamSummary.pressure += 1;
      else if (ev.impact === "Intercepted") teamSummary.intercepted += 1;
      else teamSummary.wasted += 1;
      teamSummary.utilityKills += ev.killsWithinWindow;
    }
  }

  // Operator Skill Activation Sessions (110xx held ticks + orphan operator projectiles)
  const deathsByPlayer = new Map<string, number[]>();
  for (const ev of killEvents) {
    if (!ev.targetId) continue;
    let dl = deathsByPlayer.get(ev.targetId);
    if (!dl) {
      dl = [];
      deathsByPlayer.set(ev.targetId, dl);
    }
    dl.push(ev.tMs);
  }
  const hasDeathBetween = (playerId: string, afterMs: number, beforeMs: number): boolean => {
    const dl = deathsByPlayer.get(playerId);
    if (!dl) return false;
    for (const dt of dl) {
      if (dt > afterMs + 100 && dt < beforeMs - 2000) return true;
    }
    return false;
  };

  interface OpSession {
    playerId: string;
    family: number;
    weaponId: number;
    startMs: number;
    endMs: number;
  }
  const opSessionsByPlayer = new Map<string, OpSession[]>();
  const lastOpByKey = new Map<string, OpSession>();
  const sortedTicks = [...replay.ticks].sort((a, b) => a.tMs - b.tMs);
  for (const tk of sortedTicks) {
    for (const ent of tk.entities) {
      if (!ent.alive || ent.weaponId === undefined) continue;
      if (Math.floor(ent.weaponId / 100000) !== 110) continue;
      if (!playerSummaries.has(ent.playerId)) continue;
      const fam = Math.floor(ent.weaponId / 1000);
      const key = `${ent.playerId}:${fam}`;
      const prev = lastOpByKey.get(key);
      if (
        !prev ||
        tk.tMs - prev.endMs > 25_000 ||
        hasDeathBetween(ent.playerId, prev.endMs, tk.tMs)
      ) {
        const sess: OpSession = {
          playerId: ent.playerId,
          family: fam,
          weaponId: ent.weaponId,
          startMs: tk.tMs,
          endMs: tk.tMs,
        };
        lastOpByKey.set(key, sess);
        let arr = opSessionsByPlayer.get(ent.playerId);
        if (!arr) {
          arr = [];
          opSessionsByPlayer.set(ent.playerId, arr);
        }
        arr.push(sess);
      } else {
        prev.endMs = tk.tMs;
      }
    }
  }

  for (const ev of tempEvents) {
    if (ev.kind !== "operator" || !ev.ownerId || !playerSummaries.has(ev.ownerId)) continue;
    const arr = opSessionsByPlayer.get(ev.ownerId) ?? [];
    const covered = arr.some(
      (s) => ev.spawnMs >= s.startMs - 2000 && ev.spawnMs <= s.endMs + 25_000,
    );
    if (covered) continue;
    const fam = Math.floor(ev.itemId / 1000);
    const sameFamPrev = [...arr]
      .reverse()
      .find((s) => s.family === fam && ev.spawnMs - s.endMs <= 25_000 && !hasDeathBetween(ev.ownerId!, s.endMs, ev.spawnMs));
    if (sameFamPrev) {
      sameFamPrev.endMs = Math.max(sameFamPrev.endMs, ev.spawnMs);
    } else {
      arr.push({
        playerId: ev.ownerId,
        family: fam,
        weaponId: ev.itemId,
        startMs: ev.spawnMs,
        endMs: ev.spawnMs,
      });
      opSessionsByPlayer.set(ev.ownerId, arr);
    }
  }

  for (const [playerId, sessions] of opSessionsByPlayer.entries()) {
    const ps = playerSummaries.get(playerId);
    if (!ps) continue;
    ps.operatorActivations = sessions.length;
    for (const s of sessions) {
      const name = buildItemLabel(s.weaponId, "operator");
      if (!ps.operatorNames.includes(name)) ps.operatorNames.push(name);
      if (!teams[ps.team].operatorNames.includes(name)) teams[ps.team].operatorNames.push(name);
    }
  }

  // Operator & Scorestreak Kills from kill events
  for (const k of killEvents) {
    if (!k.actorId || k.weaponId === undefined || k.weaponId <= 0) continue;
    const ps = playerSummaries.get(k.actorId);
    if (!ps) continue;
    const kKind = classifyUtilityKind(k.weaponId);
    if (Math.floor(k.weaponId / 100000) === 110 || kKind === "operator") {
      ps.operatorKills += 1;
      const name = buildItemLabel(k.weaponId, "operator");
      if (!ps.operatorNames.includes(name)) ps.operatorNames.push(name);
      if (!teams[ps.team].operatorNames.includes(name)) teams[ps.team].operatorNames.push(name);
    } else if (kKind === "scorestreak" || k.weaponId >= 60_000_000) {
      ps.scorestreakKills += 1;
      const name = buildItemLabel(k.weaponId, "scorestreak");
      if (!ps.scorestreakNames.includes(name)) ps.scorestreakNames.push(name);
      if (!teams[ps.team].scorestreakNames.includes(name)) teams[ps.team].scorestreakNames.push(name);
    }
  }

  for (const ps of playerSummaries.values()) {
    ps.lethalTacticalTotal = ps.lethals + ps.smokes + ps.tacticals + ps.trophies;
    ps.propScore =
      ps.utilityKills * 100 +
      ps.operatorKills * 125 +
      ps.scorestreakKills * 100 +
      ps.trophyIntercepts * 50 +
      ps.pressure * 15;
    ps.pressurePct =
      ps.throwsTotal > 0 ? round2(((ps.direct + ps.pressure) / ps.throwsTotal) * 100) : 0;
    const ts = teams[ps.team];
    ts.trophyIntercepts += ps.trophyIntercepts;
    ts.lethalTacticalTotal += ps.lethalTacticalTotal;
    ts.operatorActivations += ps.operatorActivations;
    ts.operatorKills += ps.operatorKills;
    ts.scorestreakKills += ps.scorestreakKills;
    ts.propScore += ps.propScore;
  }
  for (const ts of teams) {
    ts.pressurePct =
      ts.throwsTotal > 0 ? round2(((ts.direct + ts.pressure) / ts.throwsTotal) * 100) : 0;
  }

  // Loadout Meta aggregation
  const loadoutMeta = buildLoadoutMeta([replay], includeBots);

  return {
    includeBots,
    totalProjectiles: tempEvents.length,
    events: tempEvents,
    players: activePlayers.map((p) => playerSummaries.get(p.id)!),
    teams,
    loadoutMeta,
  };
}

export function buildLoadoutMeta(
  replays: MatchReplayV1[],
  explicitIncludeBots?: boolean,
): UtilityLoadoutMeta {
  const primaryCounts = new Map<string, { repId: number; name: string; category: string; picks: number; kills: number }>();
  const lethalCounts = new Map<string, { repId: number; name: string; category: string; picks: number; kills: number }>();
  const tacticalCounts = new Map<string, { repId: number; name: string; category: string; picks: number; kills: number }>();
  const perkCounts = new Map<string, { repId: number; name: string; category: string; picks: number; kills: number }>();

  const canonicalKey = (itemId: number) => {
    const info = lookupWeapon(itemId);
    const clean = info.name.trim().toLowerCase();
    const isGeneric = clean.startsWith("#") || clean === "unknown" || /^unknown\s*#/.test(clean);
    const key = isGeneric ? `id:${itemId}` : `${info.category.toLowerCase()}:${clean}`;
    return { key, repId: itemId, name: info.name, category: info.category };
  };
  const bumpItem = (
    target: Map<string, { repId: number; name: string; category: string; picks: number; kills: number }>,
    itemId: number,
    deltaPicks: number,
    deltaKills: number,
  ) => {
    const c = canonicalKey(itemId);
    const cur = target.get(c.key) ?? { repId: c.repId, name: c.name, category: c.category, picks: 0, kills: 0 };
    cur.picks += deltaPicks;
    cur.kills += deltaKills;
    target.set(c.key, cur);
  };
  const playerMap = new Map<string, PlayerLoadoutMetaSummary>();
  const playerWeaponKills = new Map<string, Map<number, number>>();

  for (const replay of replays) {
    const includeBots = shouldIncludeBots(replay, explicitIncludeBots);
    const activePlayers = getActivePlayers(replay, includeBots);
    const activeIds = new Set(activePlayers.map((p) => p.id));
    const playerById = new Map(activePlayers.map((p) => [p.id, p]));

    for (const p of activePlayers) {
      if (!playerMap.has(p.id)) {
        playerMap.set(p.id, {
          playerId: p.id,
          ign: p.ign,
          team: p.team,
          presets: [],
        });
      }
    }

    // Track kills per weapon globally & per player
    const matchWeaponKills = new Map<number, number>();
    for (const ev of replay.events) {
      if (ev.type !== "kill" || ev.weaponId === undefined || ev.weaponId <= 0) continue;
      if (ev.actorId && !activeIds.has(ev.actorId)) continue;
      matchWeaponKills.set(ev.weaponId, (matchWeaponKills.get(ev.weaponId) ?? 0) + 1);
      if (ev.actorId) {
        let pm = playerWeaponKills.get(ev.actorId);
        if (!pm) {
          pm = new Map();
          playerWeaponKills.set(ev.actorId, pm);
        }
        pm.set(ev.weaponId, (pm.get(ev.weaponId) ?? 0) + 1);
      }
    }

    const seenPrimariesPerPlayer = new Set<string>();
    for (const preset of replay.loadoutPresets ?? []) {
      if (!activeIds.has(preset.playerId)) continue;
      const summary = playerMap.get(preset.playerId)!;
      // Avoid duplicating identical preset slots from multiple replays for the same player if already recorded
      const sig = `${preset.slot}:${preset.name}:${preset.primaryId ?? 0}`;
      if (!summary.presets.some((x) => `${x.slot}:${x.name}:${x.primaryId ?? 0}` === sig)) {
        summary.presets.push(preset);
      }
      if (preset.primaryId && preset.primaryId > 0) {
        const cKey = canonicalKey(preset.primaryId).key;
        const key = `${replay.meta.replayHash}:${preset.playerId}:${cKey}`;
        if (!seenPrimariesPerPlayer.has(key)) {
          seenPrimariesPerPlayer.add(key);
          bumpItem(primaryCounts, preset.primaryId, 1, 0);
        }
      }
      if (preset.lethalId && preset.lethalId > 0) {
        bumpItem(lethalCounts, preset.lethalId, 1, 0);
      }
      if (preset.tacticalId && preset.tacticalId > 0) {
        bumpItem(tacticalCounts, preset.tacticalId, 1, 0);
      }
      for (const perkId of preset.perkIds) {
        if (perkId > 0) {
          bumpItem(perkCounts, perkId, 1, 0);
        }
      }
    }

    // Also include gun-kill primary weapons if presets weren't logged or didn't cover every gun
    for (const [weaponId, kills] of matchWeaponKills.entries()) {
      const info = lookupWeapon(weaponId);
      const kind = classifyUtilityKind(weaponId);
      if (kind === "lethal") {
        bumpItem(lethalCounts, weaponId, 0, kills);
      } else if (kind === "tactical" || kind === "smoke") {
        bumpItem(tacticalCounts, weaponId, 0, kills);
      } else if (info.category !== "Melee" && info.category !== "Scorestreak" && info.category !== "Operator") {
        const c = canonicalKey(weaponId);
        const existing = primaryCounts.get(c.key);
        bumpItem(primaryCounts, weaponId, existing && existing.picks > 0 ? 0 : 1, kills);
      }
    }

    // Backfill kills from player.weaponLoadouts if present
    for (const p of activePlayers) {
      if (p.weaponLoadouts.length > 0) {
        for (const wid of p.weaponLoadouts) {
          const c = canonicalKey(wid);
          if (!primaryCounts.has(c.key)) {
            bumpItem(primaryCounts, wid, 1, 0);
          }
        }
      }
      void playerById;
    }
  }

  for (const [playerId, summary] of playerMap.entries()) {
    const wk = playerWeaponKills.get(playerId);
    if (wk && wk.size > 0) {
      let bestId = 0;
      let bestKills = -1;
      for (const [wid, cnt] of wk.entries()) {
        if (cnt > bestKills) {
          bestKills = cnt;
          bestId = wid;
        }
      }
      if (bestId > 0) {
        summary.mostKilledWithId = bestId;
        summary.mostKilledWithName = lookupWeapon(bestId).name;
      }
    }
  }

  const toList = (
    map: Map<string, { repId: number; name: string; category: string; picks: number; kills: number }>,
  ): LoadoutMetaEntry[] => {
    const totalPicks = Array.from(map.values()).reduce((s, v) => s + Math.max(v.picks, 1), 0);
    return Array.from(map.values())
      .map((val) => ({
        itemId: val.repId,
        name: val.name,
        category: val.category,
        picks: val.picks,
        kills: val.kills,
        sharePct: totalPicks > 0 ? round2((Math.max(val.picks, 1) / totalPicks) * 100) : 0,
      }))
      .sort((a, b) => b.kills - a.kills || b.picks - a.picks);
  };

  return {
    primaryWeapons: toList(primaryCounts),
    lethals: toList(lethalCounts),
    tacticals: toList(tacticalCounts),
    perks: toList(perkCounts),
    playerPresets: Array.from(playerMap.values()),
  };
}

export interface MultiMatchUtilitySummary {
  replaysAnalyzed: number;
  totalProjectiles: number;
  pressurePct: number;
  directTotal: number;
  pressureTotal: number;
  interceptedTotal: number;
  wastedTotal: number;
  trophyInterceptsTotal: number;
  topThrowers: Array<{
    playerId: string;
    ign: string;
    throws: number;
    direct: number;
    pressure: number;
    wasted: number;
    utilityKills: number;
    trophyIntercepts: number;
    pressurePct: number;
  }>;
  loadoutMeta: UtilityLoadoutMeta;
}

export function aggregateUtilityMeta(
  replays: MatchReplayV1[],
  options?: AnalyzeUtilityOptions,
): MultiMatchUtilitySummary {
  const filtered = replays.filter((r) => r.meta.mode !== "training");
  const source = filtered.length > 0 ? filtered : replays;

  let totalProjectiles = 0;
  let directTotal = 0;
  let pressureTotal = 0;
  let interceptedTotal = 0;
  let wastedTotal = 0;
  let trophyInterceptsTotal = 0;

  const byPlayer = new Map<
    string,
    {
      playerId: string;
      ign: string;
      throws: number;
      direct: number;
      pressure: number;
      wasted: number;
      utilityKills: number;
      trophyIntercepts: number;
    }
  >();

  for (const r of source) {
    const analysis = analyzeUtility(r, options);
    totalProjectiles += analysis.totalProjectiles;
    for (const p of analysis.players) {
      directTotal += p.direct;
      pressureTotal += p.pressure;
      interceptedTotal += p.intercepted;
      wastedTotal += p.wasted;
      trophyInterceptsTotal += p.trophyIntercepts;

      const cur = byPlayer.get(p.playerId) ?? {
        playerId: p.playerId,
        ign: p.ign,
        throws: 0,
        direct: 0,
        pressure: 0,
        wasted: 0,
        utilityKills: 0,
        trophyIntercepts: 0,
      };
      cur.throws += p.throwsTotal;
      cur.direct += p.direct;
      cur.pressure += p.pressure;
      cur.wasted += p.wasted;
      cur.utilityKills += p.utilityKills;
      cur.trophyIntercepts += p.trophyIntercepts;
      byPlayer.set(p.playerId, cur);
    }
  }

  const topThrowers = Array.from(byPlayer.values())
    .map((p) => ({
      ...p,
      pressurePct: p.throws > 0 ? round2(((p.direct + p.pressure) / p.throws) * 100) : 0,
    }))
    .sort((a, b) => b.direct + b.pressure - (a.direct + a.pressure) || b.throws - a.throws);

  return {
    replaysAnalyzed: source.length,
    totalProjectiles,
    pressurePct:
      totalProjectiles > 0 ? round2(((directTotal + pressureTotal) / totalProjectiles) * 100) : 0,
    directTotal,
    pressureTotal,
    interceptedTotal,
    wastedTotal,
    trophyInterceptsTotal,
    topThrowers,
    loadoutMeta: buildLoadoutMeta(source, options?.includeBots),
  };
}
