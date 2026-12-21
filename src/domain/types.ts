// Row shapes shared by the server (SQLite) and the client. Field names match the
// database columns exactly (snake_case) so no mapping layer is needed.
// Money is always integer cents. Dates are ISO "YYYY-MM-DD" strings internally and
// shown to the user as DD/MM/YYYY.

export type AccountKind = "home_loan" | "offset" | "everyday" | "savings" | "credit_card";
export type Frequency = "weekly" | "fortnightly" | "monthly" | "quarterly" | "annual";
export type PayFrequency = "weekly" | "fortnightly" | "monthly";
export type AllowanceFrequency = "weekly" | "fortnightly";
export type RolloverMode = "none" | "carry" | "carry_capped" | "carry_deficit";
export type TxnType =
  | "expense"
  | "income"
  | "sweep"
  | "internal_transfer"
  | "loan_repayment"
  | "interest"
  | "fee"
  | "refund";

export const TXN_TYPES: TxnType[] = [
  "expense", "income", "sweep", "internal_transfer", "loan_repayment", "interest", "fee", "refund",
];

export interface Account {
  id: number;
  name: string;
  kind: AccountKind;
  institution: string | null;
  opening_balance_cents: number; // home_loan: amount owed (positive)
  opening_date: string;
  is_active: number;
}

export interface Loan {
  account_id: number;
  original_principal_cents: number;
  term_months: number;
  start_date: string;
  min_repayment_cents: number;
  repayment_frequency: PayFrequency;
  interest_charge_day: number;
  offset_account_id: number | null;
  scheduled_balance_cents: number | null;
}

export interface LoanRate {
  id: number;
  loan_account_id: number;
  effective_date: string;
  annual_rate_bps: number;
}

export interface PaySchedule {
  id: number;
  name: string;
  net_amount_cents: number;
  frequency: PayFrequency;
  anchor_date: string;
  deposit_account_id: number;
  sweep_target_account_id: number;
  sweep_pct: number;
}

export interface Category {
  id: number;
  name: string;
  allowance_id: number | null;
}

export interface Allowance {
  id: number;
  name: string;
  amount_cents: number;
  frequency: AllowanceFrequency;
  rollover: RolloverMode;
  rollover_cap_cents: number | null;
  active_from: string;
  active_to: string | null;
}

export interface Bill {
  id: number;
  name: string;
  amount_cents: number;
  frequency: Frequency;
  next_due_date: string;
  pay_from_account_id: number | null;
  category_id: number | null;
  match_pattern: string | null;
  is_variable: number;
  is_active: number;
}

export interface CsvProfile {
  id: number;
  name: string;
  has_header: number;
  date_col: number;
  description_col: number;
  amount_col: number | null;
  debit_col: number | null;
  credit_col: number | null;
  balance_col: number | null;
  date_format: string;
  invert_sign: number;
}

export interface ImportBatch {
  id: number;
  account_id: number;
  csv_profile_id: number | null;
  filename: string;
  file_sha256: string;
  imported_at: string;
  rows_total: number;
  rows_imported: number;
  rows_duplicate: number;
}

export interface MerchantRule {
  id: number;
  pattern: string;
  match_type: "contains" | "starts_with" | "regex";
  priority: number;
  merchant_name: string | null;
  category_id: number | null;
  txn_type: TxnType | null;
}

export interface Transaction {
  id: number;
  account_id: number;
  posted_date: string;
  description: string;
  merchant: string | null;
  amount_cents: number; // signed: + money into the account, - money out
  type: TxnType;
  category_id: number | null;
  bill_id: number | null;
  transfer_pair_id: number | null;
  leakage_ack: number;
  row_hash: string;
  import_batch_id: number | null;
  note: string | null;
  created_at: string;
}

/** Everything the client needs, returned by GET /api/state. */
export interface AppState {
  settings: Record<string, string>;
  accounts: Account[];
  loans: Loan[];
  loan_rates: LoanRate[];
  pay_schedules: PaySchedule[];
  categories: Category[];
  allowances: Allowance[];
  bills: Bill[];
  csv_profiles: CsvProfile[];
  import_batches: ImportBatch[];
  merchant_rules: MerchantRule[];
  transactions: Transaction[];
}
