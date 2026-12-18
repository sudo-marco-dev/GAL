import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { REPLAY_SUBDIR, type AdbDevice, type AdbRunner } from "../types.js";

const execFileAsync = promisify(execFile);

export function resolveAdbExecutable(): string {
  if (process.env.ADB_PATH && fs.existsSync(process.env.ADB_PATH)) {
    return process.env.ADB_PATH;
  }
  if (process.platform === "win32") {
    const candidates = [
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", "adb.exe")
        : "",
      "C:\\Android\\platform-tools\\adb.exe",
      "C:\\platform-tools\\adb.exe",
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return "adb.exe";
  }
  return "adb";
}

export function parseAdbDevicesOutput(stdout: string): AdbDevice[] {
  const devices: AdbDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices")) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 2) {
      const serial = parts[0];
      const state = parts[1];
      const modelPart = parts.find((p) => p.startsWith("model:"));
      devices.push({
        serial,
        state,
        model: modelPart ? modelPart.slice("model:".length) : undefined,
      });
    }
  }
  return devices;
}

function quotePosixShellArg(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export class DefaultAdbRunner implements AdbRunner {
  private readonly adbBin: string;

  constructor(adbBin = resolveAdbExecutable()) {
    this.adbBin = adbBin;
  }

  private async runAdb(args: string[], encoding: "utf8" | "buffer" = "utf8"): Promise<string | Buffer> {
    if (encoding === "buffer") {
      const { stdout } = await execFileAsync(this.adbBin, args, {
        encoding: "buffer",
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      });
      return stdout;
    }
    const { stdout } = await execFileAsync(this.adbBin, args, {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  }

  public async devices(): Promise<AdbDevice[]> {
    const out = (await this.runAdb(["devices", "-l"], "utf8")) as string;
    return parseAdbDevicesOutput(out);
  }

  public async listReplayFiles(packageName: string, serial?: string): Promise<string[]> {
    const remoteDir = `/sdcard/Android/data/${packageName}/${REPLAY_SUBDIR}`;
    const prefix = serial ? ["-s", serial] : [];
    const out = (await this.runAdb(
      [
        ...prefix,
        "shell",
        "find",
        quotePosixShellArg(remoteDir),
        "-maxdepth",
        "4",
        "-type",
        "f",
        "-name",
        quotePosixShellArg("*.bin"),
      ],
      "utf8",
    )) as string;
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && l.endsWith(".bin") && !l.includes("No such file"))
      .map((entry) => (entry.startsWith("/") ? entry : `${remoteDir}/${entry}`))
      .sort((a, b) => path.posix.basename(b).localeCompare(path.posix.basename(a)));
  }

  /** Strictly read-only prefix read via `exec-out head -c` to classify roomType before full pull. */
  public async pullReplayHeader(
    remotePath: string,
    maxBytes = 65_536,
    serial?: string,
  ): Promise<Uint8Array> {
    const prefix = serial ? ["-s", serial] : [];
    const out = (await this.runAdb(
      [...prefix, "exec-out", "head", "-c", String(Math.max(1024, Math.floor(maxBytes))), remotePath],
      "buffer",
    )) as Buffer;
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }

  /** Strictly read-only stream pull via `exec-out cat` (never mutates device files). */
  public async pullReplayFile(remotePath: string, serial?: string): Promise<Uint8Array> {
    const prefix = serial ? ["-s", serial] : [];
    const out = (await this.runAdb(
      [...prefix, "exec-out", "cat", remotePath],
      "buffer",
    )) as Buffer;
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
}
