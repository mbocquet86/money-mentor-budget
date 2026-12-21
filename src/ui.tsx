// Shared UI pieces: app context, formatted inputs and a reusable editable table.
import { createContext, useContext, useState, type ReactNode } from "react";
import { api, type Table } from "./api/client.ts";
import { formatAuDate, parseAuDate } from "./domain/dates.ts";
import { formatAUD, parseMoneyToCents } from "./domain/money.ts";
import type { AppState } from "./domain/types.ts";

export interface AppCtx {
  state: AppState;
  today: string;
  reload: () => Promise<void>;
  notify: (msg: string, kind?: "ok" | "error") => void;
}
export const Ctx = createContext<AppCtx | null>(null);
export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp outside provider");
  return c;
}

export function Money({ cents, whole, signed, className }: { cents: number; whole?: boolean; signed?: boolean; className?: string }) {
  const cls = [className, signed ? (cents < 0 ? "neg" : cents > 0 ? "pos" : "") : ""].filter(Boolean).join(" ");
  return <span className={cls || undefined}>{formatAUD(cents, whole)}</span>;
}

export const AuDate = ({ iso }: { iso: string | null | undefined }) => <>{iso ? formatAuDate(iso) : "–"}</>;

export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "good" | "bad" }) {
  return (
    <div className={`kpi ${tone ?? ""}`}>
      <span className="kpi-label">{label}</span>
      <strong className="kpi-value">{value}</strong>
      {sub && <span className="kpi-sub">{sub}</span>}
    </div>
  );
}

export function Section({ title, intro, actions, children }: { title: string; intro?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <div>
          <h2>{title}</h2>
          {intro && <p className="intro">{intro}</p>}
        </div>
        {actions && <div className="actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function Bar({ value, max, over }: { value: number; max: number; over?: boolean }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return <div className="bar"><div className={over ? "fill over" : "fill"} style={{ width: `${pct}%` }} /></div>;
}

// ---------- field specs & editable table ----------

export type FieldType = "text" | "money" | "date" | "int" | "rate" | "pct" | "bool" | "select";
export interface FieldSpec {
  key: string;
  label: string;
  type: FieldType;
  options?: { value: string | number; label: string }[];
  optional?: boolean;
  placeholder?: string;
  width?: string;
}

/** Convert a stored value to the text shown in an input. */
function toInput(f: FieldSpec, v: unknown): string {
  if (v === null || v === undefined) return "";
  switch (f.type) {
    case "money": return (Number(v) / 100).toFixed(2);
    case "date": return formatAuDate(String(v));
    case "rate": return (Number(v) / 100).toFixed(2);
    case "bool": return Number(v) ? "1" : "0";
    default: return String(v);
  }
}

/** Convert input text back to the stored value; throws a readable error. */
function fromInput(f: FieldSpec, s: string): unknown {
  const t = s.trim();
  if (!t) {
    if (f.optional || f.type === "bool") return f.type === "bool" ? 0 : null;
    throw new Error(`${f.label} is required`);
  }
  switch (f.type) {
    case "money": {
      const c = parseMoneyToCents(t);
      if (c === null) throw new Error(`${f.label}: enter an amount like 1234.56`);
      return c;
    }
    case "date": {
      const d = parseAuDate(t);
      if (!d) throw new Error(`${f.label}: enter a real date as DD/MM/YYYY`);
      return d;
    }
    case "rate": {
      const n = Number(t.replace("%", ""));
      if (!Number.isFinite(n) || n < 0 || n > 30) throw new Error(`${f.label}: enter a rate like 6.14`);
      return Math.round(n * 100);
    }
    case "int": case "pct": {
      const n = Number(t);
      if (!Number.isInteger(n)) throw new Error(`${f.label} must be a whole number`);
      return n;
    }
    case "bool": return t === "1" ? 1 : 0;
    case "select": return /^-?\d+$/.test(t) ? Number(t) : t;
    default: return t;
  }
}

export function display(f: FieldSpec, v: unknown): ReactNode {
  if (v === null || v === undefined || v === "") return <span className="muted">–</span>;
  switch (f.type) {
    case "money": return <Money cents={Number(v)} />;
    case "date": return <AuDate iso={String(v)} />;
    case "rate": return (Number(v) / 100).toFixed(2) + "%";
    case "pct": return `${v}%`;
    case "bool": return Number(v) ? "Yes" : "No";
    case "select": return f.options?.find((o) => String(o.value) === String(v))?.label ?? String(v);
    default: return String(v);
  }
}

export function Input({ f, value, onChange, id }: { f: FieldSpec; value: string; onChange: (v: string) => void; id?: string }) {
  if (f.type === "select" || f.type === "bool") {
    const opts = f.type === "bool" ? [{ value: "1", label: "Yes" }, { value: "0", label: "No" }] : f.options ?? [];
    return (
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-label={f.label}>
        {f.optional && <option value="">–</option>}
        {opts.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
      </select>
    );
  }
  const ph = f.placeholder ?? (f.type === "date" ? "DD/MM/YYYY" : f.type === "money" ? "0.00" : f.type === "rate" ? "6.14" : "");
  return (
    <input id={id} value={value} placeholder={ph} aria-label={f.label} style={f.width ? { width: f.width } : undefined}
      inputMode={["money", "rate", "int", "pct"].includes(f.type) ? "decimal" : undefined}
      onChange={(e) => onChange(e.target.value)} />
  );
}

/** Build a row object from input strings, or throw the first validation error. */
export function readForm(fields: FieldSpec[], values: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f.key] = fromInput(f, values[f.key] ?? "");
  return out;
}

export function blankForm(fields: FieldSpec[], defaults: Record<string, unknown> = {}): Record<string, string> {
  return Object.fromEntries(fields.map((f) => [f.key, toInput(f, defaults[f.key] ?? (f.type === "select" && !f.optional ? f.options?.[0]?.value : null))]));
}

/**
 * A table of rows from one database table with inline edit, delete and add.
 * `extra` adds read-only computed columns.
 */
export function EditableTable<T extends { id?: number }>({
  table, rows, fields, pk = "id", defaults = {}, extra = [], addLabel = "Add", canDelete = true, onSaved,
}: {
  table: Table;
  rows: T[];
  fields: FieldSpec[];
  pk?: string;
  defaults?: Record<string, unknown>;
  extra?: { label: string; render: (row: T) => ReactNode }[];
  addLabel?: string;
  canDelete?: boolean;
  onSaved?: () => void;
}) {
  const { reload, notify } = useApp();
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const idOf = (r: T) => Number((r as Record<string, unknown>)[pk]);

  const start = (r: T | null) => {
    setEditing(r ? idOf(r) : "new");
    setForm(blankForm(fields, r ? (r as Record<string, unknown>) : defaults));
  };
  const save = async () => {
    try {
      setBusy(true);
      const row = readForm(fields, form);
      if (editing === "new") await api.create(table, { ...defaults, ...row });
      else await api.update(table, editing as number, row);
      setEditing(null);
      await reload();
      onSaved?.();
      notify("Saved");
    } catch (e) {
      notify((e as Error).message, "error");
    } finally { setBusy(false); }
  };
  const del = async (r: T) => {
    if (!window.confirm("Delete this? This can't be undone (except by restoring a backup).")) return;
    try { await api.remove(table, idOf(r)); await reload(); notify("Deleted"); } catch (e) { notify((e as Error).message, "error"); }
  };

  const editRow = (key: string) => (
    <tr key={key} className="editing">
      {fields.map((f) => <td key={f.key} data-l={f.label}><Input f={f} value={form[f.key] ?? ""} onChange={(v) => setForm({ ...form, [f.key]: v })} /></td>)}
      {extra.map((x) => <td key={x.label} />)}
      <td className="row-actions">
        <button className="primary" disabled={busy} onClick={save}>Save</button>
        <button onClick={() => setEditing(null)}>Cancel</button>
      </td>
    </tr>
  );

  return (
    <div className="scroll">
      <table className="stack">
        <thead>
          <tr>{fields.map((f) => <th key={f.key}>{f.label}</th>)}{extra.map((x) => <th key={x.label}>{x.label}</th>)}<th /></tr>
        </thead>
        <tbody>
          {rows.map((r) => editing === idOf(r) ? editRow(String(idOf(r))) : (
            <tr key={idOf(r)}>
              {fields.map((f) => <td key={f.key} data-l={f.label}>{display(f, (r as Record<string, unknown>)[f.key])}</td>)}
              {extra.map((x) => <td key={x.label} data-l={x.label}>{x.render(r)}</td>)}
              <td className="row-actions">
                <button onClick={() => start(r)}>Edit</button>
                {canDelete && <button className="ghost" onClick={() => del(r)} aria-label="Delete">Delete</button>}
              </td>
            </tr>
          ))}
          {editing === "new" && editRow("new")}
          {!rows.length && editing !== "new" && <tr><td colSpan={fields.length + extra.length + 1} className="muted">Nothing here yet.</td></tr>}
        </tbody>
      </table>
      {editing !== "new" && addLabel && <button className="add" onClick={() => start(null)}>{addLabel}</button>}
    </div>
  );
}

export const TYPE_LABEL: Record<string, string> = {
  expense: "Expense", income: "Income", sweep: "Sweep", internal_transfer: "Internal transfer",
  loan_repayment: "Loan repayment", interest: "Interest", fee: "Fee", refund: "Refund",
};
export const FREQ_LABEL: Record<string, string> = {
  weekly: "Weekly", fortnightly: "Fortnightly", monthly: "Monthly", quarterly: "Quarterly", annual: "Annual",
};
export const ROLLOVER_LABEL: Record<string, string> = {
  none: "None (fresh each period)", carry: "Carry surplus & overspend", carry_capped: "Carry surplus up to cap", carry_deficit: "Carry overspend only",
};
export const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }));
