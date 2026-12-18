import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const rootDir = resolve(import.meta.dirname, "..");
const serverPkg = resolve(rootDir, "apps/server/package.json");
const webPkg = resolve(rootDir, "apps/web/package.json");

if (!existsSync(serverPkg) || !existsSync(webPkg)) {
  console.error(
    "Missing workspace packages: expected apps/server/package.json and apps/web/package.json"
  );
  process.exit(1);
}

const isWin = process.platform === "win32";
const npmCmd = isWin ? "npm.cmd" : "npm";

const services = [
  { name: "server", args: ["run", "dev", "--workspace=@codm/server"] },
  { name: "web", args: ["run", "dev", "--workspace=@codm/web"] },
];

const children = new Map();
let shuttingDown = false;

function killChildTree(child) {
  if (!child || child.exitCode !== null || child.killed) {
    return;
  }
  if (isWin && child.pid) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    child.kill("SIGTERM");
  }
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children.values()) {
    killChildTree(child);
  }
  setTimeout(() => process.exit(exitCode), 150).unref();
}

for (const svc of services) {
  const child = isWin
    ? spawn("cmd.exe", ["/d", "/s", "/c", `npm ${svc.args.join(" ")}`], {
        cwd: rootDir,
        stdio: "inherit",
        env: process.env,
      })
    : spawn(npmCmd, svc.args, {
        cwd: rootDir,
        stdio: "inherit",
        env: process.env,
      });

  children.set(svc.name, child);

  child.on("error", (err) => {
    console.error(`[dev:${svc.name}] failed to start:`, err.message);
    shutdown(1);
  });

  child.on("exit", (code, signal) => {
    children.delete(svc.name);
    if (!shuttingDown) {
      const reason = signal ? `signal ${signal}` : `code ${code ?? 0}`;
      console.log(`[dev:${svc.name}] exited with ${reason}`);
      shutdown(code && code !== 0 ? code : 0);
    }
  });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
