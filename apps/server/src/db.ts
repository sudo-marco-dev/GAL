import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AffineMatrix, PixelPoint2D, WorldPoint2D } from "@codm/analytics";
import { lookupMap, type GameMode, type MatchReplayV1, type ReplayRegion } from "@codm/replay-parser";
import type {
  AnnotationRecord,
  CalloutRecord,
  MapCalibrationRecord,
  MapCalibrationTransform,
  MentalLogRecord,
  ObjectiveMetricKey,
  ObjectiveRecord,
  PlayerAliasRecord,
  ReplayPovRecord,
  ReplayRowMeta,
  ReplaySummary,
  ScrimRecord,
  StratRecord,
} from "./types.js";

interface RawScrimRow {
  id: string;
  name: string;
  opponent: string | null;
  played_at: number | null;
  notes: string | null;
  created_at: number;
}

interface RawReplayRow {
  id: string;
  sha256: string;
  filename: string;
  raw_path: string;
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
  notes: string | null;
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

function resolveDisplayMapName(mapId: number, storedName: string): string {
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

function hydrateSummary(rawJson: string, mapId: number, rowRoomType?: string | null): ReplaySummary {
  const s = JSON.parse(rawJson) as ReplaySummary;
  const rt =
    s.roomType ??
    (rowRoomType === "custom" || rowRoomType === "ranked" || rowRoomType === "training"
      ? rowRoomType
      : inferRoomTypeFromReplayMeta({ mode: s.mode }));
  return { ...s, mapName: resolveDisplayMapName(mapId, s.mapName), roomType: rt };
}

function hydrateReplay(rawJson: string): MatchReplayV1 {
  const r = JSON.parse(rawJson) as MatchReplayV1;
  const resolved = resolveDisplayMapName(r.meta.mapId, r.meta.mapName);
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
    playedAt: row.played_at,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

function mapReplayMetaRow(row: RawReplayRow): ReplayRowMeta {
  return {
    id: row.id,
    sha256: row.sha256,
    filename: row.filename,
    rawPath: row.raw_path,
    region: row.region as ReplayRegion,
    packageName: row.package_name,
    matchSessionId: row.match_session_id,
    recordedAt: row.recorded_at,
    mapId: row.map_id,
    mapName: resolveDisplayMapName(row.map_id, row.map_name),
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
    notes: row.notes,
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

export class AppDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;
  private closed = false;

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

  public listScrims(): ScrimRecord[] {
    const rows = this.db
      .prepare("SELECT id, name, opponent, played_at, notes, created_at FROM scrims ORDER BY COALESCE(played_at, created_at) DESC, created_at DESC")
      .all() as unknown as RawScrimRow[];
    return rows.map(mapScrimRow);
  }

  public getScrimById(id: string): ScrimRecord | null {
    const row = this.db
      .prepare("SELECT id, name, opponent, played_at, notes, created_at FROM scrims WHERE id = ?")
      .get(id) as unknown as RawScrimRow | undefined;
    return row ? mapScrimRow(row) : null;
  }

  public insertScrim(scrim: ScrimRecord): ScrimRecord {
    this.db
      .prepare(
        "INSERT INTO scrims (id, name, opponent, played_at, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        scrim.id,
        scrim.name,
        scrim.opponent,
        scrim.playedAt,
        scrim.notes,
        scrim.createdAt,
      );
    return scrim;
  }

  public upsertScrim(scrim: ScrimRecord): void {
    this.db
      .prepare(`
        INSERT INTO scrims (id, name, opponent, played_at, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          opponent = excluded.opponent,
          played_at = excluded.played_at,
          notes = excluded.notes
      `)
      .run(
        scrim.id,
        scrim.name,
        scrim.opponent,
        scrim.playedAt,
        scrim.notes,
        scrim.createdAt,
      );
  }

  public updateScrim(
    id: string,
    patch: Partial<{ name: string; opponent: string | null; playedAt: number | null; notes: string | null }>,
  ): ScrimRecord | null {
    const existing = this.getScrimById(id);
    if (!existing) return null;
    const next: ScrimRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name : existing.name,
      opponent: patch.opponent !== undefined ? patch.opponent : existing.opponent,
      playedAt: patch.playedAt !== undefined ? patch.playedAt : existing.playedAt,
      notes: patch.notes !== undefined ? patch.notes : existing.notes,
    };
    this.db
      .prepare("UPDATE scrims SET name = ?, opponent = ?, played_at = ?, notes = ? WHERE id = ?")
      .run(next.name, next.opponent, next.playedAt, next.notes, id);
    return next;
  }

  public deleteScrim(id: string): boolean {
    const res = this.db.prepare("DELETE FROM scrims WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // --- Replays ---

  public findReplayBySha256(sha256: string): { meta: ReplayRowMeta; summary: ReplaySummary } | null {
    const row = this.db
      .prepare("SELECT * FROM replays WHERE sha256 = ?")
      .get(sha256) as unknown as RawReplayRow | undefined;
    if (row) {
      return {
        meta: mapReplayMetaRow(row),
        summary: hydrateSummary(row.summary_json, row.map_id),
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
    const row = this.db
      .prepare("SELECT * FROM replays WHERE id = ?")
      .get(id) as unknown as RawReplayRow | undefined;
    if (!row) return null;
    return {
      meta: mapReplayMetaRow(row),
      summary: hydrateSummary(row.summary_json, row.map_id),
    };
  }

  public getReplayFullById(
    id: string,
  ): { meta: ReplayRowMeta; summary: ReplaySummary; replay: MatchReplayV1; povs: ReplayPovRecord[] } | null {
    const row = this.db
      .prepare("SELECT * FROM replays WHERE id = ?")
      .get(id) as unknown as RawReplayRow | undefined;
    if (!row) return null;
    const povs = this.listReplayPovs(id);
    return {
      meta: mapReplayMetaRow(row),
      summary: hydrateSummary(row.summary_json, row.map_id, row.room_type),
      replay: hydrateReplay(row.parsed_json),
      povs,
    };
  }

  public listReplaySummaries(filter?: {
    scrimId?: string;
    mode?: string;
    roomType?: "custom" | "ranked" | "training" | "all";
    mapId?: number;
    includeTraining?: boolean;
  }): ReplaySummary[] {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (filter?.scrimId) {
      where.push("scrim_id = ?");
      params.push(filter.scrimId);
    }
    if (filter?.mode) {
      where.push("mode = ?");
      params.push(filter.mode);
    }
    if (filter?.roomType && filter.roomType !== "all") {
      where.push("room_type = ?");
      params.push(filter.roomType);
    }
    if (filter?.mapId !== undefined) {
      where.push("map_id = ?");
      params.push(filter.mapId);
    }
    if (filter?.includeTraining === false) {
      where.push("mode != 'training'");
    }

    const sql =
      `SELECT map_id, room_type, summary_json FROM replays` +
      (where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "") +
      ` ORDER BY recorded_at DESC, created_at DESC`;

    const rows = this.db.prepare(sql).all(...params) as Array<{ map_id: number; room_type?: string | null; summary_json: string }>;
    return rows.map((r) => hydrateSummary(r.summary_json, r.map_id, r.room_type));
  }

  public listAllReplaysFull(): Array<{
    meta: ReplayRowMeta;
    summary: ReplaySummary;
    replay: MatchReplayV1;
  }> {
    const rows = this.db
      .prepare("SELECT * FROM replays ORDER BY recorded_at DESC, created_at DESC")
      .all() as unknown as RawReplayRow[];
    return rows.map((row) => ({
      meta: mapReplayMetaRow(row),
      summary: hydrateSummary(row.summary_json, row.map_id, row.room_type),
      replay: hydrateReplay(row.parsed_json),
    }));
  }

  public insertReplay(
    meta: ReplayRowMeta,
    summary: ReplaySummary,
    replay: MatchReplayV1,
  ): void {
    const rt = meta.roomType ?? summary.roomType ?? inferRoomTypeFromReplayMeta(replay.meta);
    this.db
      .prepare(`
        INSERT INTO replays (
          id, sha256, filename, raw_path, region, package_name,
          match_session_id, recorded_at, map_id, map_name, mode, room_type,
          duration_ms, score_team0, score_team1, scrim_id, notes,
          parsed_json, summary_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        meta.id,
        meta.sha256,
        meta.filename,
        meta.rawPath,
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
        meta.notes,
        JSON.stringify(replay),
        JSON.stringify(summary),
        meta.createdAt,
      );
  }

  public upsertReplay(
    meta: ReplayRowMeta,
    summary: ReplaySummary,
    replay: MatchReplayV1,
  ): void {
    const rt = meta.roomType ?? summary.roomType ?? inferRoomTypeFromReplayMeta(replay.meta);
    this.db
      .prepare(`
        INSERT INTO replays (
          id, sha256, filename, raw_path, region, package_name,
          match_session_id, recorded_at, map_id, map_name, mode, room_type,
          duration_ms, score_team0, score_team1, scrim_id, notes,
          parsed_json, summary_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(sha256) DO UPDATE SET
          scrim_id = COALESCE(excluded.scrim_id, replays.scrim_id),
          map_name = excluded.map_name,
          room_type = excluded.room_type,
          notes = COALESCE(excluded.notes, replays.notes),
          parsed_json = excluded.parsed_json,
          summary_json = excluded.summary_json
      `)
      .run(
        meta.id,
        meta.sha256,
        meta.filename,
        meta.rawPath,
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
        meta.notes,
        JSON.stringify(replay),
        JSON.stringify(summary),
        meta.createdAt,
      );
  }

  public updateReplayMetadata(
    id: string,
    patch: { scrimId?: string | null; mapName?: string; notes?: string | null },
  ): { meta: ReplayRowMeta; summary: ReplaySummary } | null {
    const existing = this.getReplayFullById(id);
    if (!existing) return null;

    const nextScrimId = patch.scrimId !== undefined ? patch.scrimId : existing.meta.scrimId;
    const nextMapName = patch.mapName !== undefined ? patch.mapName : existing.meta.mapName;
    const nextNotes = patch.notes !== undefined ? patch.notes : existing.meta.notes;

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
      mapName: nextMapName,
      notes: nextNotes,
    };
    const nextMeta: ReplayRowMeta = {
      ...existing.meta,
      scrimId: nextScrimId,
      mapName: nextMapName,
      notes: nextNotes,
    };

    this.db
      .prepare(`
        UPDATE replays
        SET scrim_id = ?, map_name = ?, notes = ?, parsed_json = ?, summary_json = ?
        WHERE id = ?
      `)
      .run(
        nextScrimId,
        nextMapName,
        nextNotes,
        JSON.stringify(nextReplay),
        JSON.stringify(nextSummary),
        id,
      );

    return { meta: nextMeta, summary: nextSummary };
  }

  public updateMergedReplay(
    id: string,
    mergedReplay: MatchReplayV1,
    mergedSummary: ReplaySummary,
  ): void {
    this.db
      .prepare(`
        UPDATE replays
        SET duration_ms = ?, score_team0 = ?, score_team1 = ?, parsed_json = ?, summary_json = ?
        WHERE id = ?
      `)
      .run(
        mergedReplay.meta.durationMs,
        mergedReplay.meta.finalScore[0],
        mergedReplay.meta.finalScore[1],
        JSON.stringify(mergedReplay),
        JSON.stringify(mergedSummary),
        id,
      );
  }

  public deleteReplay(id: string): boolean {
    const res = this.db.prepare("DELETE FROM replays WHERE id = ?").run(id);
    return Number(res.changes) > 0;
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
    return next;
  }

  public deleteObjective(id: string): boolean {
    const res = this.db.prepare("DELETE FROM objectives WHERE id = ?").run(id);
    return Number(res.changes) > 0;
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
    return mapMentalLogRow(row);
  }

  public deleteMentalLog(id: string): boolean {
    const res = this.db.prepare("DELETE FROM mental_logs WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }
}
