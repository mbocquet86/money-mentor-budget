// npm run db:migrate | db:seed | db:reset
import { existsSync, rmSync } from "node:fs";
import { DB_PATH, isNewDatabase, migrate, openDb } from "./connection.ts";
import { seed } from "./seed.ts";

const cmd = process.argv[2];

function run() {
  if (cmd === "reset") {
    try {
      for (const f of [DB_PATH, DB_PATH + "-wal", DB_PATH + "-shm"]) if (existsSync(f)) rmSync(f);
    } catch (e) {
      if (/EBUSY|EPERM/.test(String(e))) throw new Error("The database is in use. Stop `npm run dev` (Ctrl+C) first, then run `npm run db:reset` again.");
      throw e;
    }
    console.log(`Deleted ${DB_PATH}`);
  }
  const db = openDb();
  const applied = migrate(db);
  console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Schema up to date.");
  if (cmd === "seed" || cmd === "reset") {
    if (!isNewDatabase(db)) {
      db.close();
      throw new Error("This database already has data, so sample data wasn't loaded. To start over with sample data, stop `npm run dev` and run `npm run db:reset` (this deletes everything in it).");
    }
    const r = seed(db);
    console.log(`Seeded ${r.transactions} sample transactions.`);
    console.log(`Sample CSV to try the importer: ${r.samplePath}`);
  }
  db.close();
}

if (!["migrate", "seed", "reset"].includes(cmd)) {
  console.error("Usage: tsx server/db/cli.ts migrate|seed|reset");
  process.exit(1);
}
try { run(); } catch (e) { console.error((e as Error).message); process.exit(1); }
