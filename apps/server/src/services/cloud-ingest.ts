import crypto from "node:crypto";
import zlib from "node:zlib";
import {
  classifyReplayQuality,
  mergePovReplays,
  parseReplay,
  ReplayDecodeError,
  type MatchReplayV1,
  type ReplayQualityFlag,
  type ReplayRegion,
} from "@codm/replay-parser";
import { decodeCrepV1, encodeCrepV1 } from "@codm/replay-parser/crep";
import type { ReplaySummary } from "../types.js";
import {
  ANALYTICS_CACHE_SCHEMA_VERSION,
  computeReplayAnalyticsSnapshot,
  resolveReplayFocusTeam,
} from "./analytics-cache.js";
import { recordTeamAuditLog } from "./audit-log.js";
import { extractOpening25sRoutes } from "./cloud-analytics.js";
import { buildReplaySummary, computeSha256Hex, sanitizeFilename } from "./replay-ingest.js";
import { extractNormalizedMatchRows } from "./replay-normalizer.js";
import {
  getAdminSupabaseClient,
  getPgPool,
  normalizeMatchSessionId,
} from "./supabase.js";

export const RAW_UPLOADS_BUCKET = "raw-uploads";
export const REPLAYS_CREP_BUCKET = "replays-crep";
export const REPLAYS_RAW_BUCKET = "replays-raw";

const EVENT_BATCH_SIZE = 400;

export interface CloudIngestInput {
  teamId: string;
  buffer: Uint8Array;
  filename?: string;
  scrimId?: string | null;
  teamTag?: string | null;
  region?: ReplayRegion;
  packageName?: string | null;
  notes?: string | null;
  uploadedBy?: string | null;
  batchId?: string | null;
  rawUploadPath?: string | null;
  /** Allows test suites to pass an already-parsed synthetic or modified replay directly. */
  preParsedReplay?: MatchReplayV1;
  sha256Override?: string;
}

export interface CloudIngestResult {
  duplicate: boolean;
  merged: boolean;
  matchId: string;
  crepVersion: number;
  povCount: number;
  crepStoragePath: string;
  qualityFlags?: ReplayQualityFlag[];
  summary: ReplaySummary;
  normalizedCounts?: {
    players: number;
    weapons: number;
    rounds: number;
    events: number;
  };
}

function encodeCrepCompressed(replay: MatchReplayV1): Uint8Array {
  return encodeCrepV1(replay, (raw) => new Uint8Array(zlib.gzipSync(raw, { level: 6 })));
}

function decodeCrepCompressed(bytes: Uint8Array): MatchReplayV1 {
  return decodeCrepV1(bytes, (compressed) => new Uint8Array(zlib.gunzipSync(compressed)));
}

async function shouldRetainRawArchive(): Promise<boolean> {
  const admin = getAdminSupabaseClient();
  const { data } = await admin
    .from("platform_settings")
    .select("value_json")
    .eq("key", "retain_raw_bin_archive")
    .maybeSingle();
  return data?.value_json === true;
}

async function uploadCrepBytes(storagePath: string, bytes: Uint8Array): Promise<void> {
  const admin = getAdminSupabaseClient();
  const { error } = await admin.storage
    .from(REPLAYS_CREP_BUCKET)
    .upload(storagePath, bytes, {
      contentType: "application/octet-stream",
      upsert: true,
    });
  if (error) {
    throw new Error(`Failed to upload .crep to Storage (${storagePath}): ${error.message}`);
  }
}

async function downloadCrepBytes(storagePath: string): Promise<Uint8Array> {
  const admin = getAdminSupabaseClient();
  const { data, error } = await admin.storage.from(REPLAYS_CREP_BUCKET).download(storagePath);
  if (error || !data) {
    throw new Error(
      `Failed to download existing .crep (${storagePath}): ${error?.message ?? "empty response"}`,
    );
  }
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * Concurrency-safe cloud replay ingestion:
 * 1. Parses the .bin OUTSIDE the database lock (heavy CPU never blocks Postgres).
 * 2. Acquires a transaction-scoped pg_advisory_xact_lock keyed by (team_id, match_session_id).
 * 3. Deduplicates exact files via UNIQUE(team_id, sha256) on match_povs.
 * 4. Merges distinct teammate POVs into ONE matches row + ONE versioned .crep file.
 * 5. Atomically replaces normalized child rows (players, weapons, rounds, events) -> zero double counting.
 * 6. Optionally archives raw .bin (Developer setting) and always deletes temporary raw-uploads object.
 */
export async function ingestRawBufferToTeam(input: CloudIngestInput): Promise<CloudIngestResult> {
  const admin = getAdminSupabaseClient();
  try {
    const sha256 = input.sha256Override ?? computeSha256Hex(input.buffer);
    const decodeRegion: ReplayRegion | undefined =
      input.region ??
      (input.packageName === "com.activision.callofduty.shooter"
        ? "global"
        : input.packageName === "com.garena.game.codm"
          ? "garena"
          : undefined);

    // Heavy decode runs strictly outside the Postgres advisory lock
    const parsed =
      input.preParsedReplay ??
      parseReplay(input.buffer, decodeRegion ? { region: decodeRegion } : undefined);

    const filename = sanitizeFilename(input.filename, `${parsed.meta.mapId}_${sha256.slice(0, 8)}.bin`);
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
      await recordTeamAuditLog(admin, {
        teamId: input.teamId,
        actorUserId: input.uploadedBy ?? null,
        action: "replay.rejected",
        entityType: "replay",
        entityId: null,
        summary: `Rejected ${filename} · ${quality.message ?? quality.rejectReasons.join(", ")}`,
        metadata: {
          batchId: input.batchId ?? null,
          filename,
          sha256,
          reasons: quality.rejectReasons,
          mapId: parsed.meta.mapId,
          mapName: parsed.meta.mapName,
          mode: parsed.meta.mode,
          roomType: resolvedRoomType,
          durationMs: Math.round(parsed.meta.durationMs),
          finalScore: parsed.meta.finalScore,
          humanPlayerCount: quality.humanPlayerCount,
        },
      });
      const code = quality.rejectReasons.includes("non_custom_room")
        ? "NON_CUSTOM_ROOM_REJECTED"
        : "REPLAY_QUALITY_REJECTED";
      throw new ReplayDecodeError(
        quality.message ?? `Only Custom Room competitive scrim replays are accepted (${resolvedRoomType} matches are excluded).`,
        code,
        quality.rejectReasons,
      );
    }

    const canonicalSessionId = normalizeMatchSessionId(parsed.meta.matchSessionId, sha256);
    const povPlayerUid = parsed.meta.povPlayerIds[0] ?? null;

    const sql = getPgPool();

    let uploadedNewCrepPath: string | null = null;
    let result: CloudIngestResult;

    try {
      result = await sql.begin(async (tx) => {
        // Serialize concurrent POV uploads for the exact same (team_id, match_session_id)
        await tx`SELECT public.acquire_match_ingest_lock(${input.teamId}::uuid, ${canonicalSessionId})`;

        const existingPov = await tx<Array<{ match_id: string }>>`
          SELECT match_id
          FROM public.match_povs
          WHERE team_id = ${input.teamId}::uuid
            AND sha256 = ${sha256}
          LIMIT 1
        `;
        if (existingPov.length > 0) {
          const [dupMatch] = await tx<
            Array<{
              id: string;
              crep_storage_path: string;
              crep_version: number;
              pov_count: number;
              summary_json: ReplaySummary;
            }>
          >`
            SELECT id, crep_storage_path, crep_version, pov_count, summary_json
            FROM public.matches
            WHERE id = ${existingPov[0].match_id}::uuid
          `;
          await recordTeamAuditLog(admin, {
            teamId: input.teamId,
            actorUserId: input.uploadedBy ?? null,
            action: "replay.duplicate",
            entityType: "replay",
            entityId: dupMatch.id,
            summary: `Skipped duplicate ${filename} (already imported)`,
            metadata: {
              batchId: input.batchId ?? null,
              filename,
              sha256,
              existingMatchId: dupMatch.id,
              stage: "ingest",
            },
          });
          return {
            duplicate: true,
            merged: false,
            matchId: dupMatch.id,
            crepVersion: dupMatch.crep_version,
            povCount: dupMatch.pov_count,
            crepStoragePath: dupMatch.crep_storage_path,
            summary: dupMatch.summary_json,
          };
        }

        const existingRows = await tx<
          Array<{
            id: string;
            primary_sha256: string;
            filename: string;
            package_name: string | null;
            scrim_id: string | null;
            team_tag: string | null;
            notes: string | null;
            flag_override: "keep" | "flagged" | null;
            crep_storage_path: string;
            crep_version: number;
            pov_count: number;
            created_at: Date | string;
          }>
        >`
          SELECT
            id,
            primary_sha256,
            filename,
            package_name,
            scrim_id,
            team_tag,
            notes,
            flag_override,
            crep_storage_path,
            crep_version,
            pov_count,
            created_at
          FROM public.matches
          WHERE team_id = ${input.teamId}::uuid
            AND match_session_id = ${canonicalSessionId}
          FOR UPDATE
        `;

        const writeNormalizedRows = async (
          matchId: string,
          normalized: ReturnType<typeof extractNormalizedMatchRows>,
          replaceExisting: boolean,
        ) => {
          if (replaceExisting) {
            await tx`DELETE FROM public.match_player_weapons WHERE match_id = ${matchId}::uuid`;
            await tx`DELETE FROM public.match_players WHERE match_id = ${matchId}::uuid`;
            await tx`DELETE FROM public.match_rounds WHERE match_id = ${matchId}::uuid`;
            await tx`DELETE FROM public.match_events WHERE match_id = ${matchId}::uuid`;
          }

          if (normalized.players.length > 0) {
            await tx`INSERT INTO public.match_players ${tx(normalized.players as never)}`;
          }
          if (normalized.playerWeapons.length > 0) {
            await tx`INSERT INTO public.match_player_weapons ${tx(normalized.playerWeapons as never)}`;
          }
          if (normalized.rounds.length > 0) {
            await tx`INSERT INTO public.match_rounds ${tx(normalized.rounds as never)}`;
          }
          for (let i = 0; i < normalized.events.length; i += EVENT_BATCH_SIZE) {
            const chunk = normalized.events.slice(i, i + EVENT_BATCH_SIZE);
            await tx`INSERT INTO public.match_events ${tx(chunk as never)}`;
          }
        };

        if (existingRows.length > 0) {
          const cur = existingRows[0];
          const currentCrepBytes = await downloadCrepBytes(cur.crep_storage_path);
          const currentReplay = decodeCrepCompressed(currentCrepBytes);
          const mergedReplay = mergePovReplays([currentReplay, parsed]);
          const mergedQuality = classifyReplayQuality({
            mapId: mergedReplay.meta.mapId,
            mode: mergedReplay.meta.mode,
            roomType:
              mergedReplay.meta.roomType ?? (mergedReplay.meta.mode === "training" ? "training" : "custom"),
            durationMs: mergedReplay.meta.durationMs,
            liveStartMs: mergedReplay.meta.liveStartMs,
            finalScore: mergedReplay.meta.finalScore,
            scoreLimit: mergedReplay.meta.scoreLimit,
            timeLimitSec: mergedReplay.meta.timeLimitSec,
            players: mergedReplay.players,
          });
          const mergedSnapshot = {
            ...computeReplayAnalyticsSnapshot(mergedReplay),
            openingRoutes: extractOpening25sRoutes(mergedReplay),
          };
          const normalized = extractNormalizedMatchRows(
            input.teamId,
            cur.id,
            mergedReplay,
            mergedSnapshot,
          );
          const nextVersion = cur.crep_version + 1;
          const nextPovCount = cur.pov_count + 1;
          const createdAtMs =
            cur.created_at instanceof Date ? cur.created_at.getTime() : Date.parse(String(cur.created_at)) || Date.now();

          const mergedSummary = buildReplaySummary(
            cur.id,
            cur.primary_sha256,
            cur.filename,
            mergedReplay,
            {
              packageName: cur.package_name,
              scrimId: cur.scrim_id,
              teamTag: cur.team_tag,
              notes: cur.notes,
              createdAt: createdAtMs,
              qualityFlags: mergedQuality.qualityFlags,
              flagOverride: cur.flag_override ?? null,
            },
          );
          mergedSummary.focusTeam = resolveReplayFocusTeam(mergedReplay);

          const mergedCrepBytes = encodeCrepCompressed(mergedReplay);
          await uploadCrepBytes(cur.crep_storage_path, mergedCrepBytes);

          await writeNormalizedRows(cur.id, normalized, true);

          await tx`
            UPDATE public.matches
            SET
              crep_version = ${nextVersion},
              pov_count = ${nextPovCount},
              pov_player_uids = ${mergedReplay.meta.povPlayerIds},
              duration_ms = ${Math.max(0, Math.round(mergedReplay.meta.durationMs))},
              score_team0 = ${Math.round(mergedReplay.meta.finalScore[0])},
              score_team1 = ${Math.round(mergedReplay.meta.finalScore[1])},
              quality_flags = ${mergedQuality.qualityFlags},
              forensics_json = ${mergedReplay.forensics ? tx.json(mergedReplay.forensics as never) : null},
              summary_json = ${tx.json(mergedSummary as never)},
              analytics_schema_version = ${ANALYTICS_CACHE_SCHEMA_VERSION},
              analytics_json = ${tx.json(mergedSnapshot as never)}
            WHERE id = ${cur.id}::uuid
          `;

          await tx`
            INSERT INTO public.match_povs (
              match_id, team_id, sha256, filename, pov_player_uid, uploaded_by
            ) VALUES (
              ${cur.id}::uuid,
              ${input.teamId}::uuid,
              ${sha256},
              ${filename},
              ${povPlayerUid},
              ${input.uploadedBy ?? null}::uuid
            )
          `;

          await recordTeamAuditLog(admin, {
            teamId: input.teamId,
            actorUserId: input.uploadedBy ?? null,
            action: "replay.merge_pov",
            entityType: "replay",
            entityId: cur.id,
            summary: `Merged POV (${filename}) into ${mergedReplay.meta.mapName} (${mergedReplay.meta.mode.toUpperCase()}) · v${nextVersion}`,
            metadata: {
              batchId: input.batchId ?? null,
              filename,
              sha256,
              povPlayerUid,
              crepVersion: nextVersion,
              povCount: nextPovCount,
              qualityFlags: mergedQuality.qualityFlags,
            },
          });

          return {
            duplicate: false,
            merged: true,
            matchId: cur.id,
            crepVersion: nextVersion,
            povCount: nextPovCount,
            crepStoragePath: cur.crep_storage_path,
            qualityFlags: mergedQuality.qualityFlags,
            summary: mergedSummary,
            normalizedCounts: {
              players: normalized.players.length,
              weapons: normalized.playerWeapons.length,
              rounds: normalized.rounds.length,
              events: normalized.events.length,
            },
          };
        }

        // First POV of this scrim match
        const matchId = crypto.randomUUID();
        const crepStoragePath = `${input.teamId}/${matchId}.crep`;
        const snapshot = {
          ...computeReplayAnalyticsSnapshot(parsed),
          openingRoutes: extractOpening25sRoutes(parsed),
        };
        const normalized = extractNormalizedMatchRows(input.teamId, matchId, parsed, snapshot);
        const focusTeam = resolveReplayFocusTeam(parsed);
        const summary = buildReplaySummary(matchId, sha256, filename, parsed, {
          packageName: input.packageName ?? null,
          scrimId: input.scrimId ?? null,
          teamTag: input.teamTag ?? null,
          notes: input.notes ?? null,
          createdAt: Date.now(),
          qualityFlags: quality.qualityFlags,
          flagOverride: null,
        });
        summary.focusTeam = focusTeam;

        const crepBytes = encodeCrepCompressed(parsed);
        await uploadCrepBytes(crepStoragePath, crepBytes);
        uploadedNewCrepPath = crepStoragePath;

        await tx`
          INSERT INTO public.matches (
            id, team_id, scrim_id, match_session_id, primary_sha256, filename,
            crep_storage_path, crep_version, region, package_name, recorded_at,
            map_id, map_name, mode, room_type, has_rules, live_start_ms,
            duration_ms, score_team0, score_team1, focus_team, team_tag,
            pov_count, pov_player_uids, notes, quality_flags, forensics_json, summary_json,
            analytics_schema_version, analytics_json, uploaded_by
          ) VALUES (
            ${matchId}::uuid,
            ${input.teamId}::uuid,
            ${input.scrimId ?? null}::uuid,
            ${canonicalSessionId},
            ${sha256},
            ${filename},
            ${crepStoragePath},
            1,
            ${parsed.meta.region},
            ${input.packageName ?? null},
            ${Math.round(parsed.meta.recordedAt || Date.now())},
            ${Math.round(parsed.meta.mapId)},
            ${parsed.meta.mapName},
            ${parsed.meta.mode},
            ${resolvedRoomType},
            ${Boolean(parsed.meta.hasRules)},
            ${Math.max(0, Math.round(parsed.meta.liveStartMs ?? 0))},
            ${Math.max(0, Math.round(parsed.meta.durationMs))},
            ${Math.round(parsed.meta.finalScore[0])},
            ${Math.round(parsed.meta.finalScore[1])},
            ${focusTeam},
            ${input.teamTag ?? null},
            1,
            ${parsed.meta.povPlayerIds},
            ${input.notes ?? null},
            ${quality.qualityFlags},
            ${parsed.forensics ? tx.json(parsed.forensics as never) : null},
            ${tx.json(summary as never)},
            ${ANALYTICS_CACHE_SCHEMA_VERSION},
            ${tx.json(snapshot as never)},
            ${input.uploadedBy ?? null}::uuid
          )
        `;

        await tx`
          INSERT INTO public.match_povs (
            match_id, team_id, sha256, filename, pov_player_uid, uploaded_by
          ) VALUES (
            ${matchId}::uuid,
            ${input.teamId}::uuid,
            ${sha256},
            ${filename},
            ${povPlayerUid},
            ${input.uploadedBy ?? null}::uuid
          )
        `;

        await recordTeamAuditLog(admin, {
          teamId: input.teamId,
          actorUserId: input.uploadedBy ?? null,
          action: "replay.import",
          entityType: "replay",
          entityId: matchId,
          summary: `Imported ${parsed.meta.mapName} (${parsed.meta.mode.toUpperCase()}) from ${filename}${quality.qualityFlags.length > 0 ? ` · flagged: ${quality.qualityFlags.join(", ")}` : ""}`,
          metadata: {
            batchId: input.batchId ?? null,
            filename,
            sha256,
            povPlayerUid,
            roomType: resolvedRoomType,
            qualityFlags: quality.qualityFlags,
            durationMs: Math.round(parsed.meta.durationMs),
            finalScore: parsed.meta.finalScore,
            humanPlayerCount: quality.humanPlayerCount,
          },
        });

        await writeNormalizedRows(matchId, normalized, false);

        return {
          duplicate: false,
          merged: false,
          matchId,
          crepVersion: 1,
          povCount: 1,
          crepStoragePath,
          qualityFlags: quality.qualityFlags,
          summary,
          normalizedCounts: {
            players: normalized.players.length,
            weapons: normalized.playerWeapons.length,
            rounds: normalized.rounds.length,
            events: normalized.events.length,
          },
        };
      });
    } catch (err) {
      if (uploadedNewCrepPath) {
        await admin.storage.from(REPLAYS_CREP_BUCKET).remove([uploadedNewCrepPath]).catch(() => {});
      }
      throw err;
    }

    // Post-commit raw .bin handling: optional Developer archive
    if (!result.duplicate) {
      const retainArchive = await shouldRetainRawArchive().catch(() => false);
      if (retainArchive) {
        const archivePath = `${input.teamId}/${sha256}.bin`;
        const { error: arcErr } = await admin.storage
          .from(REPLAYS_RAW_BUCKET)
          .upload(archivePath, input.buffer, {
            contentType: "application/octet-stream",
            upsert: true,
          });
        if (!arcErr) {
          await admin
            .from("match_povs")
            .update({ raw_storage_path: archivePath })
            .eq("team_id", input.teamId)
            .eq("sha256", sha256);
        }
      }
    }

    return result;
  } finally {
    if (input.rawUploadPath) {
      await admin.storage.from(RAW_UPLOADS_BUCKET).remove([input.rawUploadPath]).catch(() => {});
    }
  }
}
