import fs from "node:fs";
import path from "node:path";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../db.js";
import { DefaultDriveRunner } from "../services/drive-runner.js";
import { ingestReplayBuffer } from "../services/replay-ingest.js";
import type { DriveRunner, ReplaySummary } from "../types.js";

export const DRIVE_FOLDER_ID = "1rdQmkHZ6d5G1yCe9n5w8mIrxlHxQoZpq";
export const DRIVE_FOLDER_URL = `https://drive.google.com/drive/folders/${DRIVE_FOLDER_ID}`;

export interface DriveRouteDeps {
  db: AppDatabase;
  dataDir: string;
  samplesDir: string;
  driveRunner?: DriveRunner;
}

const importLocalBodySchema = z
  .object({
    dir: z.string().min(1).optional(),
    scrimId: z.string().min(1).nullable().optional(),
    region: z.enum(["garena", "global"]).optional(),
    filenames: z.array(z.string().min(1)).optional(),
  })
  .optional()
  .default({});

function listBinFilesInDir(dirPath: string): Array<{ filename: string; sizeBytes: number }> {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".bin"))
    .map((e) => {
      const st = fs.statSync(path.join(dirPath, e.name));
      return { filename: e.name, sizeBytes: st.size };
    })
    .sort((a, b) => a.filename.localeCompare(b.filename));
}

export const driveRoutes: FastifyPluginAsync<DriveRouteDeps> = async (fastify, opts) => {
  const { db, dataDir, samplesDir } = opts;
  const driveRunner = opts.driveRunner ?? new DefaultDriveRunner();

  fastify.get("/api/drive/status", async () => {
    const resolvedSamples = path.resolve(samplesDir);
    return {
      folderId: DRIVE_FOLDER_ID,
      folderUrl: DRIVE_FOLDER_URL,
      localSamplesDir: resolvedSamples,
      exists: fs.existsSync(resolvedSamples),
      availableFiles: listBinFilesInDir(resolvedSamples),
    };
  });

  fastify.post("/api/drive/import-local", async (request, reply) => {
    const body = importLocalBodySchema.parse(request.body);
    const targetDir = body.dir ? path.resolve(body.dir) : path.resolve(samplesDir);
    const scrimId = body.scrimId ?? null;

    if (scrimId && !db.getScrimById(scrimId)) {
      return reply.code(400).send({ error: `Unknown scrimId: ${scrimId}` });
    }

    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      return reply.code(400).send({ error: `Directory does not exist: ${targetDir}` });
    }

    let files = listBinFilesInDir(targetDir);
    if (body.filenames && body.filenames.length > 0) {
      const wanted = new Set(body.filenames.map((f) => path.basename(f)));
      files = files.filter((f) => wanted.has(f.filename));
    }

    let imported = 0;
    let duplicates = 0;
    const replays: ReplaySummary[] = [];
    const errors: Array<{ file: string; error: string }> = [];

    for (const file of files) {
      const fullPath = path.join(targetDir, file.filename);
      try {
        const buf = fs.readFileSync(fullPath);
        const res = ingestReplayBuffer(
          db,
          dataDir,
          new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
          {
            filename: file.filename,
            scrimId,
            region: body.region,
          },
        );
        if (res.duplicate) {
          duplicates++;
        } else {
          imported++;
        }
        replays.push(res.summary);
      } catch (err) {
        errors.push({
          file: file.filename,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      folderId: DRIVE_FOLDER_ID,
      folderUrl: DRIVE_FOLDER_URL,
      dir: targetDir,
      found: files.length,
      imported,
      duplicates,
      errors,
      replays,
    };
  });

  fastify.post("/api/drive/sync", async (request, reply) => {
    const body = z
      .object({
        folderId: z.string().min(1).optional(),
        scrimId: z.string().min(1).nullable().optional(),
        region: z.enum(["garena", "global"]).optional(),
        filenames: z.array(z.string().min(1)).optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
      })
      .optional()
      .default({})
      .parse(request.body);

    const folderId = body.folderId ?? DRIVE_FOLDER_ID;
    const scrimId = body.scrimId ?? null;
    if (scrimId && !db.getScrimById(scrimId)) {
      return reply.code(400).send({ error: `Unknown scrimId: ${scrimId}` });
    }

    let remoteFiles;
    try {
      remoteFiles = await driveRunner.listBinFiles(folderId);
    } catch (err) {
      return reply.code(503).send({
        error: err instanceof Error ? err.message : String(err),
        hint: "Ensure Google Drive CLI ('gdrive') is authenticated, or pull .bin files locally and call POST /api/drive/import-local.",
      });
    }

    if (body.filenames && body.filenames.length > 0) {
      const wanted = new Set(body.filenames.map((f) => path.basename(f)));
      remoteFiles = remoteFiles.filter((f) => wanted.has(f.name));
    }
    if (body.limit !== undefined) {
      remoteFiles = remoteFiles.slice(0, body.limit);
    }

    let imported = 0;
    let duplicates = 0;
    const replays: ReplaySummary[] = [];
    const errors: Array<{ file: string; error: string }> = [];

    for (const file of remoteFiles) {
      try {
        const bytes = await driveRunner.downloadFile(file.id);
        const res = ingestReplayBuffer(db, dataDir, bytes, {
          filename: file.name,
          scrimId,
          region: body.region,
        });
        if (res.duplicate) {
          duplicates++;
        } else {
          imported++;
        }
        replays.push(res.summary);
      } catch (err) {
        errors.push({
          file: file.name,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      folderId,
      folderUrl: `https://drive.google.com/drive/folders/${folderId}`,
      found: remoteFiles.length,
      imported,
      duplicates,
      errors,
      replays,
    };
  });
};
