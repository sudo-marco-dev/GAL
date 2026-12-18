import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { DriveRemoteFile, DriveRunner } from "../types.js";

const execFileAsync = promisify(execFile);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.message} ${String((err as { stderr?: unknown }).stderr ?? "")}` : String(err);
  return /rateLimitExceeded|RATE_LIMIT_EXCEEDED|Quota exceeded/i.test(msg);
}

export class DefaultDriveRunner implements DriveRunner {
  private readonly gdriveBin: string;

  constructor(gdriveBin = "gdrive") {
    this.gdriveBin = gdriveBin;
  }

  private async runWithRetry(args: string[], timeoutMs: number): Promise<string> {
    let lastErr: unknown;
    const retryDelaysMs = [5_000, 15_000, 25_000];
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
      try {
        const { stdout } = await execFileAsync(this.gdriveBin, args, {
          timeout: timeoutMs,
          maxBuffer: 8 * 1024 * 1024,
        });
        return stdout;
      } catch (err) {
        lastErr = err;
        if (!isRateLimitError(err) || attempt === retryDelaysMs.length) {
          throw err;
        }
        await sleep(retryDelaysMs[attempt]);
      }
    }
    throw lastErr;
  }

  async listBinFiles(folderId: string): Promise<DriveRemoteFile[]> {
    const stdout = await this.runWithRetry(
      ["readonly", "ls", folderId, "--max", "200", "--json"],
      30_000,
    );

    const parsed = JSON.parse(stdout) as Array<{
      id?: string;
      name?: string;
      mimeType?: string;
      size?: string | number;
    }>;

    const files: DriveRemoteFile[] = [];
    for (const item of parsed) {
      if (!item.id || !item.name) continue;
      if (!item.name.toLowerCase().endsWith(".bin")) continue;
      const parsedSize =
        typeof item.size === "number"
          ? item.size
          : typeof item.size === "string" && item.size.trim().length > 0
            ? Number(item.size)
            : undefined;
      files.push({
        id: item.id,
        name: item.name,
        mimeType: item.mimeType,
        sizeBytes: Number.isFinite(parsedSize) ? parsedSize : undefined,
      });
    }
    return files;
  }

  async downloadFile(fileId: string): Promise<Uint8Array> {
    // Pace consecutive downloads gently to respect Drive API per-minute quotas
    await sleep(500);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codm-gdrive-dl-"));
    const outPath = path.join(tmpDir, `${fileId}.bin`);
    try {
      await this.runWithRetry(
        ["readonly", "download", fileId, "--out", outPath],
        90_000,
      );
      if (!fs.existsSync(outPath)) {
        throw new Error(`gdrive download produced no file for id ${fileId}`);
      }
      const buf = fs.readFileSync(outPath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
