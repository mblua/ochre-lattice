import { describe, expect, it } from "vitest";
import { formatAda, parseAda, parseQuantity, shorten } from "./format";

describe("parseAda", () => {
  it("parses whole and fractional ADA exactly", () => {
    expect(parseAda("12")).toBe(12_000_000n);
    expect(parseAda("12.5")).toBe(12_500_000n);
    expect(parseAda("0.000001")).toBe(1n);
    expect(parseAda(" 1,000.25 ")).toBe(1_000_250_000n);
  });
  it("rejects bad input", () => {
    for (const bad of ["", "-1", "1.2345678", "abc", "1e6", "1."]) expect(() => parseAda(bad)).toThrow();
  });
});

describe("formatAda", () => {
  it("formats lovelace", () => {
    expect(formatAda(12_500_000n)).toBe("12.5");
    expect(formatAda(1n)).toBe("0.000001");
    expect(formatAda(1_234_567_000_000n)).toBe("1,234,567");
    expect(formatAda(0n)).toBe("0");
  });
  it("round-trips", () => {
    for (const s of ["0.1", "5", "123.456789"]) expect(formatAda(parseAda(s))).toBe(s);
  });
});

describe("parseQuantity / shorten", () => {
  it("parses whole quantities only", () => {
    expect(parseQuantity("42")).toBe(42n);
    expect(() => parseQuantity("1.5")).toThrow();
    expect(() => parseQuantity("-3")).toThrow();
  });
  it("shortens long strings", () => {
    expect(shorten("abcdefghijklmnopqrstuvwxyz", 4, 3)).toBe("abcd…xyz");
    expect(shorten("short")).toBe("short");
  });
});
