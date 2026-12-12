import { useEffect, useState } from "react";
import { useApp } from "../AppContext";
import type { Grant } from "../api/types";
import { amount, assetLabel, NeedWallet, Progress, TxLink } from "../components/common";
import { useAsync, useNow, useTx } from "../hooks";
import { GRANT_MIN_LOVELACE } from "../lib/fee";
import { formatAda, formatTime, shorten } from "../lib/format";
import { CLAIM_DELAY_MS, claimAmounts, grantStatus, scheduleProgress, STATUS_LABEL, vestedNow } from "../lib/vesting";

export function BeneficiaryPage() {
  const { wallet } = useApp();
  return (
    <section aria-labelledby="ben-h">
      <h2 id="ben-h">My grants</h2>
      <p className="lead">“Vested” follows the schedule. “Claimable now” estimates what the app can release before fees, using a one-minute delay.</p>
      <NeedWallet>
        <GrantList key={wallet?.keyHash} />
      </NeedWallet>
    </section>
  );
}

function GrantList() {
  const { api, wallet } = useApp();
  const grants = useAsync(wallet ? () => api.listGrantsForBeneficiary(wallet) : null, [api, wallet]);
  const [spent, setSpent] = useState<Set<string>>(() => new Set());
  const [retries, setRetries] = useState(0);
  const stale = grants.data?.some((g) => spent.has(outputId(g)));
  const { loading, error, reload } = grants;

  // Inclusion can precede the provider's address update. Only retry reads.
  useEffect(() => {
    if (!stale || loading || error || retries === 0) return;
    const timer = setTimeout(() => {
      setRetries((n) => n - 1);
      reload();
    }, 2000);
    return () => clearTimeout(timer);
  }, [stale, loading, error, reload, retries]);

  function confirmed(g: Grant) {
    setSpent((previous) => new Set(previous).add(outputId(g)));
    setRetries(3);
    reload();
  }

  return (
    <div className="stack">
      <div className="row">
        <button type="button" className="btn btn-small" onClick={reload}>Refresh grants</button>
        {error && <p role="alert" className="error">Could not load grants: {error}</p>}
        {!error && stale && <p role="status">Claim confirmed. Balances are out of date. {retries || loading ? "Checking again…" : "Refresh grants to check again."}</p>}
        {!error && !stale && loading && <p role="status" className="muted">Loading grants…</p>}
      </div>
      {!error && !loading && !grants.data?.length && <p className="card muted">No grants for this wallet yet.</p>}
      {grants.data?.map((g) => (
        <GrantCard key={g.receiptUnit} grant={g} spent={spent.has(outputId(g))} onClaimed={() => confirmed(g)} />
      ))}
    </div>
  );
}

function outputId(g: Grant) {
  return `${g.utxo.txHash}#${g.utxo.outputIndex}`;
}

function GrantCard({ grant: g, spent, onClaimed }: { grant: Grant; spent: boolean; onClaimed: () => void }) {
  const { api, wallet } = useApp();
  const now = useNow(1000);
  const tx = useTx(api.awaitConfirmation, onClaimed);

  const status = grantStatus(g, now);
  const rows = g.assets.map((asset) => ({ asset, ...claimAmounts(asset, g.startMs, g.endMs, now) }));
  const ada = rows.find(({ asset }) => !asset.policyId);
  const canClaim = !spent && rows.some((row) => row.claimable > 0n);
  const finalAt = g.endMs + CLAIM_DELAY_MS;
  const partial = now < finalAt && status !== "closed";

  function claim() {
    if (wallet && canClaim && !tx.busy) void tx.run(() => api.claim(wallet, g));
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
      {status === "not-started" && <p className="muted small">Vesting starts {formatTime(g.startMs)}. Scheduled funds become available after vesting starts.</p>}
      {status === "fully-vested" && (
        <p className="notice">
          {partial ? `The final claim opens at ${formatTime(finalAt)}.` : "You can now claim the full balance."} From{" "}
          {formatTime(g.recoveryMs)} the employer may recover any funds left.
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
          {rows.filter(({ asset }) => asset.total > 0n).map(({ asset: a, claimed, claimable }) => (
            <tr key={a.policyId + a.assetName}>
              <th scope="row">{assetLabel(a)}</th>
              <td>{amount(a, a.total)}</td>
              <td>{amount(a, vestedNow(a, g.startMs, g.endMs, now))}</td>
              <td>{amount(a, claimed)}</td>
              <td className="strong">{amount(a, claimable)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {ada && partial && ada.remaining === GRANT_MIN_LOVELACE && (
        <p className="muted small">
          This app keeps at least {formatAda(GRANT_MIN_LOVELACE)} ₳ in the grant until the final claim at {formatTime(finalAt)}.
          {canClaim && ada.asset.locked < ada.remaining &&
            ` Your wallet would add ${formatAda(ada.remaining - ada.asset.locked)} ₳ for this partial claim.`}
        </p>
      )}
      {ada && ada.extra > 0n && (
        <p className="muted small">
          The grant holds {formatAda(ada.extra)} ₳ beyond the schedule.{" "}
          {ada.releasedExtra > 0n
            ? `The next claim also releases ${formatAda(ada.releasedExtra)} ₳ before fees.`
            : "The extra ADA stays in the grant until the final claim."}
        </p>
      )}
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
