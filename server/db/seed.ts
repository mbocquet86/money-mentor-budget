// Realistic Australian sample data covering the last two months up to today:
// a Sydney household with a home loan + offset, fortnightly pay swept 100% into
// the offset, allowances drawn back to the everyday account each payday, bills,
// weekly spending, a few deliberate "leakage" withdrawals and monthly interest
// calculated by the same daily-interest engine the app uses.
//
// Everything is generated from a fixed random seed, so the same "today" always
// gives the same data.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, addMonths, daysBetween, formatAuDate, todayIso, type IsoDate } from "../../src/domain/dates.ts";
import { billOccurrences } from "../../src/domain/bills.ts";
import { applyRules } from "../../src/domain/csv/rules.ts";
import { rowHashKeys } from "../../src/domain/csv/hash.ts";
import { toCsv } from "../../src/domain/csv/parse.ts";
import { dailyInterestCents, isChargeDay, simulateLoan } from "../../src/domain/interest.ts";
import { paydaysBetween } from "../../src/domain/payCycles.ts";
import { balanceOn, findTransferPairs } from "../../src/domain/sweep.ts";
import type { Account, Bill, MerchantRule, Transaction, TxnType } from "../../src/domain/types.ts";
import { DATA_DIR, all, insert, tx, type DB } from "./connection.ts";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dollars = (d: number) => Math.round(d * 100);

interface Draft { account_id: number; posted_date: IsoDate; description: string; amount_cents: number; type?: TxnType; bill_id?: number | null; leakage_ack?: number; }

/** The first date on or after `from` that falls on day-of-month `day`. */
function nextOnDay(from: IsoDate, day: number): IsoDate {
  let d = addMonths(from.slice(0, 8) + "01", 0, day);
  if (d < from) d = addMonths(from.slice(0, 8) + "01", 1, day);
  return d;
}

export function seed(db: DB, today: IsoDate = todayIso()): { transactions: number; samplePath: string } {
  const count = all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM accounts")[0].n;
  if (count > 0) throw new Error("Database already has data. Use `npm run db:reset` to wipe and reseed.");

  const rnd = mulberry32(20261221);
  const between = (lo: number, hi: number) => dollars(lo + rnd() * (hi - lo));
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

  const start = addDays(today, -59); // 60 days: about two months
  const now = new Date().toISOString();

  return tx(db, () => {
    // ---------- settings ----------
    for (const [k, v] of Object.entries({ currency: "AUD", date_format: "DD/MM/YYYY", household: "Sample household", seeded_at: now, seed_start: start })) {
      insert(db, "settings", { key: k, value: v });
    }

    // ---------- accounts ----------
    const LOAN = insert(db, "accounts", { name: "Home loan", kind: "home_loan", institution: "CBA", opening_balance_cents: dollars(612_400), opening_date: start, is_active: 1 });
    const OFFSET = insert(db, "accounts", { name: "Offset", kind: "offset", institution: "CBA", opening_balance_cents: dollars(18_500), opening_date: start, is_active: 1 });
    const EVERYDAY = insert(db, "accounts", { name: "Everyday", kind: "everyday", institution: "CBA", opening_balance_cents: dollars(650), opening_date: start, is_active: 1 });

    insert(db, "loans", {
      account_id: LOAN, original_principal_cents: dollars(650_000), term_months: 360, start_date: "2023-03-15",
      min_repayment_cents: dollars(3_956), repayment_frequency: "monthly", interest_charge_day: 1, offset_account_id: OFFSET, scheduled_balance_cents: null,
    });
    insert(db, "loan_rates", { loan_account_id: LOAN, effective_date: "2025-02-18", annual_rate_bps: 639 });
    insert(db, "loan_rates", { loan_account_id: LOAN, effective_date: "2026-08-13", annual_rate_bps: 614 });

    insert(db, "pay_schedules", { name: "Salary", net_amount_cents: dollars(4_350), frequency: "fortnightly", anchor_date: start, deposit_account_id: EVERYDAY, sweep_target_account_id: OFFSET, sweep_pct: 100 });

    // ---------- allowances & categories ----------
    const A = {
      groceries: insert(db, "allowances", { name: "Groceries", amount_cents: dollars(220), frequency: "weekly", rollover: "carry", rollover_cap_cents: null, active_from: start, active_to: null }),
      fuel: insert(db, "allowances", { name: "Fuel & transport", amount_cents: dollars(130), frequency: "weekly", rollover: "carry_capped", rollover_cap_cents: dollars(60), active_from: start, active_to: null }),
      bills: insert(db, "allowances", { name: "Bills", amount_cents: dollars(560), frequency: "fortnightly", rollover: "carry", rollover_cap_cents: null, active_from: start, active_to: null }),
      personal: insert(db, "allowances", { name: "Personal", amount_cents: dollars(150), frequency: "fortnightly", rollover: "none", rollover_cap_cents: null, active_from: start, active_to: null }),
    };
    const C: Record<string, number> = {};
    const cats: [string, number | null][] = [
      ["Groceries", A.groceries], ["Fuel & transport", A.fuel],
      ["Utilities", A.bills], ["Phone & internet", A.bills], ["Insurance", A.bills], ["Subscriptions", A.bills], ["Council & water", A.bills], ["Car rego", A.bills],
      ["Dining out", A.personal], ["Entertainment", A.personal], ["Clothing", A.personal], ["Personal care", A.personal],
      ["Health", null], ["Home & garden", null], ["Gifts", null], ["Cash", null], ["Other", null],
    ];
    for (const [name, allowance_id] of cats) C[name] = insert(db, "categories", { name, allowance_id });

    // ---------- merchant rules ----------
    const ruleRows: [string, string | null, string | null, TxnType | null, number][] = [
      ["salary", "Salary", null, "income", 10],
      ["transfer to offset", "Payday sweep", null, "sweep", 10],
      ["transfer from everyday", "Payday sweep", null, "sweep", 10],
      ["allowance drawdown", "Allowance drawdown", null, "internal_transfer", 10],
      ["loan repayment", "Loan repayment", null, "loan_repayment", 10],
      ["interest charged", "Interest", null, "interest", 10],
      ["woolworths", "Woolworths", "Groceries", null, 100], ["coles", "Coles", "Groceries", null, 100],
      ["aldi", "Aldi", "Groceries", null, 100], ["harris farm", "Harris Farm", "Groceries", null, 100], ["iga ", "IGA", "Groceries", null, 100],
      ["ampol", "Ampol", "Fuel & transport", null, 100], ["bp ", "BP", "Fuel & transport", null, 100],
      ["7-eleven", "7-Eleven", "Fuel & transport", null, 100], ["shell", "Shell", "Fuel & transport", null, 100],
      ["opal", "Opal", "Fuel & transport", null, 100], ["linkt", "Linkt tolls", "Fuel & transport", null, 100],
      ["guzman", "Guzman y Gomez", "Dining out", null, 100], ["uber eats", "Uber Eats", "Dining out", null, 90],
      ["cafe", null, "Dining out", null, 100], ["sushi", null, "Dining out", null, 100],
      ["hoyts", "Hoyts", "Entertainment", null, 100], ["uniqlo", "Uniqlo", "Clothing", null, 100], ["kmart", "Kmart", "Clothing", null, 100],
      ["barber", null, "Personal care", null, 100],
      ["telstra", "Telstra", "Phone & internet", null, 100], ["agl", "AGL", "Utilities", null, 100],
      ["sydney water", "Sydney Water", "Council & water", null, 100], ["council", null, "Council & water", null, 100],
      ["service nsw", "Service NSW", "Car rego", null, 100], ["nrma", "NRMA Insurance", "Insurance", null, 100],
      ["medibank", "Medibank", "Insurance", null, 100], ["netflix", "Netflix", "Subscriptions", null, 100], ["spotify", "Spotify", "Subscriptions", null, 100],
      ["bunnings", "Bunnings", "Home & garden", null, 100], ["chemist warehouse", "Chemist Warehouse", "Health", null, 100],
      ["jb hi-fi", "JB Hi-Fi", "Other", null, 100], ["atm", "ATM withdrawal", "Cash", null, 100],
    ];
    for (const [pattern, merchant_name, cat, txn_type, priority] of ruleRows) {
      insert(db, "merchant_rules", { pattern, match_type: "contains", priority, merchant_name, category_id: cat ? C[cat] : null, txn_type });
    }

    // ---------- CSV profiles ----------
    insert(db, "csv_profiles", { name: "CommBank (no header)", has_header: 0, date_col: 0, description_col: 2, amount_col: 1, debit_col: null, credit_col: null, balance_col: 3, date_format: "DD/MM/YYYY", invert_sign: 0 });
    insert(db, "csv_profiles", { name: "Westpac (header)", has_header: 1, date_col: 1, description_col: 2, amount_col: null, debit_col: 3, credit_col: 4, balance_col: 5, date_format: "DD/MM/YYYY", invert_sign: 0 });
    insert(db, "csv_profiles", { name: "ANZ (no header)", has_header: 0, date_col: 0, description_col: 2, amount_col: 1, debit_col: null, credit_col: null, balance_col: null, date_format: "DD/MM/YYYY", invert_sign: 0 });

    // ---------- bills ----------
    const billDefs: Omit<Bill, "id">[] = [
      { name: "Telstra NBN & mobile", amount_cents: dollars(95), frequency: "monthly", next_due_date: nextOnDay(today, 12), pay_from_account_id: EVERYDAY, category_id: C["Phone & internet"], match_pattern: "telstra", is_variable: 0, is_active: 1 },
      { name: "NRMA car insurance", amount_cents: dollars(112.4), frequency: "monthly", next_due_date: nextOnDay(today, 3), pay_from_account_id: EVERYDAY, category_id: C["Insurance"], match_pattern: "nrma", is_variable: 0, is_active: 1 },
      { name: "Medibank health cover", amount_cents: dollars(186.3), frequency: "monthly", next_due_date: nextOnDay(today, 20), pay_from_account_id: EVERYDAY, category_id: C["Insurance"], match_pattern: "medibank", is_variable: 0, is_active: 1 },
      { name: "Netflix", amount_cents: dollars(18.99), frequency: "monthly", next_due_date: nextOnDay(today, 8), pay_from_account_id: EVERYDAY, category_id: C["Subscriptions"], match_pattern: "netflix", is_variable: 0, is_active: 1 },
      { name: "Spotify", amount_cents: dollars(13.99), frequency: "monthly", next_due_date: nextOnDay(today, 26), pay_from_account_id: EVERYDAY, category_id: C["Subscriptions"], match_pattern: "spotify", is_variable: 0, is_active: 1 },
      { name: "AGL electricity", amount_cents: dollars(410), frequency: "quarterly", next_due_date: addDays(today, 47), pay_from_account_id: EVERYDAY, category_id: C["Utilities"], match_pattern: "agl", is_variable: 1, is_active: 1 },
      { name: "Sydney Water", amount_cents: dollars(280), frequency: "quarterly", next_due_date: addDays(today, 61), pay_from_account_id: EVERYDAY, category_id: C["Council & water"], match_pattern: "sydney water", is_variable: 1, is_active: 1 },
      { name: "Council rates", amount_cents: dollars(520), frequency: "quarterly", next_due_date: addDays(today, 9), pay_from_account_id: EVERYDAY, category_id: C["Council & water"], match_pattern: "council", is_variable: 0, is_active: 1 },
      { name: "Car rego (NSW)", amount_cents: dollars(890), frequency: "annual", next_due_date: addDays(today, 76), pay_from_account_id: EVERYDAY, category_id: C["Car rego"], match_pattern: "service nsw", is_variable: 0, is_active: 1 },
    ];
    const bills: Bill[] = billDefs.map((b) => ({ ...b, id: insert(db, "bills", { ...b }) }));

    // ---------- transactions ----------
    const drafts: Draft[] = [];
    const add = (account_id: number, posted_date: IsoDate, description: string, amount_cents: number, extra: Partial<Draft> = {}) => {
      if (posted_date >= start && posted_date <= today) drafts.push({ account_id, posted_date, description, amount_cents, ...extra });
    };
    const fmt = formatAuDate;

    // Payday: pay lands in Everyday, 100% swept to the offset, allowances drawn back.
    const perCycleAllowance = dollars(220 * 2 + 130 * 2 + 560 + 150);
    for (const pd of paydaysBetween(start, today, start, "fortnightly")) {
      add(EVERYDAY, pd, "SALARY ACME LOGISTICS PTY LTD", dollars(4_350));
      add(EVERYDAY, pd, "TRANSFER TO OFFSET 06 2140 1234", -dollars(4_350));
      add(OFFSET, pd, "TRANSFER FROM EVERYDAY 06 2140 5678", dollars(4_350));
      add(OFFSET, pd, "ALLOWANCE DRAWDOWN TO EVERYDAY", -perCycleAllowance);
      add(EVERYDAY, pd, "ALLOWANCE DRAWDOWN FROM OFFSET", perCycleAllowance);
    }

    // Monthly minimum loan repayment from the offset on the 15th.
    for (let m = addMonths(start.slice(0, 8) + "01", 0, 15); m <= today; m = addMonths(m, 1, 15)) {
      add(OFFSET, m, "LOAN REPAYMENT HOME LOAN 1234", -dollars(3_956));
      add(LOAN, m, "LOAN REPAYMENT FROM OFFSET", dollars(3_956));
    }

    // Bills paid from Everyday on their due dates.
    for (const b of bills) {
      for (const due of billOccurrences(b, start, today)) {
        const amt = b.is_variable ? Math.round(b.amount_cents * (0.9 + rnd() * 0.2)) : b.amount_cents;
        const desc = {
          "telstra": "TELSTRA BPAY 23456789", "nrma": "NRMA INSURANCE DIRECT DEBIT", "medibank": "MEDIBANK PRIVATE DD 4471",
          "netflix": "NETFLIX.COM MELBOURNE", "spotify": "SPOTIFY P1A2B3 SYDNEY", "agl": "AGL SALES BPAY 99123",
          "sydney water": "SYDNEY WATER BPAY 12345", "council": "WAVERLEY COUNCIL RATES BPAY", "service nsw": "SERVICE NSW REGO RENEWAL",
        }[b.match_pattern!]!;
        add(EVERYDAY, due, desc, -amt, { bill_id: b.id });
      }
    }

    // Everyday spending.
    const dow = (d: IsoDate) => new Date(d + "T00:00:00Z").getUTCDay();
    let i = 0;
    for (let d = start; d <= today; d = addDays(d, 1), i++) {
      const w = dow(d);
      if (w === 6) add(EVERYDAY, d, pick(["WOOLWORTHS 1187 BONDI JUNCTION", "COLES 0742 EDGECLIFF"]), -between(105, 168));
      if (w === 3) add(EVERYDAY, d, pick(["ALDI STORES 41 MASCOT", "HARRIS FARM MARKETS BONDI", "IGA RANDWICK"]), -between(32, 74));
      if (w === 1) add(EVERYDAY, d, pick(["AMPOL BONDI JUNCTION", "BP CONNECT ROSEBERY", "7-ELEVEN 2264 KENSINGTON", "SHELL COLES EXPRESS ALEXANDRIA"]), -between(58, 84));
      if (w === 2 || w === 4) add(EVERYDAY, d, "TRANSPORTFORNSW OPAL CHIPPENDALE", -between(12, 24));
      if (i % 10 === 4) add(EVERYDAY, d, "LINKT SYDNEY TOLL", -between(9, 26));
      if (w === 5) add(EVERYDAY, d, pick(["GUZMAN Y GOMEZ BONDI", "UBER *EATS SYDNEY", "SUSHI HUB TOWN HALL"]).replace("UBER *EATS", "UBER EATS"), -between(22, 48));
      if (w === 0) add(EVERYDAY, d, pick(["CAFE ANDIAMO BRONTE", "PANAMA CAFE BONDI", "CAFE NERO SYDNEY"]), -between(9, 24));
      if (w === 6 && i % 14 === 6) add(EVERYDAY, d, "HOYTS ENTERTAINMENT QUAY", -between(36, 48));
    }
    const on = (n: number) => addDays(start, n);
    add(EVERYDAY, on(11), "CAFE NERO MARTIN PLACE", -dollars(5.5));
    add(EVERYDAY, on(11), "CAFE NERO MARTIN PLACE", -dollars(5.5)); // two real coffees, same day, same price
    add(EVERYDAY, on(17), "THE BARBER SHOP PADDINGTON", -dollars(35));
    add(EVERYDAY, on(26), "UNIQLO PITT ST MALL", -dollars(79.9));
    add(EVERYDAY, on(28), "KMART 1024 EASTGARDENS", -dollars(54));
    add(EVERYDAY, on(34), "KMART 1024 EASTGARDENS REFUND", dollars(25));
    add(EVERYDAY, on(47), "THE BARBER SHOP PADDINGTON", -dollars(35));
    // Leakage: spending outside the allowance plan.
    add(EVERYDAY, on(9), "BUNNINGS 6280 ALEXANDRIA", -dollars(87.4));
    add(EVERYDAY, on(23), "CHEMIST WAREHOUSE BONDI JCT", -dollars(42.85));
    add(OFFSET, on(31), "JB HI-FI BROADWAY", -dollars(349));
    add(OFFSET, on(44), "ATM WITHDRAWAL CBA BONDI", -dollars(200));
    add(EVERYDAY, on(50), "SQ *GLEBE MARKETS STALL 12", -dollars(38));
    add(EVERYDAY, on(52), "BUNNINGS 6280 ALEXANDRIA", -dollars(156.2));

    // Monthly interest on the loan from the daily-interest engine.
    const loanDeltas = new Map<IsoDate, number>(), offsetDeltas = new Map<IsoDate, number>();
    for (const t of drafts) {
      if (t.account_id === LOAN) loanDeltas.set(t.posted_date, (loanDeltas.get(t.posted_date) ?? 0) - t.amount_cents);
      if (t.account_id === OFFSET) offsetDeltas.set(t.posted_date, (offsetDeltas.get(t.posted_date) ?? 0) + t.amount_cents);
    }
    let lastCharge = addDays(start, -1);
    while (!isChargeDay(lastCharge, 1)) lastCharge = addDays(lastCharge, -1);
    const rates = [{ effective_date: "2026-08-13", annual_rate_bps: 614 }, { effective_date: "2025-02-18", annual_rate_bps: 639 }];
    const carried = (daysBetween(lastCharge, start) - 1) * dailyInterestCents(dollars(612_400), dollars(18_500), 614);
    const sim = simulateLoan({ start, end: today, openingLoanCents: dollars(612_400), openingOffsetCents: dollars(18_500), loanDeltas, offsetDeltas, rates, chargeDay: 1, carriedAccrualCents: carried });
    for (const d of sim.days) if (d.chargedCents) add(LOAN, d.date, "INTEREST CHARGED", -d.chargedCents);

    // Categorise with the rules, hash per account in date order, insert.
    const rules = all<MerchantRule>(db, "SELECT * FROM merchant_rules");
    drafts.sort((a, b) => a.posted_date.localeCompare(b.posted_date));
    const byAccount = new Map<number, Draft[]>();
    for (const t of drafts) byAccount.set(t.account_id, [...(byAccount.get(t.account_id) ?? []), t]);
    for (const [accountId, list] of byAccount) {
      const keys = rowHashKeys(accountId, list);
      list.forEach((t, k) => {
        const r = applyRules(t.description, t.amount_cents, rules);
        const bill = t.bill_id ? bills.find((b) => b.id === t.bill_id) : undefined;
        insert(db, "transactions", {
          account_id: t.account_id, posted_date: t.posted_date, description: t.description, merchant: r.merchant,
          amount_cents: t.amount_cents, type: t.type ?? r.type, category_id: r.category_id ?? bill?.category_id ?? null,
          bill_id: t.bill_id ?? null, transfer_pair_id: null, leakage_ack: t.leakage_ack ?? 0,
          row_hash: sha256(keys[k]), import_batch_id: null, note: null, created_at: now,
        });
      });
    }
    pairTransfers(db);

    // Lender's scheduled balance: actual + $6,500 of earlier extra repayments available to redraw.
    const loanAcc = all<Account>(db, "SELECT * FROM accounts WHERE id = ?", LOAN)[0];
    const txns = all<Transaction>(db, "SELECT * FROM transactions");
    db.prepare("UPDATE loans SET scheduled_balance_cents = ? WHERE account_id = ?").run(balanceOn(loanAcc, txns, today) + dollars(6_500), LOAN);

    // A CommBank-style CSV to try the importer: recent seeded rows (duplicates) + new ones.
    const everyday = all<Transaction>(db, "SELECT * FROM transactions WHERE account_id = ? ORDER BY posted_date, id", EVERYDAY);
    const coffees = everyday.filter((t) => t.description === "CAFE NERO MARTIN PLACE");
    const recent = everyday.slice(-10);
    const fresh: [IsoDate, number, string][] = [
      [today, -8_745, "WOOLWORTHS 1187 BONDI JUNCTION"],
      [today, -650, "CAFE NERO MARTIN PLACE"],
      [today, -650, "CAFE NERO MARTIN PLACE"],
      [today, -2_990, "SQ *BONDI FARMERS MARKET"],
    ];
    const rows = [...coffees, ...recent].map((t) => [fmt(t.posted_date), (t.amount_cents / 100).toFixed(2), t.description, ""]);
    for (const [d, c, desc] of fresh) rows.push([fmt(d), (c / 100).toFixed(2), desc, ""]);
    const samplePath = join(DATA_DIR, "sample-everyday-import.csv");
    writeFileSync(samplePath, toCsv(rows));

    return { transactions: drafts.length, samplePath };
  });
}

/** Link unpaired equal-and-opposite same-day sweeps/transfers between accounts. */
export function pairTransfers(db: DB): number {
  const txns = all<Transaction>(db, "SELECT * FROM transactions WHERE transfer_pair_id IS NULL AND type IN ('sweep','internal_transfer')");
  const pairs = findTransferPairs(txns);
  const upd = db.prepare("UPDATE transactions SET transfer_pair_id = ? WHERE id = ?");
  for (const [a, b] of pairs) { upd.run(b, a); upd.run(a, b); }
  return pairs.length;
}
