import { describe, expect, it } from "vitest";
import { claimAmounts, grantStatus, scheduleProgress, vestedNow } from "./vesting";

const ada = (total: bigint, locked = total) => ({ policyId: "", assetName: "", total, locked });

describe("vesting math (library vestedQuantity)", () => {
  it("vests linearly between start and end", () => {
    expect(vestedNow(ada(100n), 0, 100, -5)).toBe(0n);
    expect(vestedNow(ada(100n), 0, 100, 50)).toBe(50n);
    expect(vestedNow(ada(100n), 0, 100, 500)).toBe(100n);
  });
  it("holds the top-up through the final minute and releases it separately", () => {
    const small = ada(2_000_000n, 3_000_000n);
    for (const now of [-1, 300_000, 600_000, 659_999]) {
      expect(claimAmounts(small, 0, 600_000, now)).toEqual({
        claimed: 0n, claimable: 0n, extra: 1_000_000n, releasedExtra: 0n, remaining: 3_000_000n,
      });
    }
    expect(claimAmounts(small, 0, 600_000, 660_000)).toEqual({
      claimed: 0n, claimable: 2_000_000n, extra: 1_000_000n, releasedExtra: 1_000_000n, remaining: 0n,
    });
  });
  it("uses the transaction lower bound, subtracts past claims and keeps the ADA floor", () => {
    const partial = ada(10_000_000n, 6_000_000n);
    expect(claimAmounts(partial, 0, 600_000, 300_000).claimable).toBe(0n);
    expect(claimAmounts(partial, 0, 600_000, 360_000)).toMatchObject({ claimed: 4_000_000n, claimable: 1_000_000n });
    expect(claimAmounts(partial, 0, 600_000, 600_000)).toMatchObject({ claimable: 3_000_000n, remaining: 3_000_000n });
    const last = ada(10_000_000n, 3_000_000n);
    expect(claimAmounts(last, 0, 600_000, 600_000)).toMatchObject({ claimed: 7_000_000n, claimable: 0n });
    expect(claimAmounts(last, 0, 600_000, 660_000).claimable).toBe(3_000_000n);
  });
  it("separates any surplus above the continuation floor and preserves token rounding", () => {
    expect(claimAmounts(ada(2_000_000n, 4_000_000n), 0, 600_000, 360_000)).toMatchObject({
      claimable: 0n, extra: 2_000_000n, releasedExtra: 1_000_000n,
    });
    const token = { policyId: "ab".repeat(28), assetName: "01", total: 9n, locked: 7n };
    expect(claimAmounts(token, 0, 600_000, 360_000)).toMatchObject({ claimed: 2n, claimable: 2n, remaining: 5n });
  });
  it("progress and status", () => {
    expect(scheduleProgress(0, 100, 25)).toBe(0.25);
    const g = { startMs: 10, endMs: 20, recoveryMs: 30, assets: [ada(5n)] };
    expect(grantStatus(g, 5)).toBe("not-started");
    expect(grantStatus(g, 15)).toBe("vesting");
    expect(grantStatus(g, 25)).toBe("fully-vested");
    expect(grantStatus(g, 30)).toBe("recoverable");
    expect(grantStatus({ ...g, assets: [ada(5n, 0n)] }, 15)).toBe("closed");
  });
});
