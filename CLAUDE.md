# Money Mentor Budget

Local-first personal cash-flow and debt-elimination app: a home loan with an offset,
100% of pay swept against the loan on payday, fixed allowances drawn back down each
pay cycle, leakage tracking, a daily-interest engine, a payoff simulator, a recurring
bills calendar and an Australian bank CSV importer.

- **Stack:** TypeScript, Vite 8 + React 19 (front end), Hono 5 on Node (local API),
  SQLite via Node's built-in `node:sqlite` (no native add-on to compile), Recharts,
  Vitest.
- **Locale:** AUD; every date the user sees or types is `DD/MM/YYYY`.
- **Target:** Windows 11, PowerShell. Node **22.13 or newer** (Node 24/26 LTS recommended).
- **Privacy:** the API listens on `127.0.0.1` only. Data never leaves the machine.

## Windows dev commands (PowerShell)

Run these from the project folder, e.g. `cd C:\Projects\money-mentor-budget`.

| Task | Command |
|---|---|
| Install dependencies (first time, and after pulling changes) | `npm install` |
| Run the app in development (API + Vite, hot reload) | `npm run dev`, then open http://localhost:5173 |
| Run the unit and integration tests | `npm test` |
| Tests in watch mode | `npm run test:watch` |
| Type-check everything | `npm run typecheck` |
| Production build + run (single server on :5174) | `npm run preview`, then open http://localhost:5174 |
| Run an existing build | `npm start` |
| Apply new migrations only | `npm run db:migrate` |
| Load sample data into an empty database | `npm run db:seed` |
| **Wipe the database** and reload sample data | `npm run db:reset` |

Stop the dev servers with `Ctrl+C` in the PowerShell window.

The first `npm run dev` creates `data\sweep.db` and loads two months of sample data
ending today. Set `$env:MMB_NO_SEED = "1"` before starting to begin with an empty
database instead.

### Windows troubleshooting

- **`npm : File ...\npm.ps1 cannot be loaded because running scripts is disabled`**
  (Windows PowerShell 5.1): run once
  `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`, or call
  `npm.cmd` instead of `npm`.
- **Port already in use:** find the process with
  `Get-NetTCPConnection -LocalPort 5174 | Select-Object OwningProcess`, then
  `Stop-Process -Id <id>`. Or change ports: `$env:API_PORT = "5180"; npm run dev`
  (Vite proxies to whatever `API_PORT` is set to).
- **`db:reset` says the database is in use:** stop `npm run dev` first (Windows locks
  open files).
- **`node:sqlite` not found:** Node is too old. `node --version` must be 22.13+.
- **"Can't reach the local server" banner:** the API half of `npm run dev` crashed
  or was stopped. Check the `[api]` lines in the terminal.

### Environment variables (all optional)

| Variable | Default | Purpose |
|---|---|---|
| `API_PORT` | `5174` | Local API port (Vite proxies `/api` to it) |
| `MMB_DATA_DIR` | `.\data` | Folder for the database, backups and sample CSV |
| `MMB_DB_PATH` | `<data dir>\sweep.db` | Database file |
| `MMB_NO_SEED` | unset | `1` = don't auto-load sample data into a new database |

## Folder structure

```
money-mentor-budget/
├─ CLAUDE.md                     this file
├─ index.html  vite.config.ts  vitest.config.ts  tsconfig.json  package.json
├─ data/                         sweep.db, backups\, sample-everyday-import.csv (gitignored)
├─ server/
│  ├─ index.ts                   Hono API on 127.0.0.1; also serves dist/ with --serve-dist
│  ├─ db/
│  │  ├─ connection.ts           open DB, run migrations, tx/insert/all/get helpers
│  │  ├─ migrations/001_init.sql schema (see below)
│  │  ├─ seed.ts                 two months of Australian sample data, transfer pairing
│  │  └─ cli.ts                  db:migrate / db:seed / db:reset
│  └─ routes/
│     ├─ crud.ts                 whitelisted create/update/delete per table
│     ├─ importer.ts             CSV preview + commit, undo import
│     └─ backup.ts               JSON / CSV export, .db snapshot, JSON restore
├─ src/
│  ├─ domain/                    pure TypeScript, no I/O; everything here is unit-tested
│  │  ├─ types.ts                row types (match the DB columns exactly)
│  │  ├─ money.ts  dates.ts      cents and DD/MM/YYYY parsing/formatting
│  │  ├─ payCycles.ts            pay cycles derived from an anchor payday
│  │  ├─ interest.ts             daily interest, loan simulation, interest saved
│  │  ├─ sweep.ts                payday sweep legs, spending exclusions, balances
│  │  ├─ allowances.ts           allowance periods, rollovers, leakage
│  │  ├─ bills.ts                bill occurrences, cash needed per pay cycle
│  │  ├─ payoff.ts               payoff simulator vs standard 30-year loan
│  │  ├─ derived.ts              dashboard figures computed from AppState
│  │  └─ csv/                    parse.ts, mapping.ts, hash.ts, rules.ts
│  ├─ api/client.ts              fetch wrapper for /api
│  ├─ ui.tsx                     app context, inputs, EditableTable
│  ├─ App.tsx  main.tsx  styles.css
│  └─ pages/                     Dashboard, LoanSweep, Allowances, Simulator, Bills,
│                                Import, Transactions, Settings
└─ tests/                        interest, sweep, allowances, csv, payoff-bills, db-seed
```

## Conventions (follow these when changing code)

- **Money is integer cents** everywhere (DB, domain, API). Convert to dollars only for
  display (`formatAUD`) and parse user input with `parseMoneyToCents`. Never store floats.
- **Interest rates are integer basis points**: 6.14% is stored as `614`.
- **Dates are ISO `YYYY-MM-DD` strings** internally, with no time or timezone. Display
  with `formatAuDate`, parse user and bank input with `parseAuDate` (day first; it
  rejects impossible dates like 31/02). "Today" is `todayIso()` (local time, not UTC).
- **Transaction amounts are signed from the account's point of view**: + into the
  account, − out. A home loan's `opening_balance_cents` is the amount owed (positive),
  so a repayment (+ into the loan) lowers what's owed.
- **Derived figures are never stored.** Balances, pay cycles, allowance periods,
  rollovers, leakage and interest saved are recomputed from transactions
  (`src/domain/derived.ts`).
- Domain logic goes in `src/domain` with tests in `tests/`. Pages only display it.
- Schema changes: add `server/db/migrations/00N_description.sql`. Migrations run
  automatically on server start and are recorded in `schema_migrations`. Never edit
  an applied migration.

## Money rules

### Daily interest (`src/domain/interest.ts`)
`daily interest = max(0, loan owed − offset balance) × annual rate ÷ 365`, accrued on
each day's closing balances, unrounded. It is capitalised (charged to the loan,
rounded to the cent) on `loans.interest_charge_day`. A day past month end means the
last day of that month. Rate changes apply from `loan_rates.effective_date`. A
negative offset balance never adds interest. Divide by 365 even in leap years, as most
Australian lenders do.

### Interest saved to date
Simulate the same days twice:
- **actual:** the real loan and offset balances;
- **baseline:** no offset, and no sweep/internal-transfer payments into the loan (as if
  pay had sat in a 0% everyday account).

Minimum repayments happen in both. Saved = baseline interest − actual interest
(charged + accrued-but-not-yet-charged). Interest accrued before the first tracked day
is estimated from the opening balances, so the first monthly charge is a full month.

### Sweep and spending (`src/domain/sweep.ts`)
- Spending = `expense` + `fee` − `refund`.
- `sweep`, `internal_transfer`, `loan_repayment`, `interest` and `income` are never
  spending.
- Equal and opposite same-day sweeps/transfers between two accounts are linked through
  `transfer_pair_id`.

### Allowances (`src/domain/allowances.ts`)
Weekly or fortnightly periods are anchored on the pay schedule's `anchor_date`.
Spending in categories whose `categories.allowance_id` points at an allowance draws it
down. At the end of each period, the rollover mode decides what carries forward:

| Mode | What carries forward |
|---|---|
| `none` | Nothing: each period starts fresh |
| `carry` | Surplus and overspend |
| `carry_capped` | Surplus up to `rollover_cap_cents`; overspend in full |
| `carry_deficit` | Overspend only; surplus goes back to the loan |

**Remaining this pay cycle** = what's left in the current period + the base amount of
each further period starting before the next payday. Under `none`, an overspend is
forgiven when a new period starts within the cycle.

### Leakage
A spending transaction counts as leakage unless `leakage_ack = 1` or it is a refund.
It leaks when it:
- came straight out of the offset or home loan, or
- is uncategorised, or
- is in a category with no allowance and isn't linked to a bill.

The leakage table (`src/pages/LeakageTable.tsx`) sorts by any column and can group
similar items (`groupLeaks`: by the rule's merchant name, else the cleaned description).
Changing a group's category, or marking it as a transfer between your own accounts,
updates every item and (optionally) saves a `contains` merchant rule, priority 50, using
the shared start of the descriptions (`sharedPattern`).

### CSV duplicates (`src/domain/csv/hash.ts`)
Each row gets `row_hash = SHA-256("account_id|posted_date|amount_cents|lowercased
single-spaced description|occurrence")`. The occurrence number (1, 2, …) counts
identical rows within one file, so two real $5.50 coffees on the same day both
import, while re-importing the same or an overlapping statement is skipped. A
`UNIQUE` constraint on `transactions.row_hash` backs this up.

### Payoff simulator (`src/domain/payoff.ts`)
Runs month by month, with interest on (balance − offset) for the actual days in each
month ÷ 365.
- **Baseline:** the standard 30-year P&I repayment on today's balance.
- **Strategy:** the loan's minimum repayment plus the monthly surplus, either paid in
  or parked in the offset.

The starting surplus = pay − allowances − bills (unless a Bills allowance already
covers them) − minimum repayment.

## Database schema

SQLite. Source of truth: `server/db/migrations/001_init.sql`.
`PRAGMA foreign_keys = ON` and WAL journal mode are used.

| Table | Purpose | Key columns |
|---|---|---|
| `schema_migrations` | Applied migrations | `version` PK, `applied_at` |
| `settings` | Key/value app settings | `key` PK, `value` |
| `accounts` | Home loan, offset, everyday, savings, credit card | `id`, `name`, `kind` (`home_loan`/`offset`/`everyday`/`savings`/`credit_card`), `institution`, `opening_balance_cents` (loan: owed), `opening_date`, `is_active` |
| `loans` | 1:1 details for a `home_loan` account | `account_id` PK→accounts, `original_principal_cents`, `term_months`, `start_date`, `min_repayment_cents`, `repayment_frequency`, `interest_charge_day` (1–31), `offset_account_id`→accounts, `scheduled_balance_cents` (Available redraw = scheduled − actual) |
| `loan_rates` | Rate history | `id`, `loan_account_id`→loans, `effective_date`, `annual_rate_bps`; UNIQUE(loan, date) |
| `pay_schedules` | Pay and sweep | `id`, `name`, `net_amount_cents`, `frequency` (`weekly`/`fortnightly`/`monthly`), `anchor_date` (any real payday), `deposit_account_id`, `sweep_target_account_id`, `sweep_pct` (0–100) |
| `allowances` | Controlled drawdowns | `id`, `name`, `amount_cents`, `frequency` (`weekly`/`fortnightly`), `rollover` (`none`/`carry`/`carry_capped`/`carry_deficit`), `rollover_cap_cents`, `active_from`, `active_to` |
| `categories` | Spending categories | `id`, `name` UNIQUE, `allowance_id`→allowances (null = no allowance, so leakage) |
| `bills` | Recurring bills | `id`, `name`, `amount_cents`, `frequency` (`weekly`/`fortnightly`/`monthly`/`quarterly`/`annual`), `next_due_date`, `pay_from_account_id`, `category_id`, `match_pattern` (links imported payments), `is_variable`, `is_active` |
| `csv_profiles` | Saved column mappings per bank | `id`, `name` UNIQUE, `has_header`, `date_col`, `description_col`, `amount_col` or `debit_col`+`credit_col`, `balance_col`, `date_format`, `invert_sign` |
| `import_batches` | One row per CSV import | `id`, `account_id`, `csv_profile_id`, `filename`, `file_sha256`, `imported_at`, `rows_total`, `rows_imported`, `rows_duplicate` |
| `merchant_rules` | Keyword → merchant/category/type | `id`, `pattern`, `match_type` (`contains`/`starts_with`/`regex`), `priority` (lower first), `merchant_name`, `category_id`, `txn_type` |
| `transactions` | Every money movement | `id`, `account_id`, `posted_date`, `description`, `merchant`, `amount_cents` (signed), `type` (`expense`/`income`/`sweep`/`internal_transfer`/`loan_repayment`/`interest`/`fee`/`refund`), `category_id`, `bill_id`, `transfer_pair_id`→transactions, `leakage_ack`, `row_hash` UNIQUE, `import_batch_id`, `note`, `created_at` |

Indexes: `transactions(account_id, posted_date)`, `transactions(type, posted_date)`,
`transactions(category_id)`.

## API (all under `/api`, JSON)

| Method & path | Purpose |
|---|---|
| `GET /state` | Every table, for the client (`AppState`) |
| `POST /:table` · `PUT /:table/:id` · `DELETE /:table/:id` | CRUD with column whitelist (`server/routes/crud.ts`) |
| `PUT /settings/:key` | Upsert a setting |
| `POST /import/preview` | Parse and map a CSV, flag duplicates; saves nothing |
| `POST /import/commit` | Insert new rows, optionally save the mapping as a profile |
| `DELETE /import/batches/:id` | Undo an import |
| `GET /backup/json` · `GET /backup/csv` | Download a backup |
| `POST /backup/snapshot` | Write `.db` + JSON + CSV copies into `data\backups` |
| `POST /backup/restore` | Replace all data from a JSON backup |
| `POST /transactions/bulk` | `{ids, category_id?, type?, leakage_ack?}`: change many transactions at once (leakage "apply to all") |
| `POST /rules/reapply` | Re-run merchant rules over existing transactions |
| `POST /admin/clear-data` | Remove accounts, transactions, bills, allowances, pay (keeps categories, rules, CSV layouts) |

## Tests

`npm test` runs Vitest over `tests/`:
- `interest.test.ts`: daily interest maths, offset, rate changes, capitalisation,
  interest saved.
- `sweep.test.ts`: spending exclusions, payday sweep legs, balances, transfer pairing.
- `allowances.test.ts`: every rollover mode, remaining this pay cycle, leakage.
- `csv.test.ts`: DD/MM/YYYY parsing, money formats, column detection for
  CommBank/Westpac layouts, SHA-256 duplicate detection, merchant rules.
- `payoff-bills.test.ts`: 30-year baseline, sweep payoff, pay cycles, bill
  occurrences and cash per cycle.
- `db-seed.test.ts`: migration + seed in an in-memory DB; the dashboard's interest
  must equal the interest charged in the seed data.
