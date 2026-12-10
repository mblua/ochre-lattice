import { useCallback, useEffect, useRef, useState } from "react";

/** Current time, refreshed every `intervalMs`. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** Run an async loader when `deps` change; ignore stale results. */
export function useAsync<T>(load: (() => Promise<T>) | null, deps: unknown[]): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    if (!load) {
      setData(null);
      return;
    }
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    load()
      .then((d) => my === seq.current && setData(d))
      .catch((e) => my === seq.current && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => my === seq.current && setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload };
}

export type TxPhase = "idle" | "signing" | "confirming" | "confirmed" | "failed";

/**
 * Track one transaction from signature to block: `run` signs + submits via
 * `send`, then waits for `confirm`. `onConfirmed` runs once it is in a block.
 */
export function useTx(confirm: (txHash: string) => Promise<void>, onConfirmed?: () => void) {
  const [phase, setPhase] = useState<TxPhase>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async <T extends { txHash: string }>(send: () => Promise<T>): Promise<T | null> => {
      setPhase("signing");
      setError(null);
      setTxHash(null);
      let res: T;
      try {
        res = await send();
      } catch (e) {
        setPhase("failed");
        setError(e instanceof Error ? e.message : String(e));
        return null;
      }
      setTxHash(res.txHash);
      setPhase("confirming");
      try {
        await confirm(res.txHash);
        setPhase("confirmed");
        onConfirmed?.();
      } catch (e) {
        setPhase("failed");
        setError(e instanceof Error ? e.message : String(e));
      }
      return res;
    },
    [confirm, onConfirmed],
  );

  return { phase, txHash, error, run, busy: phase === "signing" || phase === "confirming" };
}
