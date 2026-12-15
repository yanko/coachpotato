import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The API runs on :8080. In dev, Vite serves the app with HMR and proxies /api to it.
// `changeOrigin: false` keeps the browser's Host, so the API's same-origin check passes.
const api = process.env.COACHPOTATO_API ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  server: {
    host: process.env.VITE_HOST ?? "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: api, changeOrigin: false } },
    // Fallback for file systems without change events (see BOOTSTRAP §3).
    watch:
      process.env.COACHPOTATO_POLL_WATCH === "1" ? { usePolling: true, interval: 300 } : undefined,
  },
  build: {
    outDir: "dist",
    sourcemap: true,
    // ECharts alone is ~640 kB minified (~210 kB gzip); it's a LAN app and the chunk is cached.
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // Long-lived vendor chunks: ECharts is most of the weight and changes rarely.
        codeSplitting: {
          groups: [
            { name: "echarts", test: /node_modules[\\/](echarts|zrender)[\\/]/ },
            { name: "vendor", test: /node_modules[\\/]/ },
          ],
        },
      },
    },
  },
});
