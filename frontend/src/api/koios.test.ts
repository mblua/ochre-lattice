import { describe, expect, it, vi } from "vitest";
import { KOIOS_PREPROD_URL, koiosMintTxOf } from "./koios";

const PID = "77".repeat(28);
const NAME = "99".repeat(32);
const UNIT = PID + NAME;
const TX = "ab".repeat(32);

const reply = (body: unknown, status = 200) =>
  vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));

const row = (over: Record<string, unknown> = {}) => ({ policy_id: PID, asset_name: NAME, minting_tx_hash: TX, mint_cnt: 1, burn_cnt: 0, ...over });

describe("koiosMintTxOf (audit L-7)", () => {
  it("POSTs asset_info with [policy, name] and returns the mint tx of a once-minted receipt", async () => {
    const fetchFn = reply([row()]);
    expect(await koiosMintTxOf({ fetchFn })(UNIT)).toBe(TX);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`${KOIOS_PREPROD_URL}/asset_info`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ _asset_list: [[PID, NAME]] });
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });
  it("sends the bearer token only when given", async () => {
    const fetchFn = reply([row()]);
    await koiosMintTxOf({ fetchFn, token: "tok" })(UNIT);
    expect((fetchFn.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });
  it("fails closed: more than one mint (minting_tx_hash is the LATEST mint)", async () => {
    await expect(koiosMintTxOf({ fetchFn: reply([row({ mint_cnt: 2 })]) })(UNIT)).rejects.toThrow(/exactly 1 mint/);
    await expect(koiosMintTxOf({ fetchFn: reply([row({ mint_cnt: undefined })]) })(UNIT)).rejects.toThrow(/exactly 1 mint/);
  });
  it("fails closed: unknown asset, other asset, bad hash, HTTP error, bad unit", async () => {
    await expect(koiosMintTxOf({ fetchFn: reply([]) })(UNIT)).rejects.toThrow(/no asset/);
    await expect(koiosMintTxOf({ fetchFn: reply([row({ asset_name: "00" })]) })(UNIT)).rejects.toThrow(/no asset/);
    await expect(koiosMintTxOf({ fetchFn: reply([row({ minting_tx_hash: "xyz" })]) })(UNIT)).rejects.toThrow(/minting_tx_hash/);
    await expect(koiosMintTxOf({ fetchFn: reply({ error: "x" }, 429) })(UNIT)).rejects.toThrow(/HTTP 429/);
    const fetchFn = reply([row()]);
    await expect(koiosMintTxOf({ fetchFn })("lovelace")).rejects.toThrow(/Not an asset unit/);
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it("handles an empty asset name (Koios may return null)", async () => {
    expect(await koiosMintTxOf({ fetchFn: reply([row({ asset_name: null })]) })(PID)).toBe(TX);
  });
});
