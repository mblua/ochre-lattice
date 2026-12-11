/**
 * Guards for the hosted (public) build, audit L-8. Everything VITE_* is
 * bundled into the page, so a site other people load must carry no provider
 * key at all: keyless Koios on preprod only.
 */

/** The env a hosted build is forced to use. */
export const HOSTED_ENV = { VITE_PROVIDER: "koios", VITE_API_MODE: "live", VITE_NETWORK: "preprod" } as const;

/** Env vars that hold secrets and must be empty in a hosted build. */
export const SECRET_VARS = ["VITE_BLOCKFROST_PROJECT_ID", "VITE_KOIOS_TOKEN"] as const;

/** Problems with the env of a hosted build (after Vite's loading, .env.local included). */
export function hostedEnvProblems(env: Record<string, string | undefined>): string[] {
  return SECRET_VARS.filter((k) => (env[k] ?? "").trim() !== "").map(
    (k) => `${k} is set (from the environment or a frontend/.env* file). A hosted build must not contain any key: unset it.`,
  );
}

/** Blockfrost project ids look like <network><32 alphanumerics>. */
const KEY_RE = /(?:preprod|preview|mainnet)[A-Za-z0-9]{32}/g;

/** Key-like strings found in a built file (deduplicated). */
export function findLeakedKeys(text: string): string[] {
  return [...new Set(text.match(KEY_RE) ?? [])];
}

/** Mask a key for logs: first 10 chars only. */
export const maskKey = (k: string) => `${k.slice(0, 10)}…`;
