// SQLite through Node's built-in node:sqlite module: no native add-on to compile
// on Windows. Needs Node 22.13+ (Node 24/26 recommended).

import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const here = dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = resolve(here, "..", "..");
export const DATA_DIR = resolve(process.env.MMB_DATA_DIR ?? join(PROJECT_ROOT, "data"));
export const DB_PATH = resolve(process.env.MMB_DB_PATH ?? join(DATA_DIR, "sweep.db"));
export const BACKUP_DIR = join(DATA_DIR, "backups");

export type DB = DatabaseSync;

export function openDb(path = DB_PATH): DB {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  return db;
}

/** Apply any migrations in server/db/migrations not yet recorded. Returns the versions applied. */
export function migrate(db: DB): number[] {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set((db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version));
  const dir = join(here, "migrations");
  const files = readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
  const applied: number[] = [];
  for (const f of files) {
    const version = Number(f.split("_")[0]);
    if (done.has(version)) continue;
    tx(db, () => {
      db.exec(readFileSync(join(dir, f), "utf8"));
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(version, new Date().toISOString());
    });
    applied.push(version);
  }
  return applied;
}

/** Run fn inside a transaction, rolling back on error. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

type Param = string | number | null;
/** Insert a row object into a table; returns the new id. */
export function insert(db: DB, table: string, row: Record<string, Param>): number {
  const cols = Object.keys(row);
  const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  const r = db.prepare(sql).run(...cols.map((c) => row[c]));
  return Number(r.lastInsertRowid);
}

export function all<T>(db: DB, sql: string, ...params: Param[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}
export function get<T>(db: DB, sql: string, ...params: Param[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

/** True only for a database that has never been used: no settings saved yet.
 *  "Clear data" keeps settings, so a cleared database is not re-seeded. */
export function isNewDatabase(db: DB): boolean {
  return all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM settings")[0].n === 0;
}
