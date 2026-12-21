// Leakage list on the Allowances page: sortable, searchable, and able to group
// repeat merchants (every Netflix charge) so one change fixes them all.
import { useMemo, useState } from "react";
import { api } from "../api/client.ts";
import { groupLeaks, LEAK_LABEL, type Leak, type LeakGroup } from "../domain/allowances.ts";
import type { MerchantRule } from "../domain/types.ts";
import { AuDate, Money, useApp } from "../ui.tsx";

type Dir = 1 | -1;
type TxnKey = "date" | "description" | "account" | "why" | "amount";
type GroupKey = "merchant" | "count" | "last" | "total";
const PAGE = 100;
const TRANSFER = "transfer";

export function LeakageTable({ leaks }: { leaks: Leak[] }) {
  const { state, reload, notify } = useApp();
  const [grouped, setGrouped] = useState(true);
  const [search, setSearch] = useState("");
  const [txnSort, setTxnSort] = useState<{ key: TxnKey; dir: Dir }>({ key: "date", dir: -1 });
  const [groupSort, setGroupSort] = useState<{ key: GroupKey; dir: Dir }>({ key: "count", dir: -1 });
  const [remember, setRemember] = useState(true);
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);

  const accountName = useMemo(() => new Map(state.accounts.map((a) => [a.id, a.name])), [state.accounts]);
  const categoryName = useMemo(() => new Map(state.categories.map((c) => [c.id, c.name])), [state.categories]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? leaks.filter((l) => l.txn.description.toLowerCase().includes(q)) : leaks;
  }, [leaks, search]);

  const txnRows = useMemo(() => {
    const val = (l: Leak): string | number => {
      switch (txnSort.key) {
        case "date": return l.txn.posted_date;
        case "description": return l.txn.description.toLowerCase();
        case "account": return (accountName.get(l.txn.account_id) ?? "").toLowerCase();
        case "why": return LEAK_LABEL[l.reason];
        case "amount": return l.txn.amount_cents;
      }
    };
    return [...filtered].sort((a, b) => cmp(val(a), val(b)) * txnSort.dir || (b.txn.id - a.txn.id));
  }, [filtered, txnSort, accountName]);

  const groupRows = useMemo(() => {
    const val = (g: LeakGroup): string | number => {
      switch (groupSort.key) {
        case "merchant": return g.label.toLowerCase();
        case "count": return g.leaks.length;
        case "last": return g.lastDate;
        case "total": return g.totalCents;
      }
    };
    return groupLeaks(filtered).sort((a, b) => cmp(val(a), val(b)) * groupSort.dir || cmp(a.label, b.label));
  }, [filtered, groupSort]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { const msg = await fn(); await reload(); notify(msg); }
    catch (e) { notify((e as Error).message, "error"); }
    finally { setBusy(false); }
  };

  /** "transfer" marks money moving between your own accounts: not spending at all. */
  const change = (value: string) =>
    value === TRANSFER ? { type: "internal_transfer" as const, category_id: null } : { category_id: value ? Number(value) : null };
  const describe = (value: string) =>
    value === TRANSFER ? "a transfer between your accounts (not spending)" : value ? categoryName.get(Number(value)) : "Uncategorised";

  const setCategory = (ids: number[], value: string) => run(async () => {
    await api.bulkUpdateTransactions(ids, change(value));
    return `${plural(ids.length, "transaction")} set to ${describe(value)}`;
  });

  const setGroupCategory = (g: LeakGroup, value: string) => run(async () => {
    const ids = g.leaks.map((l) => l.txn.id);
    await api.bulkUpdateTransactions(ids, change(value));
    let ruleNote = "";
    if (remember && value && g.pattern) {
      const rule = value === TRANSFER ? { category_id: null, txn_type: "internal_transfer" } : { category_id: Number(value), txn_type: null };
      const existing = state.merchant_rules.find((r: MerchantRule) => r.match_type === "contains" && r.pattern.toLowerCase() === g.pattern);
      if (existing) await api.update("merchant_rules", existing.id, rule);
      else await api.create("merchant_rules", { pattern: g.pattern, match_type: "contains", priority: 50, merchant_name: g.label, ...rule });
      ruleNote = ` Future imports containing “${g.pattern}” will be treated the same way.`;
    }
    return `${plural(ids.length, "transaction")} set to ${describe(value)}.${ruleNote}`;
  });

  const accept = (ids: number[]) => run(async () => {
    await api.bulkUpdateTransactions(ids, { leakage_ack: 1 });
    return `Accepted ${plural(ids.length, "transaction")}: no longer counted as leakage`;
  });

  if (leaks.length === 0) return <p className="muted">Nothing leaking.</p>;

  const categoryOptions = (
    <>
      <option value={TRANSFER}>↔ Transfer between my accounts (not spending)</option>
      <optgroup label="Categories">{state.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
    </>
  );
  const rows = grouped ? groupRows : txnRows;

  return (
    <div className="leakage">
      <div className="leak-tools">
        <div className="tabs" role="tablist">
          <button className={grouped ? "tab on" : "tab"} onClick={() => { setGrouped(true); setShown(PAGE); }}>Group similar</button>
          <button className={!grouped ? "tab on" : "tab"} onClick={() => { setGrouped(false); setShown(PAGE); }}>Each transaction</button>
        </div>
        <input type="search" placeholder="Search descriptions" value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }} aria-label="Search leakage" />
        {grouped && (
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Remember the category for future imports
          </label>
        )}
      </div>

      {grouped ? (
        <table className="stack">
          <thead>
            <tr>
              <SortTh label="Merchant" k="merchant" sort={groupSort} set={setGroupSort} />
              <SortTh label="Items" k="count" sort={groupSort} set={setGroupSort} numeric />
              <SortTh label="Last seen" k="last" sort={groupSort} set={setGroupSort} />
              <SortTh label="Total" k="total" sort={groupSort} set={setGroupSort} numeric />
              <th>Category (all items)</th><th />
            </tr>
          </thead>
          <tbody>
            {groupRows.slice(0, shown).map((g) => {
              const cats = new Set(g.leaks.map((l) => l.txn.category_id));
              const common = cats.size === 1 ? String([...cats][0] ?? "") : "mixed";
              const reasons = [...new Set(g.leaks.map((l) => LEAK_LABEL[l.reason]))];
              return (
                <tr key={g.key}>
                  <td>
                    <div>{g.label}</div>
                    <div className="muted small">{reasons.join(" · ")}{g.leaks.length > 1 ? ` · e.g. ${g.leaks[g.leaks.length - 1].txn.description}` : ` · ${g.leaks[0].txn.description}`}</div>
                  </td>
                  <td className="n">{g.leaks.length}</td>
                  <td><AuDate iso={g.lastDate} /></td>
                  <td className="n"><Money cents={g.totalCents} /></td>
                  <td>
                    <select value={common} disabled={busy} onChange={(e) => setGroupCategory(g, e.target.value)} aria-label={`Category for all ${g.label}`}>
                      {common === "mixed" && <option value="mixed" disabled>Mixed</option>}
                      <option value="">Uncategorised</option>
                      {categoryOptions}
                    </select>
                  </td>
                  <td><button disabled={busy} onClick={() => accept(g.leaks.map((l) => l.txn.id))}>{g.leaks.length > 1 ? `Accept all ${g.leaks.length}` : "Accept"}</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <table className="stack">
          <thead>
            <tr>
              <SortTh label="Date" k="date" sort={txnSort} set={setTxnSort} />
              <SortTh label="Description" k="description" sort={txnSort} set={setTxnSort} />
              <SortTh label="Account" k="account" sort={txnSort} set={setTxnSort} />
              <SortTh label="Why" k="why" sort={txnSort} set={setTxnSort} />
              <SortTh label="Amount" k="amount" sort={txnSort} set={setTxnSort} numeric />
              <th>Category</th><th />
            </tr>
          </thead>
          <tbody>
            {txnRows.slice(0, shown).map((l) => (
              <tr key={l.txn.id}>
                <td><AuDate iso={l.txn.posted_date} /></td>
                <td>{l.txn.description}</td>
                <td>{accountName.get(l.txn.account_id)}</td>
                <td><span className="pill warn">{LEAK_LABEL[l.reason]}</span></td>
                <td className="n"><Money cents={l.txn.amount_cents} /></td>
                <td>
                  <select value={l.txn.category_id ?? ""} disabled={busy} onChange={(e) => setCategory([l.txn.id], e.target.value)} aria-label="Category">
                    <option value="">Uncategorised</option>
                    {categoryOptions}
                  </select>
                </td>
                <td><button disabled={busy} onClick={() => accept([l.txn.id])}>Accept</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {rows.length === 0 && <p className="muted">Nothing matches “{search}”.</p>}
      {rows.length > shown && (
        <button className="add" onClick={() => setShown((n) => n + PAGE)}>
          Show more ({Math.min(PAGE, rows.length - shown)} of {rows.length - shown} remaining)
        </button>
      )}
    </div>
  );
}

function SortTh<K extends string>({ label, k, sort, set, numeric }: { label: string; k: K; sort: { key: K; dir: Dir }; set: (s: { key: K; dir: Dir }) => void; numeric?: boolean }) {
  const on = sort.key === k;
  // Text A→Z first; money biggest spend first (most negative); dates and counts newest/largest first.
  const first: Dir = ["description", "merchant", "account", "why", "amount", "total"].includes(k) ? 1 : -1;
  return (
    <th className={numeric ? "n" : undefined} aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button className="sort" onClick={() => set({ key: k, dir: on ? (-sort.dir as Dir) : first })}>
        {label}<span aria-hidden="true" className={on ? "arrow on" : "arrow"}>{on ? (sort.dir === 1 ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}

function cmp(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
