# Notes for AI agents working on this fork

Read this before you change anything on this fork. It covers what the fork is,
how its code is marked, and how to bring in upstream changes. The repo-wide
rules in [`/AGENTS.md`](../AGENTS.md) and
[`/.github/agents/pr-and-commit-rules.md`](../.github/agents/pr-and-commit-rules.md)
still apply.

## What this fork is

- A personal fork of [Actual Budget](https://github.com/actualbudget/actual)
  that adds **multi-currency accounts and budgets**. It was written entirely
  by AI agents for its owner's own budget, which is real data. Treat every
  change as one that could damage that data.
- [`README.md`](README.md): what the fork does, its status table and a dated
  log of the work, newest first.
- [`DATA-FORMAT.md`](DATA-FORMAT.md): how multi-currency data is stored:
  columns, units, preferences, the rules every write keeps, and known
  limitations. Read it before touching stored data or conversions.
- [`DEVIATIONS.md`](DEVIATIONS.md): **every** difference from upstream, by
  ID (`D-001` … `D-019`). Each entry says which upstream files it touches and
  how to drop it once upstream has its own version ("_Reconcile:_").
- It is not a proposal for upstream. Never open issues or pull requests about
  it on `actualbudget/actual`.

## Branches, tags and images

| Ref                      | What it is                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `master`                 | A mirror of upstream `master`. Never commit to it, only fast-forward it.                                                                                        |
| `multicurrency`          | All fork work. Every push builds and publishes `ghcr.io/jessedyck/actual-server:multicurrency` (`.github/workflows/fork-docker.yml`), so a push here goes live. |
| `claude/*`               | Agent working branches. They get merged or fast-forwarded into `multicurrency` only when the owner says so.                                                     |
| tags `v<version>-<hash>` | One per upstream sync: the upstream version, then the short upstream commit the sync is based on, e.g. `v26.12.0-ffcd266`.                                      |

The Docker workflow runs typecheck and the core and web-client tests before
it builds, so a failing commit never replaces the published image.

## Rules for fork code

- **Mark every edit to an upstream file** with `[fork:mc D-xxx]` in a
  comment, naming the `DEVIATIONS.md` entry. Use `// [fork:mc D-xxx]` in
  TS and `{/* [fork:mc D-xxx] */}` in JSX. `git grep -n "\[fork:mc"` must
  find every touch point.
- **Prefer fork-owned files** (the list is at the top of `DEVIATIONS.md`),
  for example `components/multi-currency/` and `hooks/useMultiCurrency*.ts`.
  Keep edits to upstream files small: an import, a wrapper, a hook call. Small
  edits are what make upstream merges manageable.
- **Prefix everything the fork stores with `mc_`**: columns, tables, synced
  preference keys. Then an upstream migration can never collide with them.
- **Know what the amounts mean** (the full reference is
  [`DATA-FORMAT.md`](DATA-FORMAT.md)):
  - `amount` is always in the budget's default currency, in hundredths,
    exactly as upstream stores it. Since #9313 (v26.12.0) upstream stores
    every currency with two implied decimals. Fork conversions assume
    `amount` is in the default currency's minor units, so the two agree only
    for a 2-decimal default currency (see "Known limitations" in
    `DATA-FORMAT.md`).
  - `mc_amount` is in the account's own currency, in that currency's
    **minor units** (JPY has no decimals, so ¥1000 is `1000`).
  - Fork code converts between them with `hundredthsToMinorUnits` /
    `minorUnitsToHundredths` (`loot-core/src/shared/multi-currency.ts`).
    Never pass `mc_amount` to upstream formatters such as `useFormat` or
    `integerToCurrency`. Use `useMultiCurrencyFormat` instead.
- **Record every change.** When you add or change a deviation, update its
  entry and the register table in `DEVIATIONS.md`. Add a dated line to the
  log in `README.md` for anything the owner would notice.
- **Commit messages:** follow `.github/agents/pr-and-commit-rules.md` as it
  stands when you commit. Since v26.12.0 it says commit messages and PR
  titles take **no** `[AI]` prefix (older fork commits have one).
- **Never regenerate snapshots on a Node without full ICU.** See "Known
  upstream test quirk" at the end of `DEVIATIONS.md`.

## Updating from upstream

The short version of the commands is under "Syncing with upstream" in
`DEVIATIONS.md`. These are the steps in full, with what the v26.12.0 sync
(2026-12-12, 388 upstream commits, 30 conflicted files) taught.

### 1. Fetch and look first

```bash
git remote add upstream https://github.com/actualbudget/actual.git  # once
git fetch upstream master --tags
MB=$(git merge-base origin/multicurrency upstream/master)
git rev-list --count $MB..upstream/master             # how far behind

# Upstream currency work the fork could adopt instead of its own code:
git log --oneline -i --grep=currenc $MB..upstream/master
# New migrations (check none touches mc_* data):
git diff --stat $MB upstream/master -- packages/loot-core/migrations
```

Upstream release tags (`v26.12.0` …) sit on release branches, not on
`master`, so `git describe` finds no tag. Take the version from
`packages/desktop-client/package.json` on upstream `master`.

### 2. Merge, never rebase

`multicurrency` is **never merged into `master` or upstream**. It only ever
takes upstream in. So keep every sync a real merge commit (`--no-ff`), and
never squash, rebase or cherry-pick upstream commits onto it. A merge commit
moves the shared starting point (`git merge-base`) up to the upstream commit
you merged, so the next sync only shows newer upstream changes and only
re-conflicts where both sides have moved since. Rebasing would also rewrite
pushed history and break the image `sha-` tags.

Do the work on a working branch started from `multicurrency`, then
fast-forward `multicurrency` to it (`git push origin HEAD:multicurrency`), so
the merge commit itself lands on the branch.

```bash
git switch -c claude/<topic> origin/multicurrency
git merge --no-ff --no-commit upstream/master
git diff --name-only --diff-filter=U                  # conflicted files
```

Size the conflicts before you start, smallest first:

```bash
for f in $(git diff --name-only --diff-filter=U); do
  echo "$(grep -c '^<<<<<<<' $f) $f"; done | sort -n
```

### 3. Resolve conflicts

There are three kinds:

1. **Lists and imports** (feature flags, handler types, modal cases, import
   lines): keep both sides. Drop anything upstream deleted. For example,
   upstream removed the `monteCarloReport` flag in v26.12.0, so the fork's
   copy of the list must not bring it back.
2. **Both sides changed the same logic**: write the combined version by
   hand, keeping upstream's new behaviour plus the fork's change. Read the
   upstream commit first (`git log $MB..upstream/master -- <file>`). Upstream
   fixes often belong in the fork's parallel code too. In v26.12.0,
   upstream's "Exit reconciliation" fix (`onExit`) and the boolean returned
   by `finishReconciliation` also had to go into `McReconcilingMessage` and
   `finishMcReconciliation`.
3. **Upstream rewrote the file** (hundreds of changed lines): take upstream's
   version and re-apply the fork's edits to it.
   `git diff $MB origin/multicurrency -- <file>` shows exactly what the fork
   added.
   - v26.12.0 examples: `AccountsPage.tsx` and `AccountMenuModal.tsx` (now
     account groups, mobile sheets), the budget menus (now a `useBudgetMenu`
     hook plus `BudgetMenuSheet`), and `createAccount` (now inside
     `batchMessages`).
   - Keep slow work, such as fetching a rate, out of `batchMessages`.

Files that conflicted in v26.12.0 and are likely to conflict again:
`accounts/Account.tsx`, `accounts/Header.tsx`, the mobile account and
transaction screens, `TransactionList.tsx`, the budget menus and their mobile
modals, `ScheduleEditForm.tsx`, `RuleEditor.tsx`, `settings/*`,
`global-events.ts`, `useFeatureFlag.ts`, `types/prefs.ts`,
`types/handlers.ts`, `server/main.ts`, `server/accounts/app.ts`,
`server/schedules/app.ts`, `transaction-rules.ts` and
`spending-spreadsheet.ts`.

If the only conflicts come from re-indented JSX (fork wrappers such as
`<McAccountTotalsProvider>` add a level), use
`git merge --abort && git merge -Xignore-space-change upstream/master`.

Check that no markers are left:
`git grep -nE '^(<<<<<<<|>>>>>>>) '`.

### 4. Commit the merge, then check

**Commit the merge before you run `yarn typecheck` or `yarn test`.** With
staged but uncommitted changes, lage hashes the working tree and fails on
symlinked skill folders (`git hash-object ... EPIPE`, "Unable to hash
.agents/skills/...").

```bash
yarn install
yarn lint:fix && yarn lint
yarn typecheck
yarn workspace @actual-app/core run test
yarn workspace @actual-app/web run test
yarn test                 # everything, through lage
```

Fix what breaks in a separate commit after the merge. What broke in
v26.12.0, and is typical:

- **Upstream removed or changed an API the fork uses.** For example:
  `FeatureToggle` lost `subFeatures`, `SettingsRow` lost `isNested`, and
  `integerToCurrency` lost its decimals argument. Restore it as a marked
  deviation or adapt the fork code, and note it in `DEVIATIONS.md`.
- **New upstream tests that mock `send` call by call** fail when fork code
  makes an extra server call (a budget month lookup, an account lookup).
  Mock the extra handler in the test, or stub the fork component, with a
  `[fork:mc]` comment. Don't change fork behaviour just to please a test.

### 5. Record, tag and publish

1. Update **Last upstream sync** at the top of `DEVIATIONS.md`, any
   deviation entries you changed, and the log in `README.md`.
2. Tag the result with the upstream version and upstream commit:

   ```bash
   VERSION=$(git show upstream/master:packages/desktop-client/package.json \
     | node -p "JSON.parse(require('fs').readFileSync(0)).version")
   TAG="v$VERSION-$(git rev-parse --short=7 upstream/master)"
   git tag -a "$TAG" -m "Upstream v$VERSION ($(git rev-parse upstream/master))"
   git push origin "$TAG"
   ```

3. Push the working branch. Moving `multicurrency` (and fast-forwarding
   `master` to `upstream/master`) publishes a new image, so do it only when
   the owner asks.

**Cloud sessions:** the git proxy there allows pushes only to the session's
`claude/*` branch. Pushing a tag gets cut off ("remote end hung up"), and
the GitHub API refuses to create refs. Leave the tag local and give the
owner the commands above.

## Sync history

| Date       | Upstream version | Upstream commit | Tag                | Notes                                                                                          |
| ---------- | ---------------- | --------------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| 2026-10-13 | 26.10.0 (dev)    | `832f43da`      | (none)             | Fork created from upstream `master`.                                                           |
| 2026-12-12 | 26.12.0          | `ffcd2664`      | `v26.12.0-ffcd266` | 388 commits, 30 conflicts; account groups, mobile sheets, two-decimals storage (#9313) merged. |
