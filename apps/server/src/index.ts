import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer } from "./app.js";

export { buildServer, type ServerInstance } from "./app.js";
export { AppDatabase } from "./db.js";
export * from "./types.js";

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    const entryPath = fs.realpathSync(path.resolve(process.argv[1]));
    return selfPath === entryPath;
  } catch {
    return false;
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvLocal = path.resolve(__dirname, "../../..", ".env.local");
if (typeof process.loadEnvFile === "function" && fs.existsSync(rootEnvLocal)) {
  try {
    process.loadEnvFile(rootEnvLocal);
  } catch {
    // Allow explicit shell env vars to continue cleanly
  }
}

if (isMainModule()) {
  const port = Number(process.env.PORT ?? 3001);
  const host = process.env.HOST ?? "127.0.0.1";

  const server = await buildServer({
    dbPath: process.env.CODM_DB_PATH,
    dataDir: process.env.CODM_DATA_DIR,
    samplesDir: process.env.CODM_SAMPLES_DIR,
  });

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await server.listen({ port, host });
  console.log(`@codm/server listening on http://${host}:${port}`);
}
