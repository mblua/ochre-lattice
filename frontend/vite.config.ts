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
  // The off-chain client is a linked package (file:../off-chain) with its own
  // node_modules: dedupe so the bundle has one copy of Mesh.
  resolve: { dedupe: ["@meshsdk/core", "@meshsdk/core-cst", "@contracts-library/meshjs"] },
  // Dev server may read ../deployments/*.json and the linked ../off-chain.
  server: { port: 5173, fs: { allow: [".."] } },
  build: { target: "es2022", chunkSizeWarningLimit: 6000 },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
