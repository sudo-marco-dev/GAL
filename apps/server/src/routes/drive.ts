import fs from "node:fs";
import path from "node:path";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppDatabase } from "../db.js";
import { DefaultDriveRunner } from "../services/drive-runner.js";
import { parseBuffersParallel } from "../services/parse-worker.js";
import { computeSha256Hex, ingestParsedReplay } from "../services/replay-ingest.js";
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
    teamTag: z.string().trim().max(80).nullable().optional(),
    region: z.enum(["garena", "global"]).optional(),
    filenames: z.array(z.string().min(1)).optional(),
    recursive: z.boolean().optional().default(true),
  })
  .optional()
  .default({});

export function extractDriveFolderId(rawInput: string): string {
  const trimmed = rawInput.trim();
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch) return folderMatch[1];
  const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idParamMatch) return idParamMatch[1];
  return trimmed;
}

function listBinFilesInDir(
  dirPath: string,
  recursive = true,
  rootDir = dirPath,
): Array<{ filename: string; fullPath: string; sizeBytes: number }> {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const results: Array<{ filename: string; fullPath: string; sizeBytes: number }> = [];
  for (const e of entries) {
    const fullPath = path.join(dirPath, e.name);
    if (e.isDirectory()) {
      if (recursive) {
        results.push(...listBinFilesInDir(fullPath, true, rootDir));
      }
      continue;
    }
    if (e.isFile() && e.name.toLowerCase().endsWith(".bin")) {
      const st = fs.statSync(fullPath);
      const rel = path.relative(rootDir, fullPath);
      results.push({ filename: rel || e.name, fullPath, sizeBytes: st.size });
    }
  }
  return results.sort((a, b) => a.filename.localeCompare(b.filename));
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
      availableFiles: listBinFilesInDir(resolvedSamples, true).map(({ filename, sizeBytes }) => ({
        filename,
        sizeBytes,
      })),
    };
  });

  fastify.post("/api/drive/import-local", async (request, reply) => {
    const body = importLocalBodySchema.parse(request.body);
    const targetDir = body.dir ? path.resolve(body.dir) : path.resolve(samplesDir);
    const extraRoots = (process.env.GAL_ALLOWED_IMPORT_DIRS ?? "")
      .split(/[;,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedRoots = [path.resolve(samplesDir), path.resolve(dataDir), ...extraRoots.map((r) => path.resolve(r))];
    const isAllowed = allowedRoots.some((root) => {
      const rel = path.relative(root, targetDir);
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    });
    if (!isAllowed) {
      return reply.code(403).send({
        error: `Directory is outside allowed import roots (samples/, data/, or GAL_ALLOWED_IMPORT_DIRS): ${targetDir}`,
      });
    }
    const scrimId = body.scrimId ?? null;

    if (scrimId && !db.getScrimById(scrimId)) {
      return reply.code(400).send({ error: `Unknown scrimId: ${scrimId}` });
    }

    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      return reply.code(400).send({ error: `Directory does not exist: ${targetDir}` });
    }

    let files = listBinFilesInDir(targetDir, body.recursive);
    if (body.filenames && body.filenames.length > 0) {
      const wanted = new Set(body.filenames.map((f) => path.basename(f)));
      files = files.filter((f) => wanted.has(path.basename(f.filename)) || wanted.has(f.filename));
    }

    let imported = 0;
    let duplicates = 0;
    const replays: ReplaySummary[] = [];
    const errors: Array<{ file: string; error: string }> = [];

    const pending: Array<{
      filename: string;
      relName: string;
      buffer: Uint8Array;
      sha256: string;
    }> = [];

    for (const file of files) {
      const fullPath = file.fullPath;
      const baseName = path.basename(file.filename);
      try {
        const buf = fs.readFileSync(fullPath);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        const sha256 = computeSha256Hex(bytes);
        const existing = db.findReplayBySha256(sha256);
        if (existing) {
          duplicates++;
          replays.push(existing.summary);
        } else {
          pending.push({
            filename: baseName,
            relName: file.filename,
            buffer: bytes,
            sha256,
          });
        }
      } catch (err) {
        errors.push({
          file: file.filename,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (pending.length > 0) {
      const parsedResults = await parseBuffersParallel(
        pending.map((item, idx) => ({
          id: String(idx),
          buffer: item.buffer,
          region: body.region,
        })),
      );

      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        const parsedRes = parsedResults[i];
        if (!parsedRes?.replay || parsedRes.error) {
          errors.push({
            file: item.relName,
            error: parsedRes?.error ?? "Unknown parse error",
          });
          continue;
        }
        try {
          const res = ingestParsedReplay(db, dataDir, item.buffer, parsedRes.replay, {
            filename: item.filename,
            scrimId,
            teamTag: body.teamTag?.trim() || null,
            region: body.region,
            sha256: item.sha256,
          });
          if (res.duplicate) {
            duplicates++;
          } else {
            imported++;
          }
          replays.push(res.summary);
        } catch (err) {
          errors.push({
            file: item.relName,
            error: err instanceof Error ? err.message : String(err),
          });
        }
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
        teamTag: z.string().trim().max(80).nullable().optional(),
        region: z.enum(["garena", "global"]).optional(),
        filenames: z.array(z.string().min(1)).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .optional()
      .default({})
      .parse(request.body);

    const folderId = body.folderId ? extractDriveFolderId(body.folderId) : DRIVE_FOLDER_ID;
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

    const pending: Array<{
      filename: string;
      buffer: Uint8Array;
      sha256: string;
    }> = [];

    for (const file of remoteFiles) {
      try {
        const bytes = await driveRunner.downloadFile(file.id);
        const sha256 = computeSha256Hex(bytes);
        const existing = db.findReplayBySha256(sha256);
        if (existing) {
          duplicates++;
          replays.push(existing.summary);
        } else {
          pending.push({
            filename: file.name,
            buffer: bytes,
            sha256,
          });
        }
      } catch (err) {
        errors.push({
          file: file.name,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (pending.length > 0) {
      const parsedResults = await parseBuffersParallel(
        pending.map((item, idx) => ({
          id: String(idx),
          buffer: item.buffer,
          region: body.region,
        })),
      );

      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        const parsedRes = parsedResults[i];
        if (!parsedRes?.replay || parsedRes.error) {
          errors.push({
            file: item.filename,
            error: parsedRes?.error ?? "Unknown parse error",
          });
          continue;
        }
        try {
          const res = ingestParsedReplay(db, dataDir, item.buffer, parsedRes.replay, {
            filename: item.filename,
            scrimId,
            teamTag: body.teamTag?.trim() || null,
            region: body.region,
            sha256: item.sha256,
          });
          if (res.duplicate) {
            duplicates++;
          } else {
            imported++;
          }
          replays.push(res.summary);
        } catch (err) {
          errors.push({
            file: item.filename,
            error: err instanceof Error ? err.message : String(err),
          });
        }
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
