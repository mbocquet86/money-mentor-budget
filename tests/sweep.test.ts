import { describe, expect, it } from "vitest";
import { balanceOn, findTransferPairs, isSpending, paydayLegs, spendingTotalCents } from "../src/domain/sweep.ts";
import type { Account, PaySchedule, Transaction, TxnType } from "../src/domain/types.ts";

let id = 1;
function txn(account_id: number, amount_cents: number, type: TxnType, posted_date = "2026-11-06"): Transaction {
  return {
    id: id++, account_id, posted_date, description: type, merchant: null, amount_cents, type,
    category_id: null, bill_id: null, transfer_pair_id: null, leakage_ack: 0, row_hash: String(id), import_batch_id: null, note: null, created_at: "",
  };
}

describe("sweep exclusions from spending", () => {
  it("only counts expenses and fees, less refunds", () => {
    const txns = [
      txn(3, 435_000, "income"),
      txn(3, -435_000, "sweep"),          // payday sweep out of everyday
      txn(2, 435_000, "sweep"),           // ... into the offset
      txn(2, -84_000, "internal_transfer"), // allowance drawdown offset -> everyday
      txn(3, 84_000, "internal_transfer"),
      txn(2, -395_600, "loan_repayment"),
      txn(1, -312_455, "interest"),
      txn(3, -14_230, "expense"),          // Woolworths
      txn(3, -6_500, "expense"),           // Ampol
      txn(3, -300, "fee"),
      txn(3, 2_000, "refund"),
    ];
    expect(spendingTotalCents(txns)).toBe(14_230 + 6_500 + 300 - 2_000);
  });

  it("a month of only sweeps and transfers has zero spending", () => {
    expect(spendingTotalCents([txn(3, -435_000, "sweep"), txn(2, 435_000, "sweep"), txn(2, -50_000, "internal_transfer")])).toBe(0);
  });

  it("classifies each type", () => {
    const spend: TxnType[] = ["expense", "fee", "refund"];
    for (const t of ["expense", "income", "sweep", "internal_transfer", "loan_repayment", "interest", "fee", "refund"] as TxnType[]) {
      expect(isSpending({ type: t })).toBe(spend.includes(t));
    }
  });
});

describe("payday sweep", () => {
  const pay: PaySchedule = { id: 1, name: "Salary", net_amount_cents: 435_000, frequency: "fortnightly", anchor_date: "2026-10-01", deposit_account_id: 3, sweep_target_account_id: 2, sweep_pct: 100 };

  it("sweeps 100% of pay into the offset", () => {
    const legs = paydayLegs(pay);
    expect(legs).toHaveLength(3);
    expect(legs.filter((l) => l.account_id === 3).reduce((s, l) => s + l.amount_cents, 0)).toBe(0);
    expect(legs.find((l) => l.account_id === 2)!.amount_cents).toBe(435_000);
  });

  it("sweeps a partial percentage", () => {
    expect(paydayLegs({ ...pay, sweep_pct: 80 }).find((l) => l.account_id === 2)!.amount_cents).toBe(348_000);
  });

  it("does nothing extra when pay already lands in the target", () => {
    expect(paydayLegs({ ...pay, deposit_account_id: 2 })).toHaveLength(1);
  });
});

describe("balances", () => {
  const loan: Account = { id: 1, name: "Home loan", kind: "home_loan", institution: null, opening_balance_cents: 61_240_000, opening_date: "2026-10-01", is_active: 1 };
  const offset: Account = { id: 2, name: "Offset", kind: "offset", institution: null, opening_balance_cents: 1_850_000, opening_date: "2026-10-01", is_active: 1 };

  it("a loan balance is the amount owed: repayments lower it, interest raises it", () => {
    const txns = [txn(1, 395_600, "loan_repayment", "2026-10-15"), txn(1, -312_455, "interest", "2026-11-01")];
    expect(balanceOn(loan, txns, "2026-10-31")).toBe(61_240_000 - 395_600);
    expect(balanceOn(loan, txns, "2026-11-01")).toBe(61_240_000 - 395_600 + 312_455);
  });

  it("an offset balance is opening plus movements up to the date", () => {
    const txns = [txn(2, 435_000, "sweep", "2026-10-02"), txn(2, -84_000, "internal_transfer", "2026-10-02")];
    expect(balanceOn(offset, txns, "2026-10-01")).toBe(1_850_000);
    expect(balanceOn(offset, txns, "2026-10-02")).toBe(1_850_000 + 435_000 - 84_000);
  });
});

describe("transfer pairing", () => {
  it("pairs equal and opposite same-day transfers between different accounts", () => {
    const a = txn(3, -435_000, "sweep"), b = txn(2, 435_000, "sweep"), c = txn(2, 435_000, "sweep", "2026-11-07");
    expect(findTransferPairs([a, b, c])).toEqual([[a.id, b.id]]);
  });
});
