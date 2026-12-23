import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  classifyReplayQuality,
  isReplayEffectivelyFlagged,
  mergePovReplays,
  parseReplay,
  ReplayDecodeError,
  type MatchReplayV1,
  type ReplayQualityFlag,
  type ReplayRegion,
} from "@codm/replay-parser";
import type { AppDatabase } from "../db.js";
import type { ReplayRowMeta, ReplaySummary } from "../types.js";
import {
  ANALYTICS_CACHE_SCHEMA_VERSION,
  computeReplayAnalyticsSnapshot,
} from "./analytics-cache.js";
import { saveCrepFile } from "./crep-store.js";

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidMapId(mapId: string): boolean {
  return SAFE_ID_REGEX.test(mapId);
}

export function computeSha256Hex(data: Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function sanitizeFilename(rawName: string | undefined, fallback = "replay.bin"): string {
  const base = path.basename(rawName || fallback).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.length > 0 ? base : fallback;
}

export function buildReplaySummary(
  id: string,
  sha256: string,
  filename: string,
  replay: MatchReplayV1,
  opts?: {
    packageName?: string | null;
    scrimId?: string | null;
    teamTag?: string | null;
    notes?: string | null;
    createdAt?: number;
    qualityFlags?: ReplayQualityFlag[];
    flagOverride?: "keep" | "flagged" | null;
  },
): ReplaySummary {
  const computedFlags =
    opts?.qualityFlags ??
    classifyReplayQuality({
      mapId: replay.meta.mapId,
      mode: replay.meta.mode,
      roomType: replay.meta.roomType ?? (replay.meta.mode === "training" ? "training" : "custom"),
      durationMs: replay.meta.durationMs,
      liveStartMs: replay.meta.liveStartMs,
      finalScore: replay.meta.finalScore,
      scoreLimit: replay.meta.scoreLimit,
      timeLimitSec: replay.meta.timeLimitSec,
      players: replay.players,
    }).qualityFlags;
  const flagOverride = opts?.flagOverride ?? null;

  return {
    id,
    sha256,
    filename,
    region: replay.meta.region,
    packageName: opts?.packageName ?? null,
    matchSessionId: replay.meta.matchSessionId,
    recordedAt: replay.meta.recordedAt,
    mapId: replay.meta.mapId,
    mapName: replay.meta.mapName,
    mode: replay.meta.mode,
    roomType: replay.meta.roomType ?? (replay.meta.mode === "training" ? "training" : "custom"),
    hasRules: replay.meta.hasRules,
    liveStartMs: replay.meta.liveStartMs,
    scoreLimit: replay.meta.scoreLimit,
    timeLimitSec: replay.meta.timeLimitSec,
    durationMs: replay.meta.durationMs,
    finalScore: replay.meta.finalScore,
    scrimId: opts?.scrimId ?? null,
    teamTag: opts?.teamTag ?? null,
    notes: opts?.notes ?? null,
    povPlayerIds: replay.meta.povPlayerIds,
    players: replay.players.map((p) => ({
      id: p.id,
      ign: p.ign,
      team: p.team,
      isBot: Boolean(p.isBot),
      isSpectator: Boolean(p.isSpectator),
      isPov: Boolean(p.isPov),
      kills: p.stats.kills,
      deaths: p.stats.deaths,
      assists: p.stats.assists,
      score: p.stats.score,
      damage: p.stats.damage,
      objectiveTicks: p.stats.objectiveTicks,
      ...(p.profile?.deviceModel ? { deviceModel: p.profile.deviceModel } : {}),
      ...(p.profile?.accountBind ? { accountBind: p.profile.accountBind } : {}),
      ...(p.profile?.mpRankPoints !== undefined ? { mpRankPoints: p.profile.mpRankPoints } : {}),
      ...(p.profile?.clan ? { clan: p.profile.clan } : {}),
      ...(p.movement ? { movement: p.movement } : {}),
    })),
    roundsCount: replay.rounds.length,
    killsCount: replay.events.filter((e) => e.type === "kill").length,
    qualityFlags: computedFlags,
    flagOverride,
    isFlagged: isReplayEffectivelyFlagged(computedFlags, flagOverride),
    createdAt: opts?.createdAt ?? Date.now(),
  };
}

export interface IngestReplayResult {
  duplicate: boolean;
  merged?: boolean;
  id: string;
  summary: ReplaySummary;
  replay?: MatchReplayV1;
}

export interface IngestReplayOptions {
  filename?: string;
  scrimId?: string | null;
  teamTag?: string | null;
  region?: ReplayRegion;
  packageName?: string | null;
  notes?: string | null;
  sha256?: string;
}

export function ingestReplayBuffer(
  db: AppDatabase,
  dataDir: string,
  buffer: Uint8Array,
  opts?: IngestReplayOptions,
): IngestReplayResult {
  const sha256 = opts?.sha256 ?? computeSha256Hex(buffer);
  const existing = db.findReplayBySha256(sha256);
  if (existing) {
    return {
      duplicate: true,
      id: existing.summary.id,
      summary: existing.summary,
    };
  }

  const decodeRegion: ReplayRegion | undefined =
    opts?.region ??
    (opts?.packageName === "com.activision.callofduty.shooter"
      ? "global"
      : opts?.packageName === "com.garena.game.codm"
        ? "garena"
        : undefined);

  const parsed = parseReplay(buffer, decodeRegion ? { region: decodeRegion } : undefined);
  return ingestParsedReplay(db, dataDir, buffer, parsed, { ...opts, sha256 });
}

export function ingestParsedReplay(
  db: AppDatabase,
  dataDir: string,
  buffer: Uint8Array,
  parsed: MatchReplayV1,
  opts?: IngestReplayOptions,
): IngestReplayResult {
  const sha256 = opts?.sha256 ?? computeSha256Hex(buffer);
  const existing = db.findReplayBySha256(sha256);
  if (existing) {
    return {
      duplicate: true,
      id: existing.summary.id,
      summary: existing.summary,
    };
  }

  const resolvedRoomType =
    parsed.meta.roomType ?? (parsed.meta.mode === "training" ? "training" : "custom");
  const quality = classifyReplayQuality({
    mapId: parsed.meta.mapId,
    mode: parsed.meta.mode,
    roomType: resolvedRoomType,
    durationMs: parsed.meta.durationMs,
    liveStartMs: parsed.meta.liveStartMs,
    finalScore: parsed.meta.finalScore,
    scoreLimit: parsed.meta.scoreLimit,
    timeLimitSec: parsed.meta.timeLimitSec,
    players: parsed.players,
  });
  if (quality.rejectReasons.length > 0) {
    const code = quality.rejectReasons.includes("non_custom_room")
      ? "NON_CUSTOM_ROOM_REJECTED"
      : "REPLAY_QUALITY_REJECTED";
    throw new ReplayDecodeError(
      quality.message ?? `Only Custom Room competitive scrim replays are accepted (${resolvedRoomType} matches are excluded).`,
      code,
      quality.rejectReasons,
    );
  }

  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const filename = sanitizeFilename(opts?.filename, `${parsed.meta.mapId}_${sha256.slice(0, 8)}.bin`);

  const replaysDir = path.join(dataDir, "replays");
  fs.mkdirSync(replaysDir, { recursive: true });
  const rawPath = path.join(replaysDir, `${sha256}.bin`);
  if (!fs.existsSync(rawPath)) {
    fs.writeFileSync(rawPath, buffer);
  }

  const sameMatch = parsed.meta.matchSessionId
    ? db.findReplayByMatchSessionId(parsed.meta.matchSessionId)
    : null;
  if (sameMatch) {
    const mergedReplay = mergePovReplays([sameMatch.replay, parsed]);
    const mergedQuality = classifyReplayQuality({
      mapId: mergedReplay.meta.mapId,
      mode: mergedReplay.meta.mode,
      roomType: mergedReplay.meta.roomType ?? (mergedReplay.meta.mode === "training" ? "training" : "custom"),
      durationMs: mergedReplay.meta.durationMs,
      liveStartMs: mergedReplay.meta.liveStartMs,
      finalScore: mergedReplay.meta.finalScore,
      scoreLimit: mergedReplay.meta.scoreLimit,
      timeLimitSec: mergedReplay.meta.timeLimitSec,
      players: mergedReplay.players,
    });
    const mergedSummary = buildReplaySummary(
      sameMatch.meta.id,
      sameMatch.meta.sha256,
      sameMatch.meta.filename,
      mergedReplay,
      {
        packageName: sameMatch.meta.packageName,
        scrimId: sameMatch.meta.scrimId,
        teamTag: sameMatch.meta.teamTag ?? null,
        notes: sameMatch.meta.notes,
        createdAt: sameMatch.meta.createdAt,
        qualityFlags: mergedQuality.qualityFlags,
        flagOverride: sameMatch.meta.flagOverride ?? null,
      },
    );
    const mergedCrepPath =
      sameMatch.meta.crepPath ?? saveCrepFile(dataDir, sameMatch.meta.id, mergedReplay);
    db.updateMergedReplay(sameMatch.meta.id, mergedReplay, mergedSummary, mergedCrepPath);
    const mergedSnapshot = computeReplayAnalyticsSnapshot(mergedReplay);
    db.upsertReplayAnalyticsCache(
      sameMatch.meta.id,
      ANALYTICS_CACHE_SCHEMA_VERSION,
      mergedSnapshot.hasHuman,
      mergedSnapshot,
    );
    db.upsertReplayPov({
      id: crypto.randomUUID(),
      replayId: sameMatch.meta.id,
      sha256,
      povPlayerId: parsed.meta.povPlayerIds[0] ?? null,
      rawPath,
      createdAt,
    });
    return {
      duplicate: false,
      merged: true,
      id: sameMatch.meta.id,
      summary: mergedSummary,
      replay: mergedReplay,
    };
  }

  const effectiveTeamTag =
    opts?.teamTag ?? (opts?.scrimId ? db.getScrimById(opts.scrimId)?.teamTag ?? null : null);

  const summary = buildReplaySummary(id, sha256, filename, parsed, {
    packageName: opts?.packageName ?? null,
    scrimId: opts?.scrimId ?? null,
    teamTag: effectiveTeamTag,
    notes: opts?.notes ?? null,
    createdAt,
    qualityFlags: quality.qualityFlags,
    flagOverride: null,
  });

  const crepPath = saveCrepFile(dataDir, id, parsed);

  const meta: ReplayRowMeta = {
    id,
    sha256,
    filename,
    rawPath,
    crepPath,
    region: parsed.meta.region,
    packageName: opts?.packageName ?? null,
    matchSessionId: parsed.meta.matchSessionId,
    recordedAt: parsed.meta.recordedAt,
    mapId: parsed.meta.mapId,
    mapName: parsed.meta.mapName,
    mode: parsed.meta.mode,
    roomType: parsed.meta.roomType ?? (parsed.meta.mode === "training" ? "training" : "custom"),
    durationMs: parsed.meta.durationMs,
    scoreTeam0: parsed.meta.finalScore[0],
    scoreTeam1: parsed.meta.finalScore[1],
    scrimId: opts?.scrimId ?? null,
    teamTag: effectiveTeamTag,
    notes: opts?.notes ?? null,
    qualityFlags: quality.qualityFlags,
    flagOverride: null,
    isFlagged: quality.qualityFlags.length > 0,
    createdAt,
  };

  db.insertReplay(meta, summary, parsed);
  const snapshot = computeReplayAnalyticsSnapshot(parsed);
  db.upsertReplayAnalyticsCache(id, ANALYTICS_CACHE_SCHEMA_VERSION, snapshot.hasHuman, snapshot);

  return {
    duplicate: false,
    id,
    summary,
    replay: parsed,
  };
}

export interface DetectedImageType {
  ext: "png" | "jpg" | "webp";
  mimeType: "image/png" | "image/jpeg" | "image/webp";
}

export function detectImageType(buf: Uint8Array): DetectedImageType | null {
  if (buf.byteLength < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: "png", mimeType: "image/png" };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mimeType: "image/jpeg" };
  }
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { ext: "webp", mimeType: "image/webp" };
  }
  return null;
}

export function resolveSafeChildPath(baseDir: string, filename: string): string {
  const resolvedBase = path.resolve(baseDir);
  if (filename !== path.basename(filename) || filename.includes("..") || filename.includes("/") || filename.includes("\\")) {
    throw new Error("Invalid filename");
  }
  const target = path.resolve(resolvedBase, filename);
  if (!target.startsWith(resolvedBase + path.sep)) {
    throw new Error("Path traversal detected");
  }
  return target;
}
