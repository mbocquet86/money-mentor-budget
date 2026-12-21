import { describe, expect, it } from "vitest";
import { parseAuDate, formatAuDate } from "../src/domain/dates.ts";
import { parseMoneyToCents } from "../src/domain/money.ts";
import { parseCsv } from "../src/domain/csv/parse.ts";
import { applyMapping, detectMapping } from "../src/domain/csv/mapping.ts";
import { rowHashKeys, rowHashes } from "../src/domain/csv/hash.ts";
import { applyRules } from "../src/domain/csv/rules.ts";
import type { MerchantRule } from "../src/domain/types.ts";

describe("Australian dates", () => {
  it("reads day first", () => {
    expect(parseAuDate("03/11/2026")).toBe("2026-11-03");
    expect(parseAuDate("3/1/26")).toBe("2026-01-03");
    expect(parseAuDate("21-Dec-2026")).toBe("2026-12-21");
    expect(parseAuDate("21 Dec 26")).toBe("2026-12-21");
    // ubank exports: time after the date, or time first with a 2-digit year
    expect(parseAuDate("9/12/2026 22:13")).toBe("2026-12-09");
    expect(parseAuDate("12:02 20-12-26")).toBe("2026-12-20");
    expect(parseAuDate("00:31 18-12-26")).toBe("2026-12-18");
    expect(parseAuDate("9:05 pm 1/2/2026")).toBe("2026-02-01");
    expect(parseAuDate("12:02 31-02-26")).toBeNull();
    expect(parseAuDate("2026-12-21")).toBe("2026-12-21");
    expect(parseAuDate("05/11/2026 14:32")).toBe("2026-11-05");
  });
  it("rejects impossible dates instead of rolling them over", () => {
    expect(parseAuDate("31/02/2026")).toBeNull();
    expect(parseAuDate("13/13/2026")).toBeNull();
    expect(parseAuDate("29/02/2027")).toBeNull();
    expect(parseAuDate("29/02/2028")).toBe("2028-02-29");
  });
  it("formats as DD/MM/YYYY", () => {
    expect(formatAuDate("2026-01-05")).toBe("05/01/2026");
  });
});

describe("money parsing", () => {
  it("handles bank formats", () => {
    expect(parseMoneyToCents("-142.30")).toBe(-14_230);
    expect(parseMoneyToCents("+3,120.55")).toBe(312_055);
    expect(parseMoneyToCents("$1,234.5")).toBe(123_450);
    expect(parseMoneyToCents("(12.50)")).toBe(-1_250);
    expect(parseMoneyToCents("12.50 DR")).toBe(-1_250);
    expect(parseMoneyToCents("12.50 CR")).toBe(1_250);
    expect(parseMoneyToCents("-$7.05")).toBe(-705);
    expect(parseMoneyToCents("")).toBeNull();
    expect(parseMoneyToCents("abc")).toBeNull();
  });
});

describe("CSV parsing and mapping", () => {
  it("parses quotes, embedded commas and CRLF", () => {
    expect(parseCsv('a,"b, c","d ""q"""\r\n1,2,3\r\n\r\n')).toEqual([["a", "b, c", 'd "q"'], ["1", "2", "3"]]);
  });

  it("detects a headerless CommBank layout: Date, Amount, Description, Balance", () => {
    const rows = parseCsv(`02/11/2026,"-142.30","WOOLWORTHS 1234 BONDI","+3120.55"
05/11/2026,"+4350.00","SALARY ACME PTY LTD","+7470.55"
06/11/2026,"-18.99","NETFLIX.COM","+7451.56"`);
    const m = detectMapping(rows);
    expect(m).toMatchObject({ has_header: false, date_col: 0, amount_col: 1, description_col: 2, balance_col: 3 });
    const { rows: out, errors } = applyMapping(rows, m);
    expect(errors).toEqual([]);
    expect(out[0]).toMatchObject({ posted_date: "2026-11-02", amount_cents: -14_230, description: "WOOLWORTHS 1234 BONDI", balance_cents: 312_055 });
  });

  it("detects a Westpac-style header with separate debit and credit columns", () => {
    const rows = parseCsv(`Bank Account,Date,Narrative,Debit Amount,Credit Amount,Balance,Categories,Serial
032000123456,28/11/2026,UBER *TRIP SYDNEY,23.40,,1000.00,OTHER,
032000123456,29/11/2026,SALARY ACME,,4350.00,5350.00,PAY,`);
    const m = detectMapping(rows);
    expect(m).toMatchObject({ has_header: true, date_col: 1, description_col: 2, debit_col: 3, credit_col: 4, amount_col: null, balance_col: 5 });
    expect(applyMapping(rows, m).rows.map((r) => r.amount_cents)).toEqual([-2_340, 435_000]);
  });

  it("reports unreadable rows instead of guessing", () => {
    const rows = parseCsv(`31/02/2026,-5.00,BAD DATE\n01/03/2026,,NO AMOUNT\n02/03/2026,-5.00,OK`);
    const { rows: out, errors } = applyMapping(rows, { has_header: false, date_col: 0, amount_col: 1, description_col: 2, debit_col: null, credit_col: null, balance_col: null, invert_sign: false });
    expect(out).toHaveLength(1);
    expect(errors.map((e) => e.line)).toEqual([1, 2]);
  });

  it("can flip signs for credit-card exports", () => {
    const rows = parseCsv(`01/03/2026,55.00,KMART`);
    const m = { ...detectMapping(rows), invert_sign: true };
    expect(applyMapping(rows, m).rows[0].amount_cents).toBe(-5_500);
  });
});

describe("SHA-256 duplicate detection", () => {
  const coffee = { posted_date: "2026-11-02", amount_cents: -550, description: "CAFE NERO" };

  it("gives two identical same-day purchases in one file different hashes", async () => {
    const [a, b] = await rowHashes(3, [coffee, { ...coffee }]);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives the same row the same hash on re-import, so it is skipped", async () => {
    const first = await rowHashes(3, [coffee, { ...coffee, amount_cents: -1_200 }]);
    const again = await rowHashes(3, [coffee, { ...coffee, amount_cents: -1_200 }]);
    expect(again).toEqual(first);
  });

  it("ignores case and spacing in descriptions but not the account", async () => {
    const [a] = await rowHashes(3, [coffee]);
    const [b] = await rowHashes(3, [{ ...coffee, description: "  cafe   nero " }]);
    const [c] = await rowHashes(4, [coffee]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("builds the documented canonical key", () => {
    expect(rowHashKeys(3, [coffee, coffee])).toEqual(["3|2026-11-02|-550|cafe nero|1", "3|2026-11-02|-550|cafe nero|2"]);
  });
});

describe("merchant rules", () => {
  const rule = (id: number, pattern: string, over: Partial<MerchantRule> = {}): MerchantRule =>
    ({ id, pattern, match_type: "contains", priority: 100, merchant_name: null, category_id: null, txn_type: null, ...over });
  const rules = [
    rule(1, "woolworths", { merchant_name: "Woolworths", category_id: 10 }),
    rule(2, "transfer to offset", { txn_type: "sweep", priority: 10 }),
    rule(3, "^uber \\*trip", { match_type: "regex", category_id: 30 }),
  ];
  it("applies keyword, priority and regex rules", () => {
    expect(applyRules("WOOLWORTHS 1234 BONDI", -14_230, rules)).toMatchObject({ merchant: "Woolworths", category_id: 10, type: "expense" });
    expect(applyRules("Transfer to Offset 1234", -435_000, rules)).toMatchObject({ type: "sweep" });
    expect(applyRules("UBER *TRIP SYDNEY", -2_340, rules)).toMatchObject({ category_id: 30 });
  });
  it("treats money back from a shop as a refund", () => {
    expect(applyRules("WOOLWORTHS REFUND", 1_000, rules).type).toBe("refund");
  });
  it("falls back to income/expense with a cleaned merchant name", () => {
    expect(applyRules("SOME SHOP 5521 PARRAMATTA NS AUS Card xx1234", -900, rules)).toMatchObject({ type: "expense", category_id: null, merchant: "Some Shop Parramatta" });
  });
});
