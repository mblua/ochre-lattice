import { useEffect, useRef, useState } from "react";
import { useApp } from "../AppContext";
import { TxScriptFailedError, type BatchCost, type GrantBatch, type GrantInput } from "../api/types";
import { TxLink } from "../components/common";
import { useAsync } from "../hooks";
import { formatAda, formatTime } from "../lib/format";
import type { ConnectedWallet } from "../wallet/cip30";
import { confirmBatch, type GrantProgress, type openProgress } from "./grantProgress";

function Costs({ costs }: { costs: BatchCost[] }) {
  const locked = costs.reduce((sum, b) => sum + b.lockedLovelace, 0n);
  const protocol = costs.reduce((sum, b) => sum + b.feeLovelace, 0n);
  const network = costs.reduce((sum, b) => sum + b.networkFee, 0n);
  return (
    <dl className="kv">
      <dt>ADA locked</dt><dd>{formatAda(locked)} ₳</dd>
      <dt>Protocol fee</dt><dd>{formatAda(protocol)} ₳</dd>
      <dt>Network fee</dt><dd>{formatAda(network)} ₳</dd>
      <dt>Total fees</dt><dd>{formatAda(protocol + network)} ₳</dd>
      <dt className="strong">Wallet cost in ADA</dt><dd className="strong">{formatAda(locked + protocol + network)} ₳</dd>
    </dl>
  );
}

function Recipients({ grants }: { grants: GrantInput[] }) {
  return (
    <ol className="recipients">
      {grants.map((g, i) => (
        <li key={i}>
          <code>{g.beneficiaryAddress}</code>
          <div>{formatAda(g.adaLovelace)} ₳ {g.token && <>+ {String(g.token.quantity)} × <code>{g.token.policyId}{g.token.assetName}</code></>}</div>
          <div className="small muted">{formatTime(g.startMs)} – {formatTime(g.endMs)} · Recovery from {formatTime(g.recoveryMs)}</div>
        </li>
      ))}
    </ol>
  );
}

interface ReviewProps {
  wallet: ConnectedWallet;
  progress: GrantProgress;
  store: NonNullable<ReturnType<typeof openProgress>>;
  save: (next: GrantProgress | null) => void;
  edit: () => void;
}

export function GrantReview({ wallet, progress, store, save, edit }: ReviewProps) {
  const { api } = useApp();
  const { confirmed, pending, remaining } = progress;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const complete = remaining.length === 0;
  const number = confirmed.length + 1;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [number, pending, revision]);

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy("Checking progress…");
    try {
      const checked = async () => {
        store.check();
        await action();
      };
      // Serialize approvals across tabs. The snapshot check also rejects stale pages.
      if (navigator.locks) await navigator.locks.request(store.key, checked);
      else await checked();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRevision((v) => v + 1);
    } finally {
      setBusy("");
    }
  }

  function sign(preview: GrantBatch) {
    void run(async () => {
      setBusy("Waiting for your wallet…");
      const result = await api.createGrants(wallet, remaining.slice(0, preview.count), {
        preview,
        confirmedReceipts: confirmed.flatMap((tx) => tx.receiptUnits),
        beforeSubmit: (signed) => save({ ...progress, pending: signed }),
      });
      setBusy("Waiting for the block…");
      try {
        await api.awaitConfirmation(result.txHash);
      } catch (e) {
        if (e instanceof TxScriptFailedError) save(progress);
        throw e;
      }
      save(confirmBatch({ ...progress, pending: result }));
    });
  }

  function checkPending() {
    if (!pending) return;
    void run(async () => {
      const status = await api.grantStatus(pending);
      if (status === "failed") {
        save({ ...progress, pending: null });
        throw new Error("This transaction failed or expired without creating grants. Review the remaining grants before retrying.");
      }
      if (status !== "confirmed") {
        throw new Error("Confirmation is still unknown. Check again later. Do not resubmit these grants.");
      }
      save(confirmBatch(progress));
    });
  }

  return (
    <div className="grant-review">
      <h3 ref={heading} tabIndex={-1}>
        {complete ? "Grants created" : `Confirmed transactions · ${confirmed.length} / Grants remaining · ${remaining.length}`}
      </h3>
      {confirmed.map((tx, i) => (
        <details key={tx.txHash} className="card success">
          <summary>Transaction {i + 1} confirmed · {tx.receiptUnits.length} {tx.receiptUnits.length === 1 ? "receipt" : "receipts"}</summary>
          <p><TxLink hash={tx.txHash} /></p>
          <Costs costs={[tx]} />
        </details>
      ))}
      {pending && (
        <div className="card">
          <h3>Transaction {number} awaiting confirmation</h3>
          <p><TxLink hash={pending.txHash} /></p>
          {!busy && <p>Check this transaction before continuing. Do not submit these grants again while the outcome is unknown.</p>}
          <Recipients grants={remaining.slice(0, pending.receiptUnits.length)} />
          <Costs costs={[pending]} />
          {!busy && <button className="btn btn-primary" onClick={checkPending}>Check confirmation</button>}
        </div>
      )}
      {complete && (
        <div className="card">
          <h3>Total paid</h3>
          <Costs costs={confirmed} />
          <button className="btn btn-primary" disabled={!!busy} onClick={() => void run(async () => save(null))}>Start a new request</button>
        </div>
      )}
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {!complete && !pending && (
        <Preview key={`${number}:${revision}`} progress={progress} wallet={wallet} sign={sign} busy={!!busy}
          refresh={() => { setError(""); setRevision((v) => v + 1); }}
          edit={() => { setError(""); edit(); }} />
      )}
    </div>
  );
}

function Preview({ wallet, progress, sign, busy, refresh, edit }: Pick<ReviewProps, "wallet" | "progress" | "edit"> & {
  sign: (batch: GrantBatch) => void;
  busy: boolean;
  refresh: () => void;
}) {
  const { api } = useApp();
  const { remaining, confirmed } = progress;
  const { data, loading, error } = useAsync(() => api.planGrants(wallet, remaining), [api, wallet, remaining]);
  let offset = 0;
  return (
    <>
      {loading && <p role="status">Calculating transactions and fees…</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {data && (
        <>
          {data.map((batch, i) => {
            const grants = remaining.slice(offset, offset + batch.count);
            offset += batch.count;
            const n = confirmed.length + i + 1;
            return (
              <section key={n} className="card">
                <h3>Transaction {n} · {batch.count} {batch.count === 1 ? "grant" : "grants"}</h3>
                <Recipients grants={grants} />
                <Costs costs={[batch]} />
              </section>
            );
          })}
          <div className="card">
            <h3>Remaining cost</h3>
            <Costs costs={data} />
            {!!confirmed.length && <><h3>Whole request including confirmed transactions</h3><Costs costs={[...confirmed, ...data]} /></>}
            <p className="muted small">
              {api.mode === "mock" && "Network fees are simulated. "}
              After each confirmation, review updated fees before signing the next transaction.
            </p>
            <button className="btn btn-primary" disabled={busy || loading} onClick={() => sign(data[0])}>
              Sign &amp; submit transaction {confirmed.length + 1} of {confirmed.length + data.length}
            </button>
          </div>
        </>
      )}
      <div className="row">
        <button className="btn btn-ghost" disabled={busy || loading} onClick={refresh}>Refresh preview</button>
        <button className="btn btn-ghost" disabled={busy} onClick={edit}>Edit remaining grants</button>
      </div>
    </>
  );
}
