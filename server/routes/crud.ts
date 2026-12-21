// Generic create/update/delete for the settings-type tables, with a column
// whitelist per table. Values are checked for type and ISO dates here; enums and
// foreign keys are enforced by SQLite CHECK and FOREIGN KEY constraints.

import { Hono } from "hono";
import { isValidIso } from "../../src/domain/dates.ts";
import { get, insert, type DB } from "../db/connection.ts";

type ColType = "text" | "int" | "date" | "date?" | "text?" | "int?";

const TABLES: Record<string, { pk: string; cols: Record<string, ColType> }> = {
  accounts: { pk: "id", cols: { name: "text", kind: "text", institution: "text?", opening_balance_cents: "int", opening_date: "date", is_active: "int" } },
  loans: { pk: "account_id", cols: { account_id: "int", original_principal_cents: "int", term_months: "int", start_date: "date", min_repayment_cents: "int", repayment_frequency: "text", interest_charge_day: "int", offset_account_id: "int?", scheduled_balance_cents: "int?" } },
  loan_rates: { pk: "id", cols: { loan_account_id: "int", effective_date: "date", annual_rate_bps: "int" } },
  pay_schedules: { pk: "id", cols: { name: "text", net_amount_cents: "int", frequency: "text", anchor_date: "date", deposit_account_id: "int", sweep_target_account_id: "int", sweep_pct: "int" } },
  allowances: { pk: "id", cols: { name: "text", amount_cents: "int", frequency: "text", rollover: "text", rollover_cap_cents: "int?", active_from: "date", active_to: "date?" } },
  categories: { pk: "id", cols: { name: "text", allowance_id: "int?" } },
  bills: { pk: "id", cols: { name: "text", amount_cents: "int", frequency: "text", next_due_date: "date", pay_from_account_id: "int?", category_id: "int?", match_pattern: "text?", is_variable: "int", is_active: "int" } },
  csv_profiles: { pk: "id", cols: { name: "text", has_header: "int", date_col: "int", description_col: "int", amount_col: "int?", debit_col: "int?", credit_col: "int?", balance_col: "int?", date_format: "text", invert_sign: "int" } },
  merchant_rules: { pk: "id", cols: { pattern: "text", match_type: "text", priority: "int", merchant_name: "text?", category_id: "int?", txn_type: "text?" } },
  transactions: { pk: "id", cols: { posted_date: "date", description: "text", merchant: "text?", amount_cents: "int", type: "text", category_id: "int?", bill_id: "int?", leakage_ack: "int", note: "text?" } },
};

export class BadRequest extends Error {}

function clean(table: string, body: Record<string, unknown>, partial: boolean): Record<string, string | number | null> {
  const spec = TABLES[table].cols;
  const out: Record<string, string | number | null> = {};
  for (const [col, type] of Object.entries(spec)) {
    if (!(col in body)) {
      if (!partial && !type.endsWith("?") && !(table === "transactions")) throw new BadRequest(`${col} is required`);
      continue;
    }
    let v = body[col];
    if (v === "" || v === undefined) v = null;
    if (v === null) {
      if (!type.endsWith("?")) throw new BadRequest(`${col} is required`);
      out[col] = null;
      continue;
    }
    const base = type.replace("?", "");
    if (base === "int") {
      const n = typeof v === "boolean" ? Number(v) : Number(v);
      if (!Number.isInteger(n)) throw new BadRequest(`${col} must be a whole number`);
      out[col] = n;
    } else if (base === "date") {
      if (typeof v !== "string" || !isValidIso(v)) throw new BadRequest(`${col} must be a valid date`);
      out[col] = v;
    } else {
      if (typeof v !== "string") throw new BadRequest(`${col} must be text`);
      const s = v.trim();
      if (!s && !type.endsWith("?")) throw new BadRequest(`${col} is required`);
      out[col] = s || null;
    }
  }
  return out;
}

export function crudRoutes(db: DB) {
  const app = new Hono();

  app.post("/:table", async (c) => {
    const table = c.req.param("table");
    if (!TABLES[table] || table === "transactions") return c.json({ error: "Unknown table" }, 404);
    const row = clean(table, await c.req.json(), false);
    const id = insert(db, table, row);
    const pk = TABLES[table].pk;
    return c.json(get(db, `SELECT * FROM ${table} WHERE ${pk} = ?`, pk === "id" ? id : (row[pk] as number)));
  });

  app.put("/:table/:id", async (c) => {
    const table = c.req.param("table");
    if (!TABLES[table]) return c.json({ error: "Unknown table" }, 404);
    const { pk } = TABLES[table];
    const row = clean(table, await c.req.json(), true);
    delete row[pk];
    const cols = Object.keys(row);
    if (!cols.length) throw new BadRequest("Nothing to update");
    const id = Number(c.req.param("id"));
    db.prepare(`UPDATE ${table} SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE ${pk} = ?`).run(...cols.map((k) => row[k]), id);
    const after = get(db, `SELECT * FROM ${table} WHERE ${pk} = ?`, id);
    return after ? c.json(after) : c.json({ error: "Not found" }, 404);
  });

  app.delete("/:table/:id", (c) => {
    const table = c.req.param("table");
    if (!TABLES[table]) return c.json({ error: "Unknown table" }, 404);
    const r = db.prepare(`DELETE FROM ${table} WHERE ${TABLES[table].pk} = ?`).run(Number(c.req.param("id")));
    return c.json({ deleted: Number(r.changes) });
  });

  return app;
}

export function upsertSetting(db: DB, key: string, value: string) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
