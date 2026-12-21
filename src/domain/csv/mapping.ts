// Column mapping for Australian bank CSV exports.
//
// Covers the common layouts:
//  - CommBank:  no header; Date, Amount (+/-), Description, Balance
//  - ANZ:       no header; Date, Amount, Description
//  - Westpac:   header; Bank Account, Date, Narrative, Debit Amount, Credit Amount, Balance, ...
//  - NAB:       header; Date, Amount, Account Number, , Transaction Type, Transaction Details, Balance, ...
//  - ING/Macquarie/Up and others with Date/Description/Amount headers
// Dates are always read day-first (DD/MM/YYYY).

import { parseAuDate, type IsoDate } from "../dates.ts";
import { parseMoneyToCents } from "../money.ts";

export interface ColumnMapping {
  has_header: boolean;
  date_col: number;
  description_col: number;
  amount_col: number | null; // single signed amount column
  debit_col: number | null;  // or separate debit/credit columns
  credit_col: number | null;
  balance_col: number | null;
  invert_sign: boolean;      // credit-card exports that show spending as positive
}

export interface ParsedRow {
  line: number; // 1-based line in the file
  posted_date: IsoDate;
  description: string;
  amount_cents: number;
  balance_cents: number | null;
}

export interface RowError { line: number; reason: string; }

const isDate = (v: string | undefined) => !!v && parseAuDate(v) !== null;
const isMoney = (v: string | undefined) => !!v && !isDate(v) && /^[\s$()+\-\d.,]+(\s*(CR|DR))?$/i.test(v) && parseMoneyToCents(v) !== null;

/** Guess the mapping from the file's contents. The user confirms it in the preview. */
export function detectMapping(rows: string[][]): ColumnMapping {
  const first = rows[0] ?? [];
  const has_header = first.length > 0 && !first.some(isDate) && first.filter((c) => /[a-z]/i.test(c)).length >= 2;
  const header = has_header ? first.map((h) => h.toLowerCase()) : [];
  const data = rows.slice(has_header ? 1 : 0, (has_header ? 1 : 0) + 50).filter((r) => r.some(isDate));
  const width = Math.max(0, ...data.map((r) => r.length), first.length);
  const cols = [...Array(width).keys()];
  const share = (pred: (v: string | undefined) => boolean, c: number) =>
    data.length ? data.filter((r) => pred(r[c])).length / data.length : 0;
  const byHeader = (re: RegExp, except: (number | null)[] = []) =>
    cols.find((c) => re.test(header[c] ?? "") && !except.includes(c)) ?? null;

  let date_col = byHeader(/date/);
  if (date_col === null || share(isDate, date_col) < 0.5) {
    date_col = cols.reduce((best, c) => (share(isDate, c) > share(isDate, best) ? c : best), 0);
  }

  let debit_col = byHeader(/debit|withdraw|money out|paid out/, [date_col]);
  let credit_col = byHeader(/credit|deposit|money in|paid in/, [date_col]);
  let amount_col: number | null = null;
  if (debit_col === null || credit_col === null) {
    debit_col = credit_col = null;
    amount_col = byHeader(/amount/, [date_col]);
  }
  let balance_col = byHeader(/balance/, [date_col]);

  const moneyCols = cols.filter((c) => c !== date_col && share(isMoney, c) >= 0.6);
  if (amount_col === null && debit_col === null) {
    // No usable header: amount is the money column with both signs (balances rarely
    // go negative on everyday accounts), else the first money column.
    const candidates = moneyCols.filter((c) => c !== balance_col);
    const mixed = candidates.find((c) => data.some((r) => (parseMoneyToCents(r[c]) ?? 0) < 0) && data.some((r) => (parseMoneyToCents(r[c]) ?? 0) > 0));
    amount_col = mixed ?? candidates[0] ?? null;
    if (balance_col === null) balance_col = candidates.find((c) => c !== amount_col) ?? null;
  }

  const used = [date_col, amount_col, debit_col, credit_col, balance_col];
  let description_col = byHeader(/desc|narrat|details|particular|payee|memo|reference/, used);
  if (description_col === null) {
    const text = cols.filter((c) => !used.includes(c) && !moneyCols.includes(c));
    const avgLen = (c: number) => data.reduce((s, r) => s + (r[c] ?? "").length, 0);
    description_col = text.reduce<number | null>((best, c) => (best === null || avgLen(c) > avgLen(best) ? c : best), null) ?? 0;
  }

  return { has_header, date_col, description_col, amount_col, debit_col, credit_col, balance_col, invert_sign: false };
}

/** Apply a mapping. Rows that cannot be read are returned as errors, never guessed. */
export function applyMapping(rows: string[][], m: ColumnMapping): { rows: ParsedRow[]; errors: RowError[] } {
  const out: ParsedRow[] = [];
  const errors: RowError[] = [];
  rows.forEach((r, i) => {
    const line = i + 1;
    if (m.has_header && i === 0) return;
    const posted_date = parseAuDate(r[m.date_col] ?? "");
    if (!posted_date) { errors.push({ line, reason: `Date "${r[m.date_col] ?? ""}" is not a valid DD/MM/YYYY date` }); return; }
    let amount: number | null;
    if (m.amount_col !== null) amount = parseMoneyToCents(r[m.amount_col]);
    else {
      const debit = m.debit_col !== null ? parseMoneyToCents(r[m.debit_col]) : null;
      const credit = m.credit_col !== null ? parseMoneyToCents(r[m.credit_col]) : null;
      amount = debit === null && credit === null ? null : Math.abs(credit ?? 0) - Math.abs(debit ?? 0);
    }
    if (amount === null) { errors.push({ line, reason: "No amount" }); return; }
    if (m.invert_sign) amount = -amount;
    const description = (r[m.description_col] ?? "").replace(/\s+/g, " ").trim() || "(no description)";
    const balance_cents = m.balance_col !== null ? parseMoneyToCents(r[m.balance_col]) : null;
    out.push({ line, posted_date, description, amount_cents: amount, balance_cents });
  });
  return { rows: out, errors };
}
