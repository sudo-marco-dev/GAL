import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AffineMatrix, PixelPoint2D, WorldPoint2D } from "@codm/analytics";
import { getEquivalentMapIds } from "@codm/maps";
import {
  classifyReplayQuality,
  isReplayEffectivelyFlagged,
  lookupMap,
  type GameMode,
  type MatchReplayV1,
  type ReplayFlagOverride,
  type ReplayQualityFlag,
  type ReplayRegion,
  type TeamId,
} from "@codm/replay-parser";
import { deleteCrepFile, loadCrepFile, saveCrepToPath } from "./services/crep-store.js";
import type {
  AnnotationRecord,
  CachedReplayAnalyticsV1,
  CalloutRecord,
  KnownPlayerRecord,
  MapCalibrationRecord,
  MapCalibrationTransform,
  MentalLogRecord,
  ObjectiveMetricKey,
  ObjectiveRecord,
  PerspectiveSettings,
  PlayerAliasRecord,
  ReplayPovRecord,
  ReplayRowMeta,
  ReplaySummary,
  ScrimRecord,
  SessionReviewRecord,
  StratRecord,
  TeamRosterRecord,
} from "./types.js";

export interface ReplayQueryFilter {
  scrimId?: string;
  teamTag?: string;
  rosterId?: string;
  focusPlayerId?: string;
  mode?: string;
  roomType?: "custom" | "ranked" | "training" | "all";
  mapId?: number;
  fromMs?: number;
  toMs?: number;
  opponent?: string;
  includeTraining?: boolean;
  includeFlagged?: boolean;
  onlyFlagged?: boolean;
  requireHuman?: boolean;
  limit?: number;
}

interface RawScrimRow {
  id: string;
  name: string;
  opponent: string | null;
  team_tag?: string | null;
  played_at: number | null;
  notes: string | null;
  created_at: number;
}

interface RawReplayRow {
  id: string;
  sha256: string;
  filename: string;
  raw_path: string;
  crep_path?: string | null;
  region: string;
  package_name: string | null;
  match_session_id: string;
  recorded_at: number;
  map_id: number;
  map_name: string;
  mode: string;
  room_type?: string | null;
  duration_ms: number;
  score_team0: number;
  score_team1: number;
  scrim_id: string | null;
  team_tag?: string | null;
  notes: string | null;
  quality_flags_json?: string | null;
  flag_override?: string | null;
  is_flagged_effective?: number | null;
  parsed_json: string;
  summary_json: string;
  created_at: number;
}

interface RawReplayPovRow {
  id: string;
  replay_id: string;
  sha256: string;
  pov_player_id: string | null;
  raw_path: string;
  created_at: number;
}

interface RawPlayerAliasRow {
  id: string;
  player_key: string;
  alias: string;
  canonical_name: string | null;
  team_tag: string | null;
  notes: string | null;
  created_at: number;
}

interface RawMapCalibrationRow {
  map_id: string;
  mode: string;
  world_to_pixel_json: string;
  reflect_z: number;
  p1_json: string | null;
  p2_json: string | null;
  w1_json: string | null;
  w2_json: string | null;
  image_filename: string | null;
  notes: string | null;
  transform_json?: string | null;
  updated_at: number;
}

interface RawAnnotationRow {
  id: string;
  replay_id: string;
  round_label: string | null;
  t_ms: number | null;
  kind: string;
  geometry_json: string;
  label: string | null;
  color: string | null;
  created_at: number;
}

interface RawObjectiveRow {
  id: string;
  title: string;
  metric_key: string;
  target_value: number;
  comparator: string;
  scope_mode: string;
  notes: string | null;
  active: number;
  created_at: number;
}

interface RawStratRow {
  id: string;
  map_id: string;
  mode: string;
  title: string;
  side: string | null;
  tags_json: string;
  strokes_json: string;
  notes: string | null;
  updated_at: number;
}

interface RawCalloutRow {
  id: string;
  map_id: string;
  name: string;
  x: number;
  z: number;
  color: string | null;
  created_at: number;
}

interface RawMentalLogRow {
  id: string;
  logged_date: string;
  energy: number;
  sleep: number;
  stress: number;
  mood: number;
  notes: string | null;
  created_at: number;
}

interface RawSessionReviewRow {
  id: string;
  session_key: string;
  scrim_id: string | null;
  reviewer_name: string;
  focus_player_id: string | null;
  stars: number;
  comms: number;
  teamwork: number;
  mental: number;
  aim: number;
  notes: string | null;
  created_at: number;
  updated_at: number;
}

function resolveDisplayMapName(
  mapId: number,
  storedName: string,
  customNames?: Map<number, string>,
): string {
  const custom = customNames?.get(mapId);
  if (custom && custom.trim()) {
    return custom.trim();
  }
  const entry = lookupMap(mapId);
  if (!entry.displayName.startsWith("Map #")) {
    return entry.displayName;
  }
  return storedName;
}

function inferRoomTypeFromReplayMeta(meta: { mode?: string; roomType?: string; playlistTag?: number; hasRules?: boolean }): "custom" | "ranked" | "training" {
  if (meta.roomType === "custom" || meta.roomType === "ranked" || meta.roomType === "training") {
    return meta.roomType;
  }
  if (meta.mode === "training" || meta.playlistTag === 106101) return "training";
  if (meta.hasRules || meta.playlistTag === 200101 || meta.playlistTag === 201101 || meta.playlistTag === 210001) {
    return "custom";
  }
  if (meta.playlistTag === 400002 || meta.playlistTag === 400008 || meta.playlistTag === 400032) {
    return "ranked";
  }
  return "custom";
}

function parseQualityFlagsJson(raw?: string | null): ReplayQualityFlag[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr.filter((v): v is ReplayQualityFlag => typeof v === "string")) : [];
  } catch {
    return [];
  }
}

function normalizeFlagOverride(raw?: string | null): ReplayFlagOverride | null {
  return raw === "keep" || raw === "flagged" ? raw : null;
}

function hydrateSummary(
  rawJson: string,
  mapId: number,
  rowRoomType?: string | null,
  rowTeamTag?: string | null,
  customNames?: Map<number, string>,
  rowQualityFlagsJson?: string | null,
  rowFlagOverride?: string | null,
): ReplaySummary {
  const s = JSON.parse(rawJson) as ReplaySummary;
  const rt =
    s.roomType ??
    (rowRoomType === "custom" || rowRoomType === "ranked" || rowRoomType === "training"
      ? rowRoomType
      : inferRoomTypeFromReplayMeta({ mode: s.mode }));
  const teamTag = rowTeamTag !== undefined ? rowTeamTag : (s.teamTag ?? null);
  const qualityFlags =
    rowQualityFlagsJson !== undefined && rowQualityFlagsJson !== null
      ? parseQualityFlagsJson(rowQualityFlagsJson)
      : (s.qualityFlags ?? []);
  const flagOverride =
    rowFlagOverride !== undefined
      ? normalizeFlagOverride(rowFlagOverride)
      : normalizeFlagOverride(s.flagOverride ?? null);
  return {
    ...s,
    mapName: resolveDisplayMapName(mapId, s.mapName, customNames),
    roomType: rt,
    teamTag,
    qualityFlags,
    flagOverride,
    isFlagged: isReplayEffectivelyFlagged(qualityFlags, flagOverride),
  };
}

function hydrateReplay(
  rawJson: string,
  customNames?: Map<number, string>,
  crepPath?: string | null,
): MatchReplayV1 {
  const r =
    crepPath && fs.existsSync(crepPath)
      ? loadCrepFile(crepPath)
      : (JSON.parse(rawJson) as MatchReplayV1);
  const resolved = resolveDisplayMapName(r.meta.mapId, r.meta.mapName, customNames);
  const rt = r.meta.roomType ?? inferRoomTypeFromReplayMeta(r.meta);
  if (resolved !== r.meta.mapName || rt !== r.meta.roomType) {
    return { ...r, meta: { ...r.meta, mapName: resolved, roomType: rt } };
  }
  return r;
}

function mapScrimRow(row: RawScrimRow): ScrimRecord {
  return {
    id: row.id,
    name: row.name,
    opponent: row.opponent,
    teamTag: row.team_tag ?? null,
    playedAt: row.played_at,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

function mapReplayMetaRow(row: RawReplayRow, customNames?: Map<number, string>): ReplayRowMeta {
  const qualityFlags = parseQualityFlagsJson(row.quality_flags_json);
  const flagOverride = normalizeFlagOverride(row.flag_override);
  return {
    id: row.id,
    sha256: row.sha256,
    filename: row.filename,
    rawPath: row.raw_path,
    crepPath: row.crep_path ?? null,
    region: row.region as ReplayRegion,
    packageName: row.package_name,
    matchSessionId: row.match_session_id,
    recordedAt: row.recorded_at,
    mapId: row.map_id,
    mapName: resolveDisplayMapName(row.map_id, row.map_name, customNames),
    mode: row.mode as GameMode,
    roomType:
      row.room_type === "custom" || row.room_type === "ranked" || row.room_type === "training"
        ? row.room_type
        : row.mode === "training"
          ? "training"
          : "custom",
    durationMs: row.duration_ms,
    scoreTeam0: row.score_team0,
    scoreTeam1: row.score_team1,
    scrimId: row.scrim_id,
    teamTag: row.team_tag ?? null,
    notes: row.notes,
    qualityFlags,
    flagOverride,
    isFlagged:
      row.is_flagged_effective !== undefined && row.is_flagged_effective !== null
        ? Boolean(row.is_flagged_effective)
        : isReplayEffectivelyFlagged(qualityFlags, flagOverride),
    createdAt: row.created_at,
  };
}

function mapReplayPovRow(row: RawReplayPovRow): ReplayPovRecord {
  return {
    id: row.id,
    replayId: row.replay_id,
    sha256: row.sha256,
    povPlayerId: row.pov_player_id,
    rawPath: row.raw_path,
    createdAt: row.created_at,
  };
}

function mapPlayerAliasRow(row: RawPlayerAliasRow): PlayerAliasRecord {
  return {
    id: row.id,
    playerKey: row.player_key,
    alias: row.alias,
    canonicalName: row.canonical_name,
    teamTag: row.team_tag,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

function mapCalibrationRow(row: RawMapCalibrationRow): MapCalibrationRecord {
  return {
    mapId: row.map_id,
    mode:
      row.mode === "local_image" ||
      row.mode === "blueprint" ||
      row.mode === "tactical" ||
      row.mode === "ingame"
        ? row.mode
        : "svg",
    worldToPixel: JSON.parse(row.world_to_pixel_json) as AffineMatrix,
    reflectZ: Boolean(row.reflect_z),
    p1: row.p1_json ? (JSON.parse(row.p1_json) as PixelPoint2D) : null,
    p2: row.p2_json ? (JSON.parse(row.p2_json) as PixelPoint2D) : null,
    w1: row.w1_json ? (JSON.parse(row.w1_json) as WorldPoint2D) : null,
    w2: row.w2_json ? (JSON.parse(row.w2_json) as WorldPoint2D) : null,
    imageFilename: row.image_filename,
    notes: row.notes,
    transform: row.transform_json ? (JSON.parse(row.transform_json) as MapCalibrationTransform) : null,
    updatedAt: row.updated_at,
  };
}

function mapAnnotationRow(row: RawAnnotationRow): AnnotationRecord {
  return {
    id: row.id,
    replayId: row.replay_id,
    roundLabel: row.round_label,
    tMs: row.t_ms,
    kind: row.kind,
    geometry: JSON.parse(row.geometry_json) as unknown,
    label: row.label,
    color: row.color,
    createdAt: row.created_at,
  };
}

function mapObjectiveRow(row: RawObjectiveRow): ObjectiveRecord {
  return {
    id: row.id,
    title: row.title,
    metricKey: row.metric_key as ObjectiveMetricKey,
    targetValue: row.target_value,
    comparator: row.comparator === "gte" ? "gte" : "lte",
    scopeMode: (row.scope_mode as ObjectiveRecord["scopeMode"]) || "all",
    notes: row.notes,
    active: Boolean(row.active),
    createdAt: row.created_at,
  };
}

function mapStratRow(row: RawStratRow): StratRecord {
  return {
    id: row.id,
    mapId: row.map_id,
    mode: row.mode,
    title: row.title,
    side: row.side,
    tags: JSON.parse(row.tags_json) as string[],
    strokes: JSON.parse(row.strokes_json) as unknown[],
    notes: row.notes,
    updatedAt: row.updated_at,
  };
}

function mapCalloutRow(row: RawCalloutRow): CalloutRecord {
  return {
    id: row.id,
    mapId: row.map_id,
    name: row.name,
    x: row.x,
    z: row.z,
    color: row.color,
    createdAt: row.created_at,
  };
}

function mapMentalLogRow(row: RawMentalLogRow): MentalLogRecord {
  return {
    id: row.id,
    loggedDate: row.logged_date,
    energy: row.energy,
    sleep: row.sleep,
    stress: row.stress,
    mood: row.mood,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

function mapSessionReviewRow(row: RawSessionReviewRow): SessionReviewRecord {
  return {
    id: row.id,
    sessionKey: row.session_key,
    scrimId: row.scrim_id,
    reviewerName: row.reviewer_name,
    focusPlayerId: row.focus_player_id,
    stars: row.stars,
    comms: row.comms,
    teamwork: row.teamwork,
    mental: row.mental,
    aim: row.aim,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class AppDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;
  private closed = false;
  private mutationVersion = 1;
  private mapNamesCache: Map<number, string> | null = null;
  private rostersCache: TeamRosterRecord[] | null = null;
  private perspectiveCache: PerspectiveSettings | null = null;

  public getMutationVersion(): number {
    return this.mutationVersion;
  }

  private bumpMutationVersion(): void {
    this.mutationVersion += 1;
    this.mapNamesCache = null;
    this.rostersCache = null;
    this.perspectiveCache = null;
  }

  constructor(dbPath = path.resolve(process.cwd(), "data", "codm-analytics.db")) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath, {
      enableForeignKeyConstraints: true,
    });
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS scrims (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        opponent TEXT,
        played_at INTEGER,
        notes TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS replays (
        id TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL UNIQUE,
        filename TEXT NOT NULL,
        raw_path TEXT NOT NULL,
        crep_path TEXT,
        region TEXT NOT NULL,
        package_name TEXT,
        match_session_id TEXT NOT NULL,
        recorded_at INTEGER NOT NULL,
        map_id INTEGER NOT NULL,
        map_name TEXT NOT NULL,
        mode TEXT NOT NULL,
        room_type TEXT NOT NULL DEFAULT 'custom',
        duration_ms INTEGER NOT NULL,
        score_team0 INTEGER NOT NULL,
        score_team1 INTEGER NOT NULL,
        scrim_id TEXT REFERENCES scrims(id) ON DELETE SET NULL,
        notes TEXT,
        parsed_json TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_replays_scrim ON replays(scrim_id);
      CREATE INDEX IF NOT EXISTS idx_replays_mode ON replays(mode);
      CREATE INDEX IF NOT EXISTS idx_replays_map_id ON replays(map_id);
      CREATE INDEX IF NOT EXISTS idx_replays_recorded_at ON replays(recorded_at);

      CREATE TABLE IF NOT EXISTS replay_povs (
        id TEXT PRIMARY KEY,
        replay_id TEXT NOT NULL REFERENCES replays(id) ON DELETE CASCADE,
        sha256 TEXT NOT NULL,
        pov_player_id TEXT,
        raw_path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(replay_id, sha256)
      );

      CREATE INDEX IF NOT EXISTS idx_replay_povs_sha ON replay_povs(sha256);

      CREATE TABLE IF NOT EXISTS player_aliases (
        id TEXT PRIMARY KEY,
        player_key TEXT NOT NULL UNIQUE,
        alias TEXT NOT NULL,
        canonical_name TEXT,
        team_tag TEXT,
        notes TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS map_calibrations (
        map_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        world_to_pixel_json TEXT NOT NULL,
        reflect_z INTEGER NOT NULL DEFAULT 1,
        p1_json TEXT,
        p2_json TEXT,
        w1_json TEXT,
        w2_json TEXT,
        image_filename TEXT,
        notes TEXT,
        transform_json TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        replay_id TEXT NOT NULL REFERENCES replays(id) ON DELETE CASCADE,
        round_label TEXT,
        t_ms INTEGER,
        kind TEXT NOT NULL DEFAULT 'stroke',
        geometry_json TEXT NOT NULL,
        label TEXT,
        color TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_annotations_replay ON annotations(replay_id);

      CREATE TABLE IF NOT EXISTS objectives (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        metric_key TEXT NOT NULL,
        target_value REAL NOT NULL,
        comparator TEXT NOT NULL,
        scope_mode TEXT NOT NULL DEFAULT 'all',
        notes TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS strats (
        id TEXT PRIMARY KEY,
        map_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'hardpoint',
        title TEXT NOT NULL,
        side TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        strokes_json TEXT NOT NULL DEFAULT '[]',
        notes TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS callouts (
        id TEXT PRIMARY KEY,
        map_id TEXT NOT NULL,
        name TEXT NOT NULL,
        x REAL NOT NULL,
        z REAL NOT NULL,
        color TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mental_logs (
        id TEXT PRIMARY KEY,
        logged_date TEXT NOT NULL UNIQUE,
        energy INTEGER NOT NULL,
        sleep INTEGER NOT NULL,
        stress INTEGER NOT NULL,
        mood INTEGER NOT NULL,
        notes TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS replay_analytics_cache (
        replay_id TEXT PRIMARY KEY REFERENCES replays(id) ON DELETE CASCADE,
        schema_version INTEGER NOT NULL,
        has_human INTEGER NOT NULL DEFAULT 1,
        analytics_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_rosters (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        anchor_player_id TEXT,
        member_ids_json TEXT NOT NULL DEFAULT '[]',
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS map_names (
        map_id INTEGER PRIMARY KEY,
        display_name TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_reviews (
        id TEXT PRIMARY KEY,
        session_key TEXT NOT NULL,
        scrim_id TEXT,
        reviewer_name TEXT NOT NULL,
        focus_player_id TEXT,
        stars INTEGER NOT NULL,
        comms INTEGER NOT NULL,
        teamwork INTEGER NOT NULL,
        mental INTEGER NOT NULL,
        aim INTEGER NOT NULL,
        notes TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_session_reviews_key ON session_reviews(session_key);
    `);

    // Backwards-compatible migration for existing SQLite databases
    try {
      this.db.exec("ALTER TABLE map_calibrations ADD COLUMN transform_json TEXT");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec("ALTER TABLE replays ADD COLUMN room_type TEXT NOT NULL DEFAULT 'custom'");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_replays_room_type ON replays(room_type)");
    } catch {
      // Index exists
    }
    try {
      this.db.exec("ALTER TABLE scrims ADD COLUMN team_tag TEXT");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec("ALTER TABLE replays ADD COLUMN team_tag TEXT");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_scrims_team_tag ON scrims(team_tag)");
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_replays_team_tag ON replays(team_tag)");
    } catch {
      // Indexes exist
    }
    try {
      this.db.exec("ALTER TABLE replays ADD COLUMN crep_path TEXT");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec("ALTER TABLE replays ADD COLUMN quality_flags_json TEXT NOT NULL DEFAULT '[]'");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec("ALTER TABLE replays ADD COLUMN flag_override TEXT");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec("ALTER TABLE replays ADD COLUMN is_flagged_effective INTEGER NOT NULL DEFAULT 0");
    } catch {
      // Column already exists
    }
    try {
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_replays_flagged_recorded ON replays(is_flagged_effective, recorded_at)",
      );
    } catch {
      // Index exists
    }

    // Backfill quality flags for existing local SQLite rows on startup
    const existingRows = this.db
      .prepare(
        "SELECT id, map_id, mode, room_type, duration_ms, score_team0, score_team1, quality_flags_json, flag_override, is_flagged_effective, summary_json FROM replays",
      )
      .all() as Array<{
      id: string;
      map_id: number;
      mode: string;
      room_type?: string | null;
      duration_ms: number;
      score_team0: number;
      score_team1: number;
      quality_flags_json?: string | null;
      flag_override?: string | null;
      is_flagged_effective?: number | null;
      summary_json: string;
    }>;
    if (existingRows.length > 0) {
      const updStmt = this.db.prepare(
        "UPDATE replays SET quality_flags_json = ?, is_flagged_effective = ?, summary_json = ? WHERE id = ?",
      );
      for (const row of existingRows) {
        let s: ReplaySummary;
        try {
          s = JSON.parse(row.summary_json) as ReplaySummary;
        } catch {
          continue;
        }
        const computed = classifyReplayQuality({
          mapId: row.map_id,
          mode: row.mode as GameMode,
          roomType:
            row.room_type === "custom" || row.room_type === "ranked" || row.room_type === "training"
              ? row.room_type
              : undefined,
          durationMs: row.duration_ms,
          liveStartMs: s.liveStartMs,
          finalScore: [row.score_team0, row.score_team1],
          scoreLimit: s.scoreLimit,
          timeLimitSec: s.timeLimitSec,
          players: s.players ?? [],
        }).qualityFlags;
        const override = normalizeFlagOverride(row.flag_override);
        const eff = isReplayEffectivelyFlagged(computed, override) ? 1 : 0;
        const nextJson = JSON.stringify(computed);
        if (nextJson !== (row.quality_flags_json ?? "[]") || eff !== Number(row.is_flagged_effective ?? 0)) {
          updStmt.run(
            nextJson,
            eff,
            JSON.stringify({ ...s, qualityFlags: computed, flagOverride: override, isFlagged: eff === 1 }),
            row.id,
          );
        }
      }
    }
  }

  public isReady(): boolean {
    if (this.closed) return false;
    const row = this.db.prepare("SELECT 1 AS ok").get() as { ok: number } | undefined;
    return row?.ok === 1;
  }

  public close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }

  // --- Scrims ---

  public listScrims(teamTag?: string): ScrimRecord[] {
    const rows = (
      teamTag
        ? this.db
            .prepare(
              "SELECT id, name, opponent, team_tag, played_at, notes, created_at FROM scrims WHERE team_tag = ? ORDER BY COALESCE(played_at, created_at) DESC, created_at DESC",
            )
            .all(teamTag)
        : this.db
            .prepare(
              "SELECT id, name, opponent, team_tag, played_at, notes, created_at FROM scrims ORDER BY COALESCE(played_at, created_at) DESC, created_at DESC",
            )
            .all()
    ) as unknown as RawScrimRow[];
    return rows.map(mapScrimRow);
  }

  public getScrimById(id: string): ScrimRecord | null {
    const row = this.db
      .prepare("SELECT id, name, opponent, team_tag, played_at, notes, created_at FROM scrims WHERE id = ?")
      .get(id) as unknown as RawScrimRow | undefined;
    return row ? mapScrimRow(row) : null;
  }

  public insertScrim(scrim: ScrimRecord): ScrimRecord {
    this.db
      .prepare(
        "INSERT INTO scrims (id, name, opponent, team_tag, played_at, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        scrim.id,
        scrim.name,
        scrim.opponent,
        scrim.teamTag ?? null,
        scrim.playedAt,
        scrim.notes,
        scrim.createdAt,
      );
    this.bumpMutationVersion();
    return scrim;
  }

  public upsertScrim(scrim: ScrimRecord): void {
    this.db
      .prepare(`
        INSERT INTO scrims (id, name, opponent, team_tag, played_at, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          opponent = excluded.opponent,
          team_tag = COALESCE(excluded.team_tag, scrims.team_tag),
          played_at = excluded.played_at,
          notes = excluded.notes
      `)
      .run(
        scrim.id,
        scrim.name,
        scrim.opponent,
        scrim.teamTag ?? null,
        scrim.playedAt,
        scrim.notes,
        scrim.createdAt,
      );
    this.bumpMutationVersion();
  }

  public updateScrim(
    id: string,
    patch: Partial<{ name: string; opponent: string | null; teamTag: string | null; playedAt: number | null; notes: string | null }>,
  ): ScrimRecord | null {
    const existing = this.getScrimById(id);
    if (!existing) return null;
    const next: ScrimRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name : existing.name,
      opponent: patch.opponent !== undefined ? patch.opponent : existing.opponent,
      teamTag: patch.teamTag !== undefined ? patch.teamTag : (existing.teamTag ?? null),
      playedAt: patch.playedAt !== undefined ? patch.playedAt : existing.playedAt,
      notes: patch.notes !== undefined ? patch.notes : existing.notes,
    };
    this.db
      .prepare("UPDATE scrims SET name = ?, opponent = ?, team_tag = ?, played_at = ?, notes = ? WHERE id = ?")
      .run(next.name, next.opponent, next.teamTag ?? null, next.playedAt, next.notes, id);
    this.bumpMutationVersion();
    return next;
  }

  public deleteScrim(id: string): boolean {
    const res = this.db.prepare("DELETE FROM scrims WHERE id = ?").run(id);
    if (Number(res.changes) > 0) {
      this.bumpMutationVersion();
      return true;
    }
    return false;
  }

  public getMapCustomNames(): Map<number, string> {
    if (this.mapNamesCache) return this.mapNamesCache;
    const rows = this.db
      .prepare("SELECT map_id, display_name FROM map_names")
      .all() as Array<{ map_id: number; display_name: string }>;
    const map = new Map<number, string>();
    for (const r of rows) {
      map.set(r.map_id, r.display_name);
    }
    this.mapNamesCache = map;
    return map;
  }

  public setMapCustomName(mapId: number, displayName: string | null): void {
    const clean = displayName?.trim() ?? "";
    if (!clean) {
      this.db.prepare("DELETE FROM map_names WHERE map_id = ?").run(mapId);
    } else {
      this.db
        .prepare(`
          INSERT INTO map_names (map_id, display_name, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(map_id) DO UPDATE SET
            display_name = excluded.display_name,
            updated_at = excluded.updated_at
        `)
        .run(mapId, clean, Date.now());
    }
    this.bumpMutationVersion();
  }

  public getActivePerspective(): PerspectiveSettings {
    if (this.perspectiveCache) return this.perspectiveCache;
    const row = this.db
      .prepare("SELECT value_json FROM app_settings WHERE key = 'active_perspective'")
      .get() as { value_json: string } | undefined;
    if (!row) {
      this.perspectiveCache = { playerId: null, rosterId: null };
      return this.perspectiveCache;
    }
    try {
      const parsed = JSON.parse(row.value_json) as Partial<PerspectiveSettings>;
      this.perspectiveCache = {
        playerId: typeof parsed.playerId === "string" && parsed.playerId.trim() ? parsed.playerId.trim() : null,
        rosterId: typeof parsed.rosterId === "string" && parsed.rosterId.trim() ? parsed.rosterId.trim() : null,
      };
    } catch {
      this.perspectiveCache = { playerId: null, rosterId: null };
    }
    return this.perspectiveCache;
  }

  public setActivePerspective(next: PerspectiveSettings): PerspectiveSettings {
    const normalized: PerspectiveSettings = {
      playerId: next.playerId?.trim() || null,
      rosterId: next.rosterId?.trim() || null,
    };
    this.db
      .prepare(`
        INSERT INTO app_settings (key, value_json, updated_at)
        VALUES ('active_perspective', ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `)
      .run(JSON.stringify(normalized), Date.now());
    this.bumpMutationVersion();
    return normalized;
  }

  public getJsonSetting<T>(key: string): T | null {
    const row = this.db
      .prepare("SELECT value_json FROM app_settings WHERE key = ?")
      .get(key) as { value_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  }

  public setJsonSetting<T>(key: string, value: T): T {
    this.db
      .prepare(`
        INSERT INTO app_settings (key, value_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_at = excluded.updated_at
      `)
      .run(key, JSON.stringify(value), Date.now());
    this.bumpMutationVersion();
    return value;
  }

  public listJsonSettingsByPrefix<T>(prefix: string): Array<{ key: string; value: T }> {
    const rows = this.db
      .prepare("SELECT key, value_json FROM app_settings WHERE key LIKE ?")
      .all(`${prefix}%`) as Array<{ key: string; value_json: string }>;
    const out: Array<{ key: string; value: T }> = [];
    for (const r of rows) {
      try {
        out.push({ key: r.key, value: JSON.parse(r.value_json) as T });
      } catch {
        // skip corrupted row
      }
    }
    return out;
  }

  public listRosters(): TeamRosterRecord[] {
    if (this.rostersCache) return this.rostersCache;
    const rows = this.db
      .prepare(
        "SELECT id, name, anchor_player_id, member_ids_json, is_default, created_at, updated_at FROM team_rosters ORDER BY is_default DESC, name ASC",
      )
      .all() as Array<{
      id: string;
      name: string;
      anchor_player_id: string | null;
      member_ids_json: string;
      is_default: number;
      created_at: number;
      updated_at: number;
    }>;
    this.rostersCache = rows.map((r) => {
      let memberIds: string[] = [];
      try {
        memberIds = JSON.parse(r.member_ids_json) as string[];
      } catch {
        memberIds = [];
      }
      return {
        id: r.id,
        name: r.name,
        anchorPlayerId: r.anchor_player_id ?? null,
        memberIds: Array.from(new Set(memberIds.filter((id) => typeof id === "string" && id.trim().length > 0))),
        isDefault: r.is_default === 1,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    });
    return this.rostersCache;
  }

  public getRosterById(id: string): TeamRosterRecord | null {
    return this.listRosters().find((r) => r.id === id) ?? null;
  }

  public upsertRoster(roster: {
    id: string;
    name: string;
    anchorPlayerId?: string | null;
    memberIds: string[];
    isDefault?: boolean;
    createdAt?: number;
    updatedAt?: number;
  }): TeamRosterRecord {
    const now = Date.now();
    const existing = this.getRosterById(roster.id);
    const cleanMembers = Array.from(
      new Set(
        [
          ...(roster.anchorPlayerId ? [roster.anchorPlayerId] : []),
          ...roster.memberIds,
        ]
          .map((m) => m.trim())
          .filter(Boolean),
      ),
    );
    const isDefault = roster.isDefault ?? existing?.isDefault ?? false;
    if (isDefault) {
      this.db.prepare("UPDATE team_rosters SET is_default = 0 WHERE id != ?").run(roster.id);
    }
    this.db
      .prepare(`
        INSERT INTO team_rosters (id, name, anchor_player_id, member_ids_json, is_default, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          anchor_player_id = excluded.anchor_player_id,
          member_ids_json = excluded.member_ids_json,
          is_default = excluded.is_default,
          updated_at = excluded.updated_at
      `)
      .run(
        roster.id,
        roster.name.trim(),
        roster.anchorPlayerId?.trim() || null,
        JSON.stringify(cleanMembers),
        isDefault ? 1 : 0,
        roster.createdAt ?? existing?.createdAt ?? now,
        roster.updatedAt ?? now,
      );
    this.bumpMutationVersion();
    return this.getRosterById(roster.id)!;
  }

  public deleteRoster(id: string): boolean {
    const res = this.db.prepare("DELETE FROM team_rosters WHERE id = ?").run(id);
    if (Number(res.changes) > 0) {
      const persp = this.getActivePerspective();
      if (persp.rosterId === id) {
        this.setActivePerspective({ ...persp, rosterId: null });
      } else {
        this.bumpMutationVersion();
      }
      return true;
    }
    return false;
  }

  public listKnownPlayers(): KnownPlayerRecord[] {
    const rows = this.db
      .prepare("SELECT room_type, recorded_at, summary_json FROM replays ORDER BY recorded_at DESC")
      .all() as Array<{ room_type: string | null; recorded_at: number; summary_json: string }>;
    const byId = new Map<
      string,
      { id: string; ign: string; allIgns: Set<string>; matchesCount: number; customCount: number; lastSeenAt: number }
    >();
    for (const r of rows) {
      let s: ReplaySummary;
      try {
        s = JSON.parse(r.summary_json) as ReplaySummary;
      } catch {
        continue;
      }
      const isCustom = (r.room_type ?? s.roomType) === "custom";
      for (const p of s.players ?? []) {
        if (p.isBot || p.isSpectator || !p.id) continue;
        const cleanIgn = (p.ign ?? "").replace(/\u00a0/g, " ").trim() || p.id;
        const cur = byId.get(p.id);
        if (!cur) {
          byId.set(p.id, {
            id: p.id,
            ign: cleanIgn,
            allIgns: new Set([cleanIgn]),
            matchesCount: 1,
            customCount: isCustom ? 1 : 0,
            lastSeenAt: r.recorded_at,
          });
        } else {
          cur.matchesCount += 1;
          if (isCustom) cur.customCount += 1;
          cur.allIgns.add(cleanIgn);
          if (r.recorded_at > cur.lastSeenAt) {
            cur.lastSeenAt = r.recorded_at;
            cur.ign = cleanIgn;
          }
        }
      }
    }
    return Array.from(byId.values())
      .map((entry) => ({
        id: entry.id,
        ign: entry.ign,
        allIgns: Array.from(entry.allIgns),
        matchesCount: entry.matchesCount,
        customCount: entry.customCount,
        lastSeenAt: entry.lastSeenAt,
      }))
      .sort((a, b) => b.customCount - a.customCount || b.matchesCount - a.matchesCount || b.lastSeenAt - a.lastSeenAt);
  }

  public resolveSummaryFocus(
    summary: ReplaySummary,
    opts?: { rosterId?: string | null; playerId?: string | null },
  ): { focusTeam: TeamId; focusSource: "roster" | "player" | "pov" } {
    const persp = this.getActivePerspective();
    const rosters = this.listRosters();
    const requestedRosterId = opts?.rosterId?.startsWith("roster:")
      ? opts.rosterId.slice("roster:".length)
      : opts?.rosterId;
    const activeRoster = requestedRosterId
      ? rosters.find((r) => r.id === requestedRosterId) ?? null
      : persp.rosterId
        ? rosters.find((r) => r.id === persp.rosterId) ?? null
        : rosters.find((r) => r.isDefault) ?? null;

    const anchorId = opts?.playerId ?? activeRoster?.anchorPlayerId ?? persp.playerId ?? null;
    const humanPlayers = (summary.players ?? []).filter((p) => !p.isSpectator);

    if (anchorId) {
      const anchor = humanPlayers.find((p) => p.id === anchorId);
      if (anchor) {
        return { focusTeam: anchor.team, focusSource: activeRoster ? "roster" : "player" };
      }
    }

    if (activeRoster && activeRoster.memberIds.length > 0) {
      const members = new Set(activeRoster.memberIds);
      let t0 = 0;
      let t1 = 0;
      for (const p of humanPlayers) {
        if (members.has(p.id)) {
          if (p.team === 0) t0++;
          else t1++;
        }
      }
      if (t0 > t1) return { focusTeam: 0, focusSource: "roster" };
      if (t1 > t0) return { focusTeam: 1, focusSource: "roster" };
      if (t0 > 0) return { focusTeam: 0, focusSource: "roster" };
    }

    for (const povId of summary.povPlayerIds ?? []) {
      const pov = humanPlayers.find((p) => p.id === povId);
      if (pov) return { focusTeam: pov.team, focusSource: "pov" };
    }
    const flagged = humanPlayers.find((p) => p.isPov);
    return { focusTeam: flagged?.team ?? 0, focusSource: "pov" };
  }

  private enrichSummaryWithFocus(
    summary: ReplaySummary,
    opts?: { rosterId?: string | null; playerId?: string | null },
  ): ReplaySummary {
    const { focusTeam, focusSource } = this.resolveSummaryFocus(summary, opts);
    return { ...summary, focusTeam, focusSource };
  }

  private doesSummaryMatchRoster(summary: ReplaySummary, roster: TeamRosterRecord): boolean {
    const memberSet = new Set(
      [roster.anchorPlayerId, ...roster.memberIds].filter((v): v is string => Boolean(v)),
    );
    if (memberSet.size === 0) return true;
    return (summary.players ?? []).some(
      (p) => !p.isSpectator && !p.isBot && memberSet.has(p.id),
    );
  }

  public listTeams(): string[] {
    const rows = this.db
      .prepare(`
        SELECT DISTINCT tag FROM (
          SELECT TRIM(team_tag) AS tag FROM scrims WHERE team_tag IS NOT NULL AND TRIM(team_tag) != ''
          UNION
          SELECT TRIM(team_tag) AS tag FROM replays WHERE team_tag IS NOT NULL AND TRIM(team_tag) != ''
          UNION
          SELECT TRIM(team_tag) AS tag FROM player_aliases WHERE team_tag IS NOT NULL AND TRIM(team_tag) != ''
        ) ORDER BY tag ASC
      `)
      .all() as Array<{ tag: string }>;
    return rows.map((r) => r.tag);
  }

  // --- Replays ---

  public findReplayBySha256(sha256: string): { meta: ReplayRowMeta; summary: ReplaySummary } | null {
    const customNames = this.getMapCustomNames();
    const row = this.db
      .prepare("SELECT * FROM replays WHERE sha256 = ?")
      .get(sha256) as unknown as RawReplayRow | undefined;
    if (row) {
      return {
        meta: mapReplayMetaRow(row, customNames),
        summary: this.enrichSummaryWithFocus(hydrateSummary(row.summary_json, row.map_id, row.room_type, row.team_tag ?? null, customNames)),
      };
    }
    const pov = this.db
      .prepare("SELECT replay_id FROM replay_povs WHERE sha256 = ?")
      .get(sha256) as { replay_id: string } | undefined;
    if (pov) {
      return this.getReplaySummaryById(pov.replay_id);
    }
    return null;
  }

  public getReplaySummaryById(id: string): { meta: ReplayRowMeta; summary: ReplaySummary } | null {
    const customNames = this.getMapCustomNames();
    const row = this.db
      .prepare("SELECT * FROM replays WHERE id = ?")
      .get(id) as unknown as RawReplayRow | undefined;
    if (!row) return null;
    return {
      meta: mapReplayMetaRow(row, customNames),
      summary: this.enrichSummaryWithFocus(hydrateSummary(row.summary_json, row.map_id, row.room_type, row.team_tag ?? null, customNames)),
    };
  }

  public getReplayFullById(
    id: string,
  ): { meta: ReplayRowMeta; summary: ReplaySummary; replay: MatchReplayV1; povs: ReplayPovRecord[] } | null {
    const customNames = this.getMapCustomNames();
    const row = this.db
      .prepare("SELECT * FROM replays WHERE id = ?")
      .get(id) as unknown as RawReplayRow | undefined;
    if (!row) return null;
    const povs = this.listReplayPovs(id);
    return {
      meta: mapReplayMetaRow(row, customNames),
      summary: this.enrichSummaryWithFocus(hydrateSummary(row.summary_json, row.map_id, row.room_type, row.team_tag ?? null, customNames)),
      replay: hydrateReplay(row.parsed_json, customNames, row.crep_path),
      povs,
    };
  }

  public findReplayByMatchSessionId(
    matchSessionId: string,
  ): { meta: ReplayRowMeta; summary: ReplaySummary; replay: MatchReplayV1 } | null {
    const trimmed = matchSessionId.trim();
    if (!trimmed || trimmed === "unknown") return null;
    const customNames = this.getMapCustomNames();
    const row = this.db
      .prepare("SELECT * FROM replays WHERE match_session_id = ? ORDER BY created_at ASC LIMIT 1")
      .get(trimmed) as unknown as RawReplayRow | undefined;
    if (!row) return null;
    return {
      meta: mapReplayMetaRow(row, customNames),
      summary: this.enrichSummaryWithFocus(
        hydrateSummary(row.summary_json, row.map_id, row.room_type, row.team_tag ?? null, customNames),
      ),
      replay: hydrateReplay(row.parsed_json, customNames, row.crep_path),
    };
  }

  /** Lightweight read-only duplicate check before pulling full .bin payloads over ADB. */
  public findReplaySummaryByFilenameAndHeader(
    filename: string,
    matchSessionId?: string,
    recordedAt?: number,
  ): ReplaySummary | null {
    const customNames = this.getMapCustomNames();
    const rows = this.db
      .prepare("SELECT * FROM replays WHERE filename = ?")
      .all(filename) as unknown as RawReplayRow[];
    for (const row of rows) {
      const sameSession =
        !matchSessionId ||
        matchSessionId === "0" ||
        !row.match_session_id ||
        row.match_session_id === matchSessionId;
      const sameRecordedAt =
        !recordedAt || !row.recorded_at || Math.abs(row.recorded_at - recordedAt) <= 5000;
      if (sameSession && sameRecordedAt) {
        return this.enrichSummaryWithFocus(
          hydrateSummary(
            row.summary_json,
            row.map_id,
            row.room_type,
            row.team_tag ?? null,
            customNames,
          ),
        );
      }
    }
    return null;
  }

  private resolveFilterRoster(filter?: ReplayQueryFilter): TeamRosterRecord | null {
    const rid =
      filter?.rosterId ??
      (filter?.teamTag?.startsWith("roster:") ? filter.teamTag.slice("roster:".length) : undefined);
    if (!rid) return null;
    return this.getRosterById(rid);
  }

  private buildReplayWhereClause(filter?: ReplayQueryFilter): {
    whereSql: string;
    params: Array<string | number>;
    roster: TeamRosterRecord | null;
  } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    const roster = this.resolveFilterRoster(filter);

    if (filter?.scrimId) {
      where.push("r.scrim_id = ?");
      params.push(filter.scrimId);
    }
    if (filter?.teamTag && !filter.teamTag.startsWith("roster:") && !filter?.rosterId) {
      where.push("COALESCE(r.team_tag, s.team_tag) = ?");
      params.push(filter.teamTag);
    }
    if (filter?.mode) {
      where.push("r.mode = ?");
      params.push(filter.mode);
    }
    if (filter?.roomType && filter.roomType !== "all") {
      where.push("r.room_type = ?");
      params.push(filter.roomType);
    }
    if (filter?.mapId !== undefined) {
      const customNames = this.getMapCustomNames();
      const ids = new Set<number>(getEquivalentMapIds(filter.mapId));
      const targetCustom = customNames.get(filter.mapId);
      if (targetCustom) {
        const clean = targetCustom.trim().toLowerCase();
        for (const [mId, mName] of customNames.entries()) {
          if (mName.trim().toLowerCase() === clean) {
            ids.add(mId);
          }
        }
      }
      const idList = Array.from(ids);
      if (idList.length === 1) {
        where.push("r.map_id = ?");
        params.push(idList[0]);
      } else {
        where.push(`r.map_id IN (${idList.map(() => "?").join(", ")})`);
        params.push(...idList);
      }
    }
    if (filter?.fromMs !== undefined) {
      where.push("r.recorded_at >= ?");
      params.push(filter.fromMs);
    }
    if (filter?.toMs !== undefined) {
      where.push("r.recorded_at <= ?");
      params.push(filter.toMs);
    }
    if (filter?.opponent) {
      where.push("LOWER(COALESCE(s.opponent, '') || ' ' || COALESCE(s.name, '')) LIKE ?");
      params.push(`%${filter.opponent.toLowerCase()}%`);
    }
    if (filter?.includeTraining === false) {
      where.push("r.mode != 'training'");
    }
    if (filter?.onlyFlagged) {
      where.push("r.is_flagged_effective = 1");
    } else if (!filter?.includeFlagged) {
      where.push("r.is_flagged_effective = 0");
    }

    return {
      whereSql: where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "",
      params,
      roster,
    };
  }

  public countFlaggedReplays(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM replays WHERE is_flagged_effective = 1")
      .get() as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  public getRoomCounts(): { custom: number; ranked: number; training: number } {
    const rows = this.db
      .prepare(
        "SELECT mode, room_type, COUNT(*) AS cnt FROM replays WHERE is_flagged_effective = 0 GROUP BY mode, room_type",
      )
      .all() as Array<{ mode: string; room_type: string | null; cnt: number }>;

    const counts = { custom: 0, ranked: 0, training: 0 };
    for (const r of rows) {
      if (r.mode === "training" || r.room_type === "training") {
        counts.training += Number(r.cnt);
      } else if (r.room_type === "ranked") {
        counts.ranked += Number(r.cnt);
      } else {
        counts.custom += Number(r.cnt);
      }
    }
    return counts;
  }

  public listReplaySummaries(filter?: ReplayQueryFilter): ReplaySummary[] {
    const customNames = this.getMapCustomNames();
    const { whereSql, params, roster } = this.buildReplayWhereClause(filter);
    const limitSql = !roster && filter?.limit ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : "";
    const sql =
      `SELECT r.map_id, r.room_type, COALESCE(r.team_tag, s.team_tag) AS effective_team_tag, ` +
      `r.quality_flags_json, r.flag_override, r.summary_json ` +
      `FROM replays r LEFT JOIN scrims s ON s.id = r.scrim_id${whereSql} ` +
      `ORDER BY r.recorded_at DESC, r.created_at DESC${limitSql}`;

    const rows = this.db.prepare(sql).all(...params) as Array<{
      map_id: number;
      room_type?: string | null;
      effective_team_tag?: string | null;
      quality_flags_json?: string | null;
      flag_override?: string | null;
      summary_json: string;
    }>;
    let out = rows.map((r) =>
      this.enrichSummaryWithFocus(
        hydrateSummary(
          r.summary_json,
          r.map_id,
          r.room_type,
          r.effective_team_tag ?? null,
          customNames,
          r.quality_flags_json,
          r.flag_override,
        ),
        { rosterId: roster?.id ?? null, playerId: filter?.focusPlayerId },
      ),
    );
    if (roster) {
      out = out.filter((s) => this.doesSummaryMatchRoster(s, roster));
      if (filter?.limit) out = out.slice(0, Math.max(1, Math.floor(filter.limit)));
    }
    return out;
  }

  public getReplayAnalyticsCache(
    replayId: string,
    expectedSchemaVersion: number,
  ): CachedReplayAnalyticsV1 | null {
    const row = this.db
      .prepare("SELECT schema_version, analytics_json FROM replay_analytics_cache WHERE replay_id = ?")
      .get(replayId) as { schema_version: number; analytics_json: string } | undefined;
    if (!row || row.schema_version !== expectedSchemaVersion) return null;
    try {
      return JSON.parse(row.analytics_json) as CachedReplayAnalyticsV1;
    } catch {
      return null;
    }
  }

  public upsertReplayAnalyticsCache(
    replayId: string,
    schemaVersion: number,
    hasHuman: boolean,
    snapshot: CachedReplayAnalyticsV1,
  ): void {
    this.db
      .prepare(`
        INSERT INTO replay_analytics_cache (replay_id, schema_version, has_human, analytics_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(replay_id) DO UPDATE SET
          schema_version = excluded.schema_version,
          has_human = excluded.has_human,
          analytics_json = excluded.analytics_json,
          updated_at = excluded.updated_at
      `)
      .run(replayId, schemaVersion, hasHuman ? 1 : 0, JSON.stringify(snapshot), Date.now());
  }

  public queryReplaysWithAnalyticsCache(
    filter: ReplayQueryFilter,
    expectedSchemaVersion: number,
  ): Array<{ id: string; summary: ReplaySummary; snapshot: CachedReplayAnalyticsV1 | null }> {
    const customNames = this.getMapCustomNames();
    const { whereSql, params, roster } = this.buildReplayWhereClause(filter);
    const limitSql = !roster && filter.limit ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : "";
    const sql =
      `SELECT r.id, r.map_id, r.room_type, COALESCE(r.team_tag, s.team_tag) AS effective_team_tag, ` +
      `r.quality_flags_json, r.flag_override, r.summary_json, c.schema_version, c.analytics_json ` +
      `FROM replays r ` +
      `LEFT JOIN scrims s ON s.id = r.scrim_id ` +
      `LEFT JOIN replay_analytics_cache c ON c.replay_id = r.id` +
      whereSql +
      ` ORDER BY r.recorded_at DESC, r.created_at DESC${limitSql}`;

    const rows = this.db.prepare(sql).all(...params) as Array<{
      id: string;
      map_id: number;
      room_type?: string | null;
      effective_team_tag?: string | null;
      quality_flags_json?: string | null;
      flag_override?: string | null;
      summary_json: string;
      schema_version?: number | null;
      analytics_json?: string | null;
    }>;

    let out = rows
      .map((r) => {
        const summary = this.enrichSummaryWithFocus(
          hydrateSummary(
            r.summary_json,
            r.map_id,
            r.room_type,
            r.effective_team_tag ?? null,
            customNames,
            r.quality_flags_json,
            r.flag_override,
          ),
          { rosterId: roster?.id ?? null, playerId: filter.focusPlayerId },
        );
        if (roster && !this.doesSummaryMatchRoster(summary, roster)) {
          return null;
        }
        let snapshot: CachedReplayAnalyticsV1 | null = null;
        if (r.schema_version === expectedSchemaVersion && r.analytics_json) {
          try {
            snapshot = JSON.parse(r.analytics_json) as CachedReplayAnalyticsV1;
          } catch {
            snapshot = null;
          }
        }
        return {
          id: r.id,
          summary,
          snapshot,
        };
      })
      .filter((x): x is { id: string; summary: ReplaySummary; snapshot: CachedReplayAnalyticsV1 | null } => x !== null);

    if (roster && filter.limit) {
      out = out.slice(0, Math.max(1, Math.floor(filter.limit)));
    }
    return out;
  }

  public queryReplaysFull(filter?: ReplayQueryFilter): Array<{
    meta: ReplayRowMeta;
    summary: ReplaySummary;
    replay: MatchReplayV1;
  }> {
    const customNames = this.getMapCustomNames();
    const { whereSql, params, roster } = this.buildReplayWhereClause(filter);
    const limitSql = !roster && filter?.limit ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : "";
    const sql =
      `SELECT r.*, COALESCE(r.team_tag, s.team_tag) AS effective_team_tag ` +
      `FROM replays r LEFT JOIN scrims s ON s.id = r.scrim_id${whereSql} ` +
      `ORDER BY r.recorded_at DESC, r.created_at DESC${limitSql}`;

    const rows = this.db.prepare(sql).all(...params) as unknown as Array<
      RawReplayRow & { effective_team_tag?: string | null }
    >;
    const out: Array<{ meta: ReplayRowMeta; summary: ReplaySummary; replay: MatchReplayV1 }> = [];
    for (const row of rows) {
      const summary = this.enrichSummaryWithFocus(
        hydrateSummary(
          row.summary_json,
          row.map_id,
          row.room_type,
          row.effective_team_tag ?? null,
          customNames,
          row.quality_flags_json,
          row.flag_override,
        ),
        { rosterId: roster?.id ?? null, playerId: filter?.focusPlayerId },
      );
      if (roster && !this.doesSummaryMatchRoster(summary, roster)) continue;
      out.push({
        meta: mapReplayMetaRow(row, customNames),
        summary,
        replay: hydrateReplay(row.parsed_json, customNames, row.crep_path),
      });
      if (roster && filter?.limit && out.length >= filter.limit) break;
    }
    return out;
  }

  public listAllReplaysFull(): Array<{
    meta: ReplayRowMeta;
    summary: ReplaySummary;
    replay: MatchReplayV1;
  }> {
    const customNames = this.getMapCustomNames();
    const rows = this.db
      .prepare("SELECT * FROM replays ORDER BY recorded_at DESC, created_at DESC")
      .all() as unknown as RawReplayRow[];
    return rows.map((row) => ({
      meta: mapReplayMetaRow(row, customNames),
      summary: this.enrichSummaryWithFocus(
        hydrateSummary(
          row.summary_json,
          row.map_id,
          row.room_type,
          row.team_tag ?? null,
          customNames,
          row.quality_flags_json,
          row.flag_override,
        ),
      ),
      replay: hydrateReplay(row.parsed_json, customNames, row.crep_path),
    }));
  }

  public insertReplay(
    meta: ReplayRowMeta,
    summary: ReplaySummary,
    replay: MatchReplayV1,
  ): void {
    const rt = meta.roomType ?? summary.roomType ?? inferRoomTypeFromReplayMeta(replay.meta);
    const crepPath = meta.crepPath ?? null;
    const parsedJson = crepPath ? "" : JSON.stringify(replay);
    const qFlags = meta.qualityFlags ?? summary.qualityFlags ?? [];
    const override = normalizeFlagOverride(meta.flagOverride ?? summary.flagOverride ?? null);
    const eff = isReplayEffectivelyFlagged(qFlags, override) ? 1 : 0;
    this.db
      .prepare(`
        INSERT INTO replays (
          id, sha256, filename, raw_path, crep_path, region, package_name,
          match_session_id, recorded_at, map_id, map_name, mode, room_type,
          duration_ms, score_team0, score_team1, scrim_id, team_tag, notes,
          quality_flags_json, flag_override, is_flagged_effective,
          parsed_json, summary_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        meta.id,
        meta.sha256,
        meta.filename,
        meta.rawPath,
        crepPath,
        meta.region,
        meta.packageName,
        meta.matchSessionId,
        meta.recordedAt,
        meta.mapId,
        meta.mapName,
        meta.mode,
        rt,
        meta.durationMs,
        meta.scoreTeam0,
        meta.scoreTeam1,
        meta.scrimId,
        meta.teamTag ?? summary.teamTag ?? null,
        meta.notes,
        JSON.stringify(qFlags),
        override,
        eff,
        parsedJson,
        JSON.stringify({ ...summary, qualityFlags: qFlags, flagOverride: override, isFlagged: eff === 1 }),
        meta.createdAt,
      );
    this.bumpMutationVersion();
  }

  public upsertReplay(
    meta: ReplayRowMeta,
    summary: ReplaySummary,
    replay: MatchReplayV1,
  ): void {
    const rt = meta.roomType ?? summary.roomType ?? inferRoomTypeFromReplayMeta(replay.meta);
    const crepPath = meta.crepPath ?? null;
    const parsedJson = crepPath ? "" : JSON.stringify(replay);
    const qFlags = meta.qualityFlags ?? summary.qualityFlags ?? [];
    const override = normalizeFlagOverride(meta.flagOverride ?? summary.flagOverride ?? null);
    const eff = isReplayEffectivelyFlagged(qFlags, override) ? 1 : 0;
    this.db
      .prepare(`
        INSERT INTO replays (
          id, sha256, filename, raw_path, crep_path, region, package_name,
          match_session_id, recorded_at, map_id, map_name, mode, room_type,
          duration_ms, score_team0, score_team1, scrim_id, team_tag, notes,
          quality_flags_json, flag_override, is_flagged_effective,
          parsed_json, summary_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(sha256) DO UPDATE SET
          scrim_id = COALESCE(excluded.scrim_id, replays.scrim_id),
          team_tag = COALESCE(excluded.team_tag, replays.team_tag),
          map_name = excluded.map_name,
          room_type = excluded.room_type,
          notes = COALESCE(excluded.notes, replays.notes),
          crep_path = COALESCE(excluded.crep_path, replays.crep_path),
          quality_flags_json = excluded.quality_flags_json,
          flag_override = COALESCE(excluded.flag_override, replays.flag_override),
          is_flagged_effective = excluded.is_flagged_effective,
          parsed_json = excluded.parsed_json,
          summary_json = excluded.summary_json
      `)
      .run(
        meta.id,
        meta.sha256,
        meta.filename,
        meta.rawPath,
        crepPath,
        meta.region,
        meta.packageName,
        meta.matchSessionId,
        meta.recordedAt,
        meta.mapId,
        meta.mapName,
        meta.mode,
        rt,
        meta.durationMs,
        meta.scoreTeam0,
        meta.scoreTeam1,
        meta.scrimId,
        meta.teamTag ?? summary.teamTag ?? null,
        meta.notes,
        JSON.stringify(qFlags),
        override,
        eff,
        parsedJson,
        JSON.stringify({ ...summary, qualityFlags: qFlags, flagOverride: override, isFlagged: eff === 1 }),
        meta.createdAt,
      );
    this.bumpMutationVersion();
  }

  public updateReplayMetadata(
    id: string,
    patch: {
      scrimId?: string | null;
      teamTag?: string | null;
      mapName?: string;
      notes?: string | null;
      flagOverride?: ReplayFlagOverride | null;
    },
  ): { meta: ReplayRowMeta; summary: ReplaySummary } | null {
    const existing = this.getReplayFullById(id);
    if (!existing) return null;

    const nextScrimId = patch.scrimId !== undefined ? patch.scrimId : existing.meta.scrimId;
    const nextTeamTag = patch.teamTag !== undefined ? patch.teamTag : (existing.meta.teamTag ?? null);
    const nextMapName = patch.mapName !== undefined ? patch.mapName : existing.meta.mapName;
    const nextNotes = patch.notes !== undefined ? patch.notes : existing.meta.notes;
    const nextOverride =
      patch.flagOverride !== undefined
        ? normalizeFlagOverride(patch.flagOverride)
        : normalizeFlagOverride(existing.meta.flagOverride ?? null);
    const qFlags = existing.meta.qualityFlags ?? existing.summary.qualityFlags ?? [];
    const nextFlagged = isReplayEffectivelyFlagged(qFlags, nextOverride);

    const nextReplay: MatchReplayV1 = {
      ...existing.replay,
      meta: {
        ...existing.replay.meta,
        mapName: nextMapName,
      },
    };
    const nextSummary: ReplaySummary = {
      ...existing.summary,
      scrimId: nextScrimId,
      teamTag: nextTeamTag,
      mapName: nextMapName,
      notes: nextNotes,
      qualityFlags: qFlags,
      flagOverride: nextOverride,
      isFlagged: nextFlagged,
    };
    const nextMeta: ReplayRowMeta = {
      ...existing.meta,
      scrimId: nextScrimId,
      teamTag: nextTeamTag,
      mapName: nextMapName,
      notes: nextNotes,
      qualityFlags: qFlags,
      flagOverride: nextOverride,
      isFlagged: nextFlagged,
    };

    const nextCrepPath = existing.meta.crepPath ?? null;
    if (nextCrepPath) {
      saveCrepToPath(nextCrepPath, nextReplay);
    }

    this.db
      .prepare(`
        UPDATE replays
        SET scrim_id = ?, team_tag = ?, map_name = ?, notes = ?, flag_override = ?, is_flagged_effective = ?, parsed_json = ?, summary_json = ?
        WHERE id = ?
      `)
      .run(
        nextScrimId,
        nextTeamTag,
        nextMapName,
        nextNotes,
        nextOverride,
        nextFlagged ? 1 : 0,
        nextCrepPath ? "" : JSON.stringify(nextReplay),
        JSON.stringify(nextSummary),
        id,
      );
    this.bumpMutationVersion();

    return { meta: nextMeta, summary: nextSummary };
  }

  public updateMergedReplay(
    id: string,
    mergedReplay: MatchReplayV1,
    mergedSummary: ReplaySummary,
    crepPath?: string | null,
  ): void {
    const existingRow = this.db
      .prepare("SELECT crep_path, flag_override FROM replays WHERE id = ?")
      .get(id) as { crep_path?: string | null; flag_override?: string | null } | undefined;
    const effectiveCrepPath = crepPath ?? existingRow?.crep_path ?? null;
    if (effectiveCrepPath) {
      saveCrepToPath(effectiveCrepPath, mergedReplay);
    }
    const qFlags = mergedSummary.qualityFlags ?? [];
    const override = normalizeFlagOverride(mergedSummary.flagOverride ?? existingRow?.flag_override ?? null);
    const eff = isReplayEffectivelyFlagged(qFlags, override) ? 1 : 0;
    this.db
      .prepare(`
        UPDATE replays
        SET duration_ms = ?, score_team0 = ?, score_team1 = ?, crep_path = ?, quality_flags_json = ?, is_flagged_effective = ?, parsed_json = ?, summary_json = ?
        WHERE id = ?
      `)
      .run(
        mergedReplay.meta.durationMs,
        mergedReplay.meta.finalScore[0],
        mergedReplay.meta.finalScore[1],
        effectiveCrepPath,
        JSON.stringify(qFlags),
        eff,
        effectiveCrepPath ? "" : JSON.stringify(mergedReplay),
        JSON.stringify({ ...mergedSummary, qualityFlags: qFlags, flagOverride: override, isFlagged: eff === 1 }),
        id,
      );
    this.bumpMutationVersion();
  }

  public updateReplayPovOwnership(
    id: string,
    summary: ReplaySummary,
    replay: MatchReplayV1,
  ): void {
    const existingRow = this.db
      .prepare("SELECT crep_path FROM replays WHERE id = ?")
      .get(id) as { crep_path?: string | null } | undefined;
    const effectiveCrepPath = existingRow?.crep_path ?? null;
    if (effectiveCrepPath) {
      saveCrepToPath(effectiveCrepPath, replay);
    }
    this.db
      .prepare(`
        UPDATE replays
        SET parsed_json = ?, summary_json = ?
        WHERE id = ?
      `)
      .run(effectiveCrepPath ? "" : JSON.stringify(replay), JSON.stringify(summary), id);
    this.bumpMutationVersion();
  }

  public setReplayCrepStorage(
    id: string,
    crepPath: string,
    summary?: ReplaySummary,
  ): void {
    if (summary) {
      this.db
        .prepare("UPDATE replays SET crep_path = ?, parsed_json = '', summary_json = ? WHERE id = ?")
        .run(crepPath, JSON.stringify(summary), id);
    } else {
      this.db
        .prepare("UPDATE replays SET crep_path = ?, parsed_json = '' WHERE id = ?")
        .run(crepPath, id);
    }
    this.db.prepare("DELETE FROM replay_analytics_cache WHERE replay_id = ?").run(id);
    this.bumpMutationVersion();
  }

  public clearReplayAnalyticsCacheByMapIds(mapIds: number[]): number {
    const cleanIds = Array.from(new Set(mapIds.filter((n) => Number.isFinite(n))));
    if (cleanIds.length === 0) return 0;
    const placeholders = cleanIds.map(() => "?").join(", ");
    const res = this.db
      .prepare(
        `DELETE FROM replay_analytics_cache WHERE replay_id IN (SELECT id FROM replays WHERE map_id IN (${placeholders}))`,
      )
      .run(...cleanIds);
    const changes = Number(res.changes ?? 0);
    if (changes > 0) this.bumpMutationVersion();
    return changes;
  }

  public vacuum(): void {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    this.db.exec("VACUUM;");
  }

  public deleteReplay(id: string): boolean {
    const existing = this.db
      .prepare("SELECT crep_path FROM replays WHERE id = ?")
      .get(id) as { crep_path?: string | null } | undefined;
    const res = this.db.prepare("DELETE FROM replays WHERE id = ?").run(id);
    if (Number(res.changes) > 0) {
      deleteCrepFile(existing?.crep_path);
      this.bumpMutationVersion();
      return true;
    }
    return false;
  }

  public purgeNonCustomReplays(): {
    deletedReplays: number;
    deletedCrepFiles: number;
    deletedRawFiles: number;
  } {
    const targets = this.db
      .prepare(
        "SELECT id, sha256, raw_path, crep_path FROM replays WHERE COALESCE(room_type, 'custom') != 'custom' OR mode = 'training'",
      )
      .all() as Array<{
      id: string;
      sha256: string;
      raw_path: string;
      crep_path: string | null;
    }>;

    if (targets.length === 0) {
      return { deletedReplays: 0, deletedCrepFiles: 0, deletedRawFiles: 0 };
    }

    const ids = targets.map((t) => t.id);
    const ph = ids.map(() => "?").join(", ");
    const povRows = this.db
      .prepare(`SELECT raw_path, sha256 FROM replay_povs WHERE replay_id IN (${ph})`)
      .all(...ids) as Array<{ raw_path: string; sha256: string }>;

    this.db.exec("BEGIN;");
    try {
      this.db
        .prepare(
          "DELETE FROM replays WHERE COALESCE(room_type, 'custom') != 'custom' OR mode = 'training'",
        )
        .run();
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }

    this.bumpMutationVersion();

    let deletedCrepFiles = 0;
    let deletedRawFiles = 0;
    const candidateRaw = new Set<string>();

    for (const t of targets) {
      if (t.crep_path && fs.existsSync(t.crep_path)) {
        deleteCrepFile(t.crep_path);
        deletedCrepFiles += 1;
      }
      if (t.raw_path) candidateRaw.add(t.raw_path);
    }
    for (const p of povRows) {
      if (p.raw_path) candidateRaw.add(p.raw_path);
    }

    const stillInReplays = new Set(
      (this.db.prepare("SELECT raw_path FROM replays").all() as Array<{ raw_path: string }>).map(
        (r) => r.raw_path,
      ),
    );
    const stillInPovs = new Set(
      (
        this.db.prepare("SELECT raw_path FROM replay_povs").all() as Array<{ raw_path: string }>
      ).map((r) => r.raw_path),
    );

    for (const rp of candidateRaw) {
      if (stillInReplays.has(rp) || stillInPovs.has(rp)) continue;
      try {
        if (fs.existsSync(rp)) {
          fs.unlinkSync(rp);
          deletedRawFiles += 1;
        }
      } catch {
        // ignore missing/locked file
      }
    }

    return {
      deletedReplays: targets.length,
      deletedCrepFiles,
      deletedRawFiles,
    };
  }

  // --- Replay POVs ---

  public listReplayPovs(replayId?: string): ReplayPovRecord[] {
    const rows = (
      replayId
        ? this.db
            .prepare("SELECT * FROM replay_povs WHERE replay_id = ? ORDER BY created_at ASC")
            .all(replayId)
        : this.db.prepare("SELECT * FROM replay_povs ORDER BY created_at ASC").all()
    ) as unknown as RawReplayPovRow[];
    return rows.map(mapReplayPovRow);
  }

  public upsertReplayPov(pov: ReplayPovRecord): void {
    this.db
      .prepare(`
        INSERT INTO replay_povs (id, replay_id, sha256, pov_player_id, raw_path, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(replay_id, sha256) DO UPDATE SET
          pov_player_id = COALESCE(excluded.pov_player_id, replay_povs.pov_player_id)
      `)
      .run(
        pov.id,
        pov.replayId,
        pov.sha256,
        pov.povPlayerId,
        pov.rawPath,
        pov.createdAt,
      );
  }

  // --- Player Aliases ---

  public listPlayerAliases(): PlayerAliasRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM player_aliases ORDER BY alias ASC")
      .all() as unknown as RawPlayerAliasRow[];
    return rows.map(mapPlayerAliasRow);
  }

  public upsertPlayerAlias(rec: PlayerAliasRecord): void {
    this.db
      .prepare(`
        INSERT INTO player_aliases (id, player_key, alias, canonical_name, team_tag, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(player_key) DO UPDATE SET
          alias = excluded.alias,
          canonical_name = excluded.canonical_name,
          team_tag = excluded.team_tag,
          notes = excluded.notes
      `)
      .run(
        rec.id,
        rec.playerKey,
        rec.alias,
        rec.canonicalName,
        rec.teamTag,
        rec.notes,
        rec.createdAt,
      );
  }

  // --- Map Calibrations ---

  public listMapCalibrations(): MapCalibrationRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM map_calibrations ORDER BY map_id ASC")
      .all() as unknown as RawMapCalibrationRow[];
    return rows.map(mapCalibrationRow);
  }

  public getMapCalibration(mapId: string): MapCalibrationRecord | null {
    const row = this.db
      .prepare("SELECT * FROM map_calibrations WHERE map_id = ?")
      .get(mapId) as unknown as RawMapCalibrationRow | undefined;
    return row ? mapCalibrationRow(row) : null;
  }

  public upsertMapCalibration(cal: MapCalibrationRecord): MapCalibrationRecord {
    this.db
      .prepare(`
        INSERT INTO map_calibrations (
          map_id, mode, world_to_pixel_json, reflect_z,
          p1_json, p2_json, w1_json, w2_json,
          image_filename, notes, transform_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(map_id) DO UPDATE SET
          mode = excluded.mode,
          world_to_pixel_json = excluded.world_to_pixel_json,
          reflect_z = excluded.reflect_z,
          p1_json = excluded.p1_json,
          p2_json = excluded.p2_json,
          w1_json = excluded.w1_json,
          w2_json = excluded.w2_json,
          image_filename = COALESCE(excluded.image_filename, map_calibrations.image_filename),
          notes = excluded.notes,
          transform_json = COALESCE(excluded.transform_json, map_calibrations.transform_json),
          updated_at = excluded.updated_at
      `)
      .run(
        cal.mapId,
        cal.mode,
        JSON.stringify(cal.worldToPixel),
        cal.reflectZ ? 1 : 0,
        cal.p1 ? JSON.stringify(cal.p1) : null,
        cal.p2 ? JSON.stringify(cal.p2) : null,
        cal.w1 ? JSON.stringify(cal.w1) : null,
        cal.w2 ? JSON.stringify(cal.w2) : null,
        cal.imageFilename,
        cal.notes,
        cal.transform ? JSON.stringify(cal.transform) : null,
        cal.updatedAt,
      );
    return this.getMapCalibration(cal.mapId)!;
  }

  // --- Annotations ---

  public listAnnotations(replayId?: string): AnnotationRecord[] {
    const rows = (
      replayId
        ? this.db
            .prepare("SELECT * FROM annotations WHERE replay_id = ? ORDER BY created_at ASC")
            .all(replayId)
        : this.db.prepare("SELECT * FROM annotations ORDER BY created_at ASC").all()
    ) as unknown as RawAnnotationRow[];
    return rows.map(mapAnnotationRow);
  }

  public insertAnnotation(ann: AnnotationRecord): AnnotationRecord {
    this.db
      .prepare(`
        INSERT INTO annotations (
          id, replay_id, round_label, t_ms, kind, geometry_json, label, color, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        ann.id,
        ann.replayId,
        ann.roundLabel,
        ann.tMs,
        ann.kind,
        JSON.stringify(ann.geometry),
        ann.label,
        ann.color,
        ann.createdAt,
      );
    return ann;
  }

  public upsertAnnotation(ann: AnnotationRecord): void {
    this.db
      .prepare(`
        INSERT INTO annotations (
          id, replay_id, round_label, t_ms, kind, geometry_json, label, color, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          round_label = excluded.round_label,
          t_ms = excluded.t_ms,
          kind = excluded.kind,
          geometry_json = excluded.geometry_json,
          label = excluded.label,
          color = excluded.color
      `)
      .run(
        ann.id,
        ann.replayId,
        ann.roundLabel,
        ann.tMs,
        ann.kind,
        JSON.stringify(ann.geometry),
        ann.label,
        ann.color,
        ann.createdAt,
      );
  }

  public deleteAnnotation(replayId: string, annotationId: string): boolean {
    const res = this.db
      .prepare("DELETE FROM annotations WHERE id = ? AND replay_id = ?")
      .run(annotationId, replayId);
    return Number(res.changes) > 0;
  }

  // --- Objectives ---

  public listObjectives(): ObjectiveRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM objectives ORDER BY active DESC, created_at DESC")
      .all() as unknown as RawObjectiveRow[];
    return rows.map(mapObjectiveRow);
  }

  public insertObjective(obj: ObjectiveRecord): ObjectiveRecord {
    this.db
      .prepare(`
        INSERT INTO objectives (
          id, title, metric_key, target_value, comparator, scope_mode, notes, active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        obj.id,
        obj.title,
        obj.metricKey,
        obj.targetValue,
        obj.comparator,
        obj.scopeMode,
        obj.notes,
        obj.active ? 1 : 0,
        obj.createdAt,
      );
    this.bumpMutationVersion();
    return obj;
  }

  public updateObjective(
    id: string,
    patch: { active?: boolean; targetValue?: number; title?: string; notes?: string | null },
  ): ObjectiveRecord | null {
    const cur = this.db
      .prepare("SELECT * FROM objectives WHERE id = ?")
      .get(id) as unknown as RawObjectiveRow | undefined;
    if (!cur) return null;
    const mapped = mapObjectiveRow(cur);
    const next: ObjectiveRecord = {
      ...mapped,
      active: patch.active !== undefined ? patch.active : mapped.active,
      targetValue: patch.targetValue !== undefined ? patch.targetValue : mapped.targetValue,
      title: patch.title !== undefined ? patch.title : mapped.title,
      notes: patch.notes !== undefined ? patch.notes : mapped.notes,
    };
    this.db
      .prepare("UPDATE objectives SET active = ?, target_value = ?, title = ?, notes = ? WHERE id = ?")
      .run(next.active ? 1 : 0, next.targetValue, next.title, next.notes, id);
    this.bumpMutationVersion();
    return next;
  }

  public deleteObjective(id: string): boolean {
    const res = this.db.prepare("DELETE FROM objectives WHERE id = ?").run(id);
    if (Number(res.changes) > 0) {
      this.bumpMutationVersion();
      return true;
    }
    return false;
  }

  // --- Strats & Callouts ---

  public listStrats(filter?: { mapId?: string; mode?: string }): StratRecord[] {
    const where: string[] = [];
    const params: string[] = [];
    if (filter?.mapId) {
      where.push("map_id = ?");
      params.push(filter.mapId);
    }
    if (filter?.mode) {
      where.push("mode = ?");
      params.push(filter.mode);
    }
    const sql =
      "SELECT * FROM strats" +
      (where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "") +
      " ORDER BY updated_at DESC";
    const rows = this.db.prepare(sql).all(...params) as unknown as RawStratRow[];
    return rows.map(mapStratRow);
  }

  public upsertStrat(strat: StratRecord): StratRecord {
    this.db
      .prepare(`
        INSERT INTO strats (
          id, map_id, mode, title, side, tags_json, strokes_json, notes, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          map_id = excluded.map_id,
          mode = excluded.mode,
          title = excluded.title,
          side = excluded.side,
          tags_json = excluded.tags_json,
          strokes_json = excluded.strokes_json,
          notes = excluded.notes,
          updated_at = excluded.updated_at
      `)
      .run(
        strat.id,
        strat.mapId,
        strat.mode,
        strat.title,
        strat.side,
        JSON.stringify(strat.tags),
        JSON.stringify(strat.strokes),
        strat.notes,
        strat.updatedAt,
      );
    const row = this.db.prepare("SELECT * FROM strats WHERE id = ?").get(strat.id) as unknown as RawStratRow;
    return mapStratRow(row);
  }

  public deleteStrat(id: string): boolean {
    const res = this.db.prepare("DELETE FROM strats WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  public listCallouts(mapId?: string): CalloutRecord[] {
    const rows = (
      mapId
        ? this.db.prepare("SELECT * FROM callouts WHERE map_id = ? ORDER BY created_at ASC").all(mapId)
        : this.db.prepare("SELECT * FROM callouts ORDER BY created_at ASC").all()
    ) as unknown as RawCalloutRow[];
    return rows.map(mapCalloutRow);
  }

  public insertCallout(callout: CalloutRecord): CalloutRecord {
    this.db
      .prepare(`
        INSERT INTO callouts (id, map_id, name, x, z, color, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        callout.id,
        callout.mapId,
        callout.name,
        callout.x,
        callout.z,
        callout.color,
        callout.createdAt,
      );
    return callout;
  }

  public deleteCallout(id: string): boolean {
    const res = this.db.prepare("DELETE FROM callouts WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // --- Mental Check-in Logs ---

  public listMentalLogs(): MentalLogRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM mental_logs ORDER BY logged_date DESC, created_at DESC")
      .all() as unknown as RawMentalLogRow[];
    return rows.map(mapMentalLogRow);
  }

  public upsertMentalLog(log: MentalLogRecord): MentalLogRecord {
    this.db
      .prepare(`
        INSERT INTO mental_logs (
          id, logged_date, energy, sleep, stress, mood, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(logged_date) DO UPDATE SET
          energy = excluded.energy,
          sleep = excluded.sleep,
          stress = excluded.stress,
          mood = excluded.mood,
          notes = excluded.notes
      `)
      .run(
        log.id,
        log.loggedDate,
        log.energy,
        log.sleep,
        log.stress,
        log.mood,
        log.notes,
        log.createdAt,
      );
    const row = this.db
      .prepare("SELECT * FROM mental_logs WHERE logged_date = ?")
      .get(log.loggedDate) as unknown as RawMentalLogRow;
    this.bumpMutationVersion();
    return mapMentalLogRow(row);
  }

  public deleteMentalLog(id: string): boolean {
    const res = this.db.prepare("DELETE FROM mental_logs WHERE id = ?").run(id);
    if (Number(res.changes) > 0) {
      this.bumpMutationVersion();
      return true;
    }
    return false;
  }

  // --- Session Reviews (Player/Coach Post-Scrim Feedback) ---

  public listSessionReviews(sessionKey?: string): SessionReviewRecord[] {
    const rows = (
      sessionKey
        ? this.db
            .prepare("SELECT * FROM session_reviews WHERE session_key = ? ORDER BY updated_at DESC")
            .all(sessionKey)
        : this.db.prepare("SELECT * FROM session_reviews ORDER BY updated_at DESC").all()
    ) as unknown as RawSessionReviewRow[];
    return rows.map(mapSessionReviewRow);
  }

  public upsertSessionReview(rec: SessionReviewRecord): SessionReviewRecord {
    this.db
      .prepare(`
        INSERT INTO session_reviews (
          id, session_key, scrim_id, reviewer_name, focus_player_id,
          stars, comms, teamwork, mental, aim, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          session_key = excluded.session_key,
          scrim_id = excluded.scrim_id,
          reviewer_name = excluded.reviewer_name,
          focus_player_id = excluded.focus_player_id,
          stars = excluded.stars,
          comms = excluded.comms,
          teamwork = excluded.teamwork,
          mental = excluded.mental,
          aim = excluded.aim,
          notes = excluded.notes,
          updated_at = excluded.updated_at
      `)
      .run(
        rec.id,
        rec.sessionKey,
        rec.scrimId,
        rec.reviewerName,
        rec.focusPlayerId,
        rec.stars,
        rec.comms,
        rec.teamwork,
        rec.mental,
        rec.aim,
        rec.notes,
        rec.createdAt,
        rec.updatedAt,
      );
    const row = this.db
      .prepare("SELECT * FROM session_reviews WHERE id = ?")
      .get(rec.id) as unknown as RawSessionReviewRow;
    this.bumpMutationVersion();
    return mapSessionReviewRow(row);
  }

  public deleteSessionReview(id: string): boolean {
    const res = this.db.prepare("DELETE FROM session_reviews WHERE id = ?").run(id);
    if (Number(res.changes) > 0) {
      this.bumpMutationVersion();
      return true;
    }
    return false;
  }
}
