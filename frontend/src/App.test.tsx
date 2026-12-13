// @vitest-environment jsdom
import { Buffer } from "node:buffer";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { AppProvider } from "./AppContext";
import { readConfig } from "./config";
import { addressFromKeyHash } from "./wallet/address";

// Exercise the live connection UI without a chain provider.
const api = {
  mode: "live",
  listGrantsForBeneficiary: vi.fn(),
  createGrants: vi.fn(),
  claim: vi.fn(),
};
vi.mock("./api", () => ({ createApi: async () => api }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("rejects network ID 1 before reading wallet data and reconnects on ID 0", async () => {
  // Keep Mesh address decoding and Buffer in the same realm under jsdom.
  vi.stubGlobal("Buffer", Buffer);
  const keyHash = "ab".repeat(28);
  const wallet = {
    getNetworkId: vi.fn().mockResolvedValueOnce(1).mockResolvedValue(0),
    getChangeAddress: vi.fn().mockResolvedValue("60" + keyHash), // Testnet enterprise address, CIP-30 hex.
    getUsedAddresses: vi.fn().mockResolvedValue([]),
    getUtxos: vi.fn(),
    signTx: vi.fn(),
    submitTx: vi.fn(),
  };
  const enable = vi.fn().mockResolvedValue(wallet);
  vi.stubGlobal("cardano", { test: { name: "Test Wallet", enable } });

  api.listGrantsForBeneficiary.mockResolvedValue([]);
  const config = readConfig({ VITE_API_MODE: "live", VITE_PROVIDER: "koios" });
  render(<AppProvider config={config}><App /></AppProvider>);

  const connect = await screen.findByRole<HTMLButtonElement>("button", { name: "Connect Test Wallet" });
  fireEvent.click(connect);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Your wallet is on mainnet. Switch it to preprod and connect again.",
  );
  expect(wallet.getNetworkId).toHaveBeenCalledOnce();
  expect(wallet.getChangeAddress).not.toHaveBeenCalled();
  expect(wallet.getUsedAddresses).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Sign & submit/ })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Beneficiary" }));
  expect(screen.getByText(/Connect a wallet/)).toBeTruthy();
  expect(api.listGrantsForBeneficiary).not.toHaveBeenCalled();
  expect(connect.disabled).toBe(false);

  fireEvent.click(connect);
  expect(await screen.findByRole("button", { name: "Disconnect" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(enable).toHaveBeenCalledTimes(2);
  expect(wallet.getNetworkId).toHaveBeenCalledTimes(2);
  expect(wallet.getChangeAddress).toHaveBeenCalledOnce();
  expect(await screen.findByText("No grants for this wallet yet.")).toBeTruthy();
  expect(api.listGrantsForBeneficiary).toHaveBeenCalledWith(
    expect.objectContaining({ api: wallet, keyHash, address: addressFromKeyHash(keyHash) }),
  );
  expect(wallet.getUtxos).not.toHaveBeenCalled();
  expect(wallet.signTx).not.toHaveBeenCalled();
  expect(wallet.submitTx).not.toHaveBeenCalled();
  expect(api.createGrants).not.toHaveBeenCalled();
  expect(api.claim).not.toHaveBeenCalled();
});
