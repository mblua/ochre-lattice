import { defineConfig } from "vitest/config";
import { loadEnv, type Plugin } from "vite";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { findLeakedKeys, HOSTED_ENV, hostedEnvProblems, maskKey } from "./hosted-guard.ts";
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

/**
 * `vite build --mode hosted` (just -f frontend/Justfile build-hosted), audit L-8:
 * refuses any provider key, forces keyless Koios on preprod, then scans dist/.
 */
function hostedGuard(): Plugin {
  let outDir = "dist";
  return {
    name: "salaria-hosted-guard",
    apply: (_cfg, env) => env.command === "build" && env.mode === "hosted",
    config(_cfg, env) {
      const loaded = loadEnv(env.mode, process.cwd(), "VITE_");
      const problems = hostedEnvProblems(loaded);
      if (problems.length) throw new Error(`Hosted build refused:\n  - ${problems.join("\n  - ")}`);
      // Force the hosted settings and blank the secrets, whatever the env files say.
      const define: Record<string, string> = {};
      for (const [k, v] of Object.entries(HOSTED_ENV)) define[`import.meta.env.${k}`] = JSON.stringify(v);
      define["import.meta.env.VITE_BLOCKFROST_PROJECT_ID"] = JSON.stringify("");
      define["import.meta.env.VITE_KOIOS_TOKEN"] = JSON.stringify("");
      return { define };
    },
    configResolved(cfg) {
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    closeBundle() {
      const hits: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const p = join(dir, name);
          if (statSync(p).isDirectory()) walk(p);
          else if (/\.(js|mjs|html|css|json|map|txt)$/.test(name)) {
            for (const k of findLeakedKeys(readFileSync(p, "utf8"))) hits.push(`${p}: ${maskKey(k)}`);
          }
        }
      };
      walk(outDir);
      if (hits.length) throw new Error(`Hosted build contains key-like strings; do NOT upload dist/:\n  ${hits.join("\n  ")}`);
      this.info?.(`hosted guard: no provider keys in ${outDir}`);
    },
  };
}

export default defineConfig({
  plugins: [
    hostedGuard(),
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
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "hosted-guard.test.ts"],
  },
});
