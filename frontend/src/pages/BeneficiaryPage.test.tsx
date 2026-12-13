// @vitest-environment jsdom
import { TxPlanError } from "@meshsdk/core";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { walletError } from "../api/live";
import { BeneficiaryPage } from "./BeneficiaryPage";

const startMs = 1_797_114_720_000;
const endMs = 1_797_116_400_000;
const grant = {
  receiptUnit: "ff".repeat(28) + "c688e3a1",
  startMs, endMs, recoveryMs: endMs + 30 * 86_400_000,
  assets: [{ policyId: "", assetName: "", total: 2_000_000n, locked: 3_000_000n }],
};
const api = { listGrantsForBeneficiary: vi.fn(), claim: vi.fn(), awaitConfirmation: vi.fn() };
const wallet = {};
vi.mock("../AppContext", () => ({ useApp: () => ({ api, wallet }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it("disables a 2 ADA grant topped up to 3 while the app must keep all 3", async () => {
  vi.spyOn(Date, "now").mockReturnValue(startMs + (endMs - startMs) / 2);
  api.listGrantsForBeneficiary.mockResolvedValue([grant]);
  render(<BeneficiaryPage />);
  const row = await screen.findByRole("row", { name: /ADA/ });
  expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["2 ₳", "1 ₳", "0 ₳", "0 ₳"]);
  expect(screen.getByText(/1 ₳ beyond the schedule/)).toBeTruthy();
  expect(screen.getByRole("button").hasAttribute("disabled")).toBe(true);
});

it("shows scheduled payout and extra ADA separately on the final claim", async () => {
  vi.spyOn(Date, "now").mockReturnValue(endMs + 60_000);
  api.listGrantsForBeneficiary.mockResolvedValue([grant]);
  render(<BeneficiaryPage />);
  const row = await screen.findByRole("row", { name: /ADA/ });
  expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["2 ₳", "2 ₳", "0 ₳", "2 ₳"]);
  expect(screen.getByText(/also releases 1 ₳/)).toBeTruthy();
  expect(screen.getByRole("button").hasAttribute("disabled")).toBe(false);
});

it("allows vested tokens and reports any ADA the wallet must contribute", async () => {
  vi.spyOn(Date, "now").mockReturnValue(startMs + (endMs - startMs) / 2);
  api.listGrantsForBeneficiary.mockResolvedValue([{ ...grant, assets: [
    { policyId: "", assetName: "", total: 0n, locked: 2_100_000n },
    { policyId: "ab".repeat(28), assetName: "544b", total: 100n, locked: 90n },
  ] }]);
  render(<BeneficiaryPage />);
  const row = await screen.findByRole("row", { name: /TK/ });
  expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["100", "50", "10", "36"]);
  expect(screen.getByText(/wallet would add 0.9 ₳/)).toBeTruthy();
  expect(screen.getByRole("button").hasAttribute("disabled")).toBe(false);
});

it("shows a wallet cancellation, keeps the grant visible and enables another attempt", async () => {
  vi.spyOn(Date, "now").mockReturnValue(startMs + (endMs - startMs) / 2);
  const eligible = {
    ...grant,
    utxo: { txHash: "ab".repeat(32), outputIndex: 1 },
    assets: [{ policyId: "", assetName: "", total: 100_000_000n, locked: 90_000_000n }],
  };
  const before = structuredClone(eligible);
  api.listGrantsForBeneficiary.mockResolvedValue([eligible]);
  api.claim.mockRejectedValue(walletError(new TxPlanError("SIGN_DECLINED", "the signer declined to sign")));
  render(<BeneficiaryPage />);
  const button = await screen.findByRole("button", { name: "Claim vested amount" });
  const claimed = () => within(screen.getByRole("row", { name: /ADA/ })).getAllByRole("cell")[2].textContent;
  expect(claimed()).toBe("10 ₳");

  for (const attempt of [1, 2]) {
    fireEvent.click(button);
    expect(button.textContent).toBe("Waiting for your wallet…");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect((await screen.findByRole("alert")).textContent).toBe("You declined the signature in your wallet.");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.textContent).toBe("Claim vested amount");
    expect(api.claim).toHaveBeenNthCalledWith(attempt, wallet, before);
    expect(claimed()).toBe("10 ₳");
  }
  expect(api.awaitConfirmation).not.toHaveBeenCalled();
  expect(api.listGrantsForBeneficiary).toHaveBeenCalledOnce();
});
