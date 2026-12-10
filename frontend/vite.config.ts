import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import wasm from "vite-plugin-wasm";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Mesh's serialization libs use Buffer and WASM, so the browser bundle needs
// those polyfills. Env vars come from frontend/.env.local (gitignored), see
// .env.example.
export default defineConfig({
  plugins: [
    react(),
    wasm(),
    nodePolyfills({ include: ["buffer", "crypto", "stream", "util"], globals: { Buffer: true } }),
  ],
  server: { port: 5173 },
  build: { target: "es2022", chunkSizeWarningLimit: 6000 },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
