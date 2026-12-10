import { useApp } from "../AppContext";
import type { Grant } from "../api/types";
import { amount, assetLabel, NeedWallet, Progress, TxLink } from "../components/common";
import { useAsync, useNow, useTx } from "../hooks";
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
  // Reload the list only once the claim is in a block, so it never shows the spent UTxO.
  const tx = useTx(api.awaitConfirmation, onClaimed);

  const status = grantStatus(g, now);
  const claimable = g.assets.map((a) => claimableNow(a, g.startMs, g.endMs, now));
  const canClaim = claimable.some((c) => c > 0n);

  function claim() {
    if (wallet && !tx.busy) void tx.run(() => api.claim(wallet, g));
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
      {status === "not-started" && <p className="muted small">Vesting starts {formatTime(g.startMs)}. Nothing can be claimed before then.</p>}
      {status === "fully-vested" && (
        <p className="notice">
          Vesting has ended: everything left is yours to claim. From {formatTime(g.recoveryMs)} the employer may take back what you have not
          claimed.
        </p>
      )}
      {status === "recoverable" && (
        <p className="notice">The recovery time has passed: the employer can now take back what is left. Claim it soon.</p>
      )}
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
        <button type="button" className="btn btn-primary" disabled={!canClaim || tx.busy} onClick={claim}>
          {tx.phase === "signing" ? "Waiting for your wallet…" : tx.phase === "confirming" ? "Waiting for the block…" : "Claim vested amount"}
        </button>
        <span aria-live="polite">
          {tx.txHash && (
            <>
              {tx.phase === "confirmed" ? "Claimed in " : "Submitted "}
              <TxLink hash={tx.txHash} />
            </>
          )}
        </span>
      </div>
      {tx.error && (
        <p className="error" role="alert">
          {tx.error}
        </p>
      )}
    </article>
  );
}
