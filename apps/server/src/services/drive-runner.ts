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

export class DefaultDriveRunner implements DriveRunner {
  private readonly gdriveBin: string;

  constructor(gdriveBin = "gdrive") {
    this.gdriveBin = gdriveBin;
  }

  async listBinFiles(folderId: string): Promise<DriveRemoteFile[]> {
    const query = `'${folderId}' in parents and trashed = false`;
    const { stdout } = await execFileAsync(
      this.gdriveBin,
      ["files", "list", "--query", query, "--max", "50", "--skip-header"],
      { timeout: 25_000, maxBuffer: 4 * 1024 * 1024 },
    );

    const files: DriveRemoteFile[] = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      // gdrive files list table columns separated by 2+ spaces: Id  Name  Type  Size  Created
      const cols = line.split(/\s{2,}/);
      if (cols.length >= 2) {
        const id = cols[0].trim();
        const name = cols[1].trim();
        if (name.toLowerCase().endsWith(".bin")) {
          files.push({ id, name });
        }
      }
    }
    return files;
  }

  async downloadFile(fileId: string): Promise<Uint8Array> {
    // Pace consecutive downloads gently to respect Drive API per-minute quotas
    await sleep(300);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codm-gdrive-dl-"));
    try {
      await execFileAsync(
        this.gdriveBin,
        ["files", "download", "--destination", tmpDir, "--overwrite", fileId],
        { timeout: 60_000 },
      );
      const entries = fs.readdirSync(tmpDir);
      if (entries.length === 0) {
        throw new Error(`gdrive download produced no file for id ${fileId}`);
      }
      const buf = fs.readFileSync(path.join(tmpDir, entries[0]));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
