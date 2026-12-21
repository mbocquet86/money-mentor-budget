import { describe, expect, it } from "vitest";
import { allowancePeriods, carryOut, findLeakage, groupLeaks, remainingThisPayCycle, sharedPattern } from "../src/domain/allowances.ts";
import { cycleFor } from "../src/domain/payCycles.ts";
import type { Account, Allowance, Category, Transaction, TxnType } from "../src/domain/types.ts";

const ANCHOR = "2026-10-01"; // a Thursday payday
const GROCERIES = 10;

function allowance(over: Partial<Allowance> = {}): Allowance {
  return { id: 1, name: "Groceries", amount_cents: 22_000, frequency: "weekly", rollover: "none", rollover_cap_cents: null, active_from: ANCHOR, active_to: null, ...over };
}
let id = 1;
function spend(posted_date: string, dollars: number, type: TxnType = "expense", category_id: number | null = GROCERIES, account_id = 3): Transaction {
  return {
    id: id++, account_id, posted_date, description: "WOOLWORTHS", merchant: null, amount_cents: type === "refund" ? dollars * 100 : -dollars * 100, type,
    category_id, bill_id: null, transfer_pair_id: null, leakage_ack: 0, row_hash: String(id), import_batch_id: null, note: null, created_at: "",
  };
}
const cats = new Set([GROCERIES]);

// Week 1 (1-7 Oct): spend $250 (overspend $30). Week 2 (8-14 Oct): spend $150 (surplus).
const twoWeeks = [spend("2026-10-02", 120), spend("2026-10-06", 130), spend("2026-10-09", 150)];

describe("allowance periods", () => {
  it("are weekly periods anchored on payday", () => {
    const p = allowancePeriods(allowance(), cats, twoWeeks, ANCHOR, "2026-10-14");
    expect(p.map((x) => [x.start, x.end])).toEqual([["2026-10-01", "2026-10-07"], ["2026-10-08", "2026-10-14"]]);
    expect(p.map((x) => x.spent_cents)).toEqual([25_000, 15_000]);
  });

  it("ignore other categories, sweeps and transfers; refunds give money back", () => {
    const txns = [...twoWeeks, spend("2026-10-03", 999, "expense", 99), spend("2026-10-03", 500, "sweep"), spend("2026-10-04", 20, "refund")];
    expect(allowancePeriods(allowance(), cats, txns, ANCHOR, "2026-10-07")[0].spent_cents).toBe(23_000);
  });
});

describe("allowance rollovers", () => {
  it("none: every period starts fresh", () => {
    const [w1, w2] = allowancePeriods(allowance({ rollover: "none" }), cats, twoWeeks, ANCHOR, "2026-10-14");
    expect(w1.remaining_cents).toBe(-3_000);
    expect(w2.carry_in_cents).toBe(0);
    expect(w2.budget_cents).toBe(22_000);
    expect(w2.remaining_cents).toBe(7_000);
  });

  it("carry: overspend comes off next period, surplus is kept", () => {
    const [w1, w2, w3] = allowancePeriods(allowance({ rollover: "carry" }), cats, twoWeeks, ANCHOR, "2026-10-21");
    expect(w1.carry_out_cents).toBe(-3_000);
    expect(w2.budget_cents).toBe(19_000);
    expect(w2.remaining_cents).toBe(4_000);
    expect(w3.budget_cents).toBe(26_000);
  });

  it("carry_capped: surplus carries only up to the cap", () => {
    const a = allowance({ rollover: "carry_capped", rollover_cap_cents: 5_000 });
    const p = allowancePeriods(a, cats, [spend("2026-10-02", 100)], ANCHOR, "2026-10-14");
    expect(p[0].remaining_cents).toBe(12_000);
    expect(p[0].carry_out_cents).toBe(5_000);
    expect(p[1].budget_cents).toBe(27_000);
  });

  it("carry_capped: overspend still carries in full", () => {
    expect(carryOut(-3_000, { rollover: "carry_capped", rollover_cap_cents: 5_000 })).toBe(-3_000);
  });

  it("carry_deficit: only overspend carries; surplus goes back to the loan", () => {
    const a = allowance({ rollover: "carry_deficit" });
    const [, w2, w3] = allowancePeriods(a, cats, twoWeeks, ANCHOR, "2026-10-21");
    expect(w2.budget_cents).toBe(19_000);
    expect(w2.remaining_cents).toBe(4_000);
    expect(w2.carry_out_cents).toBe(0);
    expect(w3.budget_cents).toBe(22_000);
  });

  it("rolls over across many periods", () => {
    const a = allowance({ rollover: "carry" });
    // No spending for 4 weeks: budget keeps building.
    const p = allowancePeriods(a, cats, [], ANCHOR, "2026-10-28");
    expect(p.map((x) => x.budget_cents)).toEqual([22_000, 44_000, 66_000, 88_000]);
  });

  it("fortnightly allowances use 14-day periods", () => {
    const p = allowancePeriods(allowance({ frequency: "fortnightly", amount_cents: 15_000 }), cats, twoWeeks, ANCHOR, "2026-10-14");
    expect(p).toHaveLength(1);
    expect(p[0].remaining_cents).toBe(15_000 - 40_000);
  });
});

describe("remaining this pay cycle", () => {
  const cycle = cycleFor("2026-10-03", ANCHOR, "fortnightly"); // 1-14 Oct

  it("counts the rest of this week plus next week's allowance", () => {
    const a = allowance();
    const p = allowancePeriods(a, cats, [spend("2026-10-02", 120)], ANCHOR, "2026-10-03");
    expect(remainingThisPayCycle(p, a, "2026-10-03", cycle)).toBe(10_000 + 22_000);
  });

  it("in the cycle's last week counts only what is left", () => {
    const a = allowance();
    const p = allowancePeriods(a, cats, twoWeeks, ANCHOR, "2026-10-10");
    expect(remainingThisPayCycle(p, a, "2026-10-10", cycle)).toBe(7_000);
  });

  it("with no rollover an overspend this week does not reduce next week", () => {
    const a = allowance({ rollover: "none" });
    const p = allowancePeriods(a, cats, [spend("2026-10-02", 250)], ANCHOR, "2026-10-05");
    expect(remainingThisPayCycle(p, a, "2026-10-05", cycle)).toBe(22_000);
  });

  it("with carry an overspend this week does reduce next week", () => {
    const a = allowance({ rollover: "carry" });
    const p = allowancePeriods(a, cats, [spend("2026-10-02", 250)], ANCHOR, "2026-10-05");
    expect(remainingThisPayCycle(p, a, "2026-10-05", cycle)).toBe(22_000 - 3_000);
  });
});

describe("leakage", () => {
  const categories: Category[] = [{ id: GROCERIES, name: "Groceries", allowance_id: 1 }, { id: 20, name: "Home & garden", allowance_id: null }];
  const accounts: Account[] = [
    { id: 2, name: "Offset", kind: "offset", institution: null, opening_balance_cents: 0, opening_date: ANCHOR, is_active: 1 },
    { id: 3, name: "Everyday", kind: "everyday", institution: null, opening_balance_cents: 0, opening_date: ANCHOR, is_active: 1 },
  ];
  it("flags unbudgeted categories, uncategorised spend and spending straight from the offset", () => {
    const ok = spend("2026-10-02", 50);
    const garden = spend("2026-10-02", 89, "expense", 20);
    const unknown = spend("2026-10-02", 30, "expense", null);
    const fromOffset = spend("2026-10-02", 400, "expense", GROCERIES, 2);
    const sweep = spend("2026-10-02", 4350, "sweep", null, 2);
    const leaks = findLeakage([ok, garden, unknown, fromOffset, sweep], categories, accounts);
    expect(leaks.map((l) => [l.txn.id, l.reason])).toEqual([
      [garden.id, "unbudgeted_category"], [unknown.id, "uncategorised"], [fromOffset.id, "spent_from_loan_or_offset"],
    ]);
  });
  it("skips spending the user has accepted", () => {
    const garden = { ...spend("2026-10-02", 89, "expense", 20), leakage_ack: 1 };
    expect(findLeakage([garden], categories, accounts)).toEqual([]);
  });
});

describe("grouping similar leakage", () => {
  const leak = (date: string, description: string, dollars: number) => ({ txn: { ...spend(date, dollars, "expense", null), description }, reason: "uncategorised" as const });

  it("groups the same merchant across case, store numbers and references", () => {
    const groups = groupLeaks([
      leak("2026-10-05", "NETFLIX.COM 1234 SYDNEY", 22.99),
      leak("2026-11-05", "Netflix.com 5678 Sydney", 22.99),
      leak("2026-12-05", "NETFLIX.COM 9012 SYDNEY", 22.99),
      leak("2026-12-20", "WOOLWORTHS/10 SHUTER AVE THURGOONA", 195.67),
      leak("2026-12-01", "Woolworths/10 Shuter Ave Thurgoona AU", 42.20),
      leak("2026-12-20", "Payment To Sarah splurge", 8),
    ]);
    const by = Object.fromEntries(groups.map((g) => [g.key, g]));
    expect(groups).toHaveLength(3);
    expect(by["netflix.com sydney"].leaks).toHaveLength(3);
    expect(by["netflix.com sydney"].totalCents).toBe(-6897);
    expect(by["netflix.com sydney"].lastDate).toBe("2026-12-05");
    expect(by["netflix.com sydney"].pattern).toBe("netflix.com");
    expect(by["woolworths shuter ave"].leaks).toHaveLength(2);
    expect(by["woolworths shuter ave"].pattern).toBe("woolworths/10 shuter ave thurgoona");
  });

  it("groups every store of a merchant a rule has already named", () => {
    const a = leak("2026-12-01", "WOOLWORTHS/10 SHUTER AVE THURGOONA", 50);
    const b = leak("2026-12-02", "Woolworths/princes Hwy & Narooma AU", 30);
    a.txn.merchant = "Woolworths"; b.txn.merchant = "Woolworths";
    const groups = groupLeaks([a, b]);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Woolworths");
    expect(groups[0].pattern).toBe("woolworths");
  });

  it("builds a rule pattern every description contains, cut back to whole words", () => {
    const ps = ["Spotify P1A2B3 Sydney", "SPOTIFY P9Z8Y7 SYDNEY"];
    const p = sharedPattern(ps);
    expect(p).toBe("spotify");
    for (const d of ps) expect(d.toLowerCase()).toContain(p);
    expect(sharedPattern(["Kmart 1110 Albury AU"])).toBe("kmart 1110 albury au");
  });
});
