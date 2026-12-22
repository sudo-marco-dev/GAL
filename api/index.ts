import type { IncomingMessage, ServerResponse } from "node:http";
import { buildCloudServer } from "../apps/server/dist/cloud-app.js";

let appPromise: ReturnType<typeof buildCloudServer> | null = null;

function getServer() {
  if (!appPromise) {
    appPromise = buildCloudServer();
  }
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await getServer();
  app.server.emit("request", req, res);
}
