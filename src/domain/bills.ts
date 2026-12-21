// Recurring bills: when they fall due and how much cash each pay cycle needs.

import { addDays, addMonths, daysBetween, type IsoDate } from "./dates.ts";
import type { Cycle } from "./payCycles.ts";
import { PERIODS_PER_YEAR } from "./payCycles.ts";
import type { Bill, Frequency } from "./types.ts";

const MONTH_STEP: Partial<Record<Frequency, number>> = { monthly: 1, quarterly: 3, annual: 12 };
const DAY_STEP: Partial<Record<Frequency, number>> = { weekly: 7, fortnightly: 14 };

/**
 * Every due date of a bill in [from, to] inclusive, counted forwards and
 * backwards from next_due_date. Monthly-type bills keep their day of month and
 * clamp to month end (a bill due on the 31st falls on 30 Nov, 28/29 Feb).
 */
export function billOccurrences(bill: Pick<Bill, "frequency" | "next_due_date">, from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  const anchor = bill.next_due_date;
  const ds = DAY_STEP[bill.frequency];
  if (ds) {
    const k0 = Math.ceil(daysBetween(anchor, from) / ds);
    for (let k = k0; ; k++) {
      const d = addDays(anchor, k * ds);
      if (d > to) break;
      out.push(d);
    }
    return out;
  }
  const ms = MONTH_STEP[bill.frequency]!;
  const day = Number(anchor.slice(8, 10));
  const monthsApart = (Number(from.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12 + Number(from.slice(5, 7)) - Number(anchor.slice(5, 7));
  let k = Math.floor(monthsApart / ms) - 1;
  for (; ; k++) {
    const d = addMonths(anchor, k * ms, day);
    if (d > to) break;
    if (d >= from) out.push(d);
  }
  return out;
}

export interface CycleBills {
  cycle: Cycle;
  items: { bill: Bill; due: IsoDate }[];
  total_cents: number;
}

/** Bills falling due inside each pay cycle, with the cash each cycle needs. */
export function billsByCycle(bills: Bill[], cycles: Cycle[]): CycleBills[] {
  const active = bills.filter((b) => b.is_active);
  return cycles.map((cycle) => {
    const items = active
      .flatMap((bill) => billOccurrences(bill, cycle.start, cycle.end).map((due) => ({ bill, due })))
      .sort((a, b) => a.due.localeCompare(b.due) || a.bill.name.localeCompare(b.bill.name));
    return { cycle, items, total_cents: items.reduce((s, i) => s + i.bill.amount_cents, 0) };
  });
}

/**
 * The smooth amount to set aside every pay cycle so all bills are covered:
 * annualised bill cost divided by pay cycles per year.
 */
export function billsPerCycleCents(bills: Pick<Bill, "amount_cents" | "frequency" | "is_active">[], payFrequency: "weekly" | "fortnightly" | "monthly"): number {
  const yearly = bills.filter((b) => b.is_active).reduce((s, b) => s + b.amount_cents * PERIODS_PER_YEAR[b.frequency], 0);
  return Math.round(yearly / PERIODS_PER_YEAR[payFrequency]);
}

/** Does a transaction description look like a payment of this bill? */
export function matchesBill(description: string, bill: Pick<Bill, "match_pattern">): boolean {
  if (!bill.match_pattern) return false;
  return description.toLowerCase().includes(bill.match_pattern.toLowerCase());
}
