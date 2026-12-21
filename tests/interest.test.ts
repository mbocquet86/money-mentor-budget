import { describe, expect, it } from "vitest";
import { dailyInterestCents, interestSaved, isChargeDay, rateOn, simulateLoan, type LoanSimInput } from "../src/domain/interest.ts";

const rates = [{ effective_date: "2020-01-01", annual_rate_bps: 600 }]; // 6.00%

function input(over: Partial<LoanSimInput> = {}): LoanSimInput {
  return {
    start: "2026-01-01", end: "2026-01-31",
    openingLoanCents: 50_000_000, openingOffsetCents: 0,
    loanDeltas: new Map(), offsetDeltas: new Map(),
    rates, chargeDay: 31, ...over,
  };
}

describe("daily interest", () => {
  it("is balance x rate / 365", () => {
    // $500,000 at 6.00% = $82.19178... a day
    expect(dailyInterestCents(50_000_000, 0, 600)).toBeCloseTo(8219.178, 3);
  });

  it("charges only on the balance above the offset", () => {
    // $500,000 owed, $50,000 offset -> interest on $450,000
    expect(dailyInterestCents(50_000_000, 5_000_000, 600)).toBeCloseTo(7397.260, 3);
    expect(dailyInterestCents(50_000_000, 5_000_000, 600)).toBeCloseTo(dailyInterestCents(45_000_000, 0, 600), 9);
  });

  it("is never negative when the offset is bigger than the loan", () => {
    expect(dailyInterestCents(1_000_000, 2_000_000, 600)).toBe(0);
  });

  it("ignores a negative (overdrawn) offset rather than adding to interest", () => {
    expect(dailyInterestCents(50_000_000, -100_000, 600)).toBeCloseTo(dailyInterestCents(50_000_000, 0, 600), 9);
  });
});

describe("rates and charge days", () => {
  const history = [
    { effective_date: "2025-01-01", annual_rate_bps: 639 },
    { effective_date: "2026-08-13", annual_rate_bps: 614 },
  ];
  it("uses the latest rate on or before the date", () => {
    expect(rateOn("2026-08-12", history)).toBe(639);
    expect(rateOn("2026-08-13", history)).toBe(614);
    expect(rateOn("2026-12-01", history)).toBe(614);
  });
  it("falls back to the earliest rate before history starts", () => {
    expect(rateOn("2024-06-01", history)).toBe(639);
  });
  it("moves a charge day past month end to the last day", () => {
    expect(isChargeDay("2026-02-28", 31)).toBe(true);
    expect(isChargeDay("2026-04-30", 31)).toBe(true);
    expect(isChargeDay("2026-01-30", 31)).toBe(false);
    expect(isChargeDay("2026-01-15", 15)).toBe(true);
  });
});

describe("simulateLoan", () => {
  it("accrues every day and capitalises once on the charge day", () => {
    const r = simulateLoan(input());
    // 31 days x $82.19178 = $2,547.95 charged on 31 Jan
    expect(r.totalChargedCents).toBe(Math.round(31 * 8219.178082));
    expect(r.totalChargedCents).toBe(254_795);
    expect(r.days.filter((d) => d.chargedCents > 0).map((d) => d.date)).toEqual(["2026-01-31"]);
    expect(r.days.at(-1)!.loanCents).toBe(50_000_000 + 254_795);
  });

  it("does not compound daily: interest only joins the balance on charge day", () => {
    const r = simulateLoan(input());
    expect(r.days[0].accruedCents).toBeCloseTo(r.days[29].accruedCents, 9);
  });

  it("an offset deposit lowers interest from the day it lands", () => {
    const withDeposit = simulateLoan(input({ offsetDeltas: new Map([["2026-01-16", 1_000_000]]) }));
    // $10,000 parked for 16 days (16-31 Jan) at 6% = 10,000 x 0.06 / 365 x 16 = $26.30
    const day = 50_000_000 * 0.06 / 365, dayLess = 49_000_000 * 0.06 / 365;
    expect(withDeposit.totalChargedCents).toBe(Math.round(15 * day + 16 * dayLess));
    // Saving is the parked cash's interest, to within the 1c of month-end rounding.
    expect(simulateLoan(input()).totalChargedCents - withDeposit.totalChargedCents).toBeCloseTo(1_000_000 * 0.06 / 365 * 16, -0.5);
  });

  it("applies a mid-month rate change from its effective date", () => {
    const r = simulateLoan(input({ rates: [{ effective_date: "2020-01-01", annual_rate_bps: 600 }, { effective_date: "2026-01-21", annual_rate_bps: 500 }] }));
    const expected = 20 * (50_000_000 * 0.06 / 365) + 11 * (50_000_000 * 0.05 / 365);
    expect(r.totalChargedCents).toBe(Math.round(expected));
  });

  it("carries unpaid accrual across the period end when the charge day is not reached", () => {
    const r = simulateLoan(input({ end: "2026-01-10" }));
    expect(r.totalChargedCents).toBe(0);
    expect(r.pendingAccrualCents).toBeCloseTo(10 * 8219.178082, 3);
  });
});

describe("interest saved", () => {
  it("equals interest on the parked cash when pay is swept to the offset", () => {
    // $4,000 pay swept into the offset on 1 Jan and kept there all month.
    const actual = input({ openingOffsetCents: 0, offsetDeltas: new Map([["2026-01-01", 400_000]]) });
    const r = interestSaved(actual, new Map());
    expect(r.baselineCents).toBe(254_795);
    expect(r.actualCents).toBe(Math.round(31 * 49_600_000 * 0.06 / 365));
    expect(r.savedCents).toBe(r.baselineCents - r.actualCents);
    expect(Math.abs(r.savedCents - 400_000 * 0.06 / 365 * 31)).toBeLessThanOrEqual(1);
  });

  it("counts sweeps paid straight into the loan (redraw) as parked cash", () => {
    const actual = input({ loanDeltas: new Map([["2026-01-11", -400_000]]) });
    const r = interestSaved(actual, new Map([["2026-01-11", 400_000]]));
    // Parked 11-31 Jan = 21 days
    expect(Math.abs(r.savedCents - 400_000 * 0.06 / 365 * 21)).toBeLessThanOrEqual(1);
  });

  it("does not count minimum repayments as savings (they happen either way)", () => {
    const actual = input({ loanDeltas: new Map([["2026-01-05", -395_600]]) });
    expect(interestSaved(actual, new Map()).savedCents).toBe(0);
  });
});
