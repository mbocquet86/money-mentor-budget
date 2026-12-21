// Sweep model and spending rules.
//
// The sweep style: on payday 100% of the pay lands and is swept straight into the
// offset (or into the loan as redraw), so every dollar sits against the loan
// until it is needed. Allowances are then drawn back down to the everyday account
// each pay cycle. None of that money movement is spending: only purchases are.

import type { Account, PaySchedule, Transaction, TxnType } from "./types.ts";

/** Types that are money moving between your own accounts or loan mechanics. */
export const NON_SPENDING_TYPES: ReadonlySet<TxnType> = new Set([
  "sweep", "internal_transfer", "loan_repayment", "interest", "income",
]);

/** Spending: purchases and fees, reduced by refunds. */
export function isSpending(t: Pick<Transaction, "type">): boolean {
  return t.type === "expense" || t.type === "fee" || t.type === "refund";
}

/**
 * Total spent, in positive cents. Expenses and fees count as money out; refunds
 * reduce the total. Sweeps, internal transfers, loan repayments, interest and
 * income are excluded entirely.
 */
export function spendingTotalCents(txns: Pick<Transaction, "type" | "amount_cents">[]): number {
  let total = 0;
  for (const t of txns) if (isSpending(t)) total += -t.amount_cents;
  return total;
}

export interface SweepLeg {
  account_id: number;
  amount_cents: number;
  type: TxnType;
  description: string;
}

/**
 * The legs a payday produces: pay lands in the deposit account, then `sweep_pct`
 * of it moves to the sweep target (offset, or the loan as redraw).
 */
export function paydayLegs(pay: PaySchedule): SweepLeg[] {
  const legs: SweepLeg[] = [
    { account_id: pay.deposit_account_id, amount_cents: pay.net_amount_cents, type: "income", description: `${pay.name} pay` },
  ];
  const swept = Math.round((pay.net_amount_cents * pay.sweep_pct) / 100);
  if (swept > 0 && pay.sweep_target_account_id !== pay.deposit_account_id) {
    legs.push(
      { account_id: pay.deposit_account_id, amount_cents: -swept, type: "sweep", description: "Payday sweep out" },
      { account_id: pay.sweep_target_account_id, amount_cents: swept, type: "sweep", description: "Payday sweep in" },
    );
  }
  return legs;
}

/**
 * Account balance on a date (inclusive). For a home loan the result is the amount
 * OWED (positive), so money paid into the loan lowers it.
 */
export function balanceOn(account: Account, txns: Pick<Transaction, "account_id" | "posted_date" | "amount_cents">[], date: string): number {
  let sum = 0;
  for (const t of txns) {
    if (t.account_id === account.id && t.posted_date <= date && t.posted_date >= account.opening_date) sum += t.amount_cents;
  }
  return account.kind === "home_loan" ? account.opening_balance_cents - sum : account.opening_balance_cents + sum;
}

/**
 * Find unpaired transfers between your own accounts (same date, equal and
 * opposite amounts, both typed sweep or internal_transfer) and pair them.
 * Returns [idA, idB] pairs.
 */
export function findTransferPairs(txns: Transaction[]): [number, number][] {
  const open = txns.filter((t) => (t.type === "sweep" || t.type === "internal_transfer") && !t.transfer_pair_id);
  const used = new Set<number>();
  const pairs: [number, number][] = [];
  for (const a of open) {
    if (used.has(a.id) || a.amount_cents >= 0) continue;
    const b = open.find((x) => !used.has(x.id) && x.id !== a.id && x.account_id !== a.account_id &&
      x.posted_date === a.posted_date && x.amount_cents === -a.amount_cents);
    if (b) { used.add(a.id); used.add(b.id); pairs.push([a.id, b.id]); }
  }
  return pairs;
}
