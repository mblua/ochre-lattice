import { useApp } from "../AppContext";
import { amount, assetLabel, NeedWallet, Progress } from "../components/common";
import { useAsync, useNow } from "../hooks";
import { formatBps, type FeeConfig } from "../lib/fee";
import { formatAda, formatTime, shorten } from "../lib/format";
import { grantStatus, scheduleProgress, STATUS_LABEL } from "../lib/vesting";

function FeeLine({ cfg }: { cfg: FeeConfig }) {
  return (
    <>
      {formatAda(cfg.flatFeeLovelace)} ₳ per grant + {formatBps(cfg.feeBps)} of ADA locked
    </>
  );
}

function countdown(ms: number): string {
  if (ms <= 0) return "now";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `in ${d}d ${h}h` : h > 0 ? `in ${h}h ${m}m` : `in ${m}m ${s % 60}s`;
}

export function DashboardPage() {
  const { api } = useApp();
  const fees = useAsync(() => api.readFeeSettings(), [api]);
  const now = useNow(1000);

  return (
    <section aria-labelledby="dash-h">
      <h2 id="dash-h">Dashboard</h2>
      <div className="card">
        <h3>Protocol fee</h3>
        {fees.loading && !fees.data && <p className="muted">Loading…</p>}
        {fees.error && <p className="error">Could not load fee settings: {fees.error}</p>}
        {fees.data && (
          <dl className="kv">
            <dt>Current fee</dt>
            <dd>
              <FeeLine cfg={fees.data.current} />
            </dd>
            <dt>Treasury</dt>
            <dd>
              <code title={fees.data.current.treasury}>{shorten(fees.data.current.treasury, 14, 6)}</code>
            </dd>
            <dt>Pending change</dt>
            <dd>
              {fees.data.next && fees.data.nextApplyMs !== null ? (
                <>
                  <FeeLine cfg={fees.data.next} /> — can apply from {formatTime(fees.data.nextApplyMs)} (
                  {countdown(fees.data.nextApplyMs - now)})
                </>
              ) : (
                "None"
              )}
            </dd>
          </dl>
        )}
      </div>
      <NeedWallet>
        <ReceiptGrants now={now} />
      </NeedWallet>
    </section>
  );
}

function ReceiptGrants({ now }: { now: number }) {
  const { api, wallet } = useApp();
  const grants = useAsync(wallet ? () => api.listGrantsByReceipt(wallet) : null, [api, wallet]);
  return (
    <div className="card">
      <div className="row">
        <h3>Grants you created (receipt-backed)</h3>
        <button type="button" className="btn btn-ghost btn-small" onClick={grants.reload} disabled={grants.loading}>
          Refresh
        </button>
      </div>
      {grants.loading && !grants.data && <p className="muted">Loading…</p>}
      {grants.error && <p className="error">Could not load grants: {grants.error}</p>}
      {grants.data && grants.data.length === 0 && <p className="muted">No grants created by this wallet yet.</p>}
      {grants.data && grants.data.length > 0 && (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Grants you created">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Receipt</th>
                <th scope="col">Beneficiary</th>
                <th scope="col">Locked now</th>
                <th scope="col">Schedule</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {grants.data.map((g) => {
                const st = grantStatus(g, now);
                return (
                  <tr key={g.receiptUnit}>
                    <th scope="row">
                      <code title={g.receiptUnit}>{shorten(g.receiptUnit.slice(56), 8, 4)}</code>
                    </th>
                    <td>
                      {g.beneficiaryAddress ? (
                        <code title={g.beneficiaryAddress}>{shorten(g.beneficiaryAddress, 12, 6)}</code>
                      ) : (
                        <code title={`Payment key hash ${g.beneficiaryKeyHash}`}>key {shorten(g.beneficiaryKeyHash, 8, 4)}</code>
                      )}
                    </td>
                    <td>
                      {g.assets.map((a) => (
                        <div key={a.policyId + a.assetName}>
                          {amount(a, a.locked)} {a.policyId ? assetLabel(a) : ""}
                        </div>
                      ))}
                    </td>
                    <td>
                      <Progress value={scheduleProgress(g.startMs, g.endMs, now)} label="Vesting progress" />
                      <span className="small muted">until {formatTime(g.endMs)}</span>
                    </td>
                    <td>
                      <span className={`badge badge-${st}`}>{STATUS_LABEL[st]}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
