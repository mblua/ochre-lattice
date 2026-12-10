import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { readConfig } from "./config";
import { AppProvider } from "./AppContext";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);

try {
  const config = readConfig(import.meta.env);
  root.render(
    <StrictMode>
      <AppProvider config={config}>
        <App />
      </AppProvider>
    </StrictMode>,
  );
} catch (e) {
  root.render(
    <main className="fatal" role="alert">
      <h1>Ochre Grants cannot start</h1>
      <p>{e instanceof Error ? e.message : String(e)}</p>
      <p>Check frontend/.env.local against frontend/.env.example.</p>
    </main>,
  );
}
