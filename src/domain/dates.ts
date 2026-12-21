// Date helpers. Internally every date is an ISO calendar date "YYYY-MM-DD" with no
// time or timezone, so arithmetic is done in UTC on whole days and never drifts.
// The user always sees and types DD/MM/YYYY.

export type IsoDate = string;

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");

function toUtc(iso: IsoDate): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}
function fromUtc(ms: number): IsoDate {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function isValidIso(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Today in the computer's local timezone (Australia), not UTC. */
export function todayIso(now = new Date()): IsoDate {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "2026-12-21" -> "21/12/2026". */
export function formatAuDate(iso: IsoDate): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Parse an Australian bank date into ISO. Day comes first.
 * Accepts DD/MM/YYYY, D/M/YY, DD-MM-YYYY, DD.MM.YYYY, "21 Dec 2026", "21-Dec-26",
 * optionally followed by a time, plus ISO YYYY-MM-DD. Returns null for impossible
 * dates such as 31/02/2026.
 */
export function parseAuDate(input: string): IsoDate | null {
  // Some exports (e.g. ubank) put the time first: "12:02 20-12-26". Drop a leading time.
  const s = (input ?? "").trim().replace(/^\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?[\s,T]+/i, "");
  let m: RegExpExecArray | null;
  let y: number, mo: number, d: number;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(s))) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/.exec(s))) {
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else if ((m = /^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s-,]+(\d{2}|\d{4})\b/.exec(s))) {
    const idx = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (idx < 0) return null;
    [d, mo, y] = [Number(m[1]), idx + 1, Number(m[3])];
  } else return null;
  if (y < 100) y += 2000;
  const iso = `${y}-${pad(mo)}-${pad(d)}`;
  return isValidIso(iso) ? iso : null;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function addDays(iso: IsoDate, n: number): IsoDate {
  return fromUtc(toUtc(iso) + n * DAY_MS);
}

/** Whole days from a to b (b - a). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((toUtc(b) - toUtc(a)) / DAY_MS);
}

/**
 * Add calendar months, keeping the anchor day where possible and clamping to the
 * end of shorter months (31 Jan + 1 month = 28/29 Feb).
 */
export function addMonths(iso: IsoDate, n: number, anchorDay?: number): IsoDate {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = (total % 12) + 1;
  const day = Math.min(anchorDay ?? d, daysInMonth(ny, nm));
  return `${ny}-${pad(nm)}-${pad(day)}`;
}

export function minDate(a: IsoDate, b: IsoDate): IsoDate { return a < b ? a : b; }
export function maxDate(a: IsoDate, b: IsoDate): IsoDate { return a > b ? a : b; }

/** Iterate every date from start to end inclusive. */
export function* eachDay(start: IsoDate, end: IsoDate): Generator<IsoDate> {
  for (let d = start; d <= end; d = addDays(d, 1)) yield d;
}

export function monthKey(iso: IsoDate): string { return iso.slice(0, 7); }
