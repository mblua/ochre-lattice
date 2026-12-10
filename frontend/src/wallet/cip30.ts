import type { Cip30WalletApi } from "@meshsdk/core";
import { addressFromKeyHash, paymentKeyHash, TESTNET_ID, toBech32 } from "./address";

/** A CIP-30 wallet injected under window.cardano. */
export interface WalletInfo {
  id: string;
  name: string;
  icon: string;
}

export interface ConnectedWallet {
  id: string;
  name: string;
  /** The CIP-30 API; null for the demo wallet (mock mode only). */
  api: Cip30WalletApi | null;
  /** Change address, bech32. */
  address: string;
  /** Payment key hash of `address`. */
  keyHash: string;
}

interface InjectedWallet {
  name?: string;
  icon?: string;
  apiVersion?: string;
  enable: () => Promise<Cip30WalletApi>;
}

/** window.cardano, typed loosely (Mesh declares its own stricter type). */
function injected(): Record<string, InjectedWallet | undefined> | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { cardano?: Record<string, InjectedWallet | undefined> }).cardano;
}

/** Wallet extensions found in the page. */
export function listWallets(): WalletInfo[] {
  const c = injected();
  if (!c) return [];
  const seen = new Set<string>();
  const out: WalletInfo[] = [];
  for (const [id, w] of Object.entries(c)) {
    if (!w || typeof w !== "object" || typeof w.enable !== "function" || !w.name) continue;
    const key = w.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, name: w.name, icon: typeof w.icon === "string" ? w.icon : "" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Ask the wallet for permission, then check it is on a test network. */
export async function connectWallet(id: string): Promise<ConnectedWallet> {
  const w = injected()?.[id];
  if (!w) throw new Error(`Wallet "${id}" was not found in this browser`);
  const api = await w.enable();
  const networkId = await api.getNetworkId();
  if (networkId !== TESTNET_ID) {
    throw new Error("Your wallet is on mainnet. Switch it to preprod and connect again.");
  }
  const address = toBech32(await api.getChangeAddress());
  const keyHash = paymentKeyHash(address);
  if (!keyHash) throw new Error("The wallet's change address has no key credential");
  return { id, name: w.name ?? id, api, address, keyHash };
}

/** A fake wallet for mock mode, so the screens can be explored without an extension. */
export function demoWallet(): ConnectedWallet {
  const keyHash = "d0e0" + "11".repeat(26);
  return { id: "demo", name: "Demo wallet", api: null, address: addressFromKeyHash(keyHash), keyHash };
}
