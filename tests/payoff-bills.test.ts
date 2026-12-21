import { describe, expect, it } from "vitest";
import { simulatePayoff, standardRepaymentCents } from "../src/domain/payoff.ts";
import { billOccurrences, billsByCycle, billsPerCycleCents } from "../src/domain/bills.ts";
import { cycleFor, cyclesFrom, paydaysBetween } from "../src/domain/payCycles.ts";
import type { Bill } from "../src/domain/types.ts";

describe("payoff simulator", () => {
  it("computes the standard 30-year repayment", () => {
    // $600,000 at 6.00% over 360 months = $3,597.30 a month
    expect(standardRepaymentCents(60_000_000, 600, 360)).toBe(359_731);
  });

  it("the baseline pays off in about 30 years", () => {
    const pmt = standardRepaymentCents(60_000_000, 600, 360);
    const r = simulatePayoff({ balanceCents: 60_000_000, annualRateBps: 600, monthlyRepaymentCents: pmt, start: "2026-12-01" });
    expect(r.paidOff).toBe(true);
    expect(r.months).toBeGreaterThanOrEqual(355);
    expect(r.months).toBeLessThanOrEqual(362);
  });

  it("sweeping surplus and parking cash shortens it to well under 10 years", () => {
    const pmt = standardRepaymentCents(60_000_000, 600, 360);
    const base = simulatePayoff({ balanceCents: 60_000_000, annualRateBps: 600, monthlyRepaymentCents: pmt, start: "2026-12-01" });
    const sweep = simulatePayoff({ balanceCents: 60_000_000, annualRateBps: 600, monthlyRepaymentCents: pmt, offsetCents: 2_000_000, extraMonthlyCents: 400_000, start: "2026-12-01" });
    expect(sweep.months).toBeLessThan(120);
    expect(sweep.totalInterestCents).toBeLessThan(base.totalInterestCents / 3);
  });

  it("an offset lowers interest without lowering the balance directly", () => {
    const a = simulatePayoff({ balanceCents: 10_000_000, annualRateBps: 600, monthlyRepaymentCents: 0, start: "2026-01-01", maxMonths: 1 });
    const b = simulatePayoff({ balanceCents: 10_000_000, annualRateBps: 600, monthlyRepaymentCents: 0, offsetCents: 5_000_000, start: "2026-01-01", maxMonths: 1 });
    expect(a.points[1].interestCents).toBe(Math.round(10_000_000 * 0.06 / 365 * 31));
    expect(b.points[1].interestCents).toBe(Math.round(5_000_000 * 0.06 / 365 * 31));
  });
});

describe("pay cycles", () => {
  it("finds the fortnight containing a date, before or after the anchor", () => {
    expect(cycleFor("2026-12-21", "2026-10-01", "fortnightly")).toEqual({ start: "2026-12-10", end: "2026-12-23" });
    expect(cycleFor("2026-09-30", "2026-10-01", "fortnightly")).toEqual({ start: "2026-09-17", end: "2026-09-30" });
  });
  it("handles monthly pay on the 31st", () => {
    expect(cycleFor("2026-11-15", "2026-10-31", "monthly")).toEqual({ start: "2026-10-31", end: "2026-11-29" });
  });
  it("lists paydays", () => {
    expect(paydaysBetween("2026-10-01", "2026-10-31", "2026-10-01", "fortnightly")).toEqual(["2026-10-01", "2026-10-15", "2026-10-29"]);
  });
});

describe("recurring bills", () => {
  const bill = (over: Partial<Bill>): Bill => ({ id: 1, name: "Bill", amount_cents: 10_000, frequency: "monthly", next_due_date: "2026-01-31", pay_from_account_id: null, category_id: null, match_pattern: null, is_variable: 0, is_active: 1, ...over });

  it("monthly bills keep their day and clamp to month end", () => {
    expect(billOccurrences(bill({}), "2026-01-01", "2026-04-30")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  });
  it("quarterly and annual bills, including dates before next_due_date", () => {
    expect(billOccurrences(bill({ frequency: "quarterly", next_due_date: "2026-11-15" }), "2026-01-01", "2026-12-31")).toEqual(["2026-02-15", "2026-05-15", "2026-08-15", "2026-11-15"]);
    expect(billOccurrences(bill({ frequency: "annual", next_due_date: "2027-03-01" }), "2026-01-01", "2027-12-31")).toEqual(["2026-03-01", "2027-03-01"]);
  });
  it("weekly and fortnightly bills step by days", () => {
    expect(billOccurrences(bill({ frequency: "fortnightly", next_due_date: "2026-10-08" }), "2026-10-01", "2026-11-01")).toEqual(["2026-10-08", "2026-10-22"]);
  });
  it("groups bills into pay cycles with cash needed", () => {
    const cycles = cyclesFrom("2026-10-01", "2026-10-01", "fortnightly", 2);
    const r = billsByCycle([bill({ name: "Telstra", amount_cents: 8_900, next_due_date: "2026-10-12" }), bill({ id: 2, name: "AGL", amount_cents: 41_000, frequency: "quarterly", next_due_date: "2026-10-20" })], cycles);
    expect(r.map((c) => c.total_cents)).toEqual([8_900, 41_000]);
  });
  it("annualises bills into an even amount per pay cycle", () => {
    // $1,200 a year of monthly bills + $520 a year weekly = $1,720 / 26 fortnights
    expect(billsPerCycleCents([bill({ amount_cents: 10_000 }), bill({ amount_cents: 1_000, frequency: "weekly" })], "fortnightly")).toBe(Math.round(172_000 / 26));
  });
});
