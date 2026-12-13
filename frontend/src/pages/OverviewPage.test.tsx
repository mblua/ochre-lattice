// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OverviewPage } from "./OverviewPage";

const api = { mode: "live", listGrantsForBeneficiary: vi.fn() };
const account = { keyHash: "test" };
const session = { api, wallet: account as typeof account | null };
vi.mock("../AppContext", () => ({ useApp: () => session }));

afterEach(() => {
  cleanup();
  session.wallet = account;
  vi.restoreAllMocks();
  api.listGrantsForBeneficiary.mockReset();
});

it("keeps balances hidden until a live wallet is connected", () => {
  session.wallet = null;
  render(<OverviewPage onReview={vi.fn()} />);
  expect(api.listGrantsForBeneficiary).not.toHaveBeenCalled();
  expect(screen.getByText(/Connect a wallet/)).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText(/Review claims/)).toBeNull();
});

it("weights the orbit by scheduled ADA and applies the claim delay without counting token deposits", async () => {
  const startMs = Date.UTC(2026, 10, 1);
  vi.spyOn(Date, "now").mockReturnValue(startMs + 300_000);
  const base = { startMs, endMs: startMs + 600_000, recoveryMs: startMs + 4_000_000 };
  const ada = (total: bigint, locked = total) => ({ policyId: "", assetName: "", total, locked });
  api.listGrantsForBeneficiary.mockResolvedValue([
    { ...base, receiptUnit: "a", assets: [ada(30_000_000n, 25_000_000n)] },
    {
      ...base,
      receiptUnit: "b",
      assets: [ada(0n, 3_000_000n), { policyId: "01", assetName: "02", total: 100n, locked: 100n }],
    },
    { ...base, receiptUnit: "c", startMs: startMs + 400_000, assets: [ada(20_000_000n)] },
  ]);
  const review = vi.fn();
  const { container } = render(<OverviewPage onReview={review} />);
  expect(await screen.findByRole("img", { name: "30% vested" })).toBeTruthy();
  expect(container.querySelector(".big")?.textContent).toBe("7 ADA");
  expect([...container.querySelectorAll(".metrics dd")].map((x) => x.textContent)).toEqual([
    "50 ADA",
    "15 ADA",
    "5 ADA",
    "35 ADA",
  ]);
  expect(screen.getByText("Tokens only")).toBeTruthy();
  fireEvent.click(screen.getByText("Review claims"));
  expect(review).toHaveBeenCalledOnce();
});
