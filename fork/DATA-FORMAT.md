# Multi-currency data format

How this fork stores multi-currency data in a budget file: what each column
and preference holds, which units numbers are in, and the rules that keep
them consistent. Read it before you write a migration, query a budget file
directly, change conversion code, or adopt upstream's own currency support.

The design reasons and the code that implements each part are in
[DEVIATIONS.md](DEVIATIONS.md). The `D-xxx` IDs below point there.

## The one rule

**Upstream's columns keep upstream's meaning. Everything the fork adds is
extra, and named `mc_…`.**

- `transactions.amount` is always the value in the budget file's **default
  currency** (upstream's `defaultCurrencyCode`), stored exactly as upstream
  stores it. So balances, transfers, To Budget, reports, older clients and
  official Actual all still see correct default-currency numbers.
- An account, transaction or budget in another currency **also** stores its
  value in that currency, in an `mc_` column.
- Nothing upstream defines is renamed, retyped or dropped. Upstream
  migrations must stay additive, because every synced device has to be able
  to read every version's data.

## Units

| Value                                                                                  | Unit                                                                                                      |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `transactions.amount`, and budget rows with no currency of their own                   | Upstream's: integer **hundredths** of the default currency (CA$12.34 is `1234`)                           |
| `transactions.mc_amount`                                                               | Integer **minor units of the account's currency** (€12.34 is `1234`, ¥1000 is `1000`, 1.234 KD is `1234`) |
| `transactions.mc_budget_amount`                                                        | Integer **minor units of the budget's currency**                                                          |
| `zero_budgets` / `reflect_budgets` `amount` and `goal`, when the row has `mc_currency` | Integer **minor units of that budget's currency**                                                         |
| Exchange rates                                                                         | Real number: **1 unit of `base` = `rate` units of `quote`**, in whole units, not minor units              |

A currency's decimals come from upstream's currency list
(`getDecimalPlaces`, `loot-core/src/shared/currencies.ts`), and default to 2
for an unknown code. The register, file imports and the API work in
hundredths whatever the currency. `minorUnitsToHundredths` and
`hundredthsToMinorUnits` (`loot-core/src/shared/multi-currency.ts`) convert
at those edges. For a 2-decimal currency both are a no-op.

Converting between currencies (`convertMinorUnits`):
`round_half_away_from_zero(amount / 10^decimals(from) × rate × 10^decimals(to))`.

## Tables and columns

All columns are nullable and default to `NULL`. NULL always means "nothing
of its own: use the default currency". Created by the migrations
`1791961050603_mc_multi_currency.sql` and `1792130000000_mc_budget_currency.sql`.

### `accounts.mc_currency` TEXT (D-002, D-012)

The account's currency, as an ISO 4217 code (`EUR`).

- `NULL`: the account follows the default currency, now and after any change
  of the default.
- The default currency itself (for example `CAD` while the default is CAD):
  the account works exactly like a NULL one, but **keeps** CAD if the default
  later changes to EUR. New accounts are created this way while
  multi-currency is on.
- Any other code: a **foreign-currency account**. Its transactions store
  `mc_amount`.

The account's note also carries the currency as `#currency:EUR` (the format
Actual's docs use). The fork keeps the tag in step with the column. **The
column is the source of truth**: the tag is only a label.

### `transactions.mc_amount` INTEGER (D-002, D-006)

The amount in the account's currency, in its minor units.

- Set for every transaction in a foreign-currency account, split children
  included. Children add up exactly to their parent.
- `NULL` for accounts in the default currency, whether `mc_currency` is NULL
  or holds the default.
- `amount` on the same row holds the default-currency value, converted at
  the **month rate** (below) of the transaction's month. Typing a different
  `amount` by hand is kept, as a manual override (the bank's real
  conversion), and is not reconverted.
- No rate known yet: `amount` is `0` until `mc-recompute-pending` finds one.

### `transactions.mc_budget_amount` INTEGER (D-017)

The transaction's value in the currency of the budget it counts towards (its
category's budget for that month), in that currency's minor units.

- `NULL` when that budget is in the default currency (then `amount` is the
  value), and for uncategorized transactions, off-budget accounts and split
  parents.
- Equal to `mc_amount` when the account and the budget share a currency.
  Otherwise it is converted at the month rate.
- `0` while no rate is known.
- The budget sums `COALESCE(mc_budget_amount, amount)` per category and
  month.

### `zero_budgets.mc_currency`, `reflect_budgets.mc_currency` TEXT (D-017)

The currency of one category's budget in one month (`zero_budgets` is
envelope budgeting, `reflect_budgets` is tracking).

- `NULL`: the default currency. That row's `amount` and `goal` are upstream's
  hundredths.
- A code: that row's `amount` (budgeted) and `goal` are in that currency's
  minor units.
- See "Changing the default currency" below for what happens to budget rows
  then.

### `mc_exchange_rates` (synced table, D-002, D-004)

Stored daily rates.

| Column      | Type    | Meaning                                                                                                  |
| ----------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `id`        | TEXT    | `YYYYMMDD:BASE:QUOTE`, e.g. `20261212:EUR:CAD`. Two devices that store the same rate write the same row. |
| `date`      | INTEGER | The day, as `YYYYMMDD` (Actual's usual date representation)                                              |
| `base`      | TEXT    | ISO code                                                                                                 |
| `quote`     | TEXT    | ISO code                                                                                                 |
| `rate`      | REAL    | 1 `base` = `rate` `quote`                                                                                |
| `source`    | TEXT    | `frankfurter` (downloaded) or `manual` (typed). A download never replaces a manual rate.                 |
| `tombstone` | INTEGER | Actual's soft delete                                                                                     |

A rate is reused for up to 7 days after its date (weekends and holidays).
Future dates use today's rate. Rates are written outside undo.

## Changing the default currency (D-017)

_Settings → Multi-currency accounts → Default currency_ (for example CAD to
EUR) rewrites data. It only touches what has no currency of its own:

- **Budget rows without `mc_currency`** (from the first transaction's month
  up to the current month) either get the old currency stored on them with
  the same numbers, or follow the new default with the same numbers.
- **Accounts with `mc_currency = NULL`** either get the old currency stored
  as their own (each transaction's `mc_amount` takes the old `amount`
  number), get another currency, or follow the new default with the same
  numbers.
- **Every `transactions.amount`** is worked out again in the new default, at
  its month's rate.
- Money held for next month (`zero_budget_months.buffered`) is converted.
- `defaultCurrencyCode` is set to the new currency. The change can be undone.

Rows that already have a currency are left alone. That's why new accounts
store the default currency explicitly: a later change of the default
doesn't touch them.

## Synced preferences

Stored in the `preferences` table (synced). All are strings.

| Key                   | Owner    | Value                                                                                                                                                                                                                                   |
| --------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defaultCurrencyCode` | upstream | The default currency. The fork never clears it while multi-currency is on.                                                                                                                                                              |
| `flags.currency`      | upstream | `'true'`: upstream's Currency support, which the fork requires.                                                                                                                                                                         |
| `flags.multiCurrency` | fork     | `'true'`: multi-currency accounts and budgets on.                                                                                                                                                                                       |
| `mcRatesOnline`       | fork     | `'false'` turns rate downloads off. Absent means on.                                                                                                                                                                                    |
| `mcRatesUrl`          | fork     | Rate service base URL. Absent means `https://api.frankfurter.dev/v2`.                                                                                                                                                                   |
| `mcMonthRates`        | fork     | JSON `{"YYYY-MM:BASE:QUOTE": {"rate": 1.47, "final": true, "manual": true}}`. `final` and `manual` are only present when true.                                                                                                          |
| `mcReportCurrency`    | fork     | The currency reports and dashboard cards show. Empty means the default currency.                                                                                                                                                        |
| `mcTotalsCurrency`    | fork     | The currency of the account totals on the mobile account list. Empty means the default currency.                                                                                                                                        |
| `mcCurrencyPeriods`   | fork     | **Legacy.** JSON `[{"currency": "CAD", "until": "2026-10"}]`, written by the first version of "Change default currency". Moved onto the budget rows and cleared when a budget file opens (`migrateCurrencyPeriods`). Never written now. |

### Month rates

Every stored conversion uses **one rate per month and currency pair**, kept
in `mcMonthRates`:

- Until a month is over, its rate is the average of its stored daily rates so
  far. A month with no rates yet (a future one) takes the latest earlier
  rate.
- Once the month is over and its last week has rates, the average is stored
  with `"final": true` and no longer changes.
- A rate typed for a month is stored with `"manual": true` and always wins.
- When a month's rate changes, the values that were computed from the old
  rate are reconverted. A value counts as computed when it equals its own
  amount converted at the old rate, so typed amounts are left alone.

Pairs are looked up in either direction: `2026-11:EUR:CAD` also answers
CAD→EUR, as `1 / rate`.

## Not stored

These are worked out while the app runs. Never write them to the database.

- **Budget spreadsheet cells** (only built while multi-currency is on):
  - `mc-todef-<category>`: the budget currency's rate to the default
    currency.
  - `mc-carry-<category>`: the rate from last month's budget currency,
    applied to the carried balance.
  - `mc-d-budget-<category>`, `mc-d-sum-amount-<category>`,
    `mc-d-leftover-<category>`: the budget's figures in the default currency.
    These feed group totals and To Budget, and reports read them.
- **Register view fields.** While a foreign-currency register is shown,
  `amount` holds the account-currency value (in hundredths) and the real
  `amount` waits in `_mcBudgetAmount`. The server ignores fields starting
  with `_`, so a leaked view value can't be saved.

## Example

The default currency is CAD (2 decimals). The account "Revolut EUR" has
`mc_currency = 'EUR'`. The November 2026 month rate is
`{"2026-11:EUR:CAD": {"rate": 1.5}}`. The Groceries budget for November is in
EUR. A €12.34 grocery purchase on 2026-11-20 stores:

| Column             | Value   | Meaning                                                   |
| ------------------ | ------- | --------------------------------------------------------- |
| `amount`           | `-1851` | CA$-18.51: €-12.34 × 1.5, the default-currency value      |
| `mc_amount`        | `-1234` | €-12.34, in the account's currency                        |
| `mc_budget_amount` | `-1234` | €-12.34, in the budget's currency (same as the account's) |

The `zero_budgets` row for Groceries in 2026-11 has `mc_currency = 'EUR'`, and
an `amount` of `30000` is €300.00 budgeted.

To read it directly:

```sql
SELECT t.date, a.name, a.mc_currency, t.amount, t.mc_amount, t.mc_budget_amount
FROM transactions t JOIN accounts a ON a.id = t.account
WHERE t.tombstone = 0 AND t.mc_amount IS NOT NULL;
```

## Rules every write must keep

`batchUpdateTransactions` keeps these automatically (D-006). Code that writes
around it must keep them itself.

1. A transaction in a foreign-currency account has `mc_amount`. A
   transaction in a default-currency account has `mc_amount = NULL`.
2. A new transaction with only `mc_amount` gets `amount` derived. One with
   only `amount` (older clients, the API) gets `mc_amount` derived.
3. Editing `mc_amount` re-derives `amount`. Editing only `amount` keeps it,
   as a manual override.
4. Moving a transaction to an account in another currency re-derives
   `mc_amount`. Moving it to a default-currency account clears it.
5. Transfers: a default-currency side is authoritative and the foreign side
   mirrors it. Between two foreign accounts, the sending side derives and the
   receiving side mirrors. A receiving side's existing `mc_amount` is never
   overwritten.
6. `mc_budget_amount` is recomputed whenever a change could alter it: the
   transaction's amounts, category, account or date, or its budget's
   currency.
7. Split children add up exactly to their parent, in both `amount` and
   `mc_amount`.

## Compatibility

- **Official Actual or an older client** opening the file sees every
  transaction in the default currency, with correct account balances. It
  doesn't show the `mc_` columns, but sync keeps them. If it edits a foreign
  transaction's `amount`, the fork keeps that as a manual override, but
  `mc_amount` isn't updated to match.
- **Budgets with a currency of their own are not readable by official
  Actual.** It takes their `amount` as default-currency hundredths and adds
  them into its totals, so its budget page would show wrong numbers for
  those categories and for To Budget. Don't edit such a budget with official
  Actual.
- **When upstream adds its own multi-currency support:** copy the `mc_`
  values into upstream's fields with a fork migration, switch the fork code
  over, and stop writing the `mc_` columns. Never drop them. If upstream makes
  `amount` mean the account's currency, the copy becomes
  `amount := mc_amount` for foreign accounts. See D-002's "_Reconcile_".

## Known limitations

- **The default currency must have 2 decimals** (CAD, EUR, USD and so on).
  Fork code converts `amount` as if it were in the default currency's own
  minor units. Upstream (since #9313, v26.12.0) always stores `amount` in
  hundredths. The two agree only for 2-decimal currencies, so a JPY or KWD
  _default_ currency would be converted wrongly by a factor of 100 or 10.
  Foreign _accounts_ and _budgets_ in such currencies are fine.
- Writes that bypass `batchUpdateTransactions` get no `mc_amount` until
  `mc-recompute-pending` derives one from `amount`: the API's
  `addTransactions` without `runTransfers`, and bank sync's starting balance
  for a newly linked account.
- Budget templates and goals written in notes don't know about budget
  currencies.
