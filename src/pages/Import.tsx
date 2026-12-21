import { useState } from "react";
import { api, type ImportPreview } from "../api/client.ts";
import type { ColumnMapping } from "../domain/csv/mapping.ts";
import { formatAUD } from "../domain/money.ts";
import { AuDate, Money, Section, TYPE_LABEL, useApp } from "../ui.tsx";

type ColKey = "date_col" | "description_col" | "amount_col" | "debit_col" | "credit_col" | "balance_col";

export default function Import() {
  const { state, reload, notify } = useApp();
  const accounts = state.accounts.filter((a) => a.is_active);
  const [accountId, setAccountId] = useState<number>(accounts.find((a) => a.kind === "everyday")?.id ?? accounts[0]?.id ?? 0);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [profileName, setProfileName] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (m?: ColumnMapping, f = file, acct = accountId) => {
    if (!f) return;
    setBusy(true);
    try {
      const p = await api.importPreview({ account_id: acct, filename: f.name, text: f.text, mapping: m });
      setPreview(p);
      setMapping(p.mapping);
    } catch (e) { notify((e as Error).message, "error"); } finally { setBusy(false); }
  };

  const onFile = async (fl: FileList | null) => {
    const f = fl?.[0];
    if (!f) return;
    if (/\.pdf$/i.test(f.name)) { notify("PDF statements can't be imported. Download the CSV export from your internet banking.", "error"); return; }
    const text = await f.text();
    const next = { name: f.name, text };
    setFile(next);
    setProfileName("");
    await run(undefined, next);
  };

  const applyProfile = (id: string) => {
    const p = state.csv_profiles.find((x) => x.id === Number(id));
    if (!p) return;
    const m: ColumnMapping = { has_header: !!p.has_header, date_col: p.date_col, description_col: p.description_col, amount_col: p.amount_col, debit_col: p.debit_col, credit_col: p.credit_col, balance_col: p.balance_col, invert_sign: !!p.invert_sign };
    setProfileName(p.name);
    run(m);
  };

  const change = (patch: Partial<ColumnMapping>) => {
    if (!mapping) return;
    const m = { ...mapping, ...patch };
    setMapping(m);
    run(m);
  };

  const commit = async () => {
    if (!file || !mapping) return;
    setBusy(true);
    try {
      const r = await api.importCommit({ account_id: accountId, filename: file.name, text: file.text, mapping, save_profile_name: profileName || undefined });
      await reload();
      notify(`Imported ${r.imported} transaction${r.imported === 1 ? "" : "s"}; skipped ${r.duplicates} duplicate${r.duplicates === 1 ? "" : "s"}${r.transfers_paired ? `; linked ${r.transfers_paired} transfer${r.transfers_paired === 1 ? "" : "s"}` : ""}.`);
      setFile(null); setPreview(null); setMapping(null);
    } catch (e) { notify((e as Error).message, "error"); } finally { setBusy(false); }
  };

  const undo = async (id: number) => {
    if (!window.confirm("Remove this import and every transaction it added?")) return;
    try { const r = await api.undoImport(id); await reload(); notify(`Removed ${r.deleted} transactions`); } catch (e) { notify((e as Error).message, "error"); }
  };

  const cols = preview ? Array.from({ length: preview.column_count }, (_, i) => i) : [];
  const header = preview && mapping?.has_header ? preview.raw_preview[0] : null;
  const sample = preview ? preview.raw_preview[mapping?.has_header ? 1 : 0] ?? [] : [];
  const colLabel = (i: number) => `${header?.[i] || `Column ${i + 1}`}${sample[i] ? `: ${sample[i].slice(0, 22)}` : ""}`;
  const colSelect = (key: ColKey, label: string, optional = false) => (
    <label>{label}
      <select value={mapping?.[key] ?? ""} onChange={(e) => change({ [key]: e.target.value === "" ? null : Number(e.target.value) } as Partial<ColumnMapping>)}>
        {optional && <option value="">None</option>}
        {cols.map((i) => <option key={i} value={i}>{colLabel(i)}</option>)}
      </select>
    </label>
  );

  const fresh = preview?.rows.filter((r) => !r.duplicate) ?? [];
  const dups = (preview?.rows.length ?? 0) - fresh.length;
  const catName = (id: number | null) => state.categories.find((c) => c.id === id)?.name;

  return (
    <>
      <div className="page-head">
        <h1>Import a bank CSV</h1>
        <p className="intro">Download a CSV from your internet banking (CommBank, Westpac, ANZ, NAB, ING and others). Dates are read as DD/MM/YYYY. Nothing is saved until you click Import, and rows you've already imported are skipped.</p>
      </div>

      <div className="import-bar">
        <label>Import into
          <select value={accountId} onChange={(e) => { const id = Number(e.target.value); setAccountId(id); if (file) run(mapping ?? undefined, file, id); }}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="file">CSV file
          <input type="file" accept=".csv,.txt" onChange={(e) => { onFile(e.target.files); e.target.value = ""; }} />
        </label>
        {preview && (
          <label>Saved layout
            <select value="" onChange={(e) => applyProfile(e.target.value)}>
              <option value="">Choose…</option>
              {state.csv_profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
      </div>

      {preview && mapping && (
        <>
          <Section title="Check the columns" intro={`${file?.name}: ${preview.rows.length} rows read${preview.errors.length ? `, ${preview.errors.length} couldn't be read` : ""}.`}>
            {preview.previously_imported_at && <div className="banner">This exact file was imported before, on <AuDate iso={preview.previously_imported_at.slice(0, 10)} />. Its rows show as duplicates.</div>}
            <div className="map-grid">
              <label className="check"><input type="checkbox" checked={mapping.has_header} onChange={(e) => change({ has_header: e.target.checked })} /> First row is a header</label>
              {colSelect("date_col", "Date")}
              {colSelect("description_col", "Description")}
              <label>Amounts are in
                <select value={mapping.amount_col !== null ? "single" : "split"} onChange={(e) => change(e.target.value === "single"
                  ? { amount_col: mapping.debit_col ?? 1, debit_col: null, credit_col: null }
                  : { amount_col: null, debit_col: mapping.amount_col ?? 1, credit_col: (mapping.amount_col ?? 1) + 1 })}>
                  <option value="single">One column (+ in, − out)</option>
                  <option value="split">Separate debit and credit columns</option>
                </select>
              </label>
              {mapping.amount_col !== null ? colSelect("amount_col", "Amount") : <>{colSelect("debit_col", "Debit (money out)", true)}{colSelect("credit_col", "Credit (money in)", true)}</>}
              {colSelect("balance_col", "Balance", true)}
              <label className="check"><input type="checkbox" checked={mapping.invert_sign} onChange={(e) => change({ invert_sign: e.target.checked })} /> Spending shows as positive (credit card): flip signs</label>
              <label>Save this layout as
                <input value={profileName} placeholder="e.g. CommBank Everyday" onChange={(e) => setProfileName(e.target.value)} />
              </label>
            </div>
          </Section>

          <Section title={`${fresh.length} new, ${dups} duplicate${dups === 1 ? "" : "s"}`}
            intro={<>Money out {formatAUD(-fresh.filter((r) => r.amount_cents < 0).reduce((s, r) => s + r.amount_cents, 0))} · money in {formatAUD(fresh.filter((r) => r.amount_cents > 0).reduce((s, r) => s + r.amount_cents, 0))}. Types and categories come from your merchant rules; you can change them after importing.</>}
            actions={<button className="primary" disabled={busy || !fresh.length} onClick={commit}>{fresh.length ? `Import ${fresh.length}` : "Nothing new"}</button>}>
            {preview.errors.length > 0 && (
              <div className="banner error">
                Skipped rows: {preview.errors.slice(0, 5).map((e) => `line ${e.line} (${e.reason})`).join("; ")}{preview.errors.length > 5 ? "…" : ""}
              </div>
            )}
            <div className="scroll">
              <table className="stack">
                <thead><tr><th></th><th>Date</th><th>Description</th><th>Type</th><th>Category</th><th className="n">Amount</th></tr></thead>
                <tbody>
                  {preview.rows.slice(0, 200).map((r) => (
                    <tr key={r.row_hash} className={r.duplicate ? "dup" : undefined}>
                      <td>{r.duplicate ? <span className="pill">duplicate</span> : <span className="pill ok">new</span>}</td>
                      <td><AuDate iso={r.posted_date} /></td>
                      <td>{r.description}</td>
                      <td>{TYPE_LABEL[r.type]}{r.bill_id ? <span className="pill">bill</span> : null}</td>
                      <td>{catName(r.category_id) ?? <span className="muted">–</span>}</td>
                      <td className="n"><Money cents={r.amount_cents} signed /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </>
      )}

      <Section title="Import history">
        {state.import_batches.length === 0 ? <p className="muted">No imports yet. The sample data was loaded directly. A sample CSV to try is in your <code>data</code> folder: <code>sample-everyday-import.csv</code>.</p> : (
          <table className="stack">
            <thead><tr><th>When</th><th>File</th><th>Account</th><th className="n">Imported</th><th className="n">Duplicates</th><th /></tr></thead>
            <tbody>
              {[...state.import_batches].reverse().map((b) => (
                <tr key={b.id}>
                  <td><AuDate iso={b.imported_at.slice(0, 10)} /></td><td>{b.filename}</td>
                  <td>{state.accounts.find((a) => a.id === b.account_id)?.name}</td>
                  <td className="n">{b.rows_imported}</td><td className="n">{b.rows_duplicate}</td>
                  <td><button className="ghost" onClick={() => undo(b.id)}>Undo import</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </>
  );
}
