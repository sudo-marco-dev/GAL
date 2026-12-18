import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { parseReplay, type MatchReplayV1, type ReplayRegion } from "@codm/replay-parser";

export interface ParseJobInput {
  id: string;
  buffer: Uint8Array;
  region?: ReplayRegion;
}

export interface ParseJobResult {
  id: string;
  replay?: MatchReplayV1;
  error?: string;
}

interface WorkerRequestMsg {
  id: string;
  buffer: Uint8Array;
  region?: ReplayRegion;
}

interface WorkerResponseMsg {
  id: string;
  replay?: MatchReplayV1;
  error?: string;
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  port.on("message", (msg: WorkerRequestMsg) => {
    try {
      const buf =
        msg.buffer instanceof Uint8Array
          ? msg.buffer
          : new Uint8Array(msg.buffer as ArrayBufferLike);
      const replay = parseReplay(buf, msg.region ? { region: msg.region } : undefined);
      port.postMessage({ id: msg.id, replay } satisfies WorkerResponseMsg);
    } catch (err) {
      port.postMessage({
        id: msg.id,
        error: err instanceof Error ? err.message : String(err),
      } satisfies WorkerResponseMsg);
    }
  });
}

function defaultWorkerConcurrency(): number {
  const cores = typeof os.availableParallelism === "function" ? os.availableParallelism() : 4;
  return Math.min(6, Math.max(1, cores - 1));
}

export async function parseBuffersParallel(
  items: ParseJobInput[],
  concurrency = defaultWorkerConcurrency(),
): Promise<ParseJobResult[]> {
  if (items.length === 0) return [];

  const workerFile = fileURLToPath(import.meta.url);
  const canSpawnWorker =
    items.length > 1 &&
    concurrency > 1 &&
    workerFile.endsWith(".js") &&
    fs.existsSync(workerFile);

  if (!canSpawnWorker) {
    return items.map((item) => {
      try {
        const replay = parseReplay(
          item.buffer,
          item.region ? { region: item.region } : undefined,
        );
        return { id: item.id, replay };
      } catch (err) {
        return {
          id: item.id,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
  }

  const results: ParseJobResult[] = new Array(items.length);
  const workerCount = Math.min(concurrency, items.length);
  let nextIdx = 0;

  await new Promise<void>((resolve) => {
    let activeWorkers = workerCount;
    let settled = false;

    const finishWorker = () => {
      activeWorkers -= 1;
      if (activeWorkers <= 0 && !settled) {
        settled = true;
        resolve();
      }
    };

    for (let w = 0; w < workerCount; w++) {
      const worker = new Worker(workerFile);
      let currentIdx = -1;

      const dispatchNext = () => {
        if (nextIdx >= items.length) {
          currentIdx = -1;
          void worker.terminate().finally(finishWorker);
          return;
        }
        currentIdx = nextIdx++;
        const job = items[currentIdx];
        worker.postMessage({
          id: job.id,
          buffer: job.buffer,
          region: job.region,
        } satisfies WorkerRequestMsg);
      };

      worker.on("message", (res: WorkerResponseMsg) => {
        if (currentIdx >= 0) {
          results[currentIdx] = res;
        }
        dispatchNext();
      });

      worker.on("error", (err) => {
        if (currentIdx >= 0 && !results[currentIdx]) {
          results[currentIdx] = {
            id: items[currentIdx].id,
            error: err instanceof Error ? err.message : String(err),
          };
        }
        void worker.terminate().finally(finishWorker);
      });

      dispatchNext();
    }
  });

  // Safety fallback if any slot remained empty due to unexpected worker exit
  for (let i = 0; i < items.length; i++) {
    if (!results[i]) {
      const item = items[i];
      try {
        results[i] = {
          id: item.id,
          replay: parseReplay(item.buffer, item.region ? { region: item.region } : undefined),
        };
      } catch (err) {
        results[i] = {
          id: item.id,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  return results;
}
