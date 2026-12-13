import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "./cli.js";

const { question, sign, submit, closeSettings } = vi.hoisted(() => ({
  question: vi.fn(), sign: vi.fn(), submit: vi.fn(), closeSettings: vi.fn(),
}));
vi.mock("node:readline/promises", () => ({ createInterface: () => ({ question, close: vi.fn() }) }));
vi.mock("./contract.js", () => ({ hasBundledBlueprint: () => true }));
vi.mock("./node.js", () => ({
  loadEnv: () => ({ ok: true, env: { provider: { kind: "yaci" }, adminMnemonic: [] } }),
  loadDeployment: () => ({ settings: { policyId: "ab".repeat(28) } }),
  walletFromMnemonic: async () => ({}),
  createOchreClientFromEnv: async () => ({
    client: {
      listGrants: async () => [8_640_000_000_000_001, 0].map((recoveryTime, index) => ({
        receiptUnit: `grant-${index}`, datum: { recoveryTime }, utxo: { input: {} }, assets: [],
      })),
      recover: async () => ({
        tx: { sign, submit }, destination: "locker", assets: [{ unit: "lovelace", quantity: 123n }],
      }),
      closeSettings,
    },
  }),
}));

describe("operator CLI", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("process", { ...process, stdin: { isTTY: true }, stdout: { isTTY: true } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("lists later grants even if a deadline exceeds the Date range", async () => {
    await main(["list"]);
    expect(console.log).toHaveBeenCalledWith("grant-0", expect.anything(), "8640000000000001 ms", []);
    expect(console.log).toHaveBeenCalledWith("grant-1", expect.anything(), "1970-01-01T00:00:00.000Z", []);
  });

  it("shows the payout before confirmation and cancels without signing", async () => {
    question.mockImplementationOnce(async () => {
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining("to locker"));
      expect(console.log).toHaveBeenCalledWith("  123 lovelace");
      return "no";
    });
    await expect(main(["recover", "receipt"])).rejects.toThrow(/Cancelled/);
    expect(sign).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("warns before closure and rejects generic consent", async () => {
    question.mockResolvedValueOnce("yes");
    await expect(main(["close-settings"])).rejects.toThrow(/Cancelled/);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("permanently stops new grants"));
    expect(closeSettings).not.toHaveBeenCalled();
  });

  it("never prompts when the warning would be redirected", async () => {
    process.stdout.isTTY = false;
    await expect(main(["close-settings"])).rejects.toThrow(/interactive terminal/);
    expect(question).not.toHaveBeenCalled();
    expect(closeSettings).not.toHaveBeenCalled();
  });
});
