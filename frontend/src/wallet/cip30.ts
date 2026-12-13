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
  /**
   * Payment key hashes of every address the wallet reported (change + used),
   * `keyHash` first. Multi-address wallets can receive a grant at any of them.
   */
  keyHashes: string[];
  /** Stable across change-address rotation for wallets that expose it. */
  rewardAddress?: string;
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
  const keyHashes = await walletKeyHashes(api, keyHash);
  return { id, name: w.name ?? id, api, address, keyHash, keyHashes, rewardAddress: await walletRewardAddress(api) };
}

export async function walletRewardAddress(api: object): Promise<string | undefined> {
  const wallet = api as { getRewardAddresses?: () => Promise<string[]> };
  try {
    const addresses = await wallet.getRewardAddresses?.();
    return addresses?.find((a) => /^[ef]0[0-9a-f]{56}$/i.test(a))?.toLowerCase();
  } catch {
    return undefined;
  }
}

/** Change-address key first, then the keys of the wallet's used addresses (CIP-30 getUsedAddresses). */
export async function walletKeyHashes(api: object, changeKeyHash: string): Promise<string[]> {
  const out = [changeKeyHash];
  const getUsed = (api as { getUsedAddresses?: () => Promise<string[]> }).getUsedAddresses;
  if (typeof getUsed !== "function") return out;
  try {
    for (const hex of (await getUsed.call(api)) ?? []) {
      let pkh: string | null = null;
      try {
        pkh = paymentKeyHash(toBech32(hex));
      } catch {
        /* skip addresses we cannot read */
      }
      if (pkh && !out.includes(pkh)) out.push(pkh);
    }
  } catch {
    /* some wallets refuse; the change address is enough */
  }
  return out;
}

/** A fake wallet for mock mode, so the screens can be explored without an extension. */
export function demoWallet(): ConnectedWallet {
  const keyHash = "d0e0" + "11".repeat(26);
  return { id: "demo", name: "Demo wallet", api: null, address: addressFromKeyHash(keyHash), keyHash, keyHashes: [keyHash] };
}
