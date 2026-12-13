import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import { useApp } from "../AppContext";
import { shorten } from "../lib/format";
import { listWallets, type WalletInfo } from "../wallet/cip30";

export function WalletBar() {
  const { api, wallet, connecting, walletError, connect, disconnect } = useApp();
  const [wallets, setWallets] = useState<WalletInfo[]>([]);

  // Extensions inject window.cardano shortly after load; look again once.
  useEffect(() => {
    setWallets(listWallets());
    const id = setTimeout(() => setWallets(listWallets()), 800);
    return () => clearTimeout(id);
  }, []);

  if (wallet) {
    return (
      <div className="wallet-bar" id="wallet" tabIndex={-1}>
        <span className="wallet-chip" title={wallet.address}>
          <Icon name="wallet" /> {wallet.name} · <code>{shorten(wallet.address, 8, 4)}</code>
        </span>
        <button type="button" className="btn btn-ghost" onClick={disconnect}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="wallet-bar" id="wallet" tabIndex={-1}>
      {wallets.length === 0 && api.mode === "live" && (
        <span className="muted">No Cardano wallet found. Install Eternl, Lace or similar, set to preprod.</span>
      )}
      {wallets.map((w) => (
        <button key={w.id} type="button" className="btn" disabled={connecting} onClick={() => connect(w.id)}>
          {w.icon && <img src={w.icon} alt="" width={18} height={18} />} Connect {w.name}
        </button>
      ))}
      {api.mode === "mock" && (
        <button type="button" className="btn btn-ghost" disabled={connecting} onClick={() => connect("demo")}>
          <Icon name="wallet" /> Use demo wallet
        </button>
      )}
      {connecting && (
        <span className="muted" role="status">
          Waiting for the wallet…
        </span>
      )}
      {walletError && (
        <span className="error" role="alert">
          {walletError}
        </span>
      )}
    </div>
  );
}
