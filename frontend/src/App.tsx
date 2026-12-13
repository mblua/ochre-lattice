import { useRef, useState, type KeyboardEvent } from "react";
import { useApp } from "./AppContext";
import { OverviewPage } from "./pages/OverviewPage";
import { WalletBar } from "./components/WalletBar";
import { BeneficiaryPage } from "./pages/BeneficiaryPage";
import { DashboardPage } from "./pages/DashboardPage";
import { EmployerPage } from "./pages/EmployerPage";

const TABS = [
  { id: "overview", label: "Overview", Page: OverviewPage },
  { id: "beneficiary", label: "Beneficiary", Page: BeneficiaryPage },
  { id: "employer", label: "Employer", Page: EmployerPage },
  { id: "dashboard", label: "Dashboard", Page: DashboardPage },
] as const;

export function App() {
  const { config, api, wallet } = useApp();
  const [active, setActive] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const { Page } = TABS[active];

  // WAI-ARIA tabs: arrow keys move between tabs.
  function onKey(e: KeyboardEvent) {
    const delta = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = (active + delta + TABS.length) % TABS.length;
    setActive(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <header className="app-header">
        <div className="bar wrap">
          <h1 className="brand">
            <img src="/salaria.svg" alt="" width="35" height="38" />
            Salaria
          </h1>
          <nav className="tabs" role="tablist" aria-label="Screens" onKeyDown={onKey}>
            {TABS.map((t, i) => (
              <button
                key={t.id}
                ref={(el) => {
                  tabRefs.current[i] = el;
                }}
                id={`tab-${t.id}`}
                role="tab"
                type="button"
                aria-selected={i === active}
                aria-controls="main"
                tabIndex={i === active ? 0 : -1}
                onClick={() => setActive(i)}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <div className="network">
            <span className="net">Preprod</span>
            {api.mode === "mock" && <span className="badge badge-mock">Mock data</span>}
          </div>
          <WalletBar />
        </div>
      </header>
      {config.warnings.map((w) => (
        <p key={w} className="banner" role="alert">
          {w}
        </p>
      ))}
      <main className="wrap" id="main" role="tabpanel" aria-labelledby={`tab-${TABS[active].id}`} tabIndex={-1}>
        <Page
          key={wallet?.keyHash}
          onReview={() => {
            const index = TABS.findIndex((tab) => tab.id === "beneficiary");
            setActive(index);
            tabRefs.current[index]?.focus();
          }}
        />
      </main>
      <footer className="app-footer wrap muted small">
        Preprod test network only. Built on the open-source Contracts Library (linear vesting + settings) and
        MeshJS. Contracts are not audited.
      </footer>
    </>
  );
}
