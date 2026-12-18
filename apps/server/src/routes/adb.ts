import path from "node:path";
import type { FastifyPluginAsync } from "fastify";
import { inspectReplayHeaderPrefix, ReplayDecodeError } from "@codm/replay-parser";
import { z } from "zod";
import type { AppDatabase } from "../db.js";
import { ingestReplayBuffer } from "../services/replay-ingest.js";
import {
  DEFAULT_CODM_PACKAGE,
  REPLAY_SUBDIR,
  SUPPORTED_CODM_PACKAGES,
  type AdbRunner,
  type ReplaySummary,
} from "../types.js";

export interface AdbRouteDeps {
  db: AppDatabase;
  dataDir: string;
  adbRunner: AdbRunner;
}

const syncBodySchema = z
  .object({
    packageName: z.enum(SUPPORTED_CODM_PACKAGES).optional().default(DEFAULT_CODM_PACKAGE),
    serial: z.string().min(1).optional(),
    scrimId: z.string().min(1).nullable().optional(),
    customOnly: z.boolean().optional().default(true),
  })
  .optional()
  .default({ packageName: DEFAULT_CODM_PACKAGE, customOnly: true });

export const adbRoutes: FastifyPluginAsync<AdbRouteDeps> = async (fastify, opts) => {
  const { db, dataDir, adbRunner } = opts;

  fastify.get("/api/adb/status", async () => {
    try {
      const devices = await adbRunner.devices();
      return {
        available: true,
        devices,
        defaultPackage: DEFAULT_CODM_PACKAGE,
        supportedPackages: [...SUPPORTED_CODM_PACKAGES],
        replaySubdir: REPLAY_SUBDIR,
      };
    } catch (err) {
      return {
        available: false,
        devices: [],
        error: err instanceof Error ? err.message : String(err),
        defaultPackage: DEFAULT_CODM_PACKAGE,
        supportedPackages: [...SUPPORTED_CODM_PACKAGES],
        replaySubdir: REPLAY_SUBDIR,
      };
    }
  });

  fastify.post("/api/adb/sync", async (request, reply) => {
    const body = syncBodySchema.parse(request.body);
    const packageName = body.packageName ?? DEFAULT_CODM_PACKAGE;
    const scrimId = body.scrimId ?? null;
    const customOnly = body.customOnly ?? true;

    if (scrimId && !db.getScrimById(scrimId)) {
      return reply.code(400).send({ error: `Unknown scrimId: ${scrimId}` });
    }

    let remoteFiles: string[];
    try {
      remoteFiles = await adbRunner.listReplayFiles(packageName, body.serial);
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : "Failed to list ADB replay files",
        packageName,
      });
    }

    let imported = 0;
    let duplicates = 0;
    let skippedRanked = 0;
    let skippedTraining = 0;
    let skippedOther = 0;
    const replays: ReplaySummary[] = [];
    const errors: Array<{ file: string; error: string }> = [];

    for (const remotePath of remoteFiles) {
      const filename = path.posix.basename(remotePath);
      try {
        if (adbRunner.pullReplayHeader) {
          try {
            const headBuf = await adbRunner.pullReplayHeader(remotePath, 65_536, body.serial);
            const hdr = inspectReplayHeaderPrefix(headBuf);
            if (customOnly && hdr.roomType !== "custom") {
              if (hdr.roomType === "ranked") skippedRanked++;
              else if (hdr.roomType === "training") skippedTraining++;
              else skippedOther++;
              continue;
            }
            const existing = db.findReplaySummaryByFilenameAndHeader(
              filename,
              hdr.matchSessionId,
              hdr.recordedAt,
            );
            if (existing) {
              duplicates++;
              replays.push(existing);
              continue;
            }
          } catch (peekErr) {
            // Only fall back to full pull if header exceeded 64KB prefix or peek failed;
            // explicit unsupported versions or truncated junk fail cleanly on full pull below.
            if (peekErr instanceof ReplayDecodeError && peekErr.code === "UNSUPPORTED_VERSION") {
              skippedOther++;
              continue;
            }
          }
        }

        const buf = await adbRunner.pullReplayFile(remotePath, body.serial);
        const res = ingestReplayBuffer(db, dataDir, buf, {
          filename,
          scrimId,
          packageName,
        });
        if (res.duplicate) {
          duplicates++;
        } else {
          imported++;
        }
        replays.push(res.summary);
      } catch (err) {
        if (err instanceof ReplayDecodeError && err.code === "NON_CUSTOM_ROOM_REJECTED") {
          const msg = err.message.toLowerCase();
          if (msg.includes("ranked")) skippedRanked++;
          else if (msg.includes("training")) skippedTraining++;
          else skippedOther++;
          continue;
        }
        errors.push({
          file: remotePath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const skippedNonCustom = skippedRanked + skippedTraining + skippedOther;
    return {
      packageName,
      serial: body.serial ?? null,
      remoteDir: `/sdcard/Android/data/${packageName}/${REPLAY_SUBDIR}`,
      readOnly: true,
      customOnly,
      found: remoteFiles.length,
      imported,
      duplicates,
      skippedRanked,
      skippedTraining,
      skippedOther,
      skippedNonCustom,
      errors,
      replays,
    };
  });
};
