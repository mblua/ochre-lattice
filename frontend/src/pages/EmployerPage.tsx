import { useId, useMemo, useState } from "react";
import { useApp } from "../AppContext";
import type { GrantInput } from "../api/types";
import { GrantReview } from "./GrantReview";
import { openProgress, type GrantProgress } from "./grantProgress";
import type { ConnectedWallet } from "../wallet/cip30";
import { grantProblems } from "../api/validate";
import { NeedWallet } from "../components/common";
import { useAsync } from "../hooks";
import { formatBps, GRANT_MIN_LOVELACE } from "../lib/fee";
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
  const { api, wallet } = useApp();
  return (
    <section aria-labelledby="employer-h">
      <h2 id="employer-h">Create grants</h2>
      <p className="lead">
        Add grants for as many people as you need. Review and sign one transaction at a time,
        with up to {api.maxGrantsPerTx} grants each. Every grant gets its own receipt NFT.
      </p>
      <NeedWallet>
        {wallet && <EmployerRequest key={api.mode + wallet.keyHash} wallet={wallet} />}
      </NeedWallet>
    </section>
  );
}

function EmployerRequest({ wallet }: { wallet: ConnectedWallet }) {
  const { api } = useApp();
  const [store] = useState(() => openProgress(api.mode, wallet));
  const [progress, setProgress] = useState(store?.initial);
  const [editing, setEditing] = useState(!progress);
  const [error, setError] = useState("");

  if (!store) return <p role="alert" className="error">Cannot read saved grant progress. Check browser storage before continuing.</p>;

  const save = (next: GrantProgress | null) => {
    store.save(next);
    setProgress(next);
    setError("");
  };

  if (!editing && progress) {
    return <GrantReview wallet={wallet} progress={progress} store={store} save={save} edit={() => setEditing(true)} />;
  }

  return (
    <>
      <EmployerForm initial={progress?.remaining} preview={(remaining) => {
        try {
          save({ remaining, confirmed: progress?.confirmed ?? [], pending: null });
          setEditing(false);
        } catch (e) {
          setError(`Cannot save grant progress. ${e instanceof Error ? e.message : String(e)}`);
        }
      }} />
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

function toRow(g: GrantInput): Row {
  return {
    key: nextKey++, beneficiary: g.beneficiaryAddress, ada: formatAda(g.adaLovelace),
    withToken: !!g.token, policyId: g.token?.policyId ?? "", assetName: g.token?.assetName ?? "",
    quantity: g.token?.quantity.toString() ?? "",
    start: msToDatetimeLocal(g.startMs), end: msToDatetimeLocal(g.endMs), recovery: msToDatetimeLocal(g.recoveryMs),
  };
}

function EmployerForm({ initial, preview }: { initial?: GrantInput[]; preview: (inputs: GrantInput[]) => void }) {
  const { api } = useApp();
  const fees = useAsync(() => api.readFeeSettings(), [api]);
  const minRec = api.minRecoveryTime;
  const [rows, setRows] = useState<Row[]>(() => initial?.length ? initial.map(toRow) : [newRow(minRec)]);
  const [showErrors, setShowErrors] = useState(false);
  const parsed = useMemo(() => rows.map((r) => toInput(r, minRec)), [rows, minRec]);
  const allValid = parsed.every((p) => p.input && p.problems.length === 0);
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setShowErrors(true);
    if (allValid) preview(parsed.map((p) => p.input!));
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
      <button type="button" className="btn btn-ghost" onClick={() => setRows((rs) => [...rs, newRow(minRec)])}>
        + Add another grant
      </button>
      <div className="card fee" aria-live="polite">
        <h3>Protocol fee</h3>
        {fees.loading && <p className="muted">Loading fee settings…</p>}
        {fees.error && <p className="error">Could not load fee settings. {fees.error}</p>}
        {fees.data && (
          <>
            <p>{formatAda(fees.data.current.flatFeeLovelace)} ₳ per grant plus {formatBps(fees.data.current.feeBps)} of scheduled ADA per transaction.</p>
            <p className="muted small">
              Grants with scheduled ADA lock at least {formatAda(GRANT_MIN_LOVELACE)} ₳. Token-only grants lock the network minimum.
              Extra ADA is outside the vesting schedule.
            </p>
            {fees.data.next && fees.data.nextApplyMs !== null && (
              <p className="notice">
                A fee of {formatBps(fees.data.next.feeBps)} plus {formatAda(fees.data.next.flatFeeLovelace)} ₳ per grant
                can apply from {formatTime(fees.data.nextApplyMs)}. The current fee applies until the change takes effect on chain.
              </p>
            )}
          </>
        )}
      </div>
      {showErrors && !allValid && <p className="error" role="alert">Fix the highlighted problems before previewing.</p>}
      <p className="muted small">Preview saves grant details in this browser so you can resume with this wallet.</p>
      <button type="submit" className="btn btn-primary">Preview transactions</button>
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
