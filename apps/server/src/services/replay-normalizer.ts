import {
  lookupWeapon,
  type MatchReplayV1,
  type PlayerLoadoutPreset,
  type ReplayEvent,
} from "@codm/replay-parser";
import type { CachedReplayAnalyticsV1 } from "../types.js";

export interface MatchPlayerRow {
  match_id: string;
  team_id: string;
  player_uid: string;
  ign: string;
  team_slot: number;
  is_bot: boolean;
  is_spectator: boolean;
  is_pov: boolean;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  damage: number;
  objective_ticks: number;
  shots_fired: number;
  shots_hit: number;
  headshots: number;
  headshot_pct: number;
  headshot_kill_pct: number;
  avg_ttk_ms: number | null;
  first_bloods: number;
  first_deaths: number;
  trades_made: number;
  trades_missed: number;
  untraded_deaths: number;
  no_gun_deaths: number;
  match_rating: number | null;
  role_tag: string | null;
  slides: number;
  jumps: number;
  crouches: number;
  prones: number;
  mantles: number;
  distance_m: number;
  max_speed_ms: number;
  primary_weapon_id: number | null;
  attachment_ids: number[];
  secondary_weapon_id: number | null;
  lethal_id: number | null;
  tactical_id: number | null;
  perk_ids: number[];
  operator_skill_id: number | null;
  scorestreak_ids: number[];
  device_model: string | null;
  os_version: string | null;
  gpu: string | null;
  isp_carrier: string | null;
  network_type: string | null;
  account_bind: string | null;
  clan: string | null;
  mp_rank_points: number | null;
  min_ping_ms: number | null;
  avg_ping_ms: number | null;
  max_ping_ms: number | null;
}

export interface MatchPlayerWeaponRow {
  match_id: string;
  team_id: string;
  player_uid: string;
  weapon_id: number;
  weapon_name: string | null;
  kills: number;
  shots_hit: number;
  headshots: number;
  headshot_pct: number;
  damage: number;
}

export interface MatchRoundRow {
  match_id: string;
  team_id: string;
  round_index: number;
  label: string;
  start_ms: number;
  unlock_ms: number | null;
  end_ms: number;
  hill_index: number | null;
  atk_team: number | null;
  winner_team: number | null;
  outcome: string | null;
  score_after_t0: number | null;
  score_after_t1: number | null;
  lives_left_t0: number | null;
  lives_left_t1: number | null;
  hill_x: number | null;
  hill_z: number | null;
}

export interface MatchEventRow {
  match_id: string;
  team_id: string;
  t_ms: number;
  round_index: number | null;
  event_type: string;
  actor_uid: string | null;
  target_uid: string | null;
  team_slot: number | null;
  weapon_id: number | null;
  is_headshot: boolean;
  damage_amount: number | null;
  distance_m: number | null;
  death_reason: string | null;
  x: number | null;
  y: number | null;
  z: number | null;
  data_json: Record<string, unknown> | null;
}

export interface NormalizedMatchRows {
  players: MatchPlayerRow[];
  playerWeapons: MatchPlayerWeaponRow[];
  rounds: MatchRoundRow[];
  events: MatchEventRow[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function intOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null;
}

function findRoundIndex(tMs: number, rounds: MatchReplayV1["rounds"]): number | null {
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    if (tMs >= r.startMs && tMs <= r.endMs) return r.index;
  }
  return null;
}

function pickPrimaryLoadout(
  presets: PlayerLoadoutPreset[] | undefined,
  playerId: string,
): PlayerLoadoutPreset | undefined {
  if (!presets || presets.length === 0) return undefined;
  return presets.find((p) => p.playerId === playerId && p.primaryId) ?? presets.find((p) => p.playerId === playerId);
}

/**
 * Pure mapper converting a decoded (or multi-POV merged) MatchReplayV1 + analytics snapshot
 * into deduplicated normalized rows matching PRISM's Postgres schema and UNIQUE constraints.
 */
export function extractNormalizedMatchRows(
  teamId: string,
  matchId: string,
  replay: MatchReplayV1,
  snapshot: CachedReplayAnalyticsV1,
): NormalizedMatchRows {
  const gfByPlayer = new Map(snapshot.gunfights.players.map((p) => [p.playerId, p]));
  const ratingByPlayer = new Map(snapshot.rating.players.map((p) => [p.playerId, p]));

  const roleByPlayer = new Map<string, string>();
  for (const card of snapshot.debrief?.playerCards ?? []) {
    if (card.playerId && card.roleTag) {
      roleByPlayer.set(card.playerId, card.roleTag);
    }
  }

  const fbByPlayer = new Map<string, number>();
  const fdByPlayer = new Map<string, number>();
  if (snapshot.snd?.rounds) {
    for (const r of snapshot.snd.rounds) {
      if (r.firstBlood?.killerId) {
        fbByPlayer.set(r.firstBlood.killerId, (fbByPlayer.get(r.firstBlood.killerId) ?? 0) + 1);
      }
      if (r.firstBlood?.victimId) {
        fdByPlayer.set(r.firstBlood.victimId, (fdByPlayer.get(r.firstBlood.victimId) ?? 0) + 1);
      }
    }
  }

  // Deduplicate players by player_uid so UNIQUE(match_id, player_uid) can never collide
  const seenPlayerUids = new Set<string>();
  const players: MatchPlayerRow[] = [];
  const playerWeapons: MatchPlayerWeaponRow[] = [];

  for (const p of replay.players) {
    if (p.isSpectator) continue;
    const uid = String(p.id || "").trim();
    if (!uid || seenPlayerUids.has(uid)) continue;
    seenPlayerUids.add(uid);

    const gf = gfByPlayer.get(uid);
    const rt = ratingByPlayer.get(uid);
    const loadout = pickPrimaryLoadout(replay.loadoutPresets, uid);
    const shotsFired = replay.ammoShotsFired?.[uid] ?? 0;
    const shotsHit = gf?.shotsHit ?? 0;
    const headshots = gf?.headshots ?? 0;
    const hsPct = gf ? round2(gf.headshotPct) : shotsHit > 0 ? round2((headshots / shotsHit) * 100) : 0;

    players.push({
      match_id: matchId,
      team_id: teamId,
      player_uid: uid,
      ign: (p.ign ?? "").replace(/\u00a0/g, " ").trim() || uid,
      team_slot: p.team === 1 ? 1 : 0,
      is_bot: Boolean(p.isBot),
      is_spectator: false,
      is_pov: Boolean(p.isPov || replay.meta.povPlayerIds.includes(uid)),
      kills: Math.round(p.stats.kills ?? gf?.kills ?? 0),
      deaths: Math.round(p.stats.deaths ?? gf?.deaths ?? 0),
      assists: Math.round(p.stats.assists ?? gf?.assists ?? 0),
      score: Math.round(p.stats.score ?? 0),
      damage: Math.round(gf?.damage ?? p.stats.damage ?? 0),
      objective_ticks: Math.round(p.stats.objectiveTicks ?? 0),
      shots_fired: Math.round(shotsFired),
      shots_hit: Math.round(shotsHit),
      headshots: Math.round(headshots),
      headshot_pct: Math.max(0, Math.min(100, hsPct)),
      headshot_kill_pct: Math.max(0, Math.min(100, round2(gf?.headshotKillPct ?? 0))),
      avg_ttk_ms: intOrNull(gf?.avgTtkMs),
      first_bloods: fbByPlayer.get(uid) ?? 0,
      first_deaths: fdByPlayer.get(uid) ?? 0,
      trades_made: Math.round(gf?.trades ?? 0),
      trades_missed: Math.round(gf?.whyYouDied?.mateNearDidntTrade ?? 0),
      untraded_deaths: Math.round(gf?.untradedIsolatedDeaths ?? 0),
      no_gun_deaths: Math.round(gf?.noGunDeaths ?? 0),
      match_rating: rt ? round3(rt.rating) : null,
      role_tag: roleByPlayer.get(uid) ?? null,
      slides: Math.round(p.movement?.slides ?? gf?.slides ?? 0),
      jumps: Math.round(p.movement?.jumps ?? gf?.jumps ?? 0),
      crouches: Math.round(p.movement?.crouches ?? gf?.crouches ?? 0),
      prones: Math.round(p.movement?.prones ?? gf?.prones ?? 0),
      mantles: Math.round(p.movement?.mantles ?? gf?.mantles ?? 0),
      distance_m: round2(p.movement?.distanceM ?? gf?.distanceM ?? 0),
      max_speed_ms: round2(p.movement?.maxSpeedMs ?? 0),
      primary_weapon_id: intOrNull(loadout?.primaryId ?? p.weaponLoadouts?.[0]),
      attachment_ids: (loadout?.attachmentIds ?? []).filter((n) => Number.isFinite(n)).map((n) => Math.round(n)),
      secondary_weapon_id: intOrNull(loadout?.secondaryId),
      lethal_id: intOrNull(loadout?.lethalId),
      tactical_id: intOrNull(loadout?.tacticalId),
      perk_ids: (loadout?.perkIds ?? []).filter((n) => Number.isFinite(n)).map((n) => Math.round(n)),
      operator_skill_id: intOrNull(p.equippedOperatorSkillId),
      scorestreak_ids: (p.equippedScorestreaks ?? []).filter((n) => Number.isFinite(n)).map((n) => Math.round(n)),
      device_model: p.profile?.deviceModel?.trim() || null,
      os_version: p.profile?.osVersion?.trim() || null,
      gpu: p.profile?.gpu?.trim() || null,
      isp_carrier: p.profile?.ispCarrier?.trim() || null,
      network_type: p.profile?.networkType?.trim() || null,
      account_bind: p.profile?.accountBind || null,
      clan: (p.profile?.clan ?? p.clan)?.trim() || null,
      mp_rank_points: intOrNull(p.profile?.mpRankPoints),
      min_ping_ms: intOrNull(p.profile?.minPingMs),
      avg_ping_ms: intOrNull(p.profile?.avgPingMs),
      max_ping_ms: intOrNull(p.profile?.maxPingMs),
    });

    if (gf?.perWeaponStats) {
      const seenWeaponIds = new Set<number>();
      for (const w of gf.perWeaponStats) {
        if (!Number.isFinite(w.weaponId) || w.weaponId <= 0) continue;
        const wid = Math.round(w.weaponId);
        if (seenWeaponIds.has(wid)) continue;
        seenWeaponIds.add(wid);
        const wHsPct = w.shotsHit > 0 ? round2((w.headshots / w.shotsHit) * 100) : 0;
        const resolvedName = w.name?.trim() || lookupWeapon(wid).name || null;
        playerWeapons.push({
          match_id: matchId,
          team_id: teamId,
          player_uid: uid,
          weapon_id: wid,
          weapon_name: resolvedName,
          kills: Math.round(w.kills ?? 0),
          shots_hit: Math.round(w.shotsHit ?? 0),
          headshots: Math.round(w.headshots ?? 0),
          headshot_pct: Math.max(0, Math.min(100, wHsPct)),
          damage: Math.round(w.weaponDamage ?? 0),
        });
      }
    }
  }

  // Deduplicate rounds by round_index
  const seenRoundIdx = new Set<number>();
  const rounds: MatchRoundRow[] = [];
  for (const r of replay.rounds) {
    const idx = Math.round(r.index);
    if (seenRoundIdx.has(idx)) continue;
    seenRoundIdx.add(idx);
    rounds.push({
      match_id: matchId,
      team_id: teamId,
      round_index: idx,
      label: r.label,
      start_ms: Math.max(0, Math.round(r.startMs)),
      unlock_ms: intOrNull(r.unlockMs),
      end_ms: Math.max(0, Math.round(r.endMs)),
      hill_index: intOrNull(r.hillIndex),
      atk_team: r.atkTeam === 1 ? 1 : r.atkTeam === 0 ? 0 : null,
      winner_team: r.winnerTeam === 1 ? 1 : r.winnerTeam === 0 ? 0 : null,
      outcome: r.outcome ?? null,
      score_after_t0: intOrNull(r.scoreAfter?.[0]),
      score_after_t1: intOrNull(r.scoreAfter?.[1]),
      lives_left_t0: intOrNull(r.livesRemaining?.[0]),
      lives_left_t1: intOrNull(r.livesRemaining?.[1]),
      hill_x: finiteOrNull(r.hillCentroid?.x),
      hill_z: finiteOrNull(r.hillCentroid?.z),
    });
  }

  // Map death reasons from gunfight analysis by (victimId, tMs)
  const deathReasonByKey = new Map<string, string>();
  for (const gf of snapshot.gunfights.players) {
    for (const clip of gf.deathClips ?? []) {
      deathReasonByKey.set(`${gf.playerId}:${Math.round(clip.tMs)}`, clip.reason);
    }
  }

  // Store discrete tactical & combat events (keep high-volume raw body-shot spam compact:
  // store all non-damage events + headshot damage hits)
  const events: MatchEventRow[] = [];
  const shouldStoreEvent = (e: ReplayEvent): boolean => {
    if (e.type !== "damage") return true;
    return e.data?.headshot === true || e.data?.hitboxZone === 1;
  };

  for (const e of replay.events) {
    if (!shouldStoreEvent(e)) continue;
    const tMs = Math.max(0, Math.round(e.tMs));
    const isHeadshot = e.data?.headshot === true || e.data?.hitboxZone === 1;
    const victimKey = e.targetId ? `${e.targetId}:${tMs}` : "";
    const deathReason =
      e.type === "kill" || e.type === "death"
        ? (deathReasonByKey.get(victimKey) ??
          (typeof e.data?.deathReason === "string" ? e.data.deathReason : null))
        : null;

    events.push({
      match_id: matchId,
      team_id: teamId,
      t_ms: tMs,
      round_index: findRoundIndex(tMs, replay.rounds),
      event_type: e.type,
      actor_uid: e.actorId ?? null,
      target_uid: e.targetId ?? null,
      team_slot: e.team === 1 ? 1 : e.team === 0 ? 0 : null,
      weapon_id: intOrNull(e.weaponId),
      is_headshot: isHeadshot,
      damage_amount: intOrNull(e.data?.damage),
      distance_m: finiteOrNull(e.data?.distanceM),
      death_reason: deathReason,
      x: finiteOrNull(e.x),
      y: finiteOrNull(e.y),
      z: finiteOrNull(e.z),
      data_json: e.data ? (e.data as Record<string, unknown>) : null,
    });
  }

  return { players, playerWeapons, rounds, events };
}
