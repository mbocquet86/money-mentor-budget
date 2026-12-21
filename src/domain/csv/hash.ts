// Duplicate detection for imported rows.
//
// Each row gets a SHA-256 of a canonical key:
//   account_id | posted_date | amount_cents | normalised description | occurrence
// "occurrence" counts identical rows (same account, date, amount and description)
// within one file: the first is #1, the second #2. Two genuine $5.50 coffees on
// the same day therefore get different hashes, while importing the same
// statement again, or an overlapping one, produces the same hashes and is skipped.

export function normaliseDescription(desc: string): string {
  return desc.toLowerCase().replace(/\s+/g, " ").trim();
}

export interface HashableRow { posted_date: string; amount_cents: number; description: string; }

/** Canonical keys, in row order. Hash these with SHA-256. */
export function rowHashKeys(accountId: number, rows: HashableRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = `${accountId}|${r.posted_date}|${r.amount_cents}|${normaliseDescription(r.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}|${n}`;
  });
}

/** SHA-256 hex using the Web Crypto API (available in browsers and Node 20+). */
export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function rowHashes(accountId: number, rows: HashableRow[]): Promise<string[]> {
  return Promise.all(rowHashKeys(accountId, rows).map(sha256Hex));
}
