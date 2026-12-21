// Thin client for the local API (proxied by Vite to 127.0.0.1:5174).
import type { ColumnMapping } from "../domain/csv/mapping.ts";
import type { AppState, TxnType } from "../domain/types.ts";

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}

export type Table =
  | "accounts" | "loans" | "loan_rates" | "pay_schedules" | "allowances" | "categories"
  | "bills" | "csv_profiles" | "merchant_rules" | "transactions";

export const api = {
  state: () => req<AppState>("GET", "/api/state"),
  create: <T,>(table: Table, row: Record<string, unknown>) => req<T>("POST", `/api/${table}`, row),
  update: <T,>(table: Table, id: number, row: Record<string, unknown>) => req<T>("PUT", `/api/${table}/${id}`, row),
  remove: (table: Table, id: number) => req<{ deleted: number }>("DELETE", `/api/${table}/${id}`),
  setSetting: (key: string, value: string) => req("PUT", `/api/settings/${key}`, { value }),
  bulkUpdateTransactions: (ids: number[], change: { category_id?: number | null; leakage_ack?: 0 | 1; type?: TxnType }) =>
    req<{ changed: number }>("POST", "/api/transactions/bulk", { ids, ...change }),
  reapplyRules: () => req<{ changed: number }>("POST", "/api/rules/reapply"),
  clearData: () => req("POST", "/api/admin/clear-data"),
  importPreview: (body: ImportRequest) => req<ImportPreview>("POST", "/api/import/preview", body),
  importCommit: (body: ImportRequest) => req<ImportResult>("POST", "/api/import/commit", body),
  undoImport: (batchId: number) => req<{ deleted: number }>("DELETE", `/api/import/batches/${batchId}`),
  snapshot: () => req<{ folder: string; files: string[] }>("POST", "/api/backup/snapshot"),
  restore: (json: unknown) => req("POST", "/api/backup/restore", json),
};

export interface ImportRequest {
  account_id: number;
  filename: string;
  text: string;
  mapping?: ColumnMapping;
  save_profile_name?: string;
}

export interface PreviewRow {
  line: number;
  posted_date: string;
  description: string;
  amount_cents: number;
  balance_cents: number | null;
  row_hash: string;
  duplicate: boolean;
  merchant: string;
  type: string;
  category_id: number | null;
  bill_id: number | null;
}

export interface ImportPreview {
  raw_preview: string[][];
  column_count: number;
  detected: ColumnMapping;
  mapping: ColumnMapping;
  rows: PreviewRow[];
  errors: { line: number; reason: string }[];
  file_sha256: string;
  previously_imported_at: string | null;
}

export interface ImportResult {
  batch_id: number | null;
  imported: number;
  duplicates: number;
  errors: number;
  transfers_paired: number;
}

/** Save text as a file through the browser (works because the app runs locally, not sandboxed). */
export function downloadText(filename: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
