/**
 * Runtime config from VITE_* env vars (frontend/.env.local, see .env.example).
 * Every VITE_* value ends up in the browser bundle: it is public to anyone who
 * loads the page. Only the user's own provider key belongs here.
 */
export type ProviderKind = "blockfrost" | "koios";
export type ApiMode = "mock" | "live";

export interface AppConfig {
  network: "preprod";
  provider: ProviderKind;
  blockfrostProjectId: string;
  koiosToken: string;
  apiMode: ApiMode;
  explorerUrl: string;
  /** Non-fatal setup problems to show the user. */
  warnings: string[];
}

type Env = Record<string, string | boolean | undefined>;

const str = (v: string | boolean | undefined) => (typeof v === "string" ? v.trim() : "");

/** Parse and check the env. Throws for a network other than preprod. */
export function readConfig(env: Env): AppConfig {
  const network = str(env.VITE_NETWORK) || "preprod";
  if (network !== "preprod") {
    throw new Error(`VITE_NETWORK="${network}" is not supported. This app runs on preprod only.`);
  }
  const providerRaw = str(env.VITE_PROVIDER) || "blockfrost";
  if (providerRaw !== "blockfrost" && providerRaw !== "koios") {
    throw new Error(`VITE_PROVIDER must be "blockfrost" or "koios", got "${providerRaw}".`);
  }
  const modeRaw = str(env.VITE_API_MODE) || "mock";
  if (modeRaw !== "mock" && modeRaw !== "live") {
    throw new Error(`VITE_API_MODE must be "mock" or "live", got "${modeRaw}".`);
  }
  const blockfrostProjectId = str(env.VITE_BLOCKFROST_PROJECT_ID);
  const warnings: string[] = [];
  if (modeRaw === "live" && providerRaw === "blockfrost") {
    if (!blockfrostProjectId) {
      warnings.push("VITE_BLOCKFROST_PROJECT_ID is empty. Add your preprod key to frontend/.env.local.");
    } else if (!blockfrostProjectId.startsWith("preprod")) {
      warnings.push("VITE_BLOCKFROST_PROJECT_ID does not look like a preprod key (it should start with \"preprod\").");
    }
  }
  return {
    network: "preprod",
    provider: providerRaw,
    blockfrostProjectId,
    koiosToken: str(env.VITE_KOIOS_TOKEN),
    apiMode: modeRaw,
    explorerUrl: (str(env.VITE_EXPLORER_URL) || "https://preprod.cardanoscan.io").replace(/\/+$/, ""),
    warnings,
  };
}

export function txUrl(cfg: Pick<AppConfig, "explorerUrl">, txHash: string): string {
  return `${cfg.explorerUrl}/transaction/${txHash}`;
}
