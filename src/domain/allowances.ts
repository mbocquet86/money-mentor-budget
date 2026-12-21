// Controlled allowances (drawdowns).
//
// Each allowance has a fixed amount per week or fortnight. Its periods are
// anchored on the payday anchor so they line up with pay cycles. Spending in the
// categories linked to an allowance draws it down. What happens to the leftover
// (or the overspend) at the end of a period depends on the rollover mode:
//
//   none           fresh amount every period; surplus and overspend both vanish
//   carry          surplus and overspend both carry into the next period
//   carry_capped   surplus carries up to rollover_cap_cents; overspend carries in full
//   carry_deficit  only overspend carries (the next period starts short);
//                  surplus is swept back to the loan

import { addDays, maxDate, type IsoDate } from "./dates.ts";
import { cycleFor, type Cycle } from "./payCycles.ts";
import { cleanMerchant } from "./csv/rules.ts";
import { isSpending } from "./sweep.ts";
import type { Account, Allowance, Bill, Category, Transaction } from "./types.ts";

export interface AllowancePeriod {
  start: IsoDate;
  end: IsoDate;
  base_cents: number;     // the allowance amount
  carry_in_cents: number; // + surplus or - deficit brought forward
  budget_cents: number;   // base + carry in
  spent_cents: number;
  remaining_cents: number;
  carry_out_cents: number;
}

/** Carry forward from a period's remaining balance, per rollover mode. */
export function carryOut(remaining: number, a: Pick<Allowance, "rollover" | "rollover_cap_cents">): number {
  switch (a.rollover) {
    case "none": return 0;
    case "carry": return remaining;
    case "carry_capped": return remaining > 0 ? Math.min(remaining, a.rollover_cap_cents ?? 0) : remaining;
    case "carry_deficit": return Math.min(0, remaining);
  }
}

/** Cents spent per date (positive) on spending transactions in the given categories. */
function spendByDate(txns: Pick<Transaction, "type" | "amount_cents" | "category_id" | "posted_date">[], categoryIds: Set<number>) {
  const m = new Map<IsoDate, number>();
  for (const t of txns) {
    if (!isSpending(t) || t.category_id === null || !categoryIds.has(t.category_id)) continue;
    m.set(t.posted_date, (m.get(t.posted_date) ?? 0) - t.amount_cents);
  }
  return m;
}

/**
 * Every period of an allowance from its active_from date (or the first period
 * containing it) up to and including the period containing `through`.
 */
export function allowancePeriods(
  a: Allowance,
  categoryIds: Set<number>,
  txns: Pick<Transaction, "type" | "amount_cents" | "category_id" | "posted_date">[],
  anchor: IsoDate,
  through: IsoDate,
): AllowancePeriod[] {
  const spend = spendByDate(txns, categoryIds);
  const out: AllowancePeriod[] = [];
  let p: Cycle = cycleFor(a.active_from, anchor, a.frequency);
  let carry = 0;
  const last = a.active_to && a.active_to < through ? a.active_to : through;
  while (p.start <= last) {
    let spent = 0;
    for (let d = maxDate(p.start, a.active_from); d <= p.end; d = addDays(d, 1)) spent += spend.get(d) ?? 0;
    const budget = a.amount_cents + carry;
    const remaining = budget - spent;
    const co = carryOut(remaining, a);
    out.push({ start: p.start, end: p.end, base_cents: a.amount_cents, carry_in_cents: carry, budget_cents: budget, spent_cents: spent, remaining_cents: remaining, carry_out_cents: co });
    carry = co;
    p = cycleFor(addDays(p.end, 1), anchor, a.frequency);
  }
  return out;
}

/**
 * Allowance left for the rest of a pay cycle, from `today` to the cycle's end:
 * what is left in the current allowance period (R) plus the base amount of each
 * further allowance period that starts before the next payday (k periods).
 * So a weekly $220 groceries allowance seen in week one of a fortnightly cycle
 * counts week two as well.
 *
 *   remaining = R + k x base
 *
 * except with rollover "none", where an overspend is forgiven at period end: if
 * R < 0 and another period starts this cycle, the overspend is not carried.
 */
export function remainingThisPayCycle(periods: AllowancePeriod[], a: Allowance, today: IsoDate, cycle: Cycle): number {
  const current = periods.find((p) => p.start <= today && p.end >= today);
  if (!current) return 0;
  const step = a.frequency === "weekly" ? 7 : 14;
  let k = 0;
  for (let start = addDays(current.end, 1); start <= cycle.end; start = addDays(start, step)) k++;
  const r = current.remaining_cents;
  if (r < 0 && k > 0 && a.rollover === "none") return k * a.amount_cents;
  return r + k * a.amount_cents;
}

export type LeakageReason = "unbudgeted_category" | "uncategorised" | "spent_from_loan_or_offset";

export interface Leak {
  txn: Transaction;
  reason: LeakageReason;
}

/**
 * Leakage: spending that is not covered by the plan. A spending transaction leaks
 * when (unless the user accepted it with leakage_ack):
 *  - it came straight out of the offset or loan instead of an allowance drawdown, or
 *  - it is uncategorised, or its category has no allowance, and it is not a known bill.
 * Refunds never leak.
 */
export function findLeakage(txns: Transaction[], categories: Category[], accounts: Account[], bills: Pick<Bill, "id">[] = []): Leak[] {
  const allowanceCat = new Map(categories.map((c) => [c.id, c.allowance_id]));
  const kind = new Map(accounts.map((a) => [a.id, a.kind]));
  const billIds = new Set(bills.map((b) => b.id));
  const out: Leak[] = [];
  for (const t of txns) {
    if (t.leakage_ack || !isSpending(t) || t.type === "refund" || t.amount_cents >= 0) continue;
    const k = kind.get(t.account_id);
    if (k === "offset" || k === "home_loan") { out.push({ txn: t, reason: "spent_from_loan_or_offset" }); continue; }
    if (t.bill_id !== null && billIds.has(t.bill_id)) continue;
    if (t.category_id === null) { out.push({ txn: t, reason: "uncategorised" }); continue; }
    if (!allowanceCat.get(t.category_id)) out.push({ txn: t, reason: "unbudgeted_category" });
  }
  return out;
}

export const LEAK_LABEL: Record<LeakageReason, string> = {
  unbudgeted_category: "Category has no allowance",
  uncategorised: "Not categorised",
  spent_from_loan_or_offset: "Spent straight from offset/loan",
};

/** Leaks that look like the same merchant ("NETFLIX.COM 1234" and "Netflix.com 5678"). */
export interface LeakGroup {
  key: string;
  label: string;
  /** A "contains" pattern every description in the group shares, for a merchant rule. */
  pattern: string;
  leaks: Leak[];
  totalCents: number;
  lastDate: IsoDate;
}

/** Grouping key: the merchant a rule assigned ("Woolworths" for every store), otherwise the
 *  cleaned description, ignoring case, store numbers and card noise. */
export function similarKey(description: string, merchant?: string | null): string {
  return (merchant?.trim() || cleanMerchant(description)).toLowerCase();
}

/** Longest shared start of the descriptions (lower case), cut back to a whole word. */
export function sharedPattern(descriptions: string[]): string {
  const ds = descriptions.map((d) => d.toLowerCase().replace(/\s+/g, " ").trim());
  let p = ds[0] ?? "";
  for (const d of ds) while (p && !d.startsWith(p)) p = p.slice(0, -1);
  if (ds.some((d) => d.length > p.length && /\w/.test(d[p.length]) && /\w$/.test(p))) p = p.replace(/\S+$/, "");
  p = p.replace(/[\s/*#:.-]+$/, "").trim();
  return p.length >= 3 ? p : similarKey(descriptions[0] ?? "").split(" ")[0] ?? "";
}

export function groupLeaks(leaks: Leak[]): LeakGroup[] {
  const by = new Map<string, Leak[]>();
  for (const l of leaks) {
    const k = similarKey(l.txn.description, l.txn.merchant);
    by.set(k, [...(by.get(k) ?? []), l]);
  }
  return [...by.entries()].map(([key, ls]) => ({
    key,
    label: ls[ls.length - 1].txn.merchant?.trim() || cleanMerchant(ls[ls.length - 1].txn.description),
    pattern: sharedPattern(ls.map((l) => l.txn.description)),
    leaks: ls,
    totalCents: ls.reduce((s, l) => s + l.txn.amount_cents, 0),
    lastDate: ls.reduce((m, l) => (l.txn.posted_date > m ? l.txn.posted_date : m), ls[0].txn.posted_date),
  }));
}
