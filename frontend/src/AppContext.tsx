import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { createApi, type OchreApi } from "./api";
import type { AppConfig } from "./config";
import { connectWallet, demoWallet, type ConnectedWallet } from "./wallet/cip30";

interface AppState {
  config: AppConfig;
  api: OchreApi;
  wallet: ConnectedWallet | null;
  connecting: boolean;
  walletError: string | null;
  connect: (id: string) => Promise<void>;
  disconnect: () => void;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  const [api, setApi] = useState<OchreApi | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    createApi(config).then(
      (a) => live && setApi(a),
      (e) => live && setApiError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [config]);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const connect = useCallback(
    async (id: string) => {
      setConnecting(true);
      setWalletError(null);
      try {
        if (id === "demo") {
          if (api?.mode !== "mock") throw new Error("The demo wallet only works in mock mode");
          setWallet(demoWallet());
        } else {
          setWallet(await connectWallet(id));
        }
      } catch (e) {
        setWallet(null);
        setWalletError(e instanceof Error ? e.message : String(e));
      } finally {
        setConnecting(false);
      }
    },
    [api?.mode],
  );

  const disconnect = useCallback(() => {
    setWallet(null);
    setWalletError(null);
  }, []);

  const value = useMemo(
    () => (api ? { config, api, wallet, connecting, walletError, connect, disconnect } : null),
    [config, api, wallet, connecting, walletError, connect, disconnect],
  );
  if (apiError) {
    return (
      <main className="fatal" role="alert">
        <h1>Ochre Grants cannot connect to {config.network}</h1>
        <p>{apiError}</p>
        <p>Check frontend/.env.local against frontend/.env.example.</p>
      </main>
    );
  }
  if (!value) return <p className="fatal muted" role="status">Loading…</p>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp must be used inside <AppProvider>");
  return v;
}
