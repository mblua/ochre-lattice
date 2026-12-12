import { useId, useMemo, useState } from "react";
import { useApp } from "../AppContext";
import { MAX_GRANTS_PER_TX, type CreateGrantsResult, type GrantInput } from "../api/types";
import { grantProblems } from "../api/validate";
import { NeedWallet, TxLink } from "../components/common";
import { useAsync, useTx } from "../hooks";
import { computeFee, formatBps, GRANT_MIN_LOVELACE } from "../lib/fee";
import { datetimeLocalToMs, formatAda, formatTime, msToDatetimeLocal, parseAda, parseQuantity } from "../lib/format";

interface Row {
  key: number;
  beneficiary: string;
  ada: string;
  withToken: boolean;
  policyId: string;
  assetName: string;
  quantity: string;
  start: string;
  end: string;
  recovery: string;
}

let nextKey = 1;
type MinRecovery = (endMs: number, nowMs: number) => number;

function newRow(minRecoveryTime: MinRecovery): Row {
  const now = Date.now();
  const start = now + 10 * 60_000;
  const end = start + 60 * 60_000;
  return {
    key: nextKey++,
    beneficiary: "",
    ada: "100",
    withToken: false,
    policyId: "",
    assetName: "",
    quantity: "",
    start: msToDatetimeLocal(start),
    end: msToDatetimeLocal(end),
    recovery: msToDatetimeLocal(minRecoveryTime(end, now) + 24 * 3_600_000),
  };
}

/** Turn a form row into a GrantInput, collecting parse problems instead of throwing. */
function toInput(r: Row, minRecovery: MinRecovery): { input: GrantInput | null; problems: string[] } {
  const problems: string[] = [];
  const attempt = <T,>(f: () => T): T | null => {
    try {
      return f();
    } catch (e) {
      problems.push(e instanceof Error ? e.message : String(e));
      return null;
    }
  };
  const ada = attempt(() => parseAda(r.ada || "0"));
  const startMs = attempt(() => datetimeLocalToMs(r.start));
  const endMs = attempt(() => datetimeLocalToMs(r.end));
  const recoveryMs = attempt(() => datetimeLocalToMs(r.recovery));
  let token: GrantInput["token"] = null;
  if (r.withToken) {
    const q = attempt(() => parseQuantity(r.quantity));
    if (q !== null) token = { policyId: r.policyId.trim().toLowerCase(), assetName: r.assetName.trim().toLowerCase(), quantity: q };
  }
  if (ada === null || startMs === null || endMs === null || recoveryMs === null) return { input: null, problems };
  const input: GrantInput = { beneficiaryAddress: r.beneficiary.trim(), adaLovelace: ada, token, startMs, endMs, recoveryMs };
  return { input, problems: [...problems, ...grantProblems(input, Date.now(), minRecovery)] };
}

export function EmployerPage() {
  return (
    <section aria-labelledby="employer-h">
      <h2 id="employer-h">Create grants</h2>
      <p className="lead">
        Lock ADA (and optionally a token) for up to {MAX_GRANTS_PER_TX} people in one transaction. Each grant carries a Salaria receipt NFT
        that proves it was created and paid for here.
      </p>
      <NeedWallet>
        <EmployerForm />
      </NeedWallet>
    </section>
  );
}

function EmployerForm() {
  const { api, wallet } = useApp();
  const fees = useAsync(() => api.readFeeSettings(), [api]);
  const minRec = api.minRecoveryTime;
  const [rows, setRows] = useState<Row[]>(() => [newRow(minRec)]);
  const tx = useTx(api.awaitConfirmation);
  const [result, setResult] = useState<CreateGrantsResult | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  const parsed = useMemo(() => rows.map((r) => toInput(r, minRec)), [rows, minRec]);
  const allValid = parsed.every((p) => p.input && p.problems.length === 0);
  const fee = useMemo(() => {
    if (!fees.data) return null;
    const totals = parsed.map((p) => p.input?.adaLovelace ?? 0n);
    return computeFee(totals, fees.data.current);
  }, [parsed, fees.data]);

  // Estimate token-only outputs. The builder calculates their actual minimum.
  const lockedLovelace = parsed.reduce((s, p) => {
    const ada = p.input?.adaLovelace ?? 0n;
    return s + (ada < GRANT_MIN_LOVELACE ? GRANT_MIN_LOVELACE : ada);
  }, 0n);

  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setShowErrors(true);
    if (!allValid || !wallet || tx.busy) return;
    setResult(null);
    const inputs = parsed.map((p) => p.input!);
    await tx.run(async () => {
      const res = await api.createGrants(wallet, inputs);
      setResult(res);
      setRows([newRow(minRec)]);
      setShowErrors(false);
      return res;
    });
  }

  return (
    <form onSubmit={submit} noValidate>
      {rows.map((r, i) => (
        <GrantRow
          key={r.key}
          index={i}
          row={r}
          problems={showErrors ? parsed[i].problems : []}
          canRemove={rows.length > 1}
          onChange={(patch) => update(r.key, patch)}
          onRemove={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
        />
      ))}
      {rows.length < MAX_GRANTS_PER_TX && (
        <button type="button" className="btn btn-ghost" onClick={() => setRows((rs) => [...rs, newRow(minRec)])}>
          + Add another grant
        </button>
      )}

      <div className="card fee" aria-live="polite">
        <h3>Fee</h3>
        {fees.loading && <p className="muted">Loading fee settings…</p>}
        {fees.error && <p className="error">Could not load fee settings: {fees.error}</p>}
        {fees.data && fee && (
          <>
            <dl className="kv">
              <dt>
                Flat fee ({formatAda(fees.data.current.flatFeeLovelace)} ₳ × {fee.grants})
              </dt>
              <dd>{formatAda(fee.flatPart)} ₳</dd>
              <dt>
                {formatBps(fees.data.current.feeBps)} of {formatAda(fee.adaLocked)} ₳ scheduled
              </dt>
              <dd>{formatAda(fee.percentPart)} ₳</dd>
              <dt className="strong">Protocol fee</dt>
              <dd className="strong">{formatAda(fee.total)} ₳</dd>
              <dt>Estimated wallet cost</dt>
              <dd>{formatAda(fee.total + lockedLovelace)} ₳ + network fee</dd>
            </dl>
            <p className="muted small">
              Grants with scheduled ADA lock at least {formatAda(GRANT_MIN_LOVELACE)} ₳. Token-only grants pay the flat fee and lock a
              network minimum estimated here at {formatAda(GRANT_MIN_LOVELACE)} ₳. Extra ADA is outside the vesting schedule.
            </p>
            {fees.data.next && fees.data.nextApplyMs !== null && (
              <p className="notice">
                Fee change pending: {formatBps(fees.data.next.feeBps)} + {formatAda(fees.data.next.flatFeeLovelace)} ₳ per grant, can apply from{" "}
                {formatTime(fees.data.nextApplyMs)}. Until it is applied on chain, the current fee is charged.
              </p>
            )}
          </>
        )}
      </div>

      {showErrors && !allValid && (
        <p className="error" role="alert">
          Fix the highlighted problems before signing.
        </p>
      )}
      {tx.error && !result && (
        <p className="error" role="alert">
          {tx.error}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={tx.busy || !fees.data}>
        {tx.phase === "signing"
          ? "Waiting for your wallet…"
          : tx.phase === "confirming"
            ? "Waiting for the block…"
            : `Sign & submit (${rows.length} grant${rows.length > 1 ? "s" : ""}, 1 transaction)`}
      </button>

      {result && (
        <div className={`card ${tx.phase === "failed" ? "invalid" : tx.phase === "confirmed" ? "success" : ""}`} role="status" aria-live="polite">
          <h3>{tx.phase === "confirmed" ? "Grants created" : tx.phase === "failed" ? "Not confirmed yet" : "Submitted: waiting for the block…"}</h3>
          {tx.phase === "failed" && tx.error && <p className="error">{tx.error}</p>}
          <p>
            Transaction <TxLink hash={result.txHash} />. {result.receiptUnits.length} grant{result.receiptUnits.length > 1 ? "s" : ""}, each with its
            receipt NFT. Protocol fee paid: {formatAda(result.feeLovelace)} ₳.
          </p>
        </div>
      )}
    </form>
  );
}

function GrantRow(props: {
  index: number;
  row: Row;
  problems: string[];
  canRemove: boolean;
  onChange: (p: Partial<Row>) => void;
  onRemove: () => void;
}) {
  const { index, row, problems, canRemove, onChange, onRemove } = props;
  const id = useId();
  const errId = `${id}-err`;
  const invalid = problems.length > 0;
  const field = (name: string) => `${id}-${name}`;
  return (
    <fieldset className={`card grant-row${invalid ? " invalid" : ""}`} aria-describedby={invalid ? errId : undefined}>
      <legend>Grant {index + 1}</legend>
      <div className="grid">
        <label className="span-2" htmlFor={field("ben")}>
          Beneficiary address (preprod)
          <input
            id={field("ben")}
            value={row.beneficiary}
            onChange={(e) => onChange({ beneficiary: e.target.value })}
            placeholder="addr_test1…"
            autoComplete="off"
            spellCheck={false}
          />
          <span className="hint">Ask the beneficiary for their wallet's main (first) receive address.</span>
        </label>
        <label htmlFor={field("ada")}>
          ADA amount
          <input id={field("ada")} inputMode="decimal" value={row.ada} onChange={(e) => onChange({ ada: e.target.value })} />
        </label>
        <label className="check" htmlFor={field("tok")}>
          <input id={field("tok")} type="checkbox" checked={row.withToken} onChange={(e) => onChange({ withToken: e.target.checked })} />
          Add a token
        </label>
        {row.withToken && (
          <>
            <label className="span-2" htmlFor={field("pid")}>
              Token policy id
              <input id={field("pid")} value={row.policyId} onChange={(e) => onChange({ policyId: e.target.value })} spellCheck={false} />
            </label>
            <label htmlFor={field("an")}>
              Asset name (hex)
              <input id={field("an")} value={row.assetName} onChange={(e) => onChange({ assetName: e.target.value })} spellCheck={false} />
            </label>
            <label htmlFor={field("q")}>
              Quantity
              <input id={field("q")} inputMode="numeric" value={row.quantity} onChange={(e) => onChange({ quantity: e.target.value })} />
            </label>
          </>
        )}
        <label htmlFor={field("start")}>
          Vesting starts
          <input id={field("start")} type="datetime-local" value={row.start} onChange={(e) => onChange({ start: e.target.value })} />
        </label>
        <label htmlFor={field("end")}>
          Fully vested at
          <input id={field("end")} type="datetime-local" value={row.end} onChange={(e) => onChange({ end: e.target.value })} />
        </label>
        <label htmlFor={field("rec")}>
          You can recover the rest from
          <input id={field("rec")} type="datetime-local" value={row.recovery} onChange={(e) => onChange({ recovery: e.target.value })} />
          <span className="hint">At least 30 days after “fully vested”. Until then, the funds stay locked.</span>
        </label>
      </div>
      {invalid && (
        <ul id={errId} className="error-list">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {canRemove && (
        <button type="button" className="btn btn-ghost btn-small" onClick={onRemove}>
          Remove grant {index + 1}
        </button>
      )}
    </fieldset>
  );
}
