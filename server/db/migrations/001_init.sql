-- Money Mentor Budget: initial schema.
-- Money is INTEGER cents. Rates are INTEGER basis points (6.14% = 614).
-- Dates are TEXT 'YYYY-MM-DD' (shown to the user as DD/MM/YYYY).

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE accounts (
  id                    INTEGER PRIMARY KEY,
  name                  TEXT NOT NULL,
  kind                  TEXT NOT NULL CHECK (kind IN ('home_loan','offset','everyday','savings','credit_card')),
  institution           TEXT,
  opening_balance_cents INTEGER NOT NULL DEFAULT 0,   -- home_loan: amount OWED, positive
  opening_date          TEXT NOT NULL,
  is_active             INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE loans (
  account_id               INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  original_principal_cents INTEGER NOT NULL,
  term_months              INTEGER NOT NULL DEFAULT 360,
  start_date               TEXT NOT NULL,
  min_repayment_cents      INTEGER NOT NULL,
  repayment_frequency      TEXT NOT NULL DEFAULT 'monthly' CHECK (repayment_frequency IN ('weekly','fortnightly','monthly')),
  interest_charge_day      INTEGER NOT NULL DEFAULT 1 CHECK (interest_charge_day BETWEEN 1 AND 31),
  offset_account_id        INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  scheduled_balance_cents  INTEGER          -- lender's scheduled balance; Available redraw = scheduled - actual
);

CREATE TABLE loan_rates (
  id              INTEGER PRIMARY KEY,
  loan_account_id INTEGER NOT NULL REFERENCES loans(account_id) ON DELETE CASCADE,
  effective_date  TEXT NOT NULL,
  annual_rate_bps INTEGER NOT NULL CHECK (annual_rate_bps >= 0),
  UNIQUE (loan_account_id, effective_date)
);

CREATE TABLE pay_schedules (
  id                      INTEGER PRIMARY KEY,
  name                    TEXT NOT NULL,
  net_amount_cents        INTEGER NOT NULL,
  frequency               TEXT NOT NULL CHECK (frequency IN ('weekly','fortnightly','monthly')),
  anchor_date             TEXT NOT NULL,     -- any real payday; pay cycles are derived from it
  deposit_account_id      INTEGER NOT NULL REFERENCES accounts(id),
  sweep_target_account_id INTEGER NOT NULL REFERENCES accounts(id),
  sweep_pct               INTEGER NOT NULL DEFAULT 100 CHECK (sweep_pct BETWEEN 0 AND 100)
);

CREATE TABLE allowances (
  id                 INTEGER PRIMARY KEY,
  name               TEXT NOT NULL,
  amount_cents       INTEGER NOT NULL CHECK (amount_cents >= 0),
  frequency          TEXT NOT NULL CHECK (frequency IN ('weekly','fortnightly')),
  rollover           TEXT NOT NULL DEFAULT 'none' CHECK (rollover IN ('none','carry','carry_capped','carry_deficit')),
  rollover_cap_cents INTEGER,
  active_from        TEXT NOT NULL,
  active_to          TEXT
);

CREATE TABLE categories (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  allowance_id INTEGER REFERENCES allowances(id) ON DELETE SET NULL  -- spending here draws this allowance
);

CREATE TABLE bills (
  id                  INTEGER PRIMARY KEY,
  name                TEXT NOT NULL,
  amount_cents        INTEGER NOT NULL,
  frequency           TEXT NOT NULL CHECK (frequency IN ('weekly','fortnightly','monthly','quarterly','annual')),
  next_due_date       TEXT NOT NULL,
  pay_from_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  category_id         INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  match_pattern       TEXT,                 -- links imported payments to this bill
  is_variable         INTEGER NOT NULL DEFAULT 0,
  is_active           INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE csv_profiles (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,
  has_header      INTEGER NOT NULL,
  date_col        INTEGER NOT NULL,
  description_col INTEGER NOT NULL,
  amount_col      INTEGER,
  debit_col       INTEGER,
  credit_col      INTEGER,
  balance_col     INTEGER,
  date_format     TEXT NOT NULL DEFAULT 'DD/MM/YYYY',
  invert_sign     INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE import_batches (
  id             INTEGER PRIMARY KEY,
  account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  csv_profile_id INTEGER REFERENCES csv_profiles(id) ON DELETE SET NULL,
  filename       TEXT NOT NULL,
  file_sha256    TEXT NOT NULL,
  imported_at    TEXT NOT NULL,
  rows_total     INTEGER NOT NULL,
  rows_imported  INTEGER NOT NULL,
  rows_duplicate INTEGER NOT NULL
);

CREATE TABLE merchant_rules (
  id            INTEGER PRIMARY KEY,
  pattern       TEXT NOT NULL,
  match_type    TEXT NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains','starts_with','regex')),
  priority      INTEGER NOT NULL DEFAULT 100,   -- lower runs first
  merchant_name TEXT,
  category_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  txn_type      TEXT CHECK (txn_type IN ('expense','income','sweep','internal_transfer','loan_repayment','interest','fee','refund'))
);

CREATE TABLE transactions (
  id               INTEGER PRIMARY KEY,
  account_id       INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  posted_date      TEXT NOT NULL,
  description      TEXT NOT NULL,
  merchant         TEXT,
  amount_cents     INTEGER NOT NULL,          -- + into the account, - out of it
  type             TEXT NOT NULL CHECK (type IN ('expense','income','sweep','internal_transfer','loan_repayment','interest','fee','refund')),
  category_id      INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  bill_id          INTEGER REFERENCES bills(id) ON DELETE SET NULL,
  transfer_pair_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
  leakage_ack      INTEGER NOT NULL DEFAULT 0,
  row_hash         TEXT NOT NULL UNIQUE,      -- SHA-256 duplicate guard
  import_batch_id  INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
  note             TEXT,
  created_at       TEXT NOT NULL
);
CREATE INDEX ix_txn_account_date ON transactions(account_id, posted_date);
CREATE INDEX ix_txn_type_date    ON transactions(type, posted_date);
CREATE INDEX ix_txn_category     ON transactions(category_id);
