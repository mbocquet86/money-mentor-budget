// Payoff simulator: how long the mortgage lasts with the sweep strategy against a
// standard 30-year principal-and-interest baseline.
//
// Both run month by month with interest accrued daily (actual days in each month
// / 365) on (balance - offset), the same method as interest.ts, and charged at
// month end before the repayment is taken.

import { addMonths, daysInMonth, type IsoDate } from "./dates.ts";

/** Standard monthly P&I repayment in cents for a principal over n months. */
export function standardRepaymentCents(principalCents: number, annualRateBps: number, months: number): number {
  const r = annualRateBps / 10_000 / 12;
  if (r === 0) return Math.ceil(principalCents / months);
  return Math.ceil((principalCents * r) / (1 - Math.pow(1 + r, -months)));
}

export interface PayoffInput {
  balanceCents: number;
  annualRateBps: number;
  monthlyRepaymentCents: number;
  /** Average cash parked in the offset over the month (lowers interest, not principal). */
  offsetCents?: number;
  /** Extra paid into the loan each month: the surplus the sweep leaves after allowances and bills. */
  extraMonthlyCents?: number;
  /** Offset keeps growing by this much a month (if the surplus is parked rather than paid in). */
  offsetGrowthMonthlyCents?: number;
  start: IsoDate;
  maxMonths?: number;
}

export interface PayoffPoint {
  month: number;
  date: IsoDate;
  balanceCents: number;
  offsetCents: number;
  interestCents: number;
  cumulativeInterestCents: number;
}

export interface PayoffResult {
  months: number;          // months until the loan is fully repaid (or maxMonths)
  paidOff: boolean;
  payoffDate: IsoDate;
  totalInterestCents: number;
  points: PayoffPoint[];
}

export function simulatePayoff(inp: PayoffInput): PayoffResult {
  const max = inp.maxMonths ?? 480;
  let bal = inp.balanceCents;
  let offset = inp.offsetCents ?? 0;
  let cum = 0;
  const points: PayoffPoint[] = [{ month: 0, date: inp.start, balanceCents: bal, offsetCents: offset, interestCents: 0, cumulativeInterestCents: 0 }];
  let m = 0;
  while (bal > 0 && m < max) {
    const date = addMonths(inp.start, m);
    const [y, mo] = date.split("-").map(Number);
    const days = daysInMonth(y, mo);
    const effective = Math.max(0, bal - offset);
    const interest = Math.round((effective * inp.annualRateBps) / 10_000 / 365 * days);
    bal += interest;
    cum += interest;
    bal -= inp.monthlyRepaymentCents + (inp.extraMonthlyCents ?? 0);
    offset += inp.offsetGrowthMonthlyCents ?? 0;
    // Once the offset covers what is owed, it can clear the loan outright.
    if (offset >= bal && bal > 0) { offset -= bal; bal = 0; }
    m++;
    if (bal < 0) bal = 0;
    points.push({ month: m, date: addMonths(inp.start, m), balanceCents: bal, offsetCents: offset, interestCents: interest, cumulativeInterestCents: cum });
  }
  return { months: m, paidOff: bal <= 0, payoffDate: addMonths(inp.start, m), totalInterestCents: cum, points };
}

/** "7 years 4 months" */
export function formatMonths(months: number): string {
  const y = Math.floor(months / 12), m = months % 12;
  const ys = y ? `${y} year${y === 1 ? "" : "s"}` : "";
  const ms = m ? `${m} month${m === 1 ? "" : "s"}` : "";
  return [ys, ms].filter(Boolean).join(" ") || "0 months";
}
