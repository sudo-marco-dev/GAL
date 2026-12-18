import {
  analyzeCoaching,
  analyzeControl,
  analyzeGunfights,
  analyzeHardpoint,
  analyzeMapControl,
  analyzeMatchDebrief,
  analyzeMatchRating,
  analyzeSnD,
  analyzeSpawnRelay,
  analyzeUtility,
  shouldIncludeBots,
  type CoachingAnalysis,
  type ControlAnalysis,
  type GunfightAnalysis,
  type HardpointAnalysis,
  type MapControlAnalysis,
  type MatchDebrief,
  type MatchRatingAnalysis,
  type SnDAnalysis,
  type SpawnRelayAnalysis,
  type UtilityAnalysis,
} from "@codm/analytics";
import type { MatchReplayV1, TeamId } from "@codm/replay-parser";
import type { AppDatabase, ReplayQueryFilter } from "../db.js";
import type { CachedReplayAnalyticsV1, ReplaySummary } from "../types.js";

export const ANALYTICS_CACHE_SCHEMA_VERSION = 6;

export function hasHumanPlayer(replay: MatchReplayV1): boolean {
  return replay.players.some((p) => !p.isSpectator && !p.isBot);
}

export function resolveReplayFocusTeam(replay: MatchReplayV1): TeamId {
  for (const id of replay.meta.povPlayerIds) {
    const p = replay.players.find((pl) => pl.id === id);
    if (p && !p.isSpectator) return p.team;
  }
  const pov = replay.players.find((pl) => pl.isPov && !pl.isSpectator);
  return pov?.team ?? 0;
}

export function computeReplayAnalyticsSnapshot(replay: MatchReplayV1): CachedReplayAnalyticsV1 {
  const focusTeam = resolveReplayFocusTeam(replay);
  const includeBots = shouldIncludeBots(replay, undefined);
  const gunfights: GunfightAnalysis = analyzeGunfights(replay, { includeBots });
  const coaching: CoachingAnalysis = analyzeCoaching(replay, { includeBots });
  const rating: MatchRatingAnalysis = analyzeMatchRating(replay, { includeBots });
  const mapControl: MapControlAnalysis = analyzeMapControl(replay, {
    focusTeam,
    includeBots,
  });
  const utility: UtilityAnalysis = analyzeUtility(replay, { includeBots });
  const spawnRelay: SpawnRelayAnalysis | undefined =
    replay.meta.mode === "hardpoint"
      ? analyzeSpawnRelay(replay, { includeBots })
      : undefined;

  let hardpoint: HardpointAnalysis | undefined;
  let snd: SnDAnalysis | undefined;
  let control: ControlAnalysis | undefined;

  if (replay.meta.mode === "hardpoint") {
    hardpoint = analyzeHardpoint(replay, { includeBots });
  } else if (replay.meta.mode === "snd") {
    snd = analyzeSnD(replay, { includeBots });
  } else if (replay.meta.mode === "control") {
    control = analyzeControl(replay, { includeBots });
  }

  const debrief: MatchDebrief = analyzeMatchDebrief(replay, {
    focusTeam,
    includeBots,
  });

  return {
    schemaVersion: ANALYTICS_CACHE_SCHEMA_VERSION,
    hasHuman: hasHumanPlayer(replay),
    includeBots,
    focusTeam,
    objectiveTicksByPlayer: Object.fromEntries(
      replay.players.map((p) => [p.id, p.stats.objectiveTicks]),
    ),
    gunfights,
    coaching,
    rating,
    mapControl,
    utility,
    ...(spawnRelay ? { spawnRelay } : {}),
    ...(hardpoint ? { hardpoint } : {}),
    ...(snd ? { snd } : {}),
    ...(control ? { control } : {}),
    debrief,
  };
}

export interface SnapshotQueryItem {
  id: string;
  summary: ReplaySummary;
  snapshot: CachedReplayAnalyticsV1;
}

export function getOrComputeReplaySnapshot(
  db: AppDatabase,
  replayId: string,
): CachedReplayAnalyticsV1 | null {
  const existing = db.getReplayAnalyticsCache(replayId, ANALYTICS_CACHE_SCHEMA_VERSION);
  if (existing) return existing;

  const full = db.getReplayFullById(replayId);
  if (!full) return null;

  const snapshot = computeReplayAnalyticsSnapshot(full.replay);
  db.upsertReplayAnalyticsCache(replayId, ANALYTICS_CACHE_SCHEMA_VERSION, snapshot.hasHuman, snapshot);
  return snapshot;
}

export function queryCachedSnapshots(
  db: AppDatabase,
  filter: ReplayQueryFilter,
): SnapshotQueryItem[] {
  const rows = db.queryReplaysWithAnalyticsCache(filter, ANALYTICS_CACHE_SCHEMA_VERSION);
  const out: SnapshotQueryItem[] = [];

  for (const row of rows) {
    let snapshot = row.snapshot;
    if (!snapshot) {
      const full = db.getReplayFullById(row.id);
      if (!full) continue;
      snapshot = computeReplayAnalyticsSnapshot(full.replay);
      db.upsertReplayAnalyticsCache(
        row.id,
        ANALYTICS_CACHE_SCHEMA_VERSION,
        snapshot.hasHuman,
        snapshot,
      );
    }
    if (filter.requireHuman && !snapshot.hasHuman) {
      continue;
    }
    out.push({
      id: row.id,
      summary: row.summary,
      snapshot,
    });
  }

  return out;
}

export class ServerResponseCache {
  private readonly maxEntries: number;
  private readonly store = new Map<string, unknown>();

  constructor(maxEntries = 128) {
    this.maxEntries = maxEntries;
  }

  public getOrCompute<T>(key: string, compute: () => T): T {
    if (this.store.has(key)) {
      const hit = this.store.get(key) as T;
      // Refresh LRU recency
      this.store.delete(key);
      this.store.set(key, hit);
      return hit;
    }

    const value = compute();
    if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, value);
    return value;
  }

  public clear(): void {
    this.store.clear();
  }
}
