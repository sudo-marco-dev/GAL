import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
