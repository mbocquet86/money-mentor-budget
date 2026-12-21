// Money helpers. All amounts are integer cents; never store floats.

const AUD = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const AUD0 = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });

/** 123456 -> "$1,234.56" (negative shows as "-$1,234.56"). */
export function formatAUD(cents: number, wholeDollars = false): string {
  return (wholeDollars ? AUD0 : AUD).format(cents / 100);
}

/**
 * Parse a money string as written in Australian bank exports into cents.
 * Handles "$1,234.56", "-12.50", "(12.50)", "12.50 DR", "12.50 CR", "+3,120.55".
 * Returns null when there is no number.
 */
export function parseMoneyToCents(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? Math.round(input * 100) : null;
  const s = input.trim();
  if (!s || !/\d/.test(s)) return null;
  let negative = /^\(.*\)$/.test(s) || /^-|^\$-|-\$|\s-|-$/.test(s) || /\bDR\b/i.test(s);
  if (/\bCR\b/i.test(s)) negative = false;
  const digits = s.replace(/[^0-9.]/g, "");
  if (!digits || (digits.match(/\./g) ?? []).length > 1) return null;
  const [whole, frac = ""] = digits.split(".");
  const cents = Number(whole || "0") * 100 + Number((frac + "00").slice(0, 2));
  if (!Number.isFinite(cents)) return null;
  return negative ? -cents : cents;
}

/** Basis points to a percentage string: 614 -> "6.14%". */
export function formatRate(bps: number): string {
  return (bps / 100).toFixed(2) + "%";
}

/** Rounds half away from zero, to whole cents. */
export function roundCents(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}
