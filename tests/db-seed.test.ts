// Integration test: schema migration + seed data against an in-memory SQLite DB.
import { describe, expect, it } from "vitest";
import { all, isNewDatabase, migrate, openDb } from "../server/db/connection.ts";
import { seed } from "../server/db/seed.ts";
import { computeDashboard } from "../src/domain/derived.ts";
import { spendingTotalCents } from "../src/domain/sweep.ts";
import type { AppState, Transaction } from "../src/domain/types.ts";

process.env.MMB_DATA_DIR ??= "data";
const TODAY = "2026-12-21";

function load(): AppState {
  const db = openDb(":memory:");
  migrate(db);
  seed(db, TODAY);
  const t = <T,>(name: string) => all<T>(db, `SELECT * FROM ${name}`);
  return {
    settings: Object.fromEntries(t<{ key: string; value: string }>("settings").map((r) => [r.key, r.value])),
    accounts: t("accounts"), loans: t("loans"), loan_rates: t("loan_rates"), pay_schedules: t("pay_schedules"),
    categories: t("categories"), allowances: t("allowances"), bills: t("bills"), csv_profiles: t("csv_profiles"),
    import_batches: t("import_batches"), merchant_rules: t("merchant_rules"), transactions: t("transactions"),
  };
}

describe("seed data", () => {
  const s = load();
  const txns = s.transactions as Transaction[];

  it("covers two months of realistic data", () => {
    const dates = txns.map((t) => t.posted_date).sort();
    expect(dates[0]).toBe("2026-10-23");
    expect(dates.at(-1)).toBe(TODAY);
    expect(txns.length).toBeGreaterThan(100);
    expect(new Set(txns.map((t) => t.row_hash)).size).toBe(txns.length);
  });

  it("sweeps 100% of every pay into the offset, as linked transfer pairs", () => {
    const pays = txns.filter((t) => t.type === "income");
    const sweepsIn = txns.filter((t) => t.type === "sweep" && t.amount_cents > 0);
    expect(sweepsIn.map((t) => t.amount_cents)).toEqual(pays.map((t) => t.amount_cents));
    expect(txns.filter((t) => t.type === "sweep" || t.type === "internal_transfer").every((t) => t.transfer_pair_id !== null)).toBe(true);
  });

  it("excludes sweeps, transfers, repayments and interest from spending", () => {
    const moneyMoves = txns.filter((t) => ["sweep", "internal_transfer", "loan_repayment", "interest", "income"].includes(t.type));
    expect(moneyMoves.length).toBeGreaterThan(20);
    expect(spendingTotalCents(moneyMoves)).toBe(0);
  });

  it("charges monthly interest that matches the daily-interest engine", () => {
    const interest = txns.filter((t) => t.type === "interest");
    expect(interest.map((t) => t.posted_date)).toEqual(["2026-11-01", "2026-12-01"]);
    const d = computeDashboard(s, TODAY);
    const simCharged = d.simDays.filter((x) => x.chargedCents > 0).map((x) => x.chargedCents);
    // The dashboard re-derives interest from balances alone and must agree with what was charged.
    expect(simCharged).toEqual(interest.map((t) => -t.amount_cents));
  });

  it("shows interest saved, leakage and allowances on the dashboard", () => {
    const d = computeDashboard(s, TODAY);
    expect(d.interestSavedToDateCents).toBeGreaterThan(0);
    expect(d.effectiveLoanCents).toBe(d.loanOwedCents - d.offsetCents);
    expect(d.leaks.length).toBe(6);
    expect(d.allowances.map((a) => a.allowance.name)).toEqual(["Groceries", "Fuel & transport", "Bills", "Personal"]);
  });
});

describe("auto-seeding", () => {
  it("only treats a never-used database as new, so cleared data is not re-seeded", () => {
    const db = openDb(":memory:");
    migrate(db);
    expect(isNewDatabase(db)).toBe(true);
    seed(db, TODAY);
    expect(isNewDatabase(db)).toBe(false);
    // What Settings → Clear data removes; settings, categories, rules and CSV layouts stay.
    db.exec("PRAGMA foreign_keys = OFF");
    for (const t of ["transactions", "import_batches", "bills", "pay_schedules", "loan_rates", "loans", "accounts"]) db.exec(`DELETE FROM ${t}`);
    db.exec("UPDATE categories SET allowance_id = NULL; DELETE FROM allowances;");
    expect(all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM accounts")[0].n).toBe(0);
    expect(isNewDatabase(db)).toBe(false);
  });
});
