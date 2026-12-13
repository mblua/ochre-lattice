// @vitest-environment jsdom
import { TxPlanError } from "@meshsdk/core";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { walletError } from "../api/live";
import { BeneficiaryPage } from "./BeneficiaryPage";

const startMs = 1_797_114_720_000;
const endMs = 1_797_116_400_000;
const grant = {
  utxo: { txHash: "aa", outputIndex: 0 },
  receiptUnit: "ff".repeat(28) + "c688e3a1",
  startMs, endMs, recoveryMs: endMs + 30 * 86_400_000,
  assets: [{ policyId: "", assetName: "", total: 2_000_000n, locked: 3_000_000n }],
};
const api = { mode: "mock", listGrantsForBeneficiary: vi.fn(), claim: vi.fn(), awaitConfirmation: vi.fn() };
const wallet = { keyHash: "first" };
vi.mock("../AppContext", () => ({ useApp: () => ({ api, wallet }) }));

afterEach(() => {
  cleanup();
  wallet.keyHash = "first";
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it("disables a 2 ADA grant topped up to 3 while the app must keep all 3", async () => {
  vi.spyOn(Date, "now").mockReturnValue(startMs + (endMs - startMs) / 2);
  api.listGrantsForBeneficiary.mockResolvedValue([grant]);
  render(<BeneficiaryPage />);
  const row = await screen.findByRole("row", { name: /ADA/ });
  expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["2 ₳", "1 ₳", "0 ₳", "0 ₳"]);
  expect(screen.getByText(/1 ₳ beyond the schedule/)).toBeTruthy();
  expect(claimButton().disabled).toBe(true);
});

it("shows scheduled payout and extra ADA separately on the final claim", async () => {
  vi.spyOn(Date, "now").mockReturnValue(endMs + 60_000);
  api.listGrantsForBeneficiary.mockResolvedValue([grant]);
  render(<BeneficiaryPage />);
  const row = await screen.findByRole("row", { name: /ADA/ });
  expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["2 ₳", "2 ₳", "0 ₳", "2 ₳"]);
  expect(screen.getByText(/also releases 1 ₳/)).toBeTruthy();
  expect(claimButton().disabled).toBe(false);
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
  expect(claimButton().disabled).toBe(false);
});

const partial = (locked: bigint, txHash: string) => ({
  ...grant,
  endMs: startMs + 600_000,
  utxo: { txHash, outputIndex: 0 },
  assets: [{ policyId: "", assetName: "", total: 30_000_000n, locked }],
});
const first = partial(30_000_000n, "aa");
const next = partial(18_000_000n, "bb");
const claimButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Claim vested amount" });
const refresh = () => fireEvent.click(screen.getByRole("button", { name: "Refresh grants" }));

async function renderGrant() {
  vi.useFakeTimers();
  vi.setSystemTime(startMs + 300_000);
  api.claim.mockResolvedValue({ txHash: "bb" });
  const view = render(<BeneficiaryPage />);
  await act(async () => {});
  return view;
}

it("tracks each schedule independently and only shows 100% at the end", async () => {
  const shorter = { ...grant, receiptUnit: "ff".repeat(28) + "12345678", endMs: startMs + 301_000 };
  api.listGrantsForBeneficiary.mockResolvedValue([first, shorter]);
  await renderGrant();
  const progress = () => screen.getAllByRole("progressbar", { name: "Vesting schedule progress" })
    .map((ring) => ring.getAttribute("aria-valuenow"));
  expect(progress()).toEqual(["50", "99"]);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(progress()).toEqual(["50", "100"]);
  expect(screen.getByText("100%")).toBeTruthy();
});

it("keeps the mobile labels aligned with the table headings for each asset", async () => {
  api.listGrantsForBeneficiary.mockResolvedValue([{ ...first, assets: [
    ...first.assets, { policyId: "ab".repeat(28), assetName: "544b", total: 100n, locked: 90n },
  ] }]);
  await renderGrant();
  const table = within(screen.getByRole("table", { name: "Amounts per asset" }));
  const columns = table.getAllByRole("columnheader").slice(1).map((th) => th.textContent);
  expect(columns).toEqual(["Total", "Vested", "Claimed", "Claimable now"]);
  expect(table.getAllByRole("cell").map((cell) => cell.dataset.label)).toEqual([...columns, ...columns]);
});

it("blocks the spent output during reload and indexer lag, then claims only new accrual from the continuation", async () => {
  let confirm!: () => void;
  let finish!: () => void;
  api.awaitConfirmation.mockReturnValueOnce(new Promise<void>((resolve) => { confirm = resolve; }));
  api.listGrantsForBeneficiary
    .mockResolvedValueOnce([first])
    .mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve([first]); }))
    .mockResolvedValue([next]);
  await renderGrant();
  await act(async () => { fireEvent.click(claimButton()); });
  expect(api.listGrantsForBeneficiary).toHaveBeenCalledOnce();
  await act(async () => confirm());
  expect(claimButton().disabled).toBe(true);
  fireEvent.click(claimButton());
  await act(async () => finish());
  expect(claimButton().disabled).toBe(true);
  fireEvent.click(claimButton());
  expect(api.claim).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["30 ₳", "15.1 ₳", "12 ₳", "0.1 ₳"]);
  expect(claimButton().disabled).toBe(false);
  await act(async () => { fireEvent.click(claimButton()); });
  expect(api.claim).toHaveBeenNthCalledWith(2, wallet, next);
});

it("stops polling a stale output and lets the user refresh without resubmitting", async () => {
  api.listGrantsForBeneficiary.mockResolvedValue([first]);
  await renderGrant();
  await act(async () => { fireEvent.click(claimButton()); });
  for (let i = 0; i < 4; i++) await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(api.listGrantsForBeneficiary).toHaveBeenCalledTimes(5);
  expect(claimButton().disabled).toBe(true);
  expect(screen.getByText(/Refresh grants to check again/)).toBeTruthy();
  api.listGrantsForBeneficiary.mockResolvedValue([next]);
  await act(async () => { refresh(); });
  expect(claimButton().disabled).toBe(false);
  expect(api.claim).toHaveBeenCalledOnce();
});

it("recovers from a failed or missing refresh and keeps zero accrual disabled", async () => {
  api.listGrantsForBeneficiary.mockResolvedValueOnce([first]).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([]).mockResolvedValue([next]);
  await renderGrant();
  await act(async () => { fireEvent.click(claimButton()); });
  expect(screen.getByRole("alert").textContent).toContain("offline");
  expect(claimButton().disabled).toBe(true);
  await act(async () => { refresh(); });
  expect(screen.getByText(/No grants/)).toBeTruthy();
  await act(async () => { refresh(); });
  expect(claimButton().disabled).toBe(true);
  expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["30 ₳", "15 ₳", "12 ₳", "0 ₳"]);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(claimButton().disabled).toBe(false);
});

it("allows the same grant to be retried after cancelling the signature", async () => {
  api.listGrantsForBeneficiary.mockResolvedValue([first]);
  api.claim.mockRejectedValueOnce(new Error("Signature declined"));
  await renderGrant();
  await act(async () => { fireEvent.click(claimButton()); });
  expect(screen.getByRole("alert").textContent).toContain("declined");
  expect(claimButton().disabled).toBe(false);
  expect(api.awaitConfirmation).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(claimButton()); });
  expect(api.claim).toHaveBeenNthCalledWith(2, wallet, first);
  expect(api.awaitConfirmation).toHaveBeenCalledOnce();
});

it("drops a pending refresh when switching wallets", async () => {
  let finish!: () => void;
  api.listGrantsForBeneficiary.mockResolvedValueOnce([first])
    .mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve([first]); }))
    .mockResolvedValue([partial(25_000_000n, "cc")]);
  const view = await renderGrant();
  await act(async () => { fireEvent.click(claimButton()); });
  expect(claimButton().disabled).toBe(true);
  wallet.keyHash = "second";
  await act(async () => { view.rerender(<BeneficiaryPage />); });
  await act(async () => finish());
  expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["30 ₳", "15 ₳", "5 ₳", "7 ₳"]);
  expect(claimButton().disabled).toBe(false);
  expect(screen.queryByText(/Claimed in/)).toBeNull();
});

it("lets a manual refresh supersede a hung request without resubmitting", async () => {
  api.listGrantsForBeneficiary.mockResolvedValueOnce([first])
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValue([next]);
  await renderGrant();
  await act(async () => { fireEvent.click(claimButton()); });
  expect(claimButton().disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await act(async () => { refresh(); });
  expect(claimButton().disabled).toBe(false);
  expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["30 ₳", "15.05 ₳", "12 ₳", "0.05 ₳"]);
  expect(api.claim).toHaveBeenCalledOnce();
});

it("shows a wallet cancellation, keeps the grant visible and enables another attempt", async () => {
  vi.spyOn(Date, "now").mockReturnValue(startMs + 300_000);
  const eligible = partial(20_000_000n, "cc");
  const before = structuredClone(eligible);
  api.listGrantsForBeneficiary.mockResolvedValue([eligible]);
  api.claim.mockRejectedValue(walletError(new TxPlanError("SIGN_DECLINED", "the signer declined to sign")));
  render(<BeneficiaryPage />);
  const button = await screen.findByRole("button", { name: "Claim vested amount" });
  const balances = () => screen.getAllByRole("cell").map((cell) => cell.textContent);
  const initial = balances();
  expect(initial).toEqual(["30 ₳", "15 ₳", "10 ₳", "2 ₳"]);

  for (const attempt of [1, 2]) {
    fireEvent.click(button);
    expect(button.textContent).toBe("Waiting for your wallet…");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect((await screen.findByRole("alert")).textContent).toBe("You declined the signature in your wallet.");
    expect(claimButton().disabled).toBe(false);
    expect(api.claim).toHaveBeenNthCalledWith(attempt, wallet, before);
    expect(balances()).toEqual(initial);
  }
  expect(api.awaitConfirmation).not.toHaveBeenCalled();
  expect(api.listGrantsForBeneficiary).toHaveBeenCalledOnce();
});
