import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function prismSwPlugin(): Plugin {
  let outDir = "dist";
  return {
    name: "prism-sw-inject",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, "sw.js");
      if (!fs.existsSync(swPath)) return;
      const assetsDir = path.join(outDir, "assets");
      const assetUrls: string[] = [];
      if (fs.existsSync(assetsDir)) {
        for (const entry of fs.readdirSync(assetsDir).sort()) {
          if (/\.(js|css)$/i.test(entry)) {
            assetUrls.push(`/assets/${entry}`);
          }
        }
      }
      const precacheUrls = [
        "/",
        "/index.html",
        "/offline.html",
        "/manifest.webmanifest?v=2",
        "/apple-touch-icon.png?v=2",
        "/icons/icon-192.png?v=2",
        "/icons/icon-512.png?v=2",
        "/icons/icon-maskable-512.png?v=2",
        ...assetUrls,
      ];
      const version = crypto
        .createHash("sha256")
        .update(precacheUrls.join("|"))
        .digest("hex")
        .slice(0, 10);
      const raw = fs.readFileSync(swPath, "utf8");
      const updated = raw
        .replace(/__SW_VERSION__/g, version)
        .replace(/__PRECACHE_URLS__/g, JSON.stringify(precacheUrls, null, 2));
      fs.writeFileSync(swPath, updated, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), prismSwPlugin()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) {
            return "react-vendor";
          }
          if (id.includes("node_modules/lucide-react")) {
            return "icons";
          }
          if (id.includes("packages/codm-maps") || id.includes("@codm/maps")) {
            return "codm-maps";
          }
          if (id.includes("packages/codm-analytics") || id.includes("@codm/analytics")) {
            return "codm-analytics";
          }
          if (id.includes("packages/codm-replay-parser") || id.includes("@codm/replay-parser")) {
            return "codm-parser";
          }
          if (id.includes("xlsxExport")) {
            return "xlsx";
          }
        },
      },
    },
  },
});
