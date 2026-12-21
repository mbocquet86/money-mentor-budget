# Money Mentor Budget

A private, local-first budgeting app for the cash-flow sweep method: park 100% of
your pay against the home loan on payday, live on fixed allowances, and watch the
interest you save and how many years come off the mortgage.

It runs entirely on your own computer. Your data is one SQLite file, `data\sweep.db`.

## What it does

- **Dashboard:** effective loan balance, available redraw/offset, allowance left
  this pay cycle, interest saved to date, upcoming bills, leakage, one-click backup.
- **Loan & sweep:** loan, offset and rate history; how each payday is swept.
- **Allowances:** weekly or fortnightly allowances with rollover rules, period
  history, and "leakage" (spending outside the plan).
- **Payoff simulator:** your sweep strategy against a standard 30-year loan.
- **Bills:** weekly to annual bills, and the cash each pay cycle needs.
- **Import CSV:** Australian bank exports (DD/MM/YYYY), column mapping, duplicate
  detection, merchant rules.
- **Backups:** JSON, CSV and full database copies; restore from JSON.

## Run it on Windows 11

You need [Node.js](https://nodejs.org) 22.13 or newer and Git.

```powershell
cd C:\Projects
git clone <this repository's URL> money-mentor-budget
cd money-mentor-budget
npm install
npm run dev
```

Then open http://localhost:5173. The first run loads two months of sample data. To
start with your own numbers, use **Settings & backup → Clear all data**.

To try the importer, use `data\sample-everyday-import.csv` on the Import CSV page.

See [CLAUDE.md](CLAUDE.md) for every command, troubleshooting, how the maths works,
and the database schema.

*This app is a personal planning tool, not financial advice.*
