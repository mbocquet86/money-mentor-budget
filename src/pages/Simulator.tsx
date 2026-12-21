import { useMemo, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { billsPerCycleCents } from "../domain/bills.ts";
import { formatAuDate } from "../domain/dates.ts";
import { computeDashboard, loanContext } from "../domain/derived.ts";
import { formatAUD, parseMoneyToCents } from "../domain/money.ts";
import { PERIODS_PER_YEAR } from "../domain/payCycles.ts";
import { formatMonths, simulatePayoff, standardRepaymentCents } from "../domain/payoff.ts";
import { Kpi, Section, useApp } from "../ui.tsx";

export default function Simulator() {
  const { state, today } = useApp();
  const d = useMemo(() => computeDashboard(state, today), [state, today]);
  const ctx = loanContext(state);
  const pay = state.pay_schedules[0];

  // Sensible starting assumptions from your own data.
  const monthlyPay = pay ? Math.round((pay.net_amount_cents * PERIODS_PER_YEAR[pay.frequency]) / 12) : 0;
  const allowancesMonthly = Math.round(d.allowances.reduce((s, a) => s + a.allowance.amount_cents * PERIODS_PER_YEAR[a.allowance.frequency], 0) / 12);
  const billsMonthly = pay ? Math.round((billsPerCycleCents(state.bills, pay.frequency) * PERIODS_PER_YEAR[pay.frequency]) / 12) : 0;
  const minRepay = ctx ? Math.round((ctx.loan.min_repayment_cents * PERIODS_PER_YEAR[ctx.loan.repayment_frequency]) / 12) : 0;
  // Allowances usually include the bills allowance; avoid counting bills twice.
  const billsInAllowances = d.allowances.some((a) => /bill/i.test(a.allowance.name));
  const surplus = Math.max(0, monthlyPay - allowancesMonthly - (billsInAllowances ? 0 : billsMonthly) - minRepay);

  const [rate, setRate] = useState((d.rateBps / 100).toFixed(2));
  const [extra, setExtra] = useState((surplus / 100).toFixed(0));
  const [offset, setOffset] = useState((d.offsetCents / 100).toFixed(0));
  const [mode, setMode] = useState<"pay_in" | "park">("park");

  const rateBps = Math.round(Number(rate) * 100) || d.rateBps;
  const extraC = parseMoneyToCents(extra) ?? 0;
  const offsetC = parseMoneyToCents(offset) ?? 0;
  const balance = d.loanOwedCents;
  const baselinePmt = standardRepaymentCents(balance, rateBps, 360);
  const actualMin = Math.max(minRepay, 0);

  const baseline = useMemo(() => simulatePayoff({ balanceCents: balance, annualRateBps: rateBps, monthlyRepaymentCents: baselinePmt, start: today, maxMonths: 420 }), [balance, rateBps, baselinePmt, today]);
  const strategy = useMemo(() => simulatePayoff({
    balanceCents: balance, annualRateBps: rateBps, monthlyRepaymentCents: actualMin, offsetCents: offsetC,
    extraMonthlyCents: mode === "pay_in" ? extraC : 0, offsetGrowthMonthlyCents: mode === "park" ? extraC : 0,
    start: today, maxMonths: 420,
  }), [balance, rateBps, actualMin, offsetC, extraC, mode, today]);

  const years = Math.ceil(Math.max(baseline.months, strategy.months) / 12);
  const chart = Array.from({ length: years + 1 }, (_, y) => ({
    year: y,
    baseline: (baseline.points[Math.min(y * 12, baseline.points.length - 1)].balanceCents) / 100,
    sweep: (() => { const p = strategy.points[Math.min(y * 12, strategy.points.length - 1)]; return Math.max(0, p.balanceCents - p.offsetCents) / 100; })(),
  }));
  const savedInterest = baseline.totalInterestCents - strategy.totalInterestCents;

  if (!ctx) return <p className="muted">Set up a home loan first (Settings & backup → Accounts, then Loan & sweep).</p>;

  return (
    <>
      <div className="page-head">
        <h1>{strategy.paidOff ? <>Debt-free in {formatMonths(strategy.months)}, {formatMonths(Math.max(0, baseline.months - strategy.months))} sooner than a standard 30-year loan</> : "Payoff simulator"}</h1>
      </div>

      <div className="sim-controls">
        <label>Interest rate % p.a.<input value={rate} inputMode="decimal" onChange={(e) => setRate(e.target.value)} /></label>
        <label>Monthly surplus swept<input value={extra} inputMode="decimal" onChange={(e) => setExtra(e.target.value)} /></label>
        <label>Cash parked in offset now<input value={offset} inputMode="decimal" onChange={(e) => setOffset(e.target.value)} /></label>
        <label>Surplus goes<select value={mode} onChange={(e) => setMode(e.target.value as "pay_in" | "park")}>
          <option value="park">Stays in offset (flexible)</option>
          <option value="pay_in">Paid into the loan (redraw)</option>
        </select></label>
      </div>
      <p className="muted small">
        Starting surplus is worked out from your data: pay {formatAUD(monthlyPay, true)}/month − allowances {formatAUD(allowancesMonthly, true)}
        {billsInAllowances ? " (bills included)" : ` − bills ${formatAUD(billsMonthly, true)}`} − minimum repayment {formatAUD(minRepay, true)} = {formatAUD(surplus, true)}/month.
        Both options cost the same interest: offset cash and redraw cash both reduce the balance interest is charged on.
      </p>

      <div className="kpis">
        <Kpi label="Sweep strategy" value={formatMonths(strategy.months)} sub={`Paid off ${formatAuDate(strategy.payoffDate)}`} tone="good" />
        <Kpi label="Standard 30-year loan" value={formatMonths(baseline.months)} sub={`${formatAUD(baselinePmt, true)}/month, paid off ${formatAuDate(baseline.payoffDate)}`} />
        <Kpi label="Interest saved" value={formatAUD(Math.max(0, savedInterest), true)} sub={`${formatAUD(strategy.totalInterestCents, true)} vs ${formatAUD(baseline.totalInterestCents, true)}`} tone="good" />
        <Kpi label="Daily interest saved now" value={formatAUD(d.dailyInterestSavedNowCents)} sub={`On ${formatAUD(d.offsetCents, true)} parked`} />
      </div>

      <Section title="Projected effective balance" intro="Effective balance is what is owed minus cash in the offset: the amount interest is charged on.">
        <div className="chart">
          <ResponsiveContainer width="100%" height={340}>
            <LineChart data={chart} margin={{ top: 8, right: 16, bottom: 8, left: 8 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="year" tickFormatter={(y: number) => `${y}y`} fontSize={12} />
              <YAxis tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`} width={56} fontSize={12} />
              <Tooltip formatter={(v) => formatAUD(Math.round(Number(v) * 100), true)} labelFormatter={(y) => `Year ${y}`} />
              <Legend />
              {strategy.paidOff && <ReferenceLine x={Math.ceil(strategy.months / 12)} stroke="#111" strokeDasharray="4 4" label={{ value: "Debt-free", position: "top", fontSize: 12 }} />}
              <Line isAnimationActive={false} type="monotone" dataKey="baseline" name="Standard 30-year" stroke="#9a9a94" strokeWidth={2} dot={false} />
              <Line isAnimationActive={false} type="monotone" dataKey="sweep" name="Sweep strategy" stroke="#111" strokeWidth={3} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Section>

      <Section title="Year by year">
        <div className="scroll">
          <table>
            <thead><tr><th>Year</th><th className="n">Standard balance</th><th className="n">Sweep effective balance</th><th className="n">Gap</th></tr></thead>
            <tbody>
              {chart.filter((r) => r.year > 0 && r.year <= Math.ceil(strategy.months / 12) + 1).map((r) => (
                <tr key={r.year}><td>{r.year}</td><td className="n">{formatAUD(Math.round(r.baseline * 100), true)}</td><td className="n">{formatAUD(Math.round(r.sweep * 100), true)}</td><td className="n pos">{formatAUD(Math.round((r.baseline - r.sweep) * 100), true)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        {strategy.paidOff && <p className="small">After year {Math.ceil(strategy.months / 12)} the sweep strategy owes nothing, while the standard loan still owes {formatAUD(baseline.points[Math.min(Math.ceil(strategy.months / 12) * 12, baseline.points.length - 1)].balanceCents, true)} and runs until {formatAuDate(baseline.payoffDate)}.</p>}
        <p className="muted small">Projection assumes today's rate for the whole term, interest accrued daily and charged monthly, and the same surplus every month. It is a guide, not financial advice.</p>
      </Section>
    </>
  );
}
