import { describe, expect, it } from "vitest";
import { computeFee, formatBps } from "./fee";

const cfg = { feeBps: 20, flatFeeLovelace: 5_000_000n };

describe("computeFee (flat * n + floor(sum * bps / 10000))", () => {
  it("one grant of 100 ADA: 5 + 0.2 ADA", () => {
    const f = computeFee([100_000_000n], cfg);
    expect(f.flatPart).toBe(5_000_000n);
    expect(f.percentPart).toBe(200_000n);
    expect(f.total).toBe(5_200_000n);
  });
  it("floors over the tx total, not per grant", () => {
    // 3 x 2499 lovelace: per-grant floor would give 0+0+0 = 0; total floor gives floor(7497*20/10000) = 14
    const f = computeFee([2499n, 2499n, 2499n], cfg);
    expect(f.percentPart).toBe(14n);
    expect(f.flatPart).toBe(15_000_000n);
  });
  it("token-only grant pays the flat fee", () => {
    expect(computeFee([0n], cfg).total).toBe(5_000_000n);
  });
  it("no grants, no fee", () => {
    expect(computeFee([], cfg).total).toBe(0n);
  });
  it("rejects negative input", () => {
    expect(() => computeFee([-1n], cfg)).toThrow();
    expect(() => computeFee([1n], { ...cfg, feeBps: -1 })).toThrow();
  });
  it("formats bps", () => {
    expect(formatBps(20)).toBe("0.2%");
    expect(formatBps(25)).toBe("0.25%");
  });
});
