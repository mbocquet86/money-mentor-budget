// Figures derived from the stored data. Nothing here is saved: it is recomputed
// from accounts + transactions every time, so it can never drift out of date.

import { allowancePeriods, findLeakage, remainingThisPayCycle, type AllowancePeriod, type Leak } from "./allowances.ts";
import { addDays, daysBetween, type IsoDate } from "./dates.ts";
import { dailyInterestCents, interestSaved, isChargeDay, rateOn, type LoanSimInput, type SimDay } from "./interest.ts";
import { cycleFor, type Cycle } from "./payCycles.ts";
import { balanceOn, spendingTotalCents } from "./sweep.ts";
import type { Account, Allowance, AppState, Loan } from "./types.ts";

export interface LoanContext {
  loanAccount: Account;
  loan: Loan;
  offsetAccount: Account | null;
}

export function loanContext(s: AppState): LoanContext | null {
  const loan = s.loans[0];
  if (!loan) return null;
  const loanAccount = s.accounts.find((a) => a.id === loan.account_id);
  if (!loanAccount) return null;
  const offsetAccount = s.accounts.find((a) => a.id === loan.offset_account_id) ?? null;
  return { loanAccount, loan, offsetAccount };
}

/**
 * Build the day-by-day loan simulation input from stored transactions, from the
 * loan account's opening date to `through`. Interest transactions on the loan are
 * left out: the simulation calculates interest itself.
 */
export function loanSimFromState(s: AppState, ctx: LoanContext, through: IsoDate): { input: LoanSimInput; netSweeps: Map<IsoDate, number> } {
  const loanDeltas = new Map<IsoDate, number>();
  const offsetDeltas = new Map<IsoDate, number>();
  const netSweeps = new Map<IsoDate, number>();
  const start = ctx.offsetAccount && ctx.offsetAccount.opening_date > ctx.loanAccount.opening_date
    ? ctx.offsetAccount.opening_date : ctx.loanAccount.opening_date;
  const add = (m: Map<IsoDate, number>, d: IsoDate, v: number) => m.set(d, (m.get(d) ?? 0) + v);
  for (const t of s.transactions) {
    if (t.posted_date < start || t.posted_date > through) continue;
    if (t.account_id === ctx.loanAccount.id && t.type !== "interest") {
      add(loanDeltas, t.posted_date, -t.amount_cents);
      if (t.type === "sweep" || t.type === "internal_transfer") add(netSweeps, t.posted_date, t.amount_cents);
    } else if (ctx.offsetAccount && t.account_id === ctx.offsetAccount.id) {
      add(offsetDeltas, t.posted_date, t.amount_cents);
    }
  }
  // Opening balances as at the start date (the day before any of its transactions).
  const before = addDays(start, -1);
  const openingLoan = balanceOn(ctx.loanAccount, s.transactions, before);
  const openingOffset = ctx.offsetAccount ? balanceOn(ctx.offsetAccount, s.transactions, before) : 0;
  const rates = s.loan_rates.filter((r) => r.loan_account_id === ctx.loan.account_id);
  // Interest accrued between the last charge day and the first tracked day isn't in
  // the data; estimate it from the opening balances so the first monthly charge is a
  // full month, like the lender's.
  let lastCharge = addDays(start, -1);
  for (let i = 0; i < 31 && !isChargeDay(lastCharge, ctx.loan.interest_charge_day); i++) lastCharge = addDays(lastCharge, -1);
  const carried = (daysBetween(lastCharge, start) - 1) * dailyInterestCents(openingLoan, openingOffset, rateOn(start, rates));
  return {
    input: {
      start, end: through,
      openingLoanCents: openingLoan,
      openingOffsetCents: openingOffset,
      loanDeltas, offsetDeltas, rates,
      chargeDay: ctx.loan.interest_charge_day,
      carriedAccrualCents: carried,
    },
    netSweeps,
  };
}

export interface AllowanceStatus {
  allowance: Allowance;
  periods: AllowancePeriod[];
  current: AllowancePeriod | undefined;
  remainingThisCycleCents: number;
}

export interface Dashboard {
  today: IsoDate;
  cycle: Cycle | null;
  loanOwedCents: number;
  offsetCents: number;
  effectiveLoanCents: number;
  availableRedrawCents: number;
  availableTotalCents: number;
  rateBps: number;
  dailyInterestNowCents: number;
  dailyInterestSavedNowCents: number;
  interestSavedToDateCents: number;
  interestActualToDateCents: number;
  allowances: AllowanceStatus[];
  allowanceRemainingThisCycleCents: number;
  spentThisCycleCents: number;
  leaks: Leak[];
  simDays: SimDay[];
  baselineDays: SimDay[];
}

export function computeDashboard(s: AppState, today: IsoDate): Dashboard {
  const ctx = loanContext(s);
  const pay = s.pay_schedules[0];
  const cycle = pay ? cycleFor(today, pay.anchor_date, pay.frequency) : null;

  let loanOwed = 0, offset = 0, redraw = 0, rate = 0, saved = 0, actual = 0;
  let simDays: SimDay[] = [], baselineDays: SimDay[] = [];
  if (ctx) {
    loanOwed = balanceOn(ctx.loanAccount, s.transactions, today);
    offset = ctx.offsetAccount ? balanceOn(ctx.offsetAccount, s.transactions, today) : 0;
    redraw = ctx.loan.scheduled_balance_cents !== null ? Math.max(0, ctx.loan.scheduled_balance_cents - loanOwed) : 0;
    rate = rateOn(today, s.loan_rates.filter((r) => r.loan_account_id === ctx.loan.account_id));
    const { input, netSweeps } = loanSimFromState(s, ctx, today);
    const r = interestSaved(input, netSweeps);
    saved = r.savedCents; actual = r.actualCents; simDays = r.actualDays; baselineDays = r.baselineDays;
  }

  const anchor = pay?.anchor_date ?? today;
  const allowances: AllowanceStatus[] = s.allowances
    .filter((a) => a.active_from <= today && (!a.active_to || a.active_to >= today))
    .map((a) => {
      const cats = new Set(s.categories.filter((c) => c.allowance_id === a.id).map((c) => c.id));
      const periods = allowancePeriods(a, cats, s.transactions, anchor, today);
      const current = periods.find((p) => p.start <= today && p.end >= today);
      const remainingThisCycleCents = cycle ? remainingThisPayCycle(periods, a, today, cycle) : current?.remaining_cents ?? 0;
      return { allowance: a, periods, current, remainingThisCycleCents };
    });

  const inCycle = cycle ? s.transactions.filter((t) => t.posted_date >= cycle.start && t.posted_date <= today) : [];

  return {
    today, cycle,
    loanOwedCents: loanOwed,
    offsetCents: offset,
    effectiveLoanCents: Math.max(0, loanOwed - offset),
    availableRedrawCents: redraw,
    availableTotalCents: offset + redraw,
    rateBps: rate,
    dailyInterestNowCents: dailyInterestCents(loanOwed, offset, rate),
    dailyInterestSavedNowCents: dailyInterestCents(loanOwed, 0, rate) - dailyInterestCents(loanOwed, offset, rate),
    interestSavedToDateCents: saved,
    interestActualToDateCents: actual,
    allowances,
    allowanceRemainingThisCycleCents: allowances.reduce((s2, a) => s2 + a.remainingThisCycleCents, 0),
    spentThisCycleCents: spendingTotalCents(inCycle),
    leaks: findLeakage(s.transactions, s.categories, s.accounts, s.bills),
    simDays, baselineDays,
  };
}
