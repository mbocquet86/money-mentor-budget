// Local API for Money Mentor Budget. Listens on 127.0.0.1 only, so nothing on
// your network can reach your financial data.
//
//   npm run dev     API on :5174 + Vite on :5173 (open http://localhost:5173)
//   npm start       API also serves the built app from dist/ on :5174

import { existsSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { DB_PATH, PROJECT_ROOT, all, isNewDatabase, migrate, openDb, tx } from "./db/connection.ts";
import { seed } from "./db/seed.ts";
import { backupRoutes, TABLE_ORDER } from "./routes/backup.ts";
import { BadRequest, crudRoutes, upsertSetting } from "./routes/crud.ts";
import { importRoutes } from "./routes/importer.ts";
import { TXN_TYPES } from "../src/domain/types.ts";

const PORT = Number(process.env.API_PORT ?? 5174);
const db = openDb();
migrate(db);
if (isNewDatabase(db) && process.env.MMB_NO_SEED !== "1") {
  const r = seed(db);
  console.log(`New database: loaded ${r.transactions} sample transactions. Sample CSV: ${r.samplePath}`);
}

const app = new Hono();

app.onError((err, c) => {
  if (err instanceof BadRequest) return c.json({ error: err.message }, 400);
  const msg = String((err as Error).message ?? err);
  if (/constraint|UNIQUE|CHECK|FOREIGN KEY/i.test(msg)) return c.json({ error: friendlyConstraint(msg) }, 400);
  console.error(err);
  return c.json({ error: "Something went wrong on the local server. See the terminal for details." }, 500);
});

function friendlyConstraint(msg: string): string {
  if (/FOREIGN KEY/i.test(msg)) return "That item is still used elsewhere (or refers to something that no longer exists).";
  if (/UNIQUE/i.test(msg)) return "That already exists.";
  if (/CHECK/i.test(msg)) return "One of the values isn't allowed.";
  return msg;
}

app.get("/api/state", (c) => {
  const state: Record<string, unknown> = {};
  for (const t of TABLE_ORDER) {
    if (t === "settings") continue;
    state[t] = all(db, `SELECT * FROM ${t} ${t === "transactions" ? "ORDER BY posted_date, id" : ""}`);
  }
  state.settings = Object.fromEntries(all<{ key: string; value: string }>(db, "SELECT key, value FROM settings").map((r) => [r.key, r.value]));
  return c.json(state);
});

app.put("/api/settings/:key", async (c) => {
  const { value } = (await c.req.json()) as { value: unknown };
  upsertSetting(db, c.req.param("key"), String(value));
  return c.json({ ok: true });
});

/** Re-run merchant rules over existing transactions the user has not edited by hand. */
app.post("/api/rules/reapply", async (c) => {
  const { applyRules } = await import("../src/domain/csv/rules.ts");
  const rules = all<import("../src/domain/types.ts").MerchantRule>(db, "SELECT * FROM merchant_rules");
  const txns = all<{ id: number; description: string; amount_cents: number; category_id: number | null; type: string }>(db, "SELECT id, description, amount_cents, category_id, type FROM transactions");
  const upd = db.prepare("UPDATE transactions SET category_id = ?, type = ?, merchant = ? WHERE id = ?");
  let changed = 0;
  tx(db, () => {
    for (const t of txns) {
      const r = applyRules(t.description, t.amount_cents, rules);
      if (r.rule_id === null) continue;
      if (r.category_id !== t.category_id || r.type !== t.type) { upd.run(r.category_id, r.type, r.merchant, t.id); changed++; }
    }
  });
  return c.json({ changed });
});

/** Update many transactions at once: recategorise or accept a whole group of leakage. */
app.post("/api/transactions/bulk", async (c) => {
  const body = (await c.req.json()) as { ids?: unknown; category_id?: unknown; leakage_ack?: unknown; type?: unknown };
  const ids = Array.isArray(body.ids) ? body.ids : [];
  if (!ids.length || !ids.every((n) => Number.isInteger(n) && (n as number) > 0)) throw new BadRequest("No transactions chosen");
  const sets: string[] = [];
  const vals: (number | string | null)[] = [];
  if ("category_id" in body) {
    const cat = body.category_id;
    if (cat !== null && !(Number.isInteger(cat) && all(db, "SELECT id FROM categories WHERE id = ?", cat as number).length)) throw new BadRequest("Unknown category");
    sets.push("category_id = ?"); vals.push(cat as number | null);
  }
  if ("leakage_ack" in body) {
    if (body.leakage_ack !== 0 && body.leakage_ack !== 1) throw new BadRequest("leakage_ack must be 0 or 1");
    sets.push("leakage_ack = ?"); vals.push(body.leakage_ack);
  }
  if ("type" in body) {
    if (!(TXN_TYPES as readonly unknown[]).includes(body.type)) throw new BadRequest("Unknown transaction type");
    sets.push("type = ?"); vals.push(body.type as string);
  }
  if (!sets.length) throw new BadRequest("Nothing to change");
  const stmt = db.prepare(`UPDATE transactions SET ${sets.join(", ")} WHERE id = ?`);
  let changed = 0;
  tx(db, () => { for (const id of ids as number[]) changed += Number(stmt.run(...vals, id).changes); });
  return c.json({ changed });
});

/** Remove all data but keep categories, rules and CSV profiles: start fresh with your own numbers. */
app.post("/api/admin/clear-data", (c) => {
  tx(db, () => {
    db.exec("PRAGMA defer_foreign_keys = ON");
    for (const t of ["transactions", "import_batches", "bills", "pay_schedules", "loan_rates", "loans", "accounts"]) db.exec(`DELETE FROM ${t}`);
    db.exec("UPDATE categories SET allowance_id = NULL; DELETE FROM allowances;");
    upsertSetting(db, "cleared_at", new Date().toISOString());
  });
  return c.json({ ok: true });
});

app.route("/api/import", importRoutes(db));
app.route("/api/backup", backupRoutes(db));
app.route("/api", crudRoutes(db));

if (process.argv.includes("--serve-dist")) {
  const dist = join(PROJECT_ROOT, "dist");
  if (!existsSync(dist)) {
    console.error("No dist/ folder. Run `npm run build` first.");
    process.exit(1);
  }
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", serveStatic({ path: "./dist/index.html" }));
}

serve({ fetch: app.fetch, port: PORT, hostname: "127.0.0.1" }, (info) => {
  console.log(`Money Mentor API on http://127.0.0.1:${info.port}  (database: ${DB_PATH})`);
  if (process.argv.includes("--serve-dist")) console.log(`Open http://localhost:${info.port}`);
});

export { app, db };
