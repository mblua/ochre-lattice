import { defineConfig } from "vitest/config";
import { loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import wasm from "vite-plugin-wasm";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Mesh's serialization libs use Buffer and WASM, so the browser bundle needs
// those polyfills. Env vars come from frontend/.env.local (gitignored), see
// .env.example.
/** Warn loudly when a production build would bundle a Blockfrost key (VITE_* is public). */
function warnBundledKey(): Plugin {
  return {
    name: "salaria-warn-bundled-key",
    apply: "build",
    configResolved(cfg) {
      const env = loadEnv(cfg.mode, cfg.envDir || process.cwd(), "VITE_");
      if (env.VITE_BLOCKFROST_PROJECT_ID?.trim() && (env.VITE_PROVIDER || "blockfrost") === "blockfrost") {
        cfg.logger.warn(
          "\n⚠  This build bundles VITE_BLOCKFROST_PROJECT_ID. Anyone who loads it can read the key.\n" +
            "   Fine for local use; do NOT host it. Hosted builds: VITE_PROVIDER=koios with no key (see frontend/README.md).\n",
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [
    warnBundledKey(),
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
