import type { ReactNode } from "react";
import { useApp } from "../AppContext";
import { txUrl } from "../config";
import { formatAda, shorten } from "../lib/format";
import type { GrantAsset } from "../lib/vesting";

export function TxLink({ hash }: { hash: string }) {
  const { config, api } = useApp();
  if (api.mode === "mock") return <code title={hash}>{shorten(hash, 12, 8)} (mock)</code>;
  return (
    <a href={txUrl(config, hash)} target="_blank" rel="noreferrer">
      <code>{shorten(hash, 12, 8)}</code>
      <span className="sr-only"> (opens explorer in a new tab)</span>
    </a>
  );
}

export function NeedWallet({ children }: { children: ReactNode }) {
  const { wallet } = useApp();
  if (wallet) return <>{children}</>;
  return <p className="card muted">Connect a wallet (top right) to continue.</p>;
}

/** Display name of an asset: "ADA", or the UTF-8 asset name when printable, else hex. */
export function assetLabel(a: Pick<GrantAsset, "policyId" | "assetName">): string {
  if (!a.policyId) return "ADA";
  const hex = a.assetName;
  try {
    const bytes = new Uint8Array(hex.match(/../g)?.map((h) => parseInt(h, 16)) ?? []);
    const s = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (s && /^[\x20-\x7e]+$/.test(s)) return s;
  } catch {
    /* not UTF-8 */
  }
  return hex ? shorten(hex, 8, 4) : shorten(a.policyId, 8, 4);
}

export function amount(a: Pick<GrantAsset, "policyId">, q: bigint): string {
  return a.policyId ? q.toString() : `${formatAda(q)} ₳`;
}

export function Progress({ value, label }: { value: number; label: string }) {
  const pct = Math.round(value * 100);
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
      <div className="progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}
