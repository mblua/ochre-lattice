// @vitest-environment jsdom
import { Buffer } from "node:buffer";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TxScriptFailedError } from "../api/types";
import { demoWallet } from "../wallet/cip30";
import { EmployerPage } from "./EmployerPage";

let createMockApi: typeof import("../api/mock").createMockApi;
let wallet: ReturnType<typeof demoWallet>;
let api: ReturnType<typeof createMockApi>;
vi.mock("../AppContext", () => ({ useApp: () => ({ api, wallet }) }));

function reconnect() {
  api = createMockApi({ storage: localStorage, latencyMs: 0 });
  vi.spyOn(api, "createGrants");
  vi.spyOn(api, "planGrants");
}

beforeEach(async () => {
  vi.stubGlobal("Buffer", Buffer);
  ({ createMockApi } = await import("../api/mock"));
  wallet = demoWallet();
  reconnect();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const button = (name: RegExp) => screen.getByRole("button", { name });
const sign = (index: number) => screen.findByRole("button", { name: new RegExp(`Sign & submit transaction ${index} of`) });

async function preview(count: number) {
  render(<EmployerPage />);
  for (let i = 1; i < count; i++) fireEvent.click(button(/Add another grant/));
  for (const field of screen.getAllByLabelText(/Beneficiary address/)) {
    fireEvent.change(field, { target: { value: wallet.address } });
  }
  const amounts = screen.getAllByLabelText("ADA amount");
  fireEvent.change(amounts[count - 1], { target: { value: "50" } });
  fireEvent.click(button(/Preview transactions/));
  return sign(1);
}

it("previews four grants, confirms three, then resumes only the fourth with a separate approval", async () => {
  const first = await preview(4);
  expect(first.textContent).toContain("1 of 2");
  expect(screen.getByText("Transaction 1 · 3 grants")).toBeTruthy();
  expect(screen.getByText("Transaction 2 · 1 grant")).toBeTruthy();
  expect(screen.getByText("20.7 ₳")).toBeTruthy();
  expect(screen.getByText("0.4 ₳")).toBeTruthy();
  expect(screen.getByText("371.1 ₳")).toBeTruthy();
  expect(api.createGrants).not.toHaveBeenCalled();
  fireEvent.click(first);
  await sign(2);
  expect(api.createGrants).toHaveBeenCalledOnce();
  expect(vi.mocked(api.planGrants).mock.calls.map(([, grants]) => grants.length)).toEqual([4, 1]);
  expect(screen.getByText("371.1 ₳")).toBeTruthy();

  cleanup();
  reconnect();
  render(<EmployerPage />);
  const second = await sign(2);
  expect(api.planGrants).toHaveBeenCalledWith(wallet, [expect.objectContaining({ adaLovelace: 50_000_000n })]);
  expect(api.createGrants).not.toHaveBeenCalled();
  fireEvent.click(second);
  await screen.findByText("Grants created");
  const grants = await api.listGrantsByReceipt(wallet);
  expect(grants).toHaveLength(4);
  expect(new Set(grants.map((g) => g.receiptUnit)).size).toBe(4);
  expect(screen.queryByText(/Sign & submit/)).toBeNull();
  fireEvent.click(button(/Start a new request/));
  expect(await screen.findByText("Grant 1")).toBeTruthy();
});

it("keeps an uncertain transaction locked across reload until its hash is confirmed", async () => {
  vi.spyOn(api, "awaitConfirmation").mockRejectedValueOnce(new Error("timeout"));
  fireEvent.click(await preview(4));
  expect((await screen.findByRole("alert")).textContent).toContain("timeout");
  const grants = await api.listGrantsByReceipt(wallet);
  const hash = grants[0].utxo.txHash;
  expect(grants).toHaveLength(3);
  cleanup();
  reconnect();
  const check = vi.spyOn(api, "grantStatus").mockResolvedValueOnce("pending").mockRejectedValueOnce(new Error("offline"));
  render(<EmployerPage />);
  fireEvent.click(button(/Check confirmation/));
  expect((await screen.findByRole("alert")).textContent).toContain("still unknown");
  expect(check).toHaveBeenCalledWith(expect.objectContaining({ txHash: hash, receiptUnits: grants.map((g) => g.receiptUnit) }));
  fireEvent.click(button(/Check confirmation/));
  expect(await screen.findByText("offline")).toBeTruthy();
  expect(screen.queryByText(/Sign & submit|Edit remaining/)).toBeNull();
  expect(api.planGrants).not.toHaveBeenCalled();
  fireEvent.click(button(/Check confirmation/));
  await sign(2);
  expect(api.createGrants).not.toHaveBeenCalled();
  expect(api.planGrants).toHaveBeenCalledWith(wallet, [expect.objectContaining({ adaLovelace: 50_000_000n })]);
});

it("saves the hash on submit error, isolates wallets and releases only proven failure", async () => {
  vi.mocked(api.createGrants).mockImplementationOnce(async (_wallet, _inputs, approval) => {
    approval.beforeSubmit({
      txHash: "ab".repeat(32), receiptUnits: ["one"], lockedLovelace: 50_000_000n, feeLovelace: 5_100_000n, networkFee: 200_000n,
    });
    throw new Error("connection lost");
  });
  fireEvent.click(await preview(1));
  expect((await screen.findByRole("alert")).textContent).toContain("connection lost");
  cleanup();
  wallet = { ...wallet, keyHash: "different", keyHashes: ["different"] };
  const view = render(<EmployerPage />);
  expect(screen.getByText("Grant 1")).toBeTruthy();
  wallet = demoWallet();
  view.rerender(<EmployerPage />);
  expect(screen.queryByText(/Sign & submit/)).toBeNull();
  fireEvent.click(button(/Check confirmation/));
  expect((await screen.findByRole("alert")).textContent).toContain("failed or expired");
  await sign(1);
  expect(api.createGrants).toHaveBeenCalledOnce();
});

it("blocks stale tabs and prevents re-signing after the first submission", async () => {
  const first = await preview(3);
  expect(first.textContent).toContain("1 of 1");
  const key = Object.keys(localStorage).find((k) => k.includes("batches"))!;
  localStorage.setItem(key, "changed");
  fireEvent.click(first);
  expect((await screen.findByRole("alert")).textContent).toContain("another window");
  expect(api.createGrants).not.toHaveBeenCalled();
});

it("keeps confirmed grants out of retries after a definitive script failure on a later batch", async () => {
  wallet = { ...wallet, rewardAddress: "e0" + "ab".repeat(28) };
  fireEvent.click(await preview(4));
  await sign(2);
  vi.mocked(api.createGrants).mockImplementationOnce(async (_wallet, _grants, approval) => {
    const tx = { ...approval.preview, txHash: "ab".repeat(32), receiptUnits: ["failed"] };
    approval.beforeSubmit(tx);
    return tx;
  });
  vi.spyOn(api, "awaitConfirmation").mockRejectedValueOnce(new TxScriptFailedError());
  fireEvent.click(await sign(2));
  expect((await screen.findByRole("alert")).textContent).toContain("collateral");
  cleanup();
  reconnect();
  wallet = { ...wallet, keyHash: "rotated", keyHashes: ["rotated"] };
  render(<EmployerPage />);
  await sign(2);
  expect(api.planGrants).toHaveBeenCalledWith(wallet, [expect.objectContaining({ adaLovelace: 50_000_000n })]);
  expect(api.createGrants).not.toHaveBeenCalled();
});

it("refuses a corrupt progress record instead of offering a new request", () => {
  localStorage.setItem(`salaria:preprod:mock:batches:v1:${wallet.keyHash}`, '{"pending":{},"remaining":[],"confirmed":[]}');
  render(<EmployerPage />);
  expect(screen.getByRole("alert").textContent).toContain("Cannot read saved grant progress");
  expect(screen.queryByRole("button")).toBeNull();
});

it("keeps exact token quantities and asks for a new review after a declined signature", async () => {
  const quantity = "9007199254740993";
  render(<EmployerPage />);
  fireEvent.change(screen.getByLabelText(/Beneficiary address/), { target: { value: wallet.address } });
  fireEvent.click(screen.getByLabelText("Add a token"));
  fireEvent.change(screen.getByLabelText("Token policy id"), { target: { value: "ab".repeat(28) } });
  fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: quantity } });
  fireEvent.click(button(/Preview transactions/));
  vi.mocked(api.createGrants).mockRejectedValueOnce(new Error("You declined the signature in your wallet."));
  fireEvent.click(await sign(1));
  expect((await screen.findByRole("alert")).textContent).toContain("declined");
  cleanup();
  reconnect();
  render(<EmployerPage />);
  await sign(1);
  expect(api.planGrants).toHaveBeenCalledWith(wallet, [expect.objectContaining({
    token: expect.objectContaining({ quantity: BigInt(quantity) }),
  })]);
  expect(api.createGrants).not.toHaveBeenCalled();
});
