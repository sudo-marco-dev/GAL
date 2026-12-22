const L1_MAX_ENTRIES = 64;
const l1Cache = new Map<string, { data: unknown; updatedAt: number }>();

const LS_PREFIX = "codm-tactical:v2:";
const IDB_NAME = "codm-tactical-cache";
const IDB_STORE = "replays";
const IDB_VERSION = 2;
const IDB_MAX_REPLAYS = 4;

export function getMemoryCache<T>(key: string, maxAgeMs = 120_000): T | null {
  const entry = l1Cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.updatedAt > maxAgeMs) {
    l1Cache.delete(key);
    return null;
  }
  l1Cache.delete(key);
  l1Cache.set(key, entry);
  return entry.data as T;
}

export function setMemoryCache<T>(key: string, data: T): void {
  if (l1Cache.size >= L1_MAX_ENTRIES) {
    const oldest = l1Cache.keys().next().value;
    if (oldest !== undefined) l1Cache.delete(oldest);
  }
  l1Cache.set(key, { data, updatedAt: Date.now() });
}

export function getLocalSnapshot<T>(key: string): T | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${LS_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data: T; updatedAt: number };
    return parsed?.data ?? null;
  } catch {
    return null;
  }
}

export function setLocalSnapshot<T>(key: string, data: T): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(
      `${LS_PREFIX}${key}`,
      JSON.stringify({ data, updatedAt: Date.now() }),
    );
  } catch {
    // Ignore quota or private-browsing storage errors
  }
}

function openReplayIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (db.objectStoreNames.contains(IDB_STORE)) {
          db.deleteObjectStore(IDB_STORE);
        }
        db.createObjectStore(IDB_STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export interface CachedReplayBundle<TDetail = unknown, TAnalytics = unknown, TDebrief = unknown, TUtil = unknown> {
  id: string;
  updatedAt: number;
  detail: TDetail;
  analytics?: TAnalytics | null;
  debrief?: TDebrief | null;
  utility?: TUtil | null;
}

export async function getCachedReplayBundle<TDetail, TAnalytics, TDebrief, TUtil>(
  replayId: string,
): Promise<CachedReplayBundle<TDetail, TAnalytics, TDebrief, TUtil> | null> {
  const memHit = getMemoryCache<CachedReplayBundle<TDetail, TAnalytics, TDebrief, TUtil>>(
    `replay-bundle:${replayId}`,
    600_000,
  );
  if (memHit) return memHit;

  const db = await openReplayIdb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(replayId);
      req.onsuccess = () => {
        const val = (req.result as CachedReplayBundle<TDetail, TAnalytics, TDebrief, TUtil> | undefined) ?? null;
        if (val) {
          setMemoryCache(`replay-bundle:${replayId}`, val);
        }
        resolve(val);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function setCachedReplayBundle<TDetail, TAnalytics, TDebrief, TUtil>(
  bundle: Omit<CachedReplayBundle<TDetail, TAnalytics, TDebrief, TUtil>, "updatedAt">,
): Promise<void> {
  const record: CachedReplayBundle<TDetail, TAnalytics, TDebrief, TUtil> = {
    ...bundle,
    updatedAt: Date.now(),
  };
  setMemoryCache(`replay-bundle:${bundle.id}`, record);

  const db = await openReplayIdb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      store.put(record);
      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const items = (allReq.result as CachedReplayBundle[]) ?? [];
        if (items.length > IDB_MAX_REPLAYS) {
          items.sort((a, b) => a.updatedAt - b.updatedAt);
          for (const stale of items.slice(0, items.length - IDB_MAX_REPLAYS)) {
            store.delete(stale.id);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function invalidateMapDetailCache(mapId?: number | string): void {
  if (mapId !== undefined && mapId !== null) {
    l1Cache.delete(`map-detail:${String(mapId)}`);
    return;
  }
  for (const key of Array.from(l1Cache.keys())) {
    if (key.startsWith("map-detail:")) {
      l1Cache.delete(key);
    }
  }
}

export function invalidateClientCache(scope: "replays" | "analytics" | "all" = "all"): void {
  for (const key of Array.from(l1Cache.keys())) {
    if (
      scope === "all" ||
      (scope === "replays" &&
        (key.startsWith("replays:") ||
          key.startsWith("replay-bundle:") ||
          key.startsWith("map-detail:") ||
          key.startsWith("scrims:") ||
          key.startsWith("teams"))) ||
      (scope === "analytics" && (key.startsWith("overview:") || key.startsWith("utility:") || key.startsWith("spawns:") || key.startsWith("scouting:") || key.startsWith("heatmap:")))
    ) {
      l1Cache.delete(key);
    }
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const k = window.localStorage.key(i);
        if (!k || !k.startsWith(LS_PREFIX)) continue;
        const shortKey = k.slice(LS_PREFIX.length);
        if (
          scope === "all" ||
          (scope === "replays" && (shortKey.startsWith("replays:") || shortKey.startsWith("scrims:") || shortKey === "teams")) ||
          (scope === "analytics" && shortKey.startsWith("overview:"))
        ) {
          window.localStorage.removeItem(k);
        }
      }
    }
  } catch {
    // ignore
  }
  if (scope === "all" || scope === "replays") {
    void openReplayIdb()
      .then((db: IDBDatabase | null) => {
        if (!db) return;
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).clear();
      })
      .catch(() => {});
  }
}

export async function clearReplayIdbCache(): Promise<void> {
  l1Cache.clear();
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const k = window.localStorage.key(i);
        if (k?.startsWith(LS_PREFIX)) window.localStorage.removeItem(k);
      }
    }
  } catch {
    // ignore
  }
  const db = await openReplayIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
