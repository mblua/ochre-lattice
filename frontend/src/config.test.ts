import { describe, expect, it } from "vitest";
import { readConfig } from "./config";

describe("readConfig", () => {
  it("defaults to preprod + blockfrost + mock", () => {
    const c = readConfig({});
    expect(c).toMatchObject({ network: "preprod", provider: "blockfrost", apiMode: "mock" });
    expect(c.warnings).toEqual([]);
  });
  it("refuses mainnet and unknown values", () => {
    expect(() => readConfig({ VITE_NETWORK: "mainnet" })).toThrow(/preprod only/);
    expect(() => readConfig({ VITE_PROVIDER: "maestro" })).toThrow();
    expect(() => readConfig({ VITE_API_MODE: "prod" })).toThrow();
  });
  it("warns about a missing or non-preprod Blockfrost key in live mode", () => {
    expect(readConfig({ VITE_API_MODE: "live" }).warnings[0]).toMatch(/empty/);
    expect(readConfig({ VITE_API_MODE: "live", VITE_BLOCKFROST_PROJECT_ID: "mainnetXYZ" }).warnings[0]).toMatch(/preprod/);
    expect(readConfig({ VITE_API_MODE: "live", VITE_PROVIDER: "koios" }).warnings).toEqual([]);
  });
});
