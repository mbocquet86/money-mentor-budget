import { addDays, addMonths, daysBetween, type IsoDate } from "./dates.ts";
import type { PayFrequency } from "./types.ts";

export interface Cycle {
  start: IsoDate; // payday (inclusive)
  end: IsoDate;   // day before the next payday (inclusive)
}

const STEP_DAYS: Record<string, number> = { weekly: 7, fortnightly: 14 };

/** The pay cycle containing `date`, given any known payday (`anchor`). */
export function cycleFor(date: IsoDate, anchor: IsoDate, frequency: PayFrequency): Cycle {
  if (frequency === "monthly") {
    const anchorDay = Number(anchor.slice(8, 10));
    let months = (Number(date.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12 +
      (Number(date.slice(5, 7)) - Number(anchor.slice(5, 7)));
    let start = addMonths(anchor, months, anchorDay);
    if (start > date) start = addMonths(anchor, --months, anchorDay);
    const next = addMonths(anchor, months + 1, anchorDay);
    return { start, end: addDays(next, -1) };
  }
  const step = STEP_DAYS[frequency];
  const offset = daysBetween(anchor, date);
  const n = Math.floor(offset / step);
  const start = addDays(anchor, n * step);
  return { start, end: addDays(start, step - 1) };
}

/** `count` consecutive cycles starting with the one containing `from`. */
export function cyclesFrom(from: IsoDate, anchor: IsoDate, frequency: PayFrequency, count: number): Cycle[] {
  const out: Cycle[] = [];
  let c = cycleFor(from, anchor, frequency);
  for (let i = 0; i < count; i++) {
    out.push(c);
    c = cycleFor(addDays(c.end, 1), anchor, frequency);
  }
  return out;
}

/** Paydays in [from, to] inclusive. */
export function paydaysBetween(from: IsoDate, to: IsoDate, anchor: IsoDate, frequency: PayFrequency): IsoDate[] {
  const out: IsoDate[] = [];
  let c = cycleFor(from, anchor, frequency);
  if (c.start < from) c = cycleFor(addDays(c.end, 1), anchor, frequency);
  while (c.start <= to) {
    out.push(c.start);
    c = cycleFor(addDays(c.end, 1), anchor, frequency);
  }
  return out;
}

/** Periods in a year, for converting allowances and repayments between frequencies. */
export const PERIODS_PER_YEAR: Record<string, number> = {
  weekly: 52, fortnightly: 26, monthly: 12, quarterly: 4, annual: 1,
};
