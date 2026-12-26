import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:4310", changeOrigin: false },
      "/ws": { target: "ws://127.0.0.1:4310", ws: true },
      "/healthz": "http://127.0.0.1:4310",
      "/readyz": "http://127.0.0.1:4310",
      "/metrics": "http://127.0.0.1:4310",
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
  },
});
