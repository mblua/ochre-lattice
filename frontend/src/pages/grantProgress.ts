import { decode, encode } from "../api/storage";
import type { CreateGrantsResult, GrantInput, OchreApi } from "../api/types";
import type { ConnectedWallet } from "../wallet/cip30";

export interface GrantProgress {
  remaining: GrantInput[];
  confirmed: CreateGrantsResult[];
  // Pending grants stay at the front of remaining until inclusion is proven.
  pending: CreateGrantsResult | null;
}

export function confirmBatch(progress: GrantProgress): GrantProgress {
  const { pending, remaining, confirmed } = progress;
  if (!pending) throw new Error("No transaction to confirm.");
  return {
    remaining: remaining.slice(pending.receiptUnits.length),
    confirmed: [...confirmed, { ...pending, recovery: undefined }],
    pending: null,
  };
}

function validResult(tx: CreateGrantsResult) {
  return typeof tx?.txHash === "string" && /^[a-f0-9]{64}$/i.test(tx.txHash) &&
    Array.isArray(tx.receiptUnits) && tx.receiptUnits.length > 0 &&
    tx.receiptUnits.every((unit) => typeof unit === "string" && unit.length > 0) &&
    typeof tx.feeLovelace === "bigint" && typeof tx.networkFee === "bigint" && typeof tx.lockedLovelace === "bigint";
}

function validProgress(value: GrantProgress) {
  return Array.isArray(value.remaining) && Array.isArray(value.confirmed) &&
    value.remaining.every((g) => typeof g?.beneficiaryAddress === "string" && typeof g.adaLovelace === "bigint" &&
      Number.isSafeInteger(g.startMs) && Number.isSafeInteger(g.endMs) && Number.isSafeInteger(g.recoveryMs) &&
      (g.token === null || typeof g.token?.quantity === "bigint")) &&
    value.confirmed.every(validResult) && (value.pending === null ||
      (validResult(value.pending) && value.pending.receiptUnits.length <= value.remaining.length));
}

export function openProgress(mode: OchreApi["mode"], wallet: ConnectedWallet) {
  const prefix = `salaria:preprod:${mode}:batches:v1:`;
  try {
    // The wallet can rotate its change address between batches.
    const ids = wallet.rewardAddress ? [wallet.rewardAddress, ...wallet.keyHashes] : wallet.keyHashes;
    const key = ids.map((id) => prefix + id).find((k) => localStorage.getItem(k) !== null) ?? prefix + ids[0];
    let snapshot = localStorage.getItem(key);
    const initial: GrantProgress | null = snapshot === null ? null : decode(snapshot);
    if (snapshot !== null && (!initial || !validProgress(initial))) return null;

    function check() {
      if (localStorage.getItem(key) !== snapshot) {
        throw new Error("Grant progress changed in another window. Reload to continue.");
      }
    }

    function save(next: GrantProgress | null) {
      check();
      const value = next && encode(next);
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      snapshot = value;
    }

    return { key, initial, check, save };
  } catch {
    return null;
  }
}
