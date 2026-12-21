import { useMemo, useState } from "react";
import { api } from "../api/client.ts";
import { LEAK_LABEL } from "../domain/allowances.ts";
import { computeDashboard } from "../domain/derived.ts";
import { formatAUD } from "../domain/money.ts";
import type { Allowance } from "../domain/types.ts";
import { AuDate, Bar, EditableTable, Money, ROLLOVER_LABEL, Section, opts, useApp, type FieldSpec } from "../ui.tsx";

export default function Allowances() {
  const { state, today, reload, notify } = useApp();
  const d = useMemo(() => computeDashboard(state, today), [state, today]);
  const [open, setOpen] = useState<number | null>(d.allowances[0]?.allowance.id ?? null);

  const fields: FieldSpec[] = [
    { key: "name", label: "Allowance", type: "text" },
    { key: "amount_cents", label: "Amount", type: "money" },
    { key: "frequency", label: "Every", type: "select", options: [{ value: "weekly", label: "Week" }, { value: "fortnightly", label: "Fortnight" }] },
    { key: "rollover", label: "Rollover", type: "select", options: opts(ROLLOVER_LABEL) },
    { key: "rollover_cap_cents", label: "Carry cap", type: "money", optional: true },
    { key: "active_from", label: "Starts", type: "date" },
    { key: "active_to", label: "Ends", type: "date", optional: true },
  ];
  const status = new Map(d.allowances.map((a) => [a.allowance.id, a]));
  const catsFor = (id: number) => state.categories.filter((c) => c.allowance_id === id).map((c) => c.name).join(", ");

  const setCategoryAllowance = async (categoryId: number, allowanceId: string) => {
    try { await api.update("categories", categoryId, { allowance_id: allowanceId ? Number(allowanceId) : null }); await reload(); }
    catch (e) { notify((e as Error).message, "error"); }
  };
  const accept = async (txnId: number) => {
    try { await api.update("transactions", txnId, { leakage_ack: 1 }); await reload(); notify("Accepted: no longer counted as leakage"); }
    catch (e) { notify((e as Error).message, "error"); }
  };
  const recategorise = async (txnId: number, categoryId: string) => {
    try { await api.update("transactions", txnId, { category_id: categoryId ? Number(categoryId) : null }); await reload(); }
    catch (e) { notify((e as Error).message, "error"); }
  };

  const perCycle = d.allowances.reduce((s, a) => s + a.allowance.amount_cents * (a.allowance.frequency === "weekly" ? 2 : 1), 0);

  return (
    <>
      <div className="page-head">
        <h1>Controlled allowances</h1>
        <p className="intro">Fixed amounts drawn down from the offset each pay cycle: about {formatAUD(perCycle, true)} a fortnight in total. Everything else stays parked against the loan.</p>
      </div>

      <Section title="Your allowances" intro="Rollover decides what happens to money left over (or overspent) at the end of each period.">
        <EditableTable<Allowance> table="allowances" rows={state.allowances} fields={fields}
          defaults={{ frequency: "weekly", rollover: "none", active_from: today }}
          extra={[
            { label: "Categories", render: (a) => catsFor(a.id) || <span className="muted">None linked</span> },
            { label: "Left this cycle", render: (a) => { const s = status.get(a.id); return s ? <Money cents={s.remainingThisCycleCents} signed /> : "–"; } },
          ]}
          addLabel="Add allowance" />
      </Section>

      <Section title="Period history" intro="Each period's budget is the allowance plus anything carried in from the period before.">
        <div className="tabs">
          {d.allowances.map((a) => (
            <button key={a.allowance.id} className={open === a.allowance.id ? "tab on" : "tab"} onClick={() => setOpen(a.allowance.id)}>{a.allowance.name}</button>
          ))}
        </div>
        {d.allowances.filter((a) => a.allowance.id === open).map((a) => (
          <table key={a.allowance.id} className="stack">
            <thead><tr><th>Period</th><th className="n">Allowance</th><th className="n">Carried in</th><th className="n">Budget</th><th>Spent</th><th className="n">Left</th><th className="n">Carried out</th></tr></thead>
            <tbody>
              {[...a.periods].reverse().map((p) => (
                <tr key={p.start} className={p.start <= today && p.end >= today ? "current" : undefined}>
                  <td><AuDate iso={p.start} /> – <AuDate iso={p.end} /></td>
                  <td className="n"><Money cents={p.base_cents} /></td>
                  <td className="n"><Money cents={p.carry_in_cents} signed /></td>
                  <td className="n"><Money cents={p.budget_cents} /></td>
                  <td><div className="spent-cell"><Bar value={p.spent_cents} max={Math.max(p.budget_cents, 1)} over={p.remaining_cents < 0} /><Money cents={p.spent_cents} /></div></td>
                  <td className="n"><Money cents={p.remaining_cents} signed /></td>
                  <td className="n"><Money cents={p.carry_out_cents} signed /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </Section>

      <Section title={`Leakage (${d.leaks.length})`} intro="Withdrawals outside the plan: spending from the offset or loan directly, uncategorised spending, or categories with no allowance. Recategorise it into an allowance, or accept it as a one-off.">
        {d.leaks.length === 0 ? <p className="muted">Nothing leaking.</p> : (
          <table className="stack">
            <thead><tr><th>Date</th><th>Description</th><th>Account</th><th>Why</th><th className="n">Amount</th><th>Category</th><th /></tr></thead>
            <tbody>
              {[...d.leaks].reverse().map((l) => (
                <tr key={l.txn.id}>
                  <td><AuDate iso={l.txn.posted_date} /></td>
                  <td>{l.txn.description}</td>
                  <td>{state.accounts.find((a) => a.id === l.txn.account_id)?.name}</td>
                  <td><span className="pill warn">{LEAK_LABEL[l.reason]}</span></td>
                  <td className="n"><Money cents={l.txn.amount_cents} /></td>
                  <td>
                    <select value={l.txn.category_id ?? ""} onChange={(e) => recategorise(l.txn.id, e.target.value)} aria-label="Category">
                      <option value="">Uncategorised</option>
                      {state.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </td>
                  <td><button onClick={() => accept(l.txn.id)}>Accept</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="Which categories draw on which allowance" intro="Spending in a category counts against its allowance. Categories with no allowance count as leakage.">
        <div className="cat-grid">
          {state.categories.map((c) => (
            <label key={c.id} className="cat-map">
              <span>{c.name}</span>
              <select value={c.allowance_id ?? ""} onChange={(e) => setCategoryAllowance(c.id, e.target.value)}>
                <option value="">No allowance</option>
                {state.allowances.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
          ))}
        </div>
      </Section>
    </>
  );
}
