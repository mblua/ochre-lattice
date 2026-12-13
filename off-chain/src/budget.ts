import { type BuiltTx, type Protocol, TxBuildError } from "@meshsdk/core";

/** Client ceiling measured on Yaci. See spec/grant-budget.md. */
export const MAX_GRANTS_PER_TX = 3;
export const GRANT_BUDGET_PERCENT = 90;

class GrantBudgetError extends Error {}

/** Only capacity errors can be fixed by trying a smaller prefix. */
export function exceedsBudget(error: unknown): boolean {
  return error instanceof GrantBudgetError ||
    TxBuildError.is(error, "TX_TOO_LARGE") || TxBuildError.is(error, "EXUNITS_EXCEEDED") ||
    TxBuildError.is(error, "VALUE_TOO_LARGE");
}

type BudgetTx = Pick<BuiltTx, "tx" | "exUnits" | "signers">;
type Limits = Pick<Protocol, "maxTxSize" | "maxTxExMem" | "maxTxExSteps">;

/** Check the balanced body, scripts, change, redeemers and expected witnesses before signing. */
export function checkGrantBudget(tx: BudgetTx, limits: Limits): void {
  if (tx.signers.byronAddresses.length)
    throw new Error("Use a Shelley wallet for grant batches. Bootstrap witnesses have variable size.");
  // Each [vkey, signature] takes 101 bytes. Reserve the map key, set tag and array header too.
  const bytes = tx.tx.length / 2 + 101 * tx.signers.keyHashes.length + 9;
  const resources = [
    ["bytes", BigInt(bytes), limits.maxTxSize],
    ["memory", tx.exUnits.mem, limits.maxTxExMem],
    ["CPU steps", tx.exUnits.steps, limits.maxTxExSteps],
  ] as const;
  for (const [unit, used, limit] of resources) {
    if (!/^[1-9]\d*$/.test(String(limit)) || used <= 0n)
      throw new Error(`Cannot verify the grant transaction budget for ${unit}`);
    const allowed = BigInt(limit) * BigInt(GRANT_BUDGET_PERCENT) / 100n;
    if (used > allowed)
      throw new GrantBudgetError(`Transaction requires ${used} ${unit}, above the safe limit of ${allowed}`);
  }
}
