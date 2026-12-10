/**
 * Live API: real preprod transactions through the connected CIP-30 wallet.
 * The provider (Blockfrost or Koios) reads the chain; the wallet signs.
 *
 * Status: the provider wiring is here; the grant calls are wired to the
 * on-chain team's browser-safe API when it lands (milestone M2).
 */
import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";
import type { AppConfig } from "../config";
import type { OchreApi } from "./types";

export function createProvider(cfg: AppConfig): BlockfrostProvider | KoiosProvider {
  if (cfg.provider === "blockfrost") {
    if (!cfg.blockfrostProjectId) throw new Error("Set VITE_BLOCKFROST_PROJECT_ID in frontend/.env.local");
    return new BlockfrostProvider(cfg.blockfrostProjectId);
  }
  return new KoiosProvider("preprod", cfg.koiosToken);
}

const notYet = (what: string) => () =>
  Promise.reject(new Error(`${what} is not wired to the chain yet. Set VITE_API_MODE=mock to try the demo.`));

export function createLiveApi(cfg: AppConfig): OchreApi {
  // Created eagerly so a bad key / provider setting shows up at start.
  createProvider(cfg);
  return {
    mode: "live",
    readFeeSettings: notYet("Reading fee settings"),
    createGrants: notYet("Creating grants"),
    listGrantsByReceipt: notYet("Listing grants"),
    listGrantsForBeneficiary: notYet("Listing grants"),
    claim: notYet("Claiming"),
  };
}
