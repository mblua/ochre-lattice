import { useState } from "react";
import { useApp } from "../AppContext";
import type { Grant } from "../api/types";
import { amount, assetLabel, NeedWallet, Progress, TxLink } from "../components/common";
import { useAsync, useNow } from "../hooks";
import { formatTime, shorten } from "../lib/format";
import { claimableNow, grantStatus, scheduleProgress, STATUS_LABEL, vestedNow } from "../lib/vesting";

export function BeneficiaryPage() {
  return (
    <section aria-labelledby="ben-h">
      <h2 id="ben-h">My grants</h2>
      <p className="lead">Grants paid to your wallet. The vested amount grows every second; claim whenever you like.</p>
      <NeedWallet>
        <GrantList />
      </NeedWallet>
    </section>
  );
}

function GrantList() {
  const { api, wallet } = useApp();
  const grants = useAsync(wallet ? () => api.listGrantsForBeneficiary(wallet) : null, [api, wallet]);
  if (grants.loading && !grants.data) return <p className="muted">Loading grants…</p>;
  if (grants.error) return <p className="error">Could not load grants: {grants.error}</p>;
  if (!grants.data?.length) return <p className="card muted">No grants for this wallet yet.</p>;
  return (
    <div className="stack">
      {grants.data.map((g) => (
        <GrantCard key={g.receiptUnit} grant={g} onClaimed={grants.reload} />
      ))}
    </div>
  );
}

function GrantCard({ grant: g, onClaimed }: { grant: Grant; onClaimed: () => void }) {
  const { api, wallet } = useApp();
  const now = useNow(1000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);

  const status = grantStatus(g, now);
  const claimable = g.assets.map((a) => claimableNow(a, g.startMs, g.endMs, now));
  const canClaim = claimable.some((c) => c > 0n);

  async function claim() {
    if (!wallet) return;
    setBusy(true);
    setError(null);
    try {
      const { txHash } = await api.claim(wallet, g);
      setLastTx(txHash);
      onClaimed();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card" aria-label={`Grant ${shorten(g.receiptUnit.slice(56), 8, 4)}`}>
      <header className="row">
        <h3>Grant {shorten(g.receiptUnit.slice(56), 8, 4)}</h3>
        <span className={`badge badge-${status}`}>{STATUS_LABEL[status]}</span>
      </header>
      <p className="muted small">
        {formatTime(g.startMs)} → {formatTime(g.endMs)}
      </p>
      <Progress value={scheduleProgress(g.startMs, g.endMs, now)} label="Vesting schedule progress" />
      <table className="table">
        <caption className="sr-only">Amounts per asset</caption>
        <thead>
          <tr>
            <th scope="col">Asset</th>
            <th scope="col">Total</th>
            <th scope="col">Vested</th>
            <th scope="col">Claimed</th>
            <th scope="col">Claimable now</th>
          </tr>
        </thead>
        <tbody>
          {g.assets.map((a, i) => (
            <tr key={a.policyId + a.assetName}>
              <th scope="row">{assetLabel(a)}</th>
              <td>{amount(a, a.total)}</td>
              <td>{amount(a, vestedNow(a, g.startMs, g.endMs, now))}</td>
              <td>{amount(a, a.total - a.locked)}</td>
              <td className="strong">{amount(a, claimable[i])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button type="button" className="btn btn-primary" disabled={!canClaim || busy} onClick={claim}>
          {busy ? "Waiting for signature…" : "Claim vested amount"}
        </button>
        <span aria-live="polite">
          {lastTx && (
            <>
              Claimed in <TxLink hash={lastTx} />
            </>
          )}
        </span>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
