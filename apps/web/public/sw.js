/* PRISM Service Worker — App shell precache + LRU map cache + strict API bypass */
const SW_VERSION = "__SW_VERSION__";
const SHELL_CACHE = `prism-shell-${SW_VERSION}`;
const MAPS_CACHE = "prism-maps-v1";
const MAPS_MAX_ENTRIES = 24;

/** @type {string[]} */
const PRECACHE_URLS = __PRECACHE_URLS__;

function classifyRequest(reqUrl, method, acceptHeader, origin, hasRange) {
  if (method !== "GET" || hasRange) return "bypass";
  let parsed;
  try {
    parsed = new URL(reqUrl);
  } catch {
    return "bypass";
  }
  if (parsed.origin !== origin) return "bypass";
  if (parsed.pathname.startsWith("/api/")) return "bypass";
  if (parsed.pathname === "/sw.js") return "bypass";

  if (parsed.pathname.startsWith("/maps/") && /\.(webp|png)$/i.test(parsed.pathname)) {
    return "map-lru";
  }
  if (acceptHeader && acceptHeader.includes("text/html")) {
    return "navigation";
  }
  if (parsed.pathname === "/manifest.webmanifest") {
    return "manifest";
  }
  if (
    parsed.pathname.startsWith("/assets/") ||
    parsed.pathname.startsWith("/icons/") ||
    parsed.pathname === "/apple-touch-icon.png" ||
    parsed.pathname === "/offline.html"
  ) {
    return "shell-static";
  }
  return "bypass";
}

async function trimLruCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  const excess = keys.length - maxEntries;
  if (excess <= 0) return;
  for (let i = 0; i < excess; i += 1) {
    await cache.delete(keys[i]);
  }
}

async function handleMapLru(request) {
  const cache = await caches.open(MAPS_CACHE);
  const cached = await cache.match(request);
  if (cached) {
    // Bump recency by reinserting the response at the tail of Cache keys
    try {
      await cache.delete(request);
      await cache.put(request, cached.clone());
    } catch {
      // Non-fatal if cache write fails on low storage
    }
    return cached;
  }
  const response = await fetch(request);
  if (response && response.ok && response.type === "basic") {
    try {
      await cache.put(request, response.clone());
      await trimLruCache(MAPS_CACHE, MAPS_MAX_ENTRIES);
    } catch {
      // Ignore quota errors on mobile devices
    }
  }
  return response;
}

async function handleShellStatic(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok && response.type === "basic") {
    try {
      await cache.put(request, response.clone());
    } catch {
      // Ignore quota errors
    }
  }
  return response;
}

async function handleManifest(request) {
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response && response.ok && response.type === "basic") {
      const cache = await caches.open(SHELL_CACHE);
      try {
        await cache.put(request, response.clone());
      } catch {
        // Ignore quota errors
      }
    }
    return response;
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    const cached =
      (await cache.match(request)) || (await cache.match("/manifest.webmanifest"));
    if (cached) return cached;
    return new Response("{}", {
      status: 503,
      headers: { "Content-Type": "application/manifest+json; charset=utf-8" },
    });
  }
}

async function handleNavigation(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    const appShell = (await cache.match("/index.html")) || (await cache.match("/"));
    if (appShell) return appShell;
    const offline = await cache.match("/offline.html");
    if (offline) return offline;
    return new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      if (!Array.isArray(PRECACHE_URLS) || PRECACHE_URLS.length === 0) return;
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const req = new Request(url, { cache: "reload" });
            const res = await fetch(req);
            if (res && res.ok) {
              await cache.put(url, res);
            }
          } catch {
            // Skip individual missing assets during install instead of aborting SW
          }
        }),
      );
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith("prism-shell-") && name !== SHELL_CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const strategy = classifyRequest(
    request.url,
    request.method,
    request.headers.get("accept") || "",
    self.location.origin,
    request.headers.has("range"),
  );
  if (strategy === "bypass") return;
  if (strategy === "map-lru") {
    event.respondWith(handleMapLru(request));
    return;
  }
  if (strategy === "manifest") {
    event.respondWith(handleManifest(request));
    return;
  }
  if (strategy === "shell-static") {
    event.respondWith(handleShellStatic(request));
    return;
  }
  if (strategy === "navigation") {
    event.respondWith(handleNavigation(request));
  }
});
