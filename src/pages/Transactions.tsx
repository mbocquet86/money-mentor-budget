import { useMemo, useState } from "react";
import { api } from "../api/client.ts";
import { formatAUD } from "../domain/money.ts";
import { NON_SPENDING_TYPES, spendingTotalCents } from "../domain/sweep.ts";
import { TXN_TYPES, type Transaction } from "../domain/types.ts";
import { AuDate, Money, TYPE_LABEL, useApp } from "../ui.tsx";

const PAGE = 100;

export default function Transactions() {
  const { state, reload, notify } = useApp();
  const months = useMemo(() => [...new Set(state.transactions.map((t) => t.posted_date.slice(0, 7)))].sort().reverse(), [state.transactions]);
  const [month, setMonth] = useState(months[0] ?? "");
  const [account, setAccount] = useState("");
  const [type, setType] = useState("");
  const [cat, setCat] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const rows = useMemo(() => state.transactions.filter((t) =>
    (!month || t.posted_date.startsWith(month)) && (!account || t.account_id === Number(account)) && (!type || t.type === type) &&
    (!cat || (cat === "none" ? t.category_id === null : t.category_id === Number(cat))) &&
    (!q || `${t.description} ${t.merchant ?? ""} ${t.note ?? ""}`.toLowerCase().includes(q.toLowerCase())),
  ).sort((a, b) => b.posted_date.localeCompare(a.posted_date) || b.id - a.id), [state.transactions, month, account, type, cat, q]);

  const spent = spendingTotalCents(rows);
  const moved = rows.filter((t) => NON_SPENDING_TYPES.has(t.type) && t.type !== "income").reduce((s, t) => s + Math.abs(t.amount_cents), 0) / 2;

  const update = async (t: Transaction, patch: Partial<Transaction>) => {
    try { await api.update("transactions", t.id, patch); await reload(); } catch (e) { notify((e as Error).message, "error"); }
  };
  const del = async (t: Transaction) => {
    if (!window.confirm(`Delete "${t.description}"?`)) return;
    try { await api.remove("transactions", t.id); await reload(); notify("Deleted"); } catch (e) { notify((e as Error).message, "error"); }
  };
  const monthLabel = (m: string) => new Date(m + "-01T00:00:00").toLocaleDateString("en-AU", { month: "long", year: "numeric" });

  return (
    <>
      <div className="page-head">
        <h1>Transactions</h1>
        <p className="intro">Spending in this view: <b>{formatAUD(spent)}</b>. Sweeps, internal transfers, loan repayments and interest are never counted as spending ({formatAUD(moved, true)} moved between your accounts here).</p>
      </div>
      <div className="filters">
        <label>Month<select value={month} onChange={(e) => { setMonth(e.target.value); setLimit(PAGE); }}>
          <option value="">All</option>{months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select></label>
        <label>Account<select value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">All</option>{state.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select></label>
        <label>Type<select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All</option>{TXN_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select></label>
        <label>Category<select value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">All</option><option value="none">Uncategorised</option>{state.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>
        <label>Search<input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Merchant, description or note" /></label>
      </div>
      <p className="muted small">{rows.length} transactions</p>
      <div className="scroll">
        <table className="stack txns">
          <thead><tr><th>Date</th><th>Account</th><th>Description</th><th>Type</th><th>Category</th><th className="n">Amount</th><th /></tr></thead>
          <tbody>
            {rows.slice(0, limit).map((t) => (
              <tr key={t.id} className={NON_SPENDING_TYPES.has(t.type) ? "muted-row" : undefined}>
                <td><AuDate iso={t.posted_date} /></td>
                <td>{state.accounts.find((a) => a.id === t.account_id)?.name}</td>
                <td>
                  {t.merchant && t.merchant !== t.description ? <b>{t.merchant}</b> : null}
                  <span className="desc">{t.description}</span>
                  {t.transfer_pair_id ? <span className="pill">linked transfer</span> : null}
                  {t.bill_id ? <span className="pill">{state.bills.find((b) => b.id === t.bill_id)?.name ?? "bill"}</span> : null}
                </td>
                <td><select value={t.type} onChange={(e) => update(t, { type: e.target.value as Transaction["type"] })} aria-label="Type">
                  {TXN_TYPES.map((x) => <option key={x} value={x}>{TYPE_LABEL[x]}</option>)}
                </select></td>
                <td><select value={t.category_id ?? ""} onChange={(e) => update(t, { category_id: e.target.value ? Number(e.target.value) : null })} aria-label="Category">
                  <option value="">–</option>{state.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select></td>
                <td className="n"><Money cents={t.amount_cents} signed /></td>
                <td><button className="ghost" onClick={() => del(t)} aria-label="Delete transaction">Delete</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && <button className="add" onClick={() => setLimit(limit + PAGE)}>Show more ({rows.length - limit} left)</button>}
    </>
  );
}
