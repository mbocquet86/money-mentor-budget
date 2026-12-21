// Bank CSV import: preview (nothing saved) then commit.
//
// Both steps re-parse the file on the server, so what is saved is exactly what
// the preview showed for the chosen mapping. Duplicates are detected by the
// SHA-256 row hash (see src/domain/csv/hash.ts) against everything already
// stored, and the UNIQUE constraint on transactions.row_hash backs that up.

import { createHash } from "node:crypto";
import { Hono } from "hono";
import { matchesBill } from "../../src/domain/bills.ts";
import { applyMapping, detectMapping, type ColumnMapping } from "../../src/domain/csv/mapping.ts";
import { parseCsv } from "../../src/domain/csv/parse.ts";
import { rowHashKeys } from "../../src/domain/csv/hash.ts";
import { applyRules } from "../../src/domain/csv/rules.ts";
import type { Bill, MerchantRule } from "../../src/domain/types.ts";
import { all, get, insert, tx, type DB } from "../db/connection.ts";
import { pairTransfers } from "../db/seed.ts";
import { BadRequest } from "./crud.ts";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

interface ImportBody {
  account_id: number;
  filename: string;
  text: string;
  mapping?: ColumnMapping;
  save_profile_name?: string;
}

function analyse(db: DB, body: ImportBody) {
  if (!get(db, "SELECT id FROM accounts WHERE id = ?", body.account_id)) throw new BadRequest("Choose an account to import into");
  if (!body.text?.trim()) throw new BadRequest("The file is empty");
  const raw = parseCsv(body.text);
  const detected = detectMapping(raw);
  const mapping = body.mapping ?? detected;
  const { rows, errors } = applyMapping(raw, mapping);
  const hashes = rowHashKeys(body.account_id, rows).map(sha256);
  const existing = new Set(
    hashes.length ? all<{ row_hash: string }>(db, `SELECT row_hash FROM transactions WHERE row_hash IN (${hashes.map(() => "?").join(",")})`, ...hashes).map((r) => r.row_hash) : [],
  );
  const rules = all<MerchantRule>(db, "SELECT * FROM merchant_rules");
  const bills = all<Bill>(db, "SELECT * FROM bills WHERE is_active = 1");
  const fileSha = sha256(body.text);
  const previous = get<{ imported_at: string }>(db, "SELECT imported_at FROM import_batches WHERE file_sha256 = ? AND account_id = ? ORDER BY id DESC LIMIT 1", fileSha, body.account_id);
  const out = rows.map((r, i) => {
    const rule = applyRules(r.description, r.amount_cents, rules);
    const bill = r.amount_cents < 0 ? bills.find((b) => matchesBill(r.description, b)) : undefined;
    return {
      ...r, row_hash: hashes[i], duplicate: existing.has(hashes[i]),
      merchant: rule.merchant, type: rule.type, category_id: rule.category_id ?? bill?.category_id ?? null, bill_id: bill?.id ?? null,
    };
  });
  return { raw_preview: raw.slice(0, 6), column_count: Math.max(0, ...raw.slice(0, 50).map((r) => r.length)), detected, mapping, rows: out, errors, file_sha256: fileSha, previously_imported_at: previous?.imported_at ?? null };
}

export function importRoutes(db: DB) {
  const app = new Hono();

  app.post("/preview", async (c) => c.json(analyse(db, await c.req.json())));

  app.post("/commit", async (c) => {
    const body: ImportBody = await c.req.json();
    const a = analyse(db, body);
    const fresh = a.rows.filter((r) => !r.duplicate);
    const now = new Date().toISOString();
    if (!fresh.length) return c.json({ batch_id: null, imported: 0, duplicates: a.rows.length, errors: a.errors.length, transfers_paired: 0 });
    const result = tx(db, () => {
      let profileId: number | null = null;
      if (body.save_profile_name?.trim()) {
        const m = a.mapping;
        const p = { name: body.save_profile_name.trim(), has_header: Number(m.has_header), date_col: m.date_col, description_col: m.description_col, amount_col: m.amount_col, debit_col: m.debit_col, credit_col: m.credit_col, balance_col: m.balance_col, date_format: "DD/MM/YYYY", invert_sign: Number(m.invert_sign) };
        const existing = get<{ id: number }>(db, "SELECT id FROM csv_profiles WHERE name = ?", p.name);
        if (existing) {
          db.prepare("UPDATE csv_profiles SET has_header=?, date_col=?, description_col=?, amount_col=?, debit_col=?, credit_col=?, balance_col=?, invert_sign=? WHERE id=?")
            .run(p.has_header, p.date_col, p.description_col, p.amount_col, p.debit_col, p.credit_col, p.balance_col, p.invert_sign, existing.id);
          profileId = existing.id;
        } else profileId = insert(db, "csv_profiles", p);
      }
      const batch = insert(db, "import_batches", {
        account_id: body.account_id, csv_profile_id: profileId, filename: body.filename || "import.csv", file_sha256: a.file_sha256,
        imported_at: now, rows_total: a.rows.length, rows_imported: fresh.length, rows_duplicate: a.rows.length - fresh.length,
      });
      const stmt = db.prepare(`INSERT OR IGNORE INTO transactions (account_id, posted_date, description, merchant, amount_cents, type, category_id, bill_id, leakage_ack, row_hash, import_batch_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`);
      let inserted = 0;
      for (const r of fresh) {
        inserted += Number(stmt.run(body.account_id, r.posted_date, r.description, r.merchant, r.amount_cents, r.type, r.category_id, r.bill_id, r.row_hash, batch, now).changes);
      }
      const paired = pairTransfers(db);
      return { batch_id: batch, imported: inserted, duplicates: a.rows.length - inserted, errors: a.errors.length, transfers_paired: paired };
    });
    return c.json(result);
  });

  /** Undo an import: delete the batch and the rows it created. */
  app.delete("/batches/:id", (c) => {
    const id = Number(c.req.param("id"));
    const r = tx(db, () => {
      const n = db.prepare("DELETE FROM transactions WHERE import_batch_id = ?").run(id).changes;
      db.prepare("DELETE FROM import_batches WHERE id = ?").run(id);
      return n;
    });
    return c.json({ deleted: Number(r) });
  });

  return app;
}
