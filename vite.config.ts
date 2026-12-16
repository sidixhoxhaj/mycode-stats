import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Set by `tauri ios dev --host` so a real iPhone can reach the dev server.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const host = (globalThis as any).process?.env?.TAURI_DEV_HOST as string | undefined;

// Tauri expects a fixed port and no screen clearing.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
  },
  build: { target: "es2021", chunkSizeWarningLimit: 800 },
});
