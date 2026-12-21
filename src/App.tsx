import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api/client.ts";
import { todayIso } from "./domain/dates.ts";
import type { AppState } from "./domain/types.ts";
import { Ctx, type AppCtx } from "./ui.tsx";
import Dashboard from "./pages/Dashboard.tsx";
import LoanSweep from "./pages/LoanSweep.tsx";
import Allowances from "./pages/Allowances.tsx";
import Simulator from "./pages/Simulator.tsx";
import Bills from "./pages/Bills.tsx";
import Import from "./pages/Import.tsx";
import Transactions from "./pages/Transactions.tsx";
import Settings from "./pages/Settings.tsx";

const PAGES = [
  { id: "dashboard", label: "Dashboard", el: Dashboard },
  { id: "loan", label: "Loan & sweep", el: LoanSweep },
  { id: "allowances", label: "Allowances", el: Allowances },
  { id: "simulator", label: "Payoff simulator", el: Simulator },
  { id: "bills", label: "Bills", el: Bills },
  { id: "import", label: "Import CSV", el: Import },
  { id: "transactions", label: "Transactions", el: Transactions },
  { id: "settings", label: "Settings & backup", el: Settings },
] as const;

const pageFromHash = () => {
  const h = location.hash.slice(1).split("?")[0];
  return PAGES.some((p) => p.id === h) ? h : "dashboard";
};

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(pageFromHash);
  const [toast, setToast] = useState<{ msg: string; kind: "ok" | "error" } | null>(null);
  const today = todayIso();

  const reload = useCallback(async () => {
    try { setState(await api.state()); setError(null); }
    catch (e) { setError((e as Error).message); }
  }, []);

  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    const on = () => setPage(pageFromHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.kind === "error" ? 7000 : 3000);
    return () => clearTimeout(t);
  }, [toast]);

  const ctx = useMemo<AppCtx | null>(() => state && {
    state, today, reload, notify: (msg, kind = "ok") => setToast({ msg, kind }),
  }, [state, today, reload]);

  const Page = PAGES.find((p) => p.id === page)!.el;

  return (
    <>
      <header className="top">
        <div className="wrap top-row">
          <div className="brand">Money Mentor <span>cash-flow sweep</span></div>
          <nav>
            {PAGES.map((p) => (
              <a key={p.id} href={`#${p.id}`} aria-current={p.id === page ? "page" : undefined}>{p.label}</a>
            ))}
          </nav>
        </div>
      </header>
      <main className="wrap">
        {error && (
          <div className="banner error">
            <strong>Can't reach the local server.</strong> {error}. Is <code>npm run dev</code> still running in PowerShell?
            <button onClick={reload}>Try again</button>
          </div>
        )}
        {!state && !error && <p className="muted">Loading…</p>}
        {ctx && <Ctx.Provider value={ctx}><Page /></Ctx.Provider>}
      </main>
      {toast && <div className={`toast ${toast.kind}`} role="status">{toast.msg}</div>}
    </>
  );
}
