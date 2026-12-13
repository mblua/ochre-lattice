import "./overview.css";
import { useMemo, useRef, useState } from "react";
import { useApp } from "../AppContext";
import type { Grant } from "../api/types";
import { Icon } from "../components/Icon";
import { Orbit } from "../components/Orbit";
import { useAsync, useNow } from "../hooks";
import { formatAda, formatTime, shorten } from "../lib/format";
import { claimAmounts, grantStatus, STATUS_LABEL, vestedNow } from "../lib/vesting";
import { demoWallet } from "../wallet/cip30";

const rates = { USD: 0.45, EUR: 0.41, ARS: 625, BRL: 2.55, Off: 0 };
const metrics = [
  ["total", "Total granted", "total"],
  ["vested", "Vested", "vested"],
  ["claimed", "Claimed", "claimed"],
  ["unvested", "Unvested", "lock"],
] as const;

function percentage(vested: bigint, total: bigint) {
  return total ? Number((vested * 100n) / total) : null;
}

function balances(grant: Grant, now: number) {
  const { startMs, endMs } = grant;
  const ada = grant.assets.find((a) => !a.policyId && a.total > 0n);
  if (!ada) return null;
  const { claimed, claimable } = claimAmounts(ada, startMs, endMs, now);
  const vested = vestedNow(ada, startMs, endMs, now);
  return { total: ada.total, vested, claimed, claimable };
}

export function OverviewPage({ onReview }: { onReview: () => void }) {
  const { api, wallet, connect, connecting } = useApp();
  const preview = api.mode === "mock" && !wallet;
  // Preview the same simulated grants the demo account can claim. Never connect an extension here.
  const account = useMemo(() => (preview ? demoWallet() : wallet), [preview, wallet]);
  const { data, error, loading, reload } = useAsync(account ? () => api.listGrantsForBeneficiary(account) : null, [
    api,
    account,
  ]);
  const [currency, setCurrency] = useState<keyof typeof rates>("USD");
  const [selected, setSelected] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const now = useNow();
  const rows = (data ?? []).map((grant) => ({ grant, ada: balances(grant, now) }));
  const summary = rows.reduce(
    (sum, { ada }) => {
      if (ada) {
        sum.total += ada.total;
        sum.vested += ada.vested;
        sum.claimed += ada.claimed;
        sum.claimable += ada.claimable;
      }
      return sum;
    },
    { total: 0n, vested: 0n, claimed: 0n, claimable: 0n },
  );
  const totals = { ...summary, unvested: summary.total - summary.vested };
  const rate = api.mode === "mock" ? rates[currency] : 0;
  const ready = !!data && !error;
  const needsWallet = !account;

  function money(value: bigint) {
    return (
      <>
        {ready ? formatAda(value) : "—"} <span className="unit">ADA</span>
        {ready && rate > 0 && (
          <span className="estimate">
            ≈ {currency}{" "}
            {((Number(value) / 1e6) * rate).toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </span>
        )}
      </>
    );
  }

  function schedule(receipt: string | null) {
    setSelected(receipt);
    dialog.current?.showModal();
  }

  async function review() {
    if (dialog.current?.open) dialog.current.close();
    if (preview) await connect("demo");
    onReview();
  }

  return (
    <section className="overview" aria-labelledby="overview-title">
      <div className="spread">
        <h2 id="overview-title">Vesting overview</h2>
        <div className="quotes">
          {api.mode === "mock" && (
            <>
              <span>{rate ? `Demo rate · 1 ADA ≈ ${currency} ${rate}` : "ADA only"}</span>
              <select
                aria-label="Currency for demo estimates"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as keyof typeof rates)}
              >
                {Object.keys(rates).map((code) => (
                  <option key={code}>{code}</option>
                ))}
              </select>
            </>
          )}
          {account && (
            <button className="btn btn-small" disabled={loading} onClick={reload}>
              Refresh
            </button>
          )}
        </div>
      </div>
      {error && (
        <p className="banner" role="alert">
          Could not load grants: {error}
        </p>
      )}
      <div className="hero">
        <div className="sky">
          <div className="copy">
            <p className="label">Available to claim</p>
            <div className="big">{money(totals.claimable)}</div>
            <div className="earning">
              <Icon name="trend" />
              {needsWallet
                ? "Connect a wallet to see your grants."
                : loading
                  ? "Updating balances…"
                  : error
                    ? "Balances unavailable"
                    : "Scheduled ADA · Before fees · 60s claim delay"}
            </div>
            <div className="actions">
              {needsWallet ? (
                <a className="btn btn-primary" href="#wallet">
                  Wallet options <Icon name="up" />
                </a>
              ) : (
                <button className="btn btn-primary" disabled={connecting} onClick={review}>
                  {preview ? "Review demo claims" : "Review claims"} <Icon name="up" />
                </button>
              )}
              {ready && rows.length > 0 && (
                <button className="link" onClick={() => schedule(null)}>
                  <Icon name="calendar" />
                  View schedule
                </button>
              )}
            </div>
          </div>
          <Orbit percent={ready ? percentage(totals.vested, totals.total) : null} />
        </div>
        <dl className="metrics">
          {metrics.map(([key, label, icon]) => (
            <div key={key}>
              <dt className="label">
                <Icon name={icon} />
                {label}
              </dt>
              <dd>{money(totals[key])}</dd>
            </div>
          ))}
        </dl>
      </div>

      {ready && (
        <>
          <div className="spread section">
            <h3>Grant balances</h3>
            <button className="link" disabled={connecting} onClick={review}>
              View all <Icon name="arrow" />
            </button>
          </div>
          {rows.length === 0 ? (
            <p className="card muted">No grants for this wallet yet.</p>
          ) : (
            <div className="panel">
              <div className="balance head" aria-hidden="true">
                <span>Grant · Status</span>
                <span className="total">Total value</span>
                <span>Vested</span>
                <span className="available">Available</span>
              </div>
              {rows.map(({ grant, ada }) => {
                const pct = ada ? percentage(ada.vested, ada.total) : null;
                return (
                  <button key={grant.receiptUnit} className="balance" onClick={() => schedule(grant.receiptUnit)}>
                    <span className="identity">
                      <span className="emblem">
                        <Icon name="total" />
                      </span>
                      <span>
                        Grant {shorten(grant.receiptUnit.slice(56), 5, 3)}
                        <small>{STATUS_LABEL[grantStatus(grant, now)]}</small>
                      </span>
                    </span>
                    <span className="total">{ada ? money(ada.total) : "Tokens only"}</span>
                    <span className="track-cell">
                      <span className="track">
                        <i style={{ width: `${pct ?? 0}%` }} />
                      </span>
                      {pct === null ? "—" : `${pct}%`}
                    </span>
                    <span className="available">{ada ? money(ada.claimable) : "View tokens"}</span>
                    <Icon name="right" />
                  </button>
                );
              })}
            </div>
          )}
          {rows.some(({ grant }) => grant.assets.some((a) => a.policyId)) && (
            <p className="muted small">
              Totals show scheduled ADA only. Review claims for token amounts and ADA adjustments.
            </p>
          )}
        </>
      )}
      <dialog ref={dialog} aria-labelledby="schedule-title">
        <div className="spread">
          <h3 id="schedule-title">Vesting schedule</h3>
          <button className="btn btn-small" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>
        {rows
          .filter(({ grant }) => !selected || grant.receiptUnit === selected)
          .map(({ grant }) => (
            <div className="schedule" key={grant.receiptUnit}>
              <strong>Grant {shorten(grant.receiptUnit.slice(56), 8, 4)}</strong>
              <dl className="kv">
                <dt>Starts</dt>
                <dd>{formatTime(grant.startMs)}</dd>
                <dt>Fully vested</dt>
                <dd>{formatTime(grant.endMs)}</dd>
                <dt>Recoverable</dt>
                <dd>{formatTime(grant.recoveryMs)}</dd>
              </dl>
            </div>
          ))}
        <button className="btn btn-primary" onClick={review} disabled={connecting}>
          Review all claims <Icon name="up" />
        </button>
      </dialog>
    </section>
  );
}
