import { billOccurrences, billsByCycle, billsPerCycleCents } from "../domain/bills.ts";
import { addDays, addMonths } from "../domain/dates.ts";
import { formatAUD } from "../domain/money.ts";
import { cyclesFrom, PERIODS_PER_YEAR } from "../domain/payCycles.ts";
import type { Bill } from "../domain/types.ts";
import { AuDate, EditableTable, FREQ_LABEL, Money, Section, opts, useApp, type FieldSpec } from "../ui.tsx";

export default function Bills() {
  const { state, today } = useApp();
  const pay = state.pay_schedules[0];
  const cycles = pay ? cyclesFrom(today, pay.anchor_date, pay.frequency, 6) : [];
  const byCycle = billsByCycle(state.bills, cycles);
  const perCycle = pay ? billsPerCycleCents(state.bills, pay.frequency) : 0;
  const yearly = state.bills.filter((b) => b.is_active).reduce((s, b) => s + b.amount_cents * PERIODS_PER_YEAR[b.frequency], 0);
  const maxCycle = Math.max(1, ...byCycle.map((c) => c.total_cents));

  const fields: FieldSpec[] = [
    { key: "name", label: "Bill", type: "text" },
    { key: "amount_cents", label: "Amount", type: "money" },
    { key: "frequency", label: "Frequency", type: "select", options: opts(FREQ_LABEL) },
    { key: "next_due_date", label: "Next due", type: "date" },
    { key: "pay_from_account_id", label: "Paid from", type: "select", optional: true, options: state.accounts.map((a) => ({ value: a.id, label: a.name })) },
    { key: "category_id", label: "Category", type: "select", optional: true, options: state.categories.map((c) => ({ value: c.id, label: c.name })) },
    { key: "match_pattern", label: "Matches bank text", type: "text", optional: true, placeholder: "e.g. telstra" },
    { key: "is_variable", label: "Amount varies", type: "bool" },
    { key: "is_active", label: "Active", type: "bool" },
  ];

  const lastPaid = (b: Bill) => state.transactions.filter((t) => t.bill_id === b.id).map((t) => t.posted_date).sort().at(-1);
  const calendar = state.bills.filter((b) => b.is_active)
    .flatMap((b) => billOccurrences(b, today, addMonths(today, 3)).map((due) => ({ b, due })))
    .sort((x, y) => x.due.localeCompare(y.due));

  return (
    <>
      <div className="page-head">
        <h1>Bills need {formatAUD(perCycle, true)} a {pay?.frequency === "weekly" ? "week" : pay?.frequency === "monthly" ? "month" : "fortnight"} on average</h1>
        <p className="intro">{formatAUD(yearly, true)} a year across {state.bills.filter((b) => b.is_active).length} active bills. Lumpy quarterly and annual bills are spread evenly so the Bills allowance covers them.</p>
      </div>

      <Section title="Cash needed per pay cycle" intro="Bills that fall due inside each of your next six pay cycles.">
        <div className="cycle-bars">
          {byCycle.map((c) => (
            <div key={c.cycle.start} className="cycle-bar">
              <div className="cycle-bar-label"><AuDate iso={c.cycle.start} /> – <AuDate iso={c.cycle.end} /></div>
              <div className="bar tall"><div className={c.total_cents > perCycle ? "fill over" : "fill"} style={{ width: `${(c.total_cents / maxCycle) * 100}%` }} /></div>
              <div className="cycle-bar-amt"><Money cents={c.total_cents} whole /></div>
              <div className="cycle-bar-items muted">{c.items.map((i) => i.bill.name).join(", ") || "No bills"}</div>
            </div>
          ))}
        </div>
        <p className="muted small">Red cycles need more than the {formatAUD(perCycle, true)} average: draw on what the Bills allowance has carried over.</p>
      </Section>

      <Section title="Next three months">
        <ul className="plain calendar">
          {calendar.map(({ b, due }) => (
            <li key={b.id + due}>
              <span className="cal-date"><AuDate iso={due} /></span>
              {b.name} <span className="muted">· {FREQ_LABEL[b.frequency].toLowerCase()}</span>
              {b.is_variable ? <span className="pill">estimate</span> : null}
              {due <= addDays(today, 7) && <span className="pill warn">this week</span>}
              <Money cents={b.amount_cents} className="right" />
            </li>
          ))}
        </ul>
      </Section>

      <Section title="All bills" intro="'Matches bank text' links imported payments to the bill, so they count as planned spending, not leakage.">
        <EditableTable<Bill> table="bills" rows={state.bills} fields={fields} addLabel="Add bill"
          defaults={{ frequency: "monthly", next_due_date: today, is_variable: 0, is_active: 1 }}
          extra={[{ label: "Last paid", render: (b) => <AuDate iso={lastPaid(b)} /> }]} />
      </Section>
    </>
  );
}
