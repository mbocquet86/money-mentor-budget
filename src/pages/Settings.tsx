import { useState } from "react";
import { api } from "../api/client.ts";
import type { Account, Category, MerchantRule } from "../domain/types.ts";
import { EditableTable, Section, TYPE_LABEL, opts, useApp, type FieldSpec } from "../ui.tsx";

export default function Settings() {
  const { state, today, reload, notify } = useApp();
  const [busy, setBusy] = useState(false);

  const accountFields: FieldSpec[] = [
    { key: "name", label: "Name", type: "text" },
    { key: "kind", label: "Type", type: "select", options: opts({ home_loan: "Home loan", offset: "Offset", everyday: "Everyday", savings: "Savings", credit_card: "Credit card" }) },
    { key: "institution", label: "Bank", type: "text", optional: true },
    { key: "opening_balance_cents", label: "Opening balance (loan: amount owed)", type: "money" },
    { key: "opening_date", label: "Opening date", type: "date" },
    { key: "is_active", label: "Active", type: "bool" },
  ];
  const categoryFields: FieldSpec[] = [
    { key: "name", label: "Category", type: "text" },
    { key: "allowance_id", label: "Draws on allowance", type: "select", optional: true, options: state.allowances.map((a) => ({ value: a.id, label: a.name })) },
  ];
  const ruleFields: FieldSpec[] = [
    { key: "pattern", label: "Bank text", type: "text" },
    { key: "match_type", label: "Match", type: "select", options: opts({ contains: "Contains", starts_with: "Starts with", regex: "Regex" }) },
    { key: "priority", label: "Priority (low first)", type: "int" },
    { key: "merchant_name", label: "Merchant name", type: "text", optional: true },
    { key: "category_id", label: "Category", type: "select", optional: true, options: state.categories.map((c) => ({ value: c.id, label: c.name })) },
    { key: "txn_type", label: "Force type", type: "select", optional: true, options: opts(TYPE_LABEL) },
  ];

  const doAndReport = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { notify(await fn()); await reload(); } catch (e) { notify((e as Error).message, "error"); } finally { setBusy(false); }
  };

  const restore = async (fl: FileList | null) => {
    const f = fl?.[0];
    if (!f) return;
    let json: unknown;
    try { json = JSON.parse(await f.text()); } catch { notify("That file isn't valid JSON", "error"); return; }
    if (!window.confirm("Replace ALL current data with this backup? Take a backup first if you're unsure.")) return;
    doAndReport(async () => { await api.restore(json); return "Backup restored"; });
  };

  return (
    <>
      <div className="page-head"><h1>Settings & backup</h1></div>

      <Section title="Backup" intro="Everything lives in one file on your computer: data\sweep.db inside the project folder. Back up regularly, and before restoring.">
        <div className="actions wrap-row">
          <button className="primary" disabled={busy} onClick={() => doAndReport(async () => { const r = await api.snapshot(); return `Saved .db, JSON and CSV copies to ${r.folder}`; })}>Back up now</button>
          <a className="button" href="/api/backup/json">Download JSON backup</a>
          <a className="button" href="/api/backup/csv">Download transactions CSV</a>
          <label className="button file-button">Restore from JSON…<input type="file" accept=".json" onChange={(e) => { restore(e.target.files); e.target.value = ""; }} /></label>
        </div>
        <p className="muted small">"Back up now" writes a full copy of the database plus JSON and CSV into <code>data\backups</code>. JSON backups can be restored here; the .db copy can be opened with DB Browser for SQLite.</p>
      </Section>

      <Section title="Accounts">
        <EditableTable<Account> table="accounts" rows={state.accounts} fields={accountFields} addLabel="Add account"
          defaults={{ kind: "everyday", opening_balance_cents: 0, opening_date: today, is_active: 1 }} />
        <p className="muted small">After adding a home loan account, add its loan details on Loan & sweep.</p>
        {state.accounts.some((a) => a.kind === "home_loan") && !state.loans.length && (
          <button className="add" onClick={() => doAndReport(async () => {
            const loan = state.accounts.find((a) => a.kind === "home_loan")!;
            const offset = state.accounts.find((a) => a.kind === "offset");
            await api.create("loans", { account_id: loan.id, original_principal_cents: loan.opening_balance_cents, term_months: 360, start_date: loan.opening_date, min_repayment_cents: 0, repayment_frequency: "monthly", interest_charge_day: 1, offset_account_id: offset?.id ?? null, scheduled_balance_cents: null });
            await api.create("loan_rates", { loan_account_id: loan.id, effective_date: loan.opening_date, annual_rate_bps: 600 });
            return "Loan details created: set the rate and minimum repayment on Loan & sweep";
          })}>Create loan details for {state.accounts.find((a) => a.kind === "home_loan")!.name}</button>
        )}
      </Section>

      <Section title="Categories">
        <EditableTable<Category> table="categories" rows={state.categories} fields={categoryFields} addLabel="Add category" />
      </Section>

      <Section title="Merchant rules" intro="Applied to new imports, lowest priority number first. The first match sets the merchant, category and (optionally) type, e.g. 'transfer to offset' → Sweep."
        actions={<button disabled={busy} onClick={() => doAndReport(async () => { const r = await api.reapplyRules(); return `Rules re-applied: ${r.changed} transactions updated`; })}>Re-apply to all transactions</button>}>
        <EditableTable<MerchantRule> table="merchant_rules" rows={[...state.merchant_rules].sort((a, b) => a.priority - b.priority || a.pattern.localeCompare(b.pattern))}
          fields={ruleFields} addLabel="Add rule" defaults={{ match_type: "contains", priority: 100 }} />
      </Section>

      <Section title="Start fresh" intro="Remove the sample data (accounts, loan, pay, allowances, bills and every transaction) and keep your categories, merchant rules and CSV layouts.">
        <button className="danger" disabled={busy} onClick={() => {
          if (!window.confirm("Delete all accounts, transactions, bills, allowances and pay settings? Back up first if unsure.")) return;
          doAndReport(async () => { await api.clearData(); return "Data cleared. Add your accounts above to begin."; });
        }}>Clear all data</button>
      </Section>
    </>
  );
}
