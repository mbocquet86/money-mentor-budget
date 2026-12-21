// Australian home-loan interest, the way the big lenders calculate it:
//
//   daily interest = max(0, loan balance - offset balance) x annual rate / 365
//
// It accrues every day on the closing balance of that day, unrounded, and is
// charged to the loan (capitalised, rounded to the cent) once a month on the
// loan's interest charge day. A 366-day year still divides by 365, matching most
// Australian lenders' disclosure. Redraw needs no special handling: extra money
// paid into the loan already lowers the loan balance itself.

import { addDays, daysInMonth, type IsoDate } from "./dates.ts";
import type { LoanRate } from "./types.ts";

export const DAYS_PER_YEAR = 365;

/** Unrounded interest in cents for one day. */
export function dailyInterestCents(loanBalanceCents: number, offsetBalanceCents: number, annualRateBps: number): number {
  const effective = Math.max(0, loanBalanceCents - Math.max(0, offsetBalanceCents));
  return (effective * annualRateBps) / 10_000 / DAYS_PER_YEAR;
}

/** Rate in force on a date: the latest rate whose effective date is on or before it. */
export function rateOn(date: IsoDate, rates: Pick<LoanRate, "effective_date" | "annual_rate_bps">[]): number {
  let best: { effective_date: string; annual_rate_bps: number } | null = null;
  for (const r of rates) {
    if (r.effective_date <= date && (!best || r.effective_date > best.effective_date)) best = r;
  }
  if (!best) {
    // Before the first recorded rate: use the earliest one rather than zero.
    best = [...rates].sort((a, b) => a.effective_date.localeCompare(b.effective_date))[0];
  }
  return best ? best.annual_rate_bps : 0;
}

/** True when interest is charged on this date. A charge day past month end falls on the last day. */
export function isChargeDay(date: IsoDate, chargeDay: number): boolean {
  const [y, m, d] = date.split("-").map(Number);
  return d === Math.min(chargeDay, daysInMonth(y, m));
}

export interface SimDay {
  date: IsoDate;
  loanCents: number;    // owed, after the day's events and any interest charged
  offsetCents: number;
  accruedCents: number; // unrounded interest for this day
  chargedCents: number; // interest capitalised today (0 except on charge day)
}

export interface LoanSimInput {
  start: IsoDate;
  end: IsoDate;
  openingLoanCents: number;   // owed at the start of `start`
  openingOffsetCents: number;
  /** Change in amount owed per date (+ increases debt, e.g. redraw; - repayment). */
  loanDeltas: Map<IsoDate, number>;
  /** Change in the offset balance per date. */
  offsetDeltas: Map<IsoDate, number>;
  rates: Pick<LoanRate, "effective_date" | "annual_rate_bps">[];
  chargeDay: number;
  /** Interest accrued before `start` that has not been charged yet. */
  carriedAccrualCents?: number;
}

/**
 * Day-by-day loan simulation. Each day: apply that day's transactions, accrue
 * interest on the closing balances, then on the charge day capitalise everything
 * accrued since the last charge (the day's own accrual included).
 */
export function simulateLoan(input: LoanSimInput): { days: SimDay[]; totalChargedCents: number; pendingAccrualCents: number } {
  const days: SimDay[] = [];
  let loan = input.openingLoanCents;
  let offset = input.openingOffsetCents;
  let pending = input.carriedAccrualCents ?? 0;
  let total = 0;
  for (let d = input.start; d <= input.end; d = addDays(d, 1)) {
    loan += input.loanDeltas.get(d) ?? 0;
    offset += input.offsetDeltas.get(d) ?? 0;
    const accrued = loan > 0 ? dailyInterestCents(loan, offset, rateOn(d, input.rates)) : 0;
    pending += accrued;
    let charged = 0;
    if (isChargeDay(d, input.chargeDay)) {
      charged = Math.round(pending);
      loan += charged;
      total += charged;
      pending = 0;
    }
    days.push({ date: d, loanCents: loan, offsetCents: offset, accruedCents: accrued, chargedCents: charged });
  }
  return { days, totalChargedCents: total, pendingAccrualCents: pending };
}

/**
 * Interest saved by parking cash against the loan.
 *
 * Runs the same loan twice over the same days:
 *  - actual:   real loan balance, real offset balance;
 *  - baseline: as if no money had been swept into the loan or offset (sweeps and
 *    allowance drawdowns never happened, the cash sat in a 0% everyday account),
 *    i.e. no offset and the loan without the net sweep payments.
 * Scheduled minimum repayments happen in both. Saved = baseline interest - actual
 * interest, counting interest already charged plus interest accrued but not yet
 * charged, so the figure grows every day.
 */
export function interestSaved(
  actual: LoanSimInput,
  /** Net amount swept INTO the loan per date (+ = paid in, - = redrawn), excluding minimum repayments. */
  netSweepsIntoLoan: Map<IsoDate, number>,
): { actualCents: number; baselineCents: number; savedCents: number; actualDays: SimDay[]; baselineDays: SimDay[] } {
  const a = simulateLoan(actual);
  const baselineLoanDeltas = new Map(actual.loanDeltas);
  for (const [d, v] of netSweepsIntoLoan) {
    // A sweep into the loan shows as a negative loan delta (debt down). Undo it.
    baselineLoanDeltas.set(d, (baselineLoanDeltas.get(d) ?? 0) + v);
  }
  const b = simulateLoan({
    ...actual,
    openingOffsetCents: 0,
    offsetDeltas: new Map(),
    loanDeltas: baselineLoanDeltas,
  });
  const actualCents = a.totalChargedCents + a.pendingAccrualCents;
  const baselineCents = b.totalChargedCents + b.pendingAccrualCents;
  return { actualCents, baselineCents, savedCents: baselineCents - actualCents, actualDays: a.days, baselineDays: b.days };
}
