import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const WEB_ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(WEB_ROOT, "public");

function loadClassifyRequest() {
  const swSource = fs.readFileSync(path.join(PUBLIC_DIR, "sw.js"), "utf8");
  const patched = swSource
    .replace(/"__SW_VERSION__"/g, '"test-v1"')
    .replace(/__PRECACHE_URLS__/g, '["/","/index.html","/offline.html"]');
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const ctx = {
    URL,
    Response,
    Request,
    self: {
      location: { origin: "https://prism-codm.vercel.app" },
      addEventListener: (name: string, fn: (...args: unknown[]) => void) => {
        listeners.set(name, fn);
      },
      clients: { claim: () => Promise.resolve() },
      skipWaiting: () => {},
    },
    caches: {
      open: async () => ({
        match: async () => undefined,
        put: async () => {},
        delete: async () => true,
        keys: async () => [],
      }),
      keys: async () => [],
      delete: async () => true,
    },
    fetch: async () => new Response("ok"),
  };
  vm.createContext(ctx);
  vm.runInContext(patched, ctx);
  return (ctx as unknown as {
    classifyRequest: (
      reqUrl: string,
      method: string,
      acceptHeader: string,
      origin: string,
      hasRange: boolean,
    ) => string;
  }).classifyRequest;
}

describe("PWA manifest & icon assets", () => {
  it("declares valid standalone manifest and all referenced icons exist", () => {
    const raw = fs.readFileSync(path.join(PUBLIC_DIR, "manifest.webmanifest"), "utf8");
    const manifest = JSON.parse(raw) as {
      display: string;
      theme_color: string;
      background_color: string;
      start_url: string;
      icons: Array<{ src: string; sizes: string; purpose?: string }>;
    };
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toBe("#08090a");
    expect(manifest.background_color).toBe("#08090a");
    expect(manifest.start_url).toBe("/");
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) {
      const cleanSrc = icon.src.split("?")[0];
      const iconPath = path.join(PUBLIC_DIR, cleanSrc.replace(/^\//, ""));
      expect(fs.existsSync(iconPath), `${icon.src} should exist`).toBe(true);
      expect(fs.statSync(iconPath).size).toBeGreaterThan(1000);
    }
    expect(fs.existsSync(path.join(PUBLIC_DIR, "apple-touch-icon.png"))).toBe(true);
    expect(fs.existsSync(path.join(PUBLIC_DIR, "offline.html"))).toBe(true);
    const indexHtml = fs.readFileSync(path.join(WEB_ROOT, "index.html"), "utf8");
    expect(indexHtml).toContain('href="/manifest.webmanifest?v=2"');
  });

  it("classifies service worker requests safely (bypasses /api/* and cross-origin)", () => {
    const classify = loadClassifyRequest();
    const origin = "https://prism-codm.vercel.app";

    expect(classify(`${origin}/api/replays`, "GET", "application/json", origin, false)).toBe("bypass");
    expect(classify(`${origin}/sw.js`, "GET", "*/*", origin, false)).toBe("bypass");
    expect(classify(`${origin}/api/replays`, "POST", "application/json", origin, false)).toBe("bypass");
    expect(classify("https://example.supabase.co/auth/v1/token", "GET", "application/json", origin, false)).toBe("bypass");
    expect(classify(`${origin}/maps/tactical/standoff.png`, "GET", "image/png", origin, true)).toBe("bypass");

    expect(classify(`${origin}/maps/tactical/standoff.webp`, "GET", "image/webp", origin, false)).toBe("map-lru");
    expect(classify(`${origin}/maps/ingame/raid.png`, "GET", "image/png", origin, false)).toBe("map-lru");
    expect(classify(`${origin}/manifest.webmanifest`, "GET", "*/*", origin, false)).toBe("manifest");
    expect(classify(`${origin}/manifest.webmanifest?v=2`, "GET", "*/*", origin, false)).toBe("manifest");
    expect(classify(`${origin}/assets/index-abc123.js`, "GET", "*/*", origin, false)).toBe("shell-static");
    expect(classify(`${origin}/icons/icon-192.png?v=2`, "GET", "image/png", origin, false)).toBe("shell-static");
    expect(classify(`${origin}/replays/abc?t=1000`, "GET", "text/html,application/xhtml+xml", origin, false)).toBe("navigation");
  });
});
