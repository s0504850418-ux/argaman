# ARGAMAN — Implementation changelog

Meaningful milestones only. This is **not** a copy of `git log`; run that for
the full sequence. What is recorded here is what a future session would
otherwise have to reconstruct: why something exists, what it changed about
behaviour, and what a review found.

Each entry states whether **business rules or behaviour changed**. That column
is the one that matters: a refactor and a rule change look identical in a diff
and are not the same event.

---

## 2026-09-27

### The owner's instruction of 2026-09-27: one SOS rate, contract terms, catalog stage 2, "סניף", actions on top, expense corrections, the demonstration month

| | |
|---|---|
| **Commits** | `93bd5ff` to `938c3a0` on `staging`, then the demonstration month |
| **Business rules or behaviour changed** | **Yes**, on the owner's written instruction (`DECISIONS.md` §32 rewritten, §30 and §36 amended, new §37–§42). The only matrix change is the approved one of part D.4, plus the new owner-only `site_contract_terms` row |
| **Migrations** | `20260927100000`–`20260927100200` (SOS departure and billing decision, contract terms, commitment start, quota ledger, surcharges, duplicate imports), `20260927200000`–`20260927200200` (expenses, hour cost overrides, correction rows), `20260927300000` (demonstration flag and switch), `20260927300100` (the demonstration month, Staging only) |
| **API change** | Additive: contract terms, arrival commitment, SOS departure and billing decision, site quota, surcharge applications, ticket tier, expense correction and history, `PATCH /me/preferences`; new optional fields throughout. The fixed extra-hour rate constant removed |

- **One SOS rate for the whole call**, billed from arrival to departure with
  the first hour as the minimum, the rate from the site's contract terms
  before its plan (§32). The technician signs departure; a call resolved
  without it is not billed and waits for a management decision (§39). Calls
  open longer than six hours are on the owner's list the same day.
- **The commitment starts at one function**, `sosCommitmentStart`, which the
  SLA, the reminders and the customer's screen all read: the site's weekly
  window, Friday always closed, night coverage from its terms (§37, §38).
- **Catalog stage 2**: actual time leaves the quota through a ledger; a
  surcharge is approved before it is charged; the same file imported twice is
  a warning and continuing is recorded (§40).
- **"אתר" became "סניף"** wherever a person reads it; the service area is a
  list. **Every primary action is at the top** of its screen.
- **A wrong expense is corrected by a correction row**, never edited: both
  rows stay, with the reason, who and when; the recorder corrects their own,
  the owner any, payroll the owner only (§41 item 10).
- **Demonstration data** is flagged and filtered, never deleted; each
  employee's switch hides it from every list and summary; the SOS reminder
  sweep skips it; the September month on Staging exercises every rule above
  (§42).
- **Found on Staging by the demonstration month, fixed:** a list page that
  ended on a Hebrew name (sites and customers sort by name) failed with a 500,
  because the paging cursor was base64 of the raw name, which the runtime
  refuses outside Latin-1. The cursor is now UTF-8 first; an ASCII cursor
  issued before is the same bytes. The deploy smoke now records the owner's
  site list, whose failure had silently skipped every check that needs a site.
- **Call 1 on Staging** keeps its charge and its full credit, and now waits in
  the management queue (no departure was recorded). Nothing was invented for
  it.

### Part D — expenses: open entry, closed financial view

| | |
|---|---|
| **Commits** | On the part-D worktree branch, from `93bd5ff` |
| **Business rules or behaviour changed** | **Yes**, on the owner's written instruction of 2026-09-27, part D (`DECISIONS.md` §41; §16 amended; §28's "no break-even" bullet replaced). One matrix change, exactly the approved one: `expenses` (R) and (C) gain `office_staff`, never payroll (`PERMISSION_MATRIX.md`, before/after table). RLS widened for the office on `expenses` and `expense_categories`, payroll excluded |
| **Migrations** | `20260927200000` (cost classification, attribution, payroll flag and guards, the office's RLS policies, the ready categories, backfill), `20260927200100` (`technician_hour_cost_overrides`, append-only, owner-only RLS) |
| **API change** | Additive: `GET /expenses/:id`, `GET /technician-hour-cost`, `POST /technician-hour-cost/overrides`; new optional fields on expenses and categories; `cash_flow` on `/financial-dashboard`. Category writes moved to `expenses` (VF) and the import history reads to `expenses` (import) — both owner-only as before |

- **The office records expenses** on the web and on the phone (the existing
  "הוצאות" link and screen, now offered to the office; the phone's office home
  gains one button), sees the rows with who recorded each and when, and gets
  no total, no category management, no import and never payroll.
- **Payroll is enforced three times**: the API (every read, by id, by filter,
  on create), RLS (a direct table read by a signed-in office employee), and a
  trigger (a payroll row recorded by anyone but `owner_admin`, on every
  connection). A payroll category is never reopened (API and trigger).
- **Found while testing, fixed here:** widening `expenses` (R) would have
  handed the office the expense-import history (`GET /expenses/imports`,
  `/expenses/import/:id` were authorized under read). They now read under the
  import row, which did not change.
- **Cost classification** is required on every row (database check), preselected
  from the category and changeable; attribution to customer / site / visit on a
  direct cost, kept consistent by a trigger. Backfilled categories on Staging:
  "דלק" and "חלפים" (fixed / overhead) — listed in §41.
- **The owner's home** (web `/dashboard`, phone `/staff`) gains "תזרים" (money
  in, gross, "כולל מע״מ", against money out as recorded) and the technician
  hour cost (computed, or "אין מספיק נתונים" and why; a typed-in figure beside
  it, marked "הוזן ידנית"), with its own screen on both surfaces. The seed now
  carries a month of demo costs and worked visits, so a locally seeded
  database shows a number.
- **Not built, by instruction:** break-even and client profitability — §41
  records what each will be computed from.

---

## 2026-09-24 (afternoon)

### The round after the owner's walk-through: the real price list, SOS closing and a reminder ceiling, a credit cap, seven small fixes, calls, the phone's file picker

| | |
|---|---|
| **Commits** | `5835bc7` … `c54417a` on `staging`, one or more per section of the owner's list |
| **Business rules or behaviour changed** | **Yes**, each on the owner's written instruction: the plan catalog (DECISIONS.md §29), who may close an SOS and when reminders stop (§30), the credit ceiling (§31). One permission row added, `sos_requests` (close), on the owner's instruction. No RLS change; no billing rule changed |
| **Migrations** | `20260924100000` (catalog data, guarded), `20260924110000` (SOS: `manual_handling_required_at`, `closed_by_employee_id`, the handler constraint accepts a closer, one log event type), `20260924120000` (`call_logged` lead activity) |

- **Not done, by instruction:** the maintenance catalog (section 5) is a plan
  in the owner's report, with the questions it needs answered — among them a
  conflict between the new SOS wording and DECISIONS.md §1.
- **Found and reported, not fixed:** `compensation_due` is written only when
  an arrival is recorded, so a call nobody reached reads "not required"
  (`routes/sos.ts:530-541`); no document decides that case.
- **Why the owner could not close an untaken SOS:** two layers — resolving
  was the claim authority, and `sos_requests_claimed_has_handler` demanded a
  handler on every call that is not open. The close route and
  `closed_by_employee_id` answer both.
- **The file picker** closes the gap recorded in the night entry below:
  `expo-document-picker` ~57.0.2; its config plugin only sets iOS iCloud
  entitlements, so `app.json` and `eas.json` are unchanged.

---

## 2026-09-24 (the night of 23–24)

### The owner's night list: the phone mirrors the web, every list pages, the evidence chain files, the connection ceiling

| | |
|---|---|
| **Commits** | After `c3f6eca` on `staging`, four commits, one per item |
| **Type** | Nine web areas mirrored onto the owner's phone; every phone list paged; the deploy pipeline's reports actually filed; the API through the pooler; one data-repair migration |
| **Tests** | `performance-budgets.test.ts` gains the phone-list case (derives the paginated client functions from the api-client source, refuses a phone file that reads one without `usePagedList` or a stated reason); `deploy-workflows.test.ts` holds the filing step and the pooler host; the smoke records a failed sign-in as a row |
| **Migration change** | One: `20260923230000_repair_auth_rows_made_by_sql` — sets the timestamps and empty token columns Auth itself sets, on rows written by SQL (data, not schema; a no-op wherever Auth wrote every row) |
| **API change** | None |
| **Business rules changed** | None. The mirror rule (§18) applied; three standing technical decisions recorded |

- **The phone, item 1.** `/staff/plans/<site>` (change and freeze, with the
  notice and upgrade-only rules in the web's words), `/staff/customer-users`
  and `/staff/employees` (list, invite, update, password reset),
  `/staff/checklists`, `/staff/audit`, `/staff/reconciliation`,
  `/staff/search`, `/staff/expenses/imports` (+ one run), and the CRM —
  dashboard, leads with create, detail with every action, convert, import
  runs. Expense categories are managed on the expenses screen as on the
  web. Not mirrored, and why: the two upload steps (a lead CSV, an expense
  workbook) need a file picker the app does not have; adding
  `expo-document-picker` is a native module, which changes the APK the owner
  is building from the committed state, so it is the owner's call
  (`CURRENT_STATUS.md`). Everything after an upload is on the phone.
- **Paging, item 2.** `usePagedList` in mobile-core; every owner, customer
  and field list reads through it, the shared inbox included (which the new
  test caught). `PERFORMANCE.md` §7.
- **The evidence chain, item 3.** Two causes, both in the logs. The role
  smoke crashed at sign-in on every deploy because two test accounts written
  by SQL had null timestamps Auth cannot read (a 500 from `/token`); the
  migration repairs them and the smoke no longer stops at a failed sign-in.
  And nothing was ever filed because the pipeline's token is a scoped PAT
  the Management API runs read-only; the reports now go through the pooler
  with the database password (`scripts/file-staging-reports.mjs`), and a
  filing that fails fails the job.
- **The two E2E failures, item 4.** Not flakes: the API had hit the
  database's 60-connection ceiling (some four hundred times that afternoon),
  so `/me` answered 500 and a customer was shown the staff dashboard as
  "unidentified" while a ticket list never rendered. The function now
  connects through Supavisor when the deploy names the pooler host, and the
  web's identity read retries once on a momentary failure.


| | |
|---|---|
| **Commits** | After `b3050d2` on `staging` |
| **Type** | A new landing screen for the owner on the web and on the phone; one additive endpoint; a correctness fix to an existing one |
| **Tests** | `tests/integration/business-summary.test.ts` (new); `financial-dashboard.test.ts` gains the month bounded by the business day, the receipts' net figure and the charges' one total; the month helper in `business-rules`; the month name on both clients; the role smoke asks for the new endpoint as every role |
| **Migration change** | None |
| **API change** | Added: `GET /business-summary` (owner only). `GET /financial-dashboard` gains `charges.charge_count/net_total/vat_total`, `receipts.net_total/vat_total` and `net_amount/vat_amount` per receipt. **Behaviour corrected:** its `from`/`to` window now bounds `created_at`, `paid_at` and `issued_at` by the business day in Jerusalem; it compared a date to an instant in UTC, so a payment received at 00:30 on the first of a month was counted in the month before |
| **Business rules changed** | **Recorded, not changed:** `DECISIONS.md` §28 holds the owner's rules for the screen — charges and receipts are two numbers, a balance is a position, every amount before VAT with the gross marked, the month by the business timezone, no break-even and no cash-flow. The matrix, RLS and the money rules are untouched |

- **What the owner sees now.** Four rows: the business (active customers,
  sites, plans), today (visits planned / done, tickets open, emergencies open
  — the emergency tile stands out and opens the call waiting longest), the
  named month (charges created, money received, expenses recorded), and the
  position (open balances marked cumulative, expected billing from the plans
  in force). Every tile opens the full screen. The office and a senior
  technician keep the attention board.
- **The same screen on the phone** (§18): the same tiles from the same two
  endpoints in `apps/mobile-app/app/staff/index.tsx`, and the site list and
  the money screen open on the status and the month a tile names.
- **What was already there, and what was not.** `GET /financial-dashboard`
  already carried the open balance, the charges by type, receipts, expenses
  and expected billing; nothing of that was rewritten. What it lacked was one
  net figure for the charges, a net figure for the receipts (read from the
  settled charges, not divided out of the gross), and a window that respects
  the business day. The counts — customers, sites, today's visits, open
  tickets, open emergencies — had no endpoint and were page sizes with a
  `+`; `GET /business-summary` gives exact counts.
- **The phone's lists page** (fixed the same night, on the owner's later
  instruction): `usePagedList` in mobile-core reads the next page on request
  on every owner, customer and field list; the budget test derives the
  paginated client functions from the api-client's source and refuses a phone
  file that reads one without the hook, or names why one page is the answer.
  The expense categories are managed on the phone as on the web, which the
  mirror had missed.

### The owner's one push after the Staging QA of 2026-09-22

| | |
|---|---|
| **Commits** | `d9c0b72` (PR #3 merged) through the tip of `staging` on 2026-09-23; work happens on `staging`, `main` follows it |
| **Type** | A performance root cause and its fixes; blocked processes finished; owner decisions implemented; the owner's surface on the phone |
| **Tests** | 94 files / 2,196 tests before. Integration **45 files / 851 tests** and permissions **3 / 197** green locally on 2026-09-23; unit **50 / 1,018**. New: `sites-write`, `customers`, `sos-reminders`, `visit-roll`, the Expo push adapter, the request memo, the shell, soft reads, landing rules. Two Playwright specs and a role smoke script run on every Staging deploy |
| **Migration change** | One: `20260923100000_scheduled_jobs` — pg_cron, pg_net, a Vault-held jobs key and the two schedules, every step guarded |
| **API change** | Added: `POST /sites`, `PATCH /sites/:id`, `GET /customers`, `GET /customers/:id`, `PATCH /customers/:id`; `GET /financial-dashboard` gains `receipts` and `expected_billing`; the job calls answer per step. Nothing removed |
| **Business rules changed** | **Yes**, each recorded: `DECISIONS.md` §24 (daily visit roll), §25 (SOS reminder schedule), §26 (customers without a lead), §27 (the scheduler), and §18 amended (the owner's full mobile surface). The permission matrix, RLS, the money rules and the visit-closing rule are unchanged |

- **Why Staging was slow.** The Supabase logs of the QA session showed every
  API call from the web server at p50 2.0 s: Vercel ran the Next.js server in
  Washington (its default region), the database and Auth are in Frankfurt, and
  the api function ran beside the caller. The owner moved the Vercel function
  region to Frankfurt; p50 fell to 0.45 s. The app then stopped resolving
  `/me` twice per page (React `cache()`), lost its three waterfalls, streams a
  shell before the data, and fits a phone with the menu closed by default
  (`PERFORMANCE.md` §1 has the before/after table).
- **Invitations, end to end.** Six accounts, one per role, created through the
  real invitation screens to plus-addresses of the owner's mailbox by
  `tests/e2e/admin/invitations.spec.ts`; the links landed on
  `/auth/set-password` and passwords were set in a browser. A repeated
  invitation used to answer 500, because Supabase Auth refuses an address it
  already holds and its admin listing failed on Staging; the identity is now
  found in `auth.users` first.
- **The scheduler, and what it exposed.** Nothing had ever called the two job
  endpoints. pg_cron now does, with a key generated in the database and kept
  in Vault; within an hour `job_runs` held its first `succeeded` rows and 213
  in-app deliveries went out. SOS reminders did not exist beyond two enum
  values; they do now. The visit window rolls daily.
- **Every role straight at the API.** `scripts/staging-smoke.mjs` signs in as
  all six roles on every deploy, asks for what the matrix grants and withholds
  (the eight rows where `site_employee` differs from the account owner, the
  senior technician's field authority without money or CRM), uploads a real
  photograph to the private bucket, confirms it, downloads it through a signed
  URL and closes a ticket with it — and proves the refusal without one.
- **What the owner asked for on the screens.** A customer and a site without a
  lead, a customer card grouping a customer's sites, every checklist item its
  own row with its own state and note on the visit page, receipts separated
  from charges on the dashboard with expected monthly billing from the plans in
  force, and a technician who no longer lands on the office dashboard.
- **Push, both sides.** The Expo push adapter beside the in-app one; the app
  asks permission at sign-in and registers its device through the server-owned
  registry. FCM credentials in expo.dev are the owner's, in progress.
- **Not done, and why.** No Android build was installed: `eas init` needs an
  Expo login this machine does not have, and the Expo connector's user is not
  a member of the `argaman-il` organisation. `RELEASE.md` says what is left.

---

## 2026-09-15

### Two blockers from the independent QA of c9e4a3e

| | |
|---|---|
| **Commits** | The two after `c9e4a3e`: the extensions migration, then the mobile dependency gate |
| **Type** | Defect fixes. The independent QA of `c9e4a3e` gave FAIL FOR STAGING on two blockers: CI's database job red on the real Supabase image, and `pnpm run build` / `verify` red on the mobile dependency check |
| **Tests** | 92 files / 2,187 tests before, **94 files / 2,196 tests** after. New: `tests/integration/extensions-schema.test.ts` (4) and `tests/unit/mobile-dependency-gate.test.ts` (5) |
| **Migration change** | One, additive: `20260915120000_btree_gist_recreated_in_extensions` |
| **API change** | None |
| **Business rules changed** | **No** |

- **Blocker 1 — low finding 3 was never fixed on Supabase.** Migration
  `20260915110000` moved an extension with `alter extension … set schema`, and
  only when the migrating role owned it. On a Supabase project the `postgres`
  role never does — the platform creates extensions as `supabase_admin` — so
  the guard was false, `btree_gist` stayed in `public`, and CI's database job
  (real Supabase image) failed two tests: the schema assertion, and the seeded
  accounts' password helper, which named `extensions.gen_salt` on a database
  where pgcrypto was still in `public`. The new migration does what a
  non-superuser may do there: drop `btree_gist` and create it again
  `with schema extensions`, with the one dependent constraint (overlapping plan
  versions) dropped first and put back unchanged, no CASCADE anywhere. The same
  statements run unconditionally on every server. `pgcrypto` is left alone: a
  Supabase project ships it pre-installed in `extensions`, owned by the
  platform. The test fixture now installs pgcrypto where Supabase does, and
  `scripts/local-logins.mjs` reads pgcrypto's schema from the database instead
  of assuming one. The integration suite proves the migration on a database
  shaped like a Supabase project (extension in `public`, moved back by
  drop-and-create) and proves the helper with pgcrypto in `public`; ownership
  is the one thing only CI's database job can vary.
- **Blocker 2 — the mobile dependency gate depended on the network.**
  `expo install --check` asks api.expo.dev what each package's version should
  be, so the same tree passed at 19:04 and failed at 19:31 when Expo published
  `expo` 57.0.23 and two 57.0.18 modules. `expo`, `expo-image-manipulator` and
  `expo-image-picker` are on those versions now, with the lockfile. The build
  runs the check through `apps/mobile-app/scripts/check-dependencies.mjs`,
  which forces the CLI offline: it then validates against
  `expo/bundledNativeModules.json`, the map inside the installed `expo`
  package that the lockfile pins. The verdict depends on package.json and the
  lockfile alone. Taking a newer patch is a decision made by hand with
  `npx expo install --check` and a network; a unit test states the same
  contract without the CLI.
- **Also, in CI.** The database job excluded the local mail container under
  its old name, `inbucket`, which the CLI no longer recognises, so the
  container started anyway and the first run after these fixes failed to bind
  its host port on the runner — after every migration, the new one included,
  had applied on the real Supabase image. The exclusion now names `mailpit`.

### QA fix round: B1, B2, H1–H3, M1–M7 and ten lows

| | |
|---|---|
| **Commits** | From `2a420b1` (M1) to the documentation commit that carries this entry; one or more per finding, run `git log --oneline db6782c..` |
| **Type** | Defect fixes and missing flows from a QA review: two blockers, three high, seven medium, ten low |
| **Tests** | 74 files / 1,974 tests before, **92 files / 2,187 tests** after, all passing. New suites include `auth-invite-recovery`, `staging-bootstrap`, `overage-client-flow`, `sos-field-flow`, `rls-remaining-tables`, `offline/custody`, `offline-reconciliation`, `deploy-workflows`, `harness-exit-code` |
| **Migration change** | Two, both additive: `20260915100000_offline_reconciliation` (the office queue for unsent offline work) and `20260915110000_extensions_out_of_public` |
| **API change** | Additive only: `POST /offline-reconciliation`, `GET /offline-reconciliation`, `POST /offline-reconciliation/:id/resolve`. Creating an overage now checks a technician's work is their own. CORS no longer answers `*` |
| **Business rules changed** | **No new rule.** Four implementations brought in line with rules already written down: a technician may raise an overage only on their own work (the matrix note); an escalated SOS is picked up by a senior technician, not reclaimed by the technician who escalated it (STATE_MACHINES §3); an SOS is billed for its measured duration, not a duration rounded to the minute (DECISIONS §1); unsent offline work is sealed or handed to the office rather than wiped (OFFLINE_SYNC_SPEC §7, DECISIONS §23) |

- **B1.** The API base URL is `<project>/functions/v1/api`; the function also
  stripped the wrong prefix. Both env schemas refuse the old shape, and the
  Staging workflow checks the secret before the database.
- **B2.** Invitation and recovery links land on `/auth/confirm`, which verifies
  the token or exchanges the code and opens `/auth/set-password`; a forgotten
  password page; Hebrew errors with no user enumeration; Hebrew templates. The
  mobile app handles no links: an invited technician chooses a password in the
  browser.
- **H1.** Every mobile dependency on Expo SDK 57; the mobile build script runs
  typecheck, `expo install --check` and an Android export.
- **H2.** `createOverage`, and a form on the web ticket, visit and SOS screens
  and the field ticket, visit and SOS screens; live-only on the phone.
- **H3.** The seed creates identities with no password; `pnpm db:local-logins`
  sets one locally only; `supabase/bootstrap/owner-admin.sql` attaches the
  first owner_admin.
- **M1, M7.** A failing test fails the embedded run; no database is dropped
  mid-run.
- **M2.** The finance screen states how SOS is billed.
- **M3.** Field SOS list and detail screens, every action live-only and offered
  by the same rules the server runs.
- **M4.** RLS tests for fourteen tables, reads and writes.
- **M5.** Sealed unsent work per person, explicit discard, hand-over to
  `/reconciliation`.
- **M6.** `deploy-production.yml` uses the pinned `vercel pull` / `build` /
  `deploy --prebuilt` sequence with Production-only project ids.
- **Lows.** CORS without a wildcard; malformed API bodies as
  `MALFORMED_RESPONSE`; extensions out of `public`; 1800 s token lifetime in
  the documents; `proxy.ts`; exact SOS duration; Jerusalem-day purge;
  vitest 4.1.11 and uuid 11.1.1 under xcode (one moderate advisory remains, with
  its reason in `TESTING_STATUS.md`); Hebrew error pages; transient refresh
  failures no longer sign a technician out.
- Also found and fixed on the way: `deno check` failed on the function, and two
  `deno lint` problems.

---

## 2026-09-14

### Eight QA findings, D1 to D8

| | |
|---|---|
| **Commits** | `3311b5f` (D1, D2), `134eca7` (D3, D4), `cf4b583` (D5–D7), and the documentation commit after it (D8) |
| **Type** | Defect fixes from a QA review. Three HIGH, one MEDIUM, four LOW |
| **Tests added** | `tests/unit/mobile-session-restore.test.ts` 16, `tests/unit/sign-out-scope.test.ts` 10, `packages/mobile-core/src/offline-database.test.ts` 23, `tests/unit/offline-key-hygiene.test.ts` 4, `tests/unit/admin-navigation.test.ts` 6, importer races and throttling 4, policy table 1, permissions 6, constraints 5 |
| **Migration change** | None |
| **API change** | None to the surface. Lead import preview and confirm can now answer 429 |
| **Business rules changed** | **No.** Every fix restores a rule that was already stated: offline field work, what the ordinary sign-out means, encryption at rest, one person's cache, the permission matrix, a run confirmed once |

- **D1 — HIGH.** With an expired access token and no network, supabase-js keeps
  the session but reports `null`, and the provider treated that as a sign-out:
  the field record was deleted and a technician who could not sign in was
  asked to. "Signed in" is now read from storage as well; a retryable refresh
  failure keeps the session, a refusal ends it. A token that cannot be
  refreshed is reported as a network failure instead of producing a 401 that
  reads as revocation.
- **D2 — HIGH.** `signOut()` defaults to `global`, so the ordinary sign-out on
  either client revoked every session. Both now name `local`, and only "every
  device" names `global`, from one shared definition guarded by a test.
- **D3 — HIGH.** `useSQLCipher` linked SQLCipher, and nothing ever issued
  `PRAGMA key`: the offline cache was a plain file. A random 256-bit key is now
  made once, kept only in the keystore, applied first on every connection, and
  a build without SQLCipher is refused.
- **D4 — MEDIUM.** The cache was bound to a role, not a person. The database
  records its owner and wipes on a mismatch before the store is handed out;
  the provider serialises open, wipe and close.
- **D5 — LOW.** The overage queue was offered to a senior technician the matrix
  gives no access to it.
- **D6 — LOW.** A confirmation could import a run a second time, reproduced
  before the fix; the run is now locked and its transition conditional, and
  both import steps are rate limited.
- **D7 — LOW.** Three CRM-era tables had no permissions-suite case, and the
  external identity indexes had no direct test.
- **D8 — LOW.** The Playwright config fell back to a local address that both
  documents said did not exist; an unread `extra.argamanEnv` sat in app.json;
  counts and the SQLCipher prose had drifted.

**Not fixed, and recorded here so it is not forgotten.** Fourteen older tables
with RLS enabled have no case in the permissions suite either — among them
`employees`, `expenses`, `audit_log` and `customer_users`. Some are covered
indirectly by integration tests. Outside D7's scope, and not widened without
being asked. And `OFFLINE_SYNC_SPEC.md` §7's reconciliation of unsynced work on
sign-out or disablement is still unbuilt: the owner-mismatch wipe discards the
previous person's unsent queue, exactly as the sign-out wipe already did.

### The one-time import path from the temporary CRM

| | |
|---|---|
| **Commit** | `9a7050d` |
| **Type** | New capability, decided by the owner (`DECISIONS.md` §20); one interpretation recorded (`IMPLEMENTATION_PLAN.md` 16) |
| **Tests added** | `packages/server-core/src/lead-import/rows.test.ts`, 16 cases — the row reader refuses rather than guesses; `tests/integration/lead-import.test.ts`, 12 cases — management only, a dry run that writes nothing, an all-or-nothing confirmation, owners by sign-in e-mail, and a repeated export that creates nothing |
| **Migration change** | `20260914100000_lead_import.sql`: external identity on `leads` and `lead_activities`, unique where present; `lead_import_runs` |
| **Business rules changed** | **No.** The pipeline order, the lost-reason rule and the matrix all apply unchanged; the import is confined to `owner_admin` by owner instruction |

`docs/TEMP_CRM_IMPORT_CONTRACT.md` fixes the two CSV files the temporary tool
must export and what the importer does with them. A preview records the run
with its files and writes no lead; a confirmation plans the stored files again
inside one transaction and writes everything or nothing. Owners are matched by
the address they sign in with and never guessed; an address that maps to nobody
is reported by name and blocks the row. Every imported record carries where it
came from and what it was called there, so a second import of the same export
finds it and creates nothing. The admin screen is `/crm/import`, management
only. What remains of roadmap phase 1 is the owner's: the Airtable base, built
to §7 of the contract.

### One role-aware mobile app

| | |
|---|---|
| **Commit** | `9ac7b25` |
| **Type** | Architecture change, decided by the owner (`DECISIONS.md` §18) |
| **Tests added** | `packages/mobile-core/src/roles.test.ts`, 4 cases — every role lands on its surface, and only the two field roles may open the offline layer |
| **Migration change** | None |
| **Business rules changed** | **No** |

The technician and customer Expo applications became one, `apps/mobile-app`,
id `co.il.argaman.app`, with three surfaces behind one sign-in: field, portal
and staff. The offline provider stays at the root so a session ending still
reaches the wipe, but it is inert for anyone who is not a field role — the
SQLCipher store module is loaded only once `GET /me` has said technician or
senior technician, and is wiped, closed and dropped when the session ends.
Every old identifier moved with the code: Maestro app ids, the deep-link
scheme, the secret-hygiene paths, the test imports, the documents. The
Maestro technician flows also received the strings the screens actually
render; they had asserted wording no screen ever showed. Recorded, not fixed:
a cold start with no network still stops at the identity error, which
predates the merge.

### The customer portal on the web

| | |
|---|---|
| **Commit** | `2fe0aaf` |
| **Type** | Architecture change, decided by the owner (`DECISIONS.md` §19) |
| **Tests added** | `tests/e2e/admin/customer-portal.spec.ts` — a customer lands in the portal and opens a ticket. Written, never run, like the rest of the Playwright suite |
| **Migration change** | None |
| **Business rules changed** | **No** |

The web application became the one role-aware web surface. A customer signing
in lands under `/portal`, an employee reaching it is sent back to the staff
screens, and the notice that told customers to use the customer app is gone.
The portal mirrors the mobile portal surface screen for screen, every page a
server component and every write a server action, with a rendered change id
making a resubmission the same request. The pure portal logic moved into
`packages/client-core`, imported by both clients so they cannot answer
differently; nothing React Native moved with it.

### The roadmap, reconciled, and the four rules from the owner's review

| | |
|---|---|
| **Commit** | `846d345` (2026-09-13) |
| **Type** | Documentation |
| **Tests added** | None |
| **Migration change** | None |
| **Business rules changed** | **Yes — four confirmed**, none built: one plan per site (already enforced), parts passed on by default, owner-managed expense categories (already enforced), parts-only quotes with no numeric threshold. `DECISIONS.md` §14–17 |

`MASTER_PLAN.md` became the roadmap and the tracked documents were brought
into agreement with it, correcting the roadmap where the documents were right.
Decisions 14 to 21 were recorded, including the two client-shell decisions the
commits above implement, the temporary CRM with its corrected rationale, and
data retention. The owner's reviewed copies of three specification documents
were ported rule by rule rather than swapped in, so nothing decided after the
freeze was lost.

---

## 2026-09-11

### Two migrations shared a version prefix

| | |
|---|---|
| **Commit** | `1dffb18` |
| **Type** | Latent defect, found by inspection before the first deploy |
| **Tests added** | `tests/unit/migration-filenames.test.ts`, 4 cases |
| **Migration change** | `20260910140000_sos_hourly_rate.sql` renamed to `20260910150000_...`. Applied order unchanged; it already sorted second |
| **Business rules changed** | **No** |

`20260910140000` belonged to both `sos_assigned_event` and `sos_hourly_rate`.
The test harness applies migrations by sorting filenames, so both ran in a
stable order and every suite passed. The Supabase CLI keys
`supabase_migrations.schema_migrations` on the version prefix alone, so the pair
would have collided on the first hosted `supabase db push` — during the Staging
deploy, which is the worst place to learn it. No hosted database had ever seen
either version, so the rename was free.

The new test holds uniqueness, the naming shape, and the agreement between
filename order and version order. The harness is structurally unable to notice
this class of bug, so it needed asserting directly.

### GitHub remote connected

| | |
|---|---|
| **Commits** | `7bb13eb`, plus the initial push |
| **Business rules changed** | **No** |

`origin` set to the private repository, `main` pushed. First time any of this
code has existed outside the development machine. The `staging` branch was
deliberately **not** created: pushing it fires the deploy workflow, and a deploy
with no project and no secrets fails at its first command.

---

## 2026-09-10

### SOS pricing rewritten to the confirmed business rule

| | |
|---|---|
| **Commit** | `6df1fae` |
| **Type** | Business rule change, owner-confirmed |
| **Tests added** | The whole SOS block in `tests/unit/crm-rules.test.ts` replaced; the SOS block in `tests/integration/billing.test.ts` replaced |
| **Migration change** | `20260910150000_sos_hourly_rate.sql` — `sos_hourly_rate` on `plan_templates` and on `site_plans`, both nullable, both non-negative |
| **API change** | Plan terms accept and return `sos_hourly_rate`; the charge snapshot carries it |
| **Business rules changed** | **Yes, and this replaced a wrong rule** |

The previous reading — 500 ILS per hour with a 500 ILS minimum — was wrong and
was removed from everywhere, along with the rule that routed a partial hour to
office review purely because pricing was undefined. The confirmed rule: the
customer's package sets the hourly rate, three are in use at 400, 300 and 200,
and billing is **proportional to the actual duration** with no rounding up and
no minimum.

The rate went on `site_plans` because that already *is* the package and is
already versioned with an exclusion constraint forbidding overlapping
versions — so there is no second pricing source needing its own history. The
column is nullable **with no backfill**: a plan with no rate is reported to the
office rather than priced, because stamping a default would repeat the mistake
the removed rule made.

Billing reads the plan version in force when the call-out was **raised**, not
resolved. Recorded as interpretation 14. It means a catch-up run months later
reaches the same figure as a run the same week, which is what allows a billing
run to be repeated at all.

Tests cover all three worked examples exactly: 200 × 90 min = 300,
300 × 30 min = 150, 400 × 135 min = 900. Plus historical version correctness,
idempotence, no duplicate charge, decimal exactness, and both refusal paths.

### Five confirmed adversarial-review defects fixed

| | |
|---|---|
| **Commits** | `6050753`, `8d42723`, `cb903da` |
| **Type** | Defect fixes from an adversarial review |
| **Tests added** | `admin-crm.test.ts` +8, `crm-dashboard.test.ts` +2, `leads.test.ts` +3, `identity-operations.test.ts` +2 |
| **Business rules changed** | **No** — each fix restored a rule that was already stated |

| # | Defect | Fix |
|---|---|---|
| 1 | Closed leads still reported as today or overdue follow-ups | A won or lost lead's bucket is `none`. The date is kept; it stops being work |
| 2 | An empty custom follow-up date silently cleared the follow-up **and recorded it as completed** | The decision became a named pure function. An empty box asks for nothing and is refused |
| 3 | A lead-owned quote rendered a null title and a link to `/customers/null` | The title falls back to the lead; the link points at the lead, and at the site once one exists |
| 4 | The unassigned count and its drill-down list used different rules | One link builder pairs "no owner" with "still open" by construction, so a new link cannot forget it |
| 5 | **High.** Inviting a customer user with an e-mail already belonging to an employee **sent the invitation and then failed with a 500** | The duplicate check is symmetric and runs **before** the provider is asked. The test asserts nothing was sent |

Defect 5 is the one worth remembering: the side effect happened before the
failure, so a retry would have sent a second invitation. The regression test
asserts the *absence* of the side effect, not just the error code.

### Security and SOS journal fixes

| | |
|---|---|
| **Commits** | `cb95dd6`, `7097683`, `020c866` |
| **Business rules changed** | **No** |

Both ends of a device hand-over revoke correctly; the mail-sending endpoints
gained rate limits; a hand-routed SOS records its own journal event rather than
looking like a second opening; the late-arrival compensation flag reaches the
charge; and no month is billed early.

### Windows test-harness flake

| | |
|---|---|
| **Commit** | `1ff7513` |
| **Business rules changed** | **No** |

`embedded-postgres` removed its own data directory immediately after
force-killing the server, before Windows released the backend's file handles.
Removal failed with `ENOTEMPTY` inside `stop()`, so a run with every test green
exited red before the build step. The harness now owns the directory and removes
it with retry backoff, leaving a temporary directory behind rather than failing
a green suite.

### CRM built

| | |
|---|---|
| **Commits** | `24cedbf`, `97a240a`, `cff88de` |
| **Tests added** | `leads.test.ts`, `lead-conversion.test.ts`, `crm-dashboard.test.ts`, `crm-access.test.ts`, `crm-rules.test.ts`, `admin-crm.test.ts` |
| **Migration change** | `20260910130000_crm_leads.sql` — leads, lead activities, and `quotes.lead_id` |
| **API change** | Ten endpoints, additive. Eight new permission-matrix rows |
| **Business rules changed** | **Yes — a new product area**, per owner instruction |

Leads with the full pipeline, manual assignment only, follow-ups with today and
overdue views, notes, an activity timeline, lost reasons, global search
integration and an audit trail. Four Admin screens.

Two properties were designed against explicitly:

- **Winning is not converting.** `stage = 'won'` creates nothing. An explicit,
  idempotent `POST /leads/:id/convert` creates the customer, the site and the
  contact relationship in one transaction and returns the same pair when called
  twice. The lead survives with its whole history and points at what it became.
- **A quote may belong to a lead.** `quotes.lead_id` beside `quotes.site_id`,
  exactly one set. No quote rule changed. The consequence is downstream: an
  accepted quote becomes billable only once it has a site.

### The four frozen technical decisions built

| | |
|---|---|
| **Commits** | `24cedbf`, `8d42723`, `ac0b818` |
| **Migration change** | `device_tokens`; the SOS assigned-event journal |
| **API change** | `POST /sos/:id/assign`, three device-token endpoints, four identity endpoints |
| **Business rules changed** | **Yes**, all four owner-confirmed |

Advance subscription billing; an SOS at a site with no technician history routed
to the office queue rather than guessed at; the server-owned push token
registry; and identity operations behind a port against the Supabase Auth Admin
API, with the service-role credential server-side only and no password
travelling in either direction.

### Phase 16 hardening

| | |
|---|---|
| **Commits** | `49ebba6`, `ab07a10`, `e3a7d65`, `a8babdb`, `3f199ad`, `00b095a` |
| **Tests added** | `rate-limiting.test.ts`, `api-compatibility.test.ts`, `performance-budgets.test.ts`, `secret-hygiene.test.ts`, `observability.test.ts` |
| **Business rules changed** | **No** |

Per-actor durable rate limiting on creation, approvals, finance, uploads, search,
permission changes and the heavy jobs. The `/api/v1` promise guarded by a
committed fixture, so a removed route or error code fails the build. Secret
rules enforced by test rather than by eye. The threat model and operations
documents.

**Review finding worth recording:** "logout all devices" was listed as decided
and implemented nowhere — the Admin web had no sign-out at all, which also meant
the technician app's encrypted-cache wipe was unreachable. Fixed in `a8babdb`.

### Phases 14 and 15 — the Admin interface and the customer app

| | |
|---|---|
| **Commits** | `6f563d4` through `b6ddba1`, and `c0b1a86` through `3c7eac0` |
| **Business rules changed** | **No** — screens over endpoints that already existed |

Every operational area got a screen. The Admin web has **no `use client`
anywhere**: the session is an httpOnly cookie and the access token never reaches
the browser. That is why shadcn/ui, which the checklist specified, is not
used — its components are client components. Recorded as a stated divergence
rather than hidden.

---

## 2026-09-09 to 2026-09-10 — the core build

Compressed, because none of it is contested. Commit range `585c38f` to
`00b095a`.

| Phase | Commits | What it established |
|---|---|---|
| 1–2 Foundation | `8368c3a`, `1b67b44` | pnpm workspaces, strict TypeScript, lint, CI, Supabase config, migrations, seed |
| 3 Database | `1b67b44` | The full ERD as migrations, with constraints enforced **in the database** rather than in the client |
| 4 Auth | `b5dc781` | **Two independent authorization layers** — RLS and API middleware — both generated from the permission matrix and both proven separately |
| 5 Business rules | `4f80f71` | Money as a decimal string in minor units, business dates as strings, and exhaustive state-machine coverage in both directions |
| 6 Vertical slice | `aa87313` | One flow end to end through all three clients on the real API. **No mock backend at any point in this project** |
| 7 Scheduling | `4db4328` | Plan versioning by insert-new-row and close-previous, with a database exclusion constraint forbidding overlap |
| 8–9 Technician app and offline | `e9771b4`, `efbc084`, `45a4e8d` | The day view, the completion-photo rule, the encrypted offline cache, both queues, and the specification's own conflict scenarios |
| 10 SOS | `40c6e33` | Dispatch, claim, escalation, the three-hour arrival commitment and the broadcast fan-out |
| 11 Overage | `3647838` | The twenty-minute tolerance, both approval routes, and the management review gate no charge may skip |
| 12 Finance | `0dfb4f1`, `1eb152d`, `aa8066c` | Append-only charges, credit notes, the idempotent billing run, the Excel import with a person in the middle, and the dashboard |
| 13 Notifications | `de252f5`, `59ad597` | The in-app inbox and the delivery worker. **The other four channels have adapters and no credentials, and that is still true** |

---

## Standing conventions this history established

- **Every fix gets a regression test that reproduces the exact failure first.**
- **No mock backend, ever.** The database-backed suites run against real
  PostgreSQL with real RLS, because tenant isolation cannot be proven against a
  stub.
- **Where the specification is silent, the code refuses rather than guessing**,
  and the question goes to the owner. Fifteen such interpretations are recorded
  in `IMPLEMENTATION_PLAN.md`. The SOS pricing episode is the argument for it:
  a guessed rule sat in the code for a day and turned out to be neither the
  right figures nor the right mechanics.
- **A test whose setup can fail quietly is not a test.** Device-token fixtures
  once used tokens below the schema minimum, so the rows were silently rejected
  and every later assertion asserted nothing.
