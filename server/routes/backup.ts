// Backups: JSON of every table, CSV of transactions, a SQLite file snapshot, and
// restore from a JSON backup.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { toCsv } from "../../src/domain/csv/parse.ts";
import { formatAuDate } from "../../src/domain/dates.ts";
import { BACKUP_DIR, all, tx, type DB } from "../db/connection.ts";
import { BadRequest } from "./crud.ts";

/** Insert order respects foreign keys; delete in reverse. */
export const TABLE_ORDER = [
  "settings", "accounts", "loans", "loan_rates", "pay_schedules", "allowances", "categories", "bills",
  "csv_profiles", "import_batches", "merchant_rules", "transactions",
] as const;

export function exportJson(db: DB) {
  const tables: Record<string, unknown[]> = {};
  for (const t of TABLE_ORDER) tables[t] = all(db, `SELECT * FROM ${t}`);
  const version = all<{ v: number }>(db, "SELECT MAX(version) AS v FROM schema_migrations")[0].v;
  return { app: "money-mentor-budget", schema_version: version, exported_at: new Date().toISOString(), tables };
}

export function transactionsCsv(db: DB): string {
  const rows = all<Record<string, string | number | null>>(db, `
    SELECT t.posted_date, a.name AS account, t.description, t.merchant, t.amount_cents, t.type, c.name AS category, b.name AS bill, t.note
    FROM transactions t JOIN accounts a ON a.id = t.account_id
    LEFT JOIN categories c ON c.id = t.category_id LEFT JOIN bills b ON b.id = t.bill_id
    ORDER BY t.posted_date, t.id`);
  return toCsv([
    ["Date", "Account", "Description", "Merchant", "Amount", "Type", "Category", "Bill", "Note"],
    ...rows.map((r) => [formatAuDate(String(r.posted_date)), r.account, r.description, r.merchant, (Number(r.amount_cents) / 100).toFixed(2), r.type, r.category, r.bill, r.note]),
  ]);
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

export function restoreJson(db: DB, data: unknown) {
  const d = data as { app?: string; tables?: Record<string, Record<string, unknown>[]> };
  if (d?.app !== "money-mentor-budget" || !d.tables) throw new BadRequest("That file is not a Money Mentor Budget backup");
  tx(db, () => {
    db.exec("PRAGMA defer_foreign_keys = ON");
    for (const t of [...TABLE_ORDER].reverse()) db.exec(`DELETE FROM ${t}`);
    for (const t of TABLE_ORDER) {
      for (const row of d.tables![t] ?? []) {
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO ${t} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
          .run(...cols.map((k) => row[k] as string | number | null));
      }
    }
  });
}

export function backupRoutes(db: DB) {
  const app = new Hono();

  app.get("/json", (c) => {
    c.header("Content-Disposition", `attachment; filename="money-mentor-backup-${stamp()}.json"`);
    return c.json(exportJson(db));
  });

  app.get("/csv", (c) => {
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="transactions-${stamp()}.csv"`);
    return c.body(transactionsCsv(db));
  });

  /** One click: write a .db snapshot, a JSON and a CSV into data/backups. */
  app.post("/snapshot", (c) => {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const s = stamp();
    const dbFile = join(BACKUP_DIR, `sweep-${s}.db`);
    db.prepare("VACUUM INTO ?").run(dbFile);
    const jsonFile = join(BACKUP_DIR, `backup-${s}.json`);
    writeFileSync(jsonFile, JSON.stringify(exportJson(db), null, 2));
    const csvFile = join(BACKUP_DIR, `transactions-${s}.csv`);
    writeFileSync(csvFile, transactionsCsv(db));
    return c.json({ folder: BACKUP_DIR, files: [dbFile, jsonFile, csvFile] });
  });

  app.post("/restore", async (c) => {
    restoreJson(db, await c.req.json());
    return c.json({ restored: true });
  });

  return app;
}
