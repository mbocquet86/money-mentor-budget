import { useMemo } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { computeDashboard, loanContext } from "../domain/derived.ts";
import { formatAuDate } from "../domain/dates.ts";
import { formatAUD } from "../domain/money.ts";
import { paydaysBetween } from "../domain/payCycles.ts";
import { balanceOn, paydayLegs } from "../domain/sweep.ts";
import type { Loan, LoanRate, PaySchedule } from "../domain/types.ts";
import { AuDate, EditableTable, FREQ_LABEL, Kpi, Money, Section, useApp, type FieldSpec } from "../ui.tsx";

export default function LoanSweep() {
  const { state, today } = useApp();
  const d = useMemo(() => computeDashboard(state, today), [state, today]);
  const ctx = loanContext(state);
  const accountOpts = state.accounts.map((a) => ({ value: a.id, label: a.name }));
  const pay = state.pay_schedules[0];

  const loanFields: FieldSpec[] = [
    { key: "original_principal_cents", label: "Original loan", type: "money" },
    { key: "start_date", label: "Loan start", type: "date" },
    { key: "term_months", label: "Term (months)", type: "int" },
    { key: "min_repayment_cents", label: "Minimum repayment", type: "money" },
    { key: "repayment_frequency", label: "Repayment frequency", type: "select", options: ["weekly", "fortnightly", "monthly"].map((v) => ({ value: v, label: FREQ_LABEL[v] })) },
    { key: "interest_charge_day", label: "Interest charged on day", type: "int" },
    { key: "offset_account_id", label: "Offset account", type: "select", optional: true, options: accountOpts.filter((o) => state.accounts.find((a) => a.id === o.value)?.kind === "offset") },
    { key: "scheduled_balance_cents", label: "Lender's scheduled balance", type: "money", optional: true },
  ];
  const rateFields: FieldSpec[] = [
    { key: "effective_date", label: "From", type: "date" },
    { key: "annual_rate_bps", label: "Rate % p.a.", type: "rate" },
  ];
  const payFields: FieldSpec[] = [
    { key: "name", label: "Name", type: "text" },
    { key: "net_amount_cents", label: "Net pay", type: "money" },
    { key: "frequency", label: "Paid", type: "select", options: ["weekly", "fortnightly", "monthly"].map((v) => ({ value: v, label: FREQ_LABEL[v] })) },
    { key: "anchor_date", label: "A recent payday", type: "date" },
    { key: "deposit_account_id", label: "Pay lands in", type: "select", options: accountOpts },
    { key: "sweep_target_account_id", label: "Sweep into", type: "select", options: accountOpts },
    { key: "sweep_pct", label: "Sweep %", type: "pct" },
  ];

  const chart = d.simDays.map((day) => ({ date: day.date, owed: day.loanCents / 100, effective: Math.max(0, day.loanCents - day.offsetCents) / 100 }));
  const nextPayday = pay ? paydaysBetween(today, "9999-12-31", pay.anchor_date, pay.frequency)[0] : null;

  return (
    <>
      <div className="page-head"><h1>Loan & sweep hub</h1></div>

      <div className="kpis">
        <Kpi label="Loan owed" value={<Money cents={d.loanOwedCents} whole />} sub={ctx ? `${ctx.loanAccount.name}` : "No loan set up"} />
        <Kpi label="Offset balance" value={<Money cents={d.offsetCents} whole />} sub={ctx?.offsetAccount?.name ?? "No offset linked"} />
        <Kpi label="Effective balance" value={<Money cents={d.effectiveLoanCents} whole />} sub="Interest is charged on this" />
        <Kpi label="Interest per day now" value={<Money cents={Math.round(d.dailyInterestNowCents)} />} sub={<>Saving {formatAUD(d.dailyInterestSavedNowCents)} a day</>} />
      </div>

      {pay && (
        <Section title="How the sweep works on payday" intro={nextPayday ? <>Next payday <AuDate iso={nextPayday} />. Every dollar is parked against the loan until it is drawn down as an allowance.</> : undefined}>
          <ol className="steps">
            {paydayLegs(pay as PaySchedule).map((leg, i) => (
              <li key={i}>
                <b>{leg.description}</b> · {state.accounts.find((a) => a.id === leg.account_id)?.name}
                <Money cents={leg.amount_cents} signed className="right" />
              </li>
            ))}
            <li><b>Allowances drawn back to everyday</b> · as each pay cycle starts, only what the allowances need leaves the offset</li>
          </ol>
        </Section>
      )}

      <Section title="Loan balance vs effective balance" intro="The gap between the lines is your parked cash: the loan isn't charged interest on it.">
        <div className="chart">
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="date" tickFormatter={(v: string) => formatAuDate(v).slice(0, 5)} minTickGap={28} fontSize={12} />
              <YAxis tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`} width={56} fontSize={12} domain={["auto", "auto"]} />
              <Tooltip formatter={(v) => formatAUD(Math.round(Number(v) * 100), true)} labelFormatter={(l) => formatAuDate(String(l))} />
              <Legend />
              <Line isAnimationActive={false} type="stepAfter" dataKey="owed" name="Loan owed" stroke="#9a9a94" dot={false} strokeWidth={2} />
              <Line isAnimationActive={false} type="stepAfter" dataKey="effective" name="Effective (owed − offset)" stroke="#111" dot={false} strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Section>

      <Section title="Accounts" intro="Balances today, from opening balance plus every transaction.">
        <table className="stack">
          <thead><tr><th>Account</th><th>Type</th><th>Opened</th><th className="n">Balance today</th></tr></thead>
          <tbody>
            {state.accounts.map((a) => (
              <tr key={a.id}><td>{a.name}</td><td>{a.kind.replace("_", " ")}</td><td><AuDate iso={a.opening_date} /></td>
                <td className="n"><Money cents={balanceOn(a, state.transactions, today)} />{a.kind === "home_loan" ? " owed" : ""}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">Add or rename accounts under Settings & backup.</p>
      </Section>

      {ctx && (
        <Section title="Home loan details">
          <EditableTable<Loan & { id?: number }> table="loans" pk="account_id" rows={state.loans} fields={loanFields} canDelete={false} addLabel="" />
          <h3>Interest rate history</h3>
          <EditableTable<LoanRate> table="loan_rates" rows={state.loan_rates.filter((r) => r.loan_account_id === ctx.loan.account_id).sort((a, b) => b.effective_date.localeCompare(a.effective_date))}
            fields={rateFields} defaults={{ loan_account_id: ctx.loan.account_id }} addLabel="Add rate change" />
        </Section>
      )}

      <Section title="Pay & sweep" intro="Pay cycles, allowance periods and 'this pay cycle' are all worked out from the payday below.">
        <EditableTable<PaySchedule> table="pay_schedules" rows={state.pay_schedules} fields={payFields} addLabel="Add pay"
          defaults={{ sweep_pct: 100 }} />
      </Section>
    </>
  );
}
