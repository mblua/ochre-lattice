import { describe, expect, it } from "vitest";
import { findLeakedKeys, hostedEnvProblems, maskKey } from "./hosted-guard";

describe("hosted build guard (audit L-8)", () => {
  it("fails on any provider key, Blockfrost or Koios", () => {
    expect(hostedEnvProblems({})).toEqual([]);
    expect(hostedEnvProblems({ VITE_BLOCKFROST_PROJECT_ID: "", VITE_KOIOS_TOKEN: "  " })).toEqual([]);
    expect(hostedEnvProblems({ VITE_BLOCKFROST_PROJECT_ID: "preprodABC" })).toHaveLength(1);
    expect(hostedEnvProblems({ VITE_KOIOS_TOKEN: "eyJhbGciOi" })[0]).toMatch(/VITE_KOIOS_TOKEN/);
    expect(hostedEnvProblems({ VITE_BLOCKFROST_PROJECT_ID: "x", VITE_KOIOS_TOKEN: "y" })).toHaveLength(2);
  });
  it("finds Blockfrost-style keys in built text", () => {
    const key = "preprod" + "A1b2C3d4".repeat(4);
    expect(findLeakedKeys(`const k="${key}";`)).toEqual([key]);
    expect(findLeakedKeys(`a="${key}",b="${key}"`)).toHaveLength(1);
    expect(findLeakedKeys("mainnet" + "z".repeat(32))).toHaveLength(1);
    expect(findLeakedKeys('network:"preprod",url:"https://preprod.koios.rest/api/v1"')).toEqual([]);
    expect(maskKey(key)).toBe("preprodA1b…");
  });
});
