import { describe, expect, it } from "vitest";
import { claimableNow, grantStatus, scheduleProgress, vestedNow } from "./vesting";

const ada = (total: bigint, locked = total) => ({ policyId: "", assetName: "", total, locked });

describe("vesting math (library vestedQuantity)", () => {
  it("vests linearly between start and end", () => {
    expect(vestedNow(ada(100n), 0, 100, -5)).toBe(0n);
    expect(vestedNow(ada(100n), 0, 100, 50)).toBe(50n);
    expect(vestedNow(ada(100n), 0, 100, 500)).toBe(100n);
  });
  it("claimable = vested - already claimed", () => {
    expect(claimableNow(ada(100n, 70n), 0, 100, 50)).toBe(20n);
    expect(claimableNow(ada(100n, 40n), 0, 100, 50)).toBe(0n);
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
