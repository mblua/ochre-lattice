/**
 * Receipt mint-tx lookup for Koios (audit L-7). OchreClient only lists a grant
 * after it finds the tx that minted its receipt; its default lookup is
 * Blockfrost-style, so Koios needs this resolver.
 *
 * Koios `POST /asset_info` returns `minting_tx_hash` = the LATEST mint tx
 * (spec v1.4.2). That equals the first mint only when the asset was minted
 * exactly once, so we require `mint_cnt === 1` and fail closed otherwise: a
 * hidden grant is acceptable, a fake one is not.
 */
export const KOIOS_PREPROD_URL = "https://preprod.koios.rest/api/v1";

export const KOIOS_PROXY_PATH = "/koios";

const UNIT = /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/;
const HASH = /^[0-9a-f]{64}$/;

export interface KoiosMintTxOptions {
  baseUrl?: string;
  /** Optional Koios bearer token; omitted (no header) when empty. */
  token?: string;
  fetchFn?: typeof fetch;
}

export function koiosMintTxOf(opts: KoiosMintTxOptions = {}): (unit: string) => Promise<string> {
  const base = (opts.baseUrl ?? KOIOS_PREPROD_URL).replace(/\/+$/, "");
  const doFetch = opts.fetchFn ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  return async (unit) => {
    if (!UNIT.test(unit)) throw new Error(`Not an asset unit: ${unit}`);
    const policyId = unit.slice(0, 56);
    const assetName = unit.slice(56);
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const res = await doFetch(`${base}/asset_info`, {
      method: "POST",
      headers,
      body: JSON.stringify({ _asset_list: [[policyId, assetName]] }),
    });
    if (!res.ok) throw new Error(`Koios asset_info failed: HTTP ${res.status}`);
    const rows: unknown = await res.json();
    const row = Array.isArray(rows)
      ? (rows as Record<string, unknown>[]).find((r) => r?.policy_id === policyId && (r?.asset_name ?? "") === assetName)
      : undefined;
    if (!row) throw new Error(`Koios has no asset ${unit}`);
    if (row.mint_cnt !== 1) throw new Error(`Receipt ${unit}: expected exactly 1 mint, Koios reports ${String(row.mint_cnt)}`);
    if (typeof row.minting_tx_hash !== "string" || !HASH.test(row.minting_tx_hash)) {
      throw new Error(`Koios gave no valid minting_tx_hash for ${unit}`);
    }
    return row.minting_tx_hash;
  };
}
