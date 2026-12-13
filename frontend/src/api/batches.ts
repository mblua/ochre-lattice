import type { BatchApproval, GrantBatch, GrantInput, OchreApi } from "./types";
import { grantProblems } from "./validate";

export function validateGrants(inputs: GrantInput[], now: number, minRecovery: OchreApi["minRecoveryTime"]) {
  if (!inputs.length) throw new Error("Add at least one grant");
  inputs.forEach((g, i) => {
    const problems = grantProblems(g, now, minRecovery);
    if (problems.length) throw new Error(`Grant ${i + 1}: ${problems.join("; ")}`);
  });
}

export function verifyBatch(approval: BatchApproval, fresh: GrantBatch, units: string[]) {
  const { preview, confirmedReceipts } = approval;
  if (fresh.count !== preview.count || fresh.settingsRef !== preview.settingsRef ||
      fresh.feeLovelace !== preview.feeLovelace || fresh.networkFee !== preview.networkFee ||
      fresh.lockedLovelace !== preview.lockedLovelace) {
    throw new Error("The settings, amounts or fees changed. Review a fresh preview before signing.");
  }
  if (units.length !== fresh.count || new Set(units).size !== units.length ||
      units.some((unit) => confirmedReceipts.includes(unit))) {
    throw new Error("The wallet has not refreshed its inputs yet. Refresh the preview before signing.");
  }
}
