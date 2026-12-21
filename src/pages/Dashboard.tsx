import { useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api/client.ts";
import { LEAK_LABEL } from "../domain/allowances.ts";
import { billsByCycle } from "../domain/bills.ts";
import { addDays, daysBetween, formatAuDate } from "../domain/dates.ts";
import { computeDashboard } from "../domain/derived.ts";
import { formatAUD, formatRate } from "../domain/money.ts";
import { cyclesFrom } from "../domain/payCycles.ts";
import { AuDate, Bar, Kpi, Money, Section, useApp } from "../ui.tsx";

export default function Dashboard() {
  const { state, today, notify } = useApp();
  const d = useMemo(() => computeDashboard(state, today), [state, today]);
  const pay = state.pay_schedules[0];
  const cycles = pay ? cyclesFrom(today, pay.anchor_date, pay.frequency, 2) : [];
  const upcoming = billsByCycle(state.bills, cycles);
  const [busy, setBusy] = useState(false);

  const chart = d.simDays.map((day, i) => ({
    date: day.date,
    withSweep: day.accruedCents / 100,
    without: (d.baselineDays[i]?.accruedCents ?? 0) / 100,
  }));
  const since = d.simDays[0]?.date;
  const daysToPay = d.cycle ? daysBetween(today, addDays(d.cycle.end, 1)) : null;

  const backup = async () => {
    setBusy(true);
    try {
      const r = await api.snapshot();
      notify(`Backed up to ${r.folder}`);
    } catch (e) { notify((e as Error).message, "error"); } finally { setBusy(false); }
  };

  return (
    <>
      <div className="page-head">
        <h1>
          {d.interestSavedToDateCents > 0
            ? <>Parked cash has saved {formatAUD(d.interestSavedToDateCents)} in interest so far</>
            : <>Your cash-flow sweep at a glance</>}
        </h1>
        <div className="actions">
          <button className="primary" onClick={backup} disabled={busy}>{busy ? "Backing up…" : "Back up now"}</button>
          <a className="button" href="/api/backup/json">Download JSON</a>
          <a className="button" href="/api/backup/csv">Download CSV</a>
        </div>
      </div>

      <div className="kpis">
        <Kpi label="Effective loan balance" value={<Money cents={d.effectiveLoanCents} whole />}
          sub={<>Owed <Money cents={d.loanOwedCents} whole /> less offset <Money cents={d.offsetCents} whole /></>} />
        <Kpi label="Available redraw / offset" value={<Money cents={d.availableTotalCents} whole />}
          sub={<>Offset <Money cents={d.offsetCents} whole /> + redraw <Money cents={d.availableRedrawCents} whole /></>} />
        <Kpi label="Allowance remaining this pay cycle" value={<Money cents={d.allowanceRemainingThisCycleCents} whole />}
          tone={d.allowanceRemainingThisCycleCents < 0 ? "bad" : undefined}
          sub={d.cycle ? <>Until <AuDate iso={d.cycle.end} />{daysToPay !== null && <> · payday in {daysToPay} day{daysToPay === 1 ? "" : "s"}</>}</> : "Set up your pay on Loan & sweep"} />
        <Kpi label="Interest saved to date" value={<Money cents={d.interestSavedToDateCents} />} tone="good"
          sub={since ? <>Since <AuDate iso={since} /> · {formatAUD(d.dailyInterestSavedNowCents)} a day now</> : undefined} />
      </div>

      <div className="strip">
        <span>Rate <b>{formatRate(d.rateBps)}</b></span>
        <span>Interest today <b>{formatAUD(d.dailyInterestNowCents)}</b></span>
        <span>Spent this cycle <b>{formatAUD(d.spentThisCycleCents)}</b></span>
        <span>Leakage <b className={d.leaks.length ? "neg" : ""}>{d.leaks.length} item{d.leaks.length === 1 ? "" : "s"}</b></span>
      </div>

      <div className="grid-2">
        <Section title="Allowances this pay cycle" intro="Spent in the current period against its budget (including anything carried over).">
          {d.allowances.length === 0 && <p className="muted">No allowances yet. Add them on the Allowances page.</p>}
          <div className="allowance-list">
            {d.allowances.map((a) => {
              const p = a.current;
              const over = !!p && p.remaining_cents < 0;
              return (
                <div key={a.allowance.id} className="allowance-row">
                  <div className="allowance-name">
                    <b>{a.allowance.name}</b>
                    <span className="muted">{formatAUD(a.allowance.amount_cents, true)} {a.allowance.frequency}</span>
                  </div>
                  <Bar value={p?.spent_cents ?? 0} max={Math.max(p?.budget_cents ?? 0, 1)} over={over} />
                  <div className="allowance-nums">
                    <span><Money cents={p?.spent_cents ?? 0} whole /> of <Money cents={p?.budget_cents ?? 0} whole /></span>
                    <span className={a.remainingThisCycleCents < 0 ? "neg" : ""}><Money cents={a.remainingThisCycleCents} whole /> left this cycle</span>
                  </div>
                </div>
              );
            })}
          </div>
        </Section>

        <Section title="Daily interest: swept vs not swept" intro="What the loan cost each day with your cash parked against it, against the same loan with no sweep or offset.">
          <div className="chart">
            <ResponsiveContainer width="100%" height={240}>
              <AreaChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="date" tickFormatter={(v: string) => formatAuDate(v).slice(0, 5)} minTickGap={28} fontSize={12} />
                <YAxis tickFormatter={(v: number) => `$${v.toFixed(0)}`} width={48} fontSize={12} domain={["auto", "auto"]} />
                <Tooltip formatter={(v) => `$${Number(v).toFixed(2)}`} labelFormatter={(l) => formatAuDate(String(l))} />
                <Legend />
                <Area isAnimationActive={false} type="stepAfter" dataKey="without" name="Without sweep" stroke="#9a9a94" fill="#e4e4df" />
                <Area isAnimationActive={false} type="stepAfter" dataKey="withSweep" name="With sweep" stroke="#111" fill="#ffe600" fillOpacity={0.6} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Section>
      </div>

      <div className="grid-2">
        <Section title="Bills coming up" intro="Bills due in this pay cycle and the next, and the cash each needs.">
          {upcoming.map((c, i) => (
            <div key={c.cycle.start} className="cycle-bills">
              <h3>{i === 0 ? "This cycle" : "Next cycle"} <span className="muted"><AuDate iso={c.cycle.start} /> – <AuDate iso={c.cycle.end} /></span> <Money cents={c.total_cents} className="right" /></h3>
              {c.items.length === 0 ? <p className="muted">No bills due.</p> : (
                <ul className="plain">
                  {c.items.map((it) => (
                    <li key={it.bill.id + it.due}><AuDate iso={it.due} /> · {it.bill.name}{it.bill.is_variable ? <span className="pill">estimate</span> : null}<Money cents={it.bill.amount_cents} className="right" /></li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </Section>

        <Section title="Leakage" intro="Spending outside your allowance plan. Accept it or recategorise it on the Allowances page."
          actions={<a className="button" href="#allowances">Review</a>}>
          {d.leaks.length === 0 ? <p className="muted">No leakage. Every dollar spent came from an allowance or a bill.</p> : (
            <ul className="plain">
              {d.leaks.slice(-6).reverse().map((l) => (
                <li key={l.txn.id}>
                  <AuDate iso={l.txn.posted_date} /> · {l.txn.merchant ?? l.txn.description}
                  <span className="pill warn">{LEAK_LABEL[l.reason]}</span>
                  <Money cents={l.txn.amount_cents} className="right" />
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}
