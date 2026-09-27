# ARGAMAN — Current status

Last updated: **2026-09-27**. This file records what is true today, not what is
planned. If it disagrees with a chat log, this file wins.

---

## Verification vocabulary

Used throughout this document and `TESTING_STATUS.md`. The distinctions are the
point:

| Level | Meaning |
|---|---|
| **BUILT** | The code exists and typechecks. Nothing has exercised it |
| **TESTED LOCALLY** | Covered by tests that run with no I/O |
| **VERIFIED ON REAL POSTGRES** | Covered by tests against a real PostgreSQL 17 with the real migrations and real RLS applied |
| **VERIFIED ON STAGING** | Has run against a deployed hosted environment |
| **VERIFIED ON REAL DEVICE** | Has run on a physical handset |
| **PRODUCTION VERIFIED** | Has run in Production |

**Since 2026-09-22 the system runs on Staging** (`argaman-staging`, Frankfurt;
`argaman-admin-web.vercel.app`, Frankfurt since 2026-09-23). VERIFIED ON
STAGING now covers: sign-in for every role, invitations and password recovery
by real e-mail, the ticket, visit, overage, quote, lead, billing and payment
screens, the scheduled jobs (`job_runs` fills every five minutes), SOS
reminders, in-app delivery, and — through `scripts/staging-smoke.mjs` — the
matrix rows of all six roles asked straight at the API and a real photograph
uploaded, confirmed, downloaded through a signed URL and closing a ticket.
**Nothing has reached VERIFIED ON REAL DEVICE or PRODUCTION VERIFIED.**

---

## The numbers

| | |
|---|---|
| Test files | **122** |
| Tests | **2,573** |
| `pnpm run verify` | **exit 0**, 2026-09-27 |
| Latest clean commit | The demonstration month of 2026-09-27, which the numbers above were measured at; run `git log -1` |
| Current branch | `staging` (`main` follows) |
| GitHub remote | **connected** — `https://github.com/s0504850418-ux/argaman`, private. `git status -sb` says whether anything is local only |
| Migrations | 41, applied from zero on every test run; Staging has the same 41 |
| Working tree | clean, apart from the untracked `Claude outputs/` folder of reports to the owner |

`pnpm run verify` is format check, lint, typecheck, the full test suite and a
build of every application. It is the only gate that counts.

---

## Completed phases

Phases 1 to 18. The table in `IMPLEMENTATION_PLAN.md` carries one line each.

| Phase | State |
|---|---|
| 1–12 foundation, database, auth, business rules, scheduling, technician app, offline, SOS, overage, finance | done |
| 13 Notifications | **in progress** — the inbox, the delivery worker, the retry policy and the in-app channel are done. Push, e-mail, SMS and WhatsApp have adapters and no credentials |
| 14–16 Admin interface, customer app, hardening | done |
| 17 CRM and the frozen decisions | done |
| 18 SOS pricing | done |
| 19 One mobile app | done — `apps/mobile-app`: the field, portal and staff surfaces; the offline layer opens only for a field-role session (`DECISIONS.md` §18) |
| 20 Customer web portal | done — the web application serves the customer roles under `/portal`, with the pure portal helpers shared with the mobile app through `@argaman/client-core` (`DECISIONS.md` §19) |
| 21 Temporary-CRM import path | done — `TEMP_CRM_IMPORT_CONTRACT.md`, the CSV importer with a recorded dry run and an all-or-nothing confirmation, `/crm/import` for management (`DECISIONS.md` §20) |

## What is built

Every operational area of the product has a schema, endpoints, both
authorization layers, an Admin screen and tests:

sites and customers · plans with versioning and freeze · visit generation ·
tickets with the completion-photo rule · SOS dispatch, claim, escalation and
the arrival SLA · time overage with both approval routes and the management
review gate · quotes · billing, charges, payments, credit notes and expenses ·
the Excel expense import · the financial dashboard · preventive checklists ·
notifications and the delivery worker · the offline engine with both queues ·
CRM leads, the pipeline, conversion to customer, and lead-owned quotes ·
identity operations · the push device-token registry · rate limiting ·
SOS billing by one rate from arrival to departure, with a management queue
for a call closed without departure · site contract terms (weekly window,
night coverage, agreed rate) · the quota ledger and approved surcharges ·
expense classification, the technician hour cost and correction rows ·
the demonstration flag and its switch ·
observability, health and readiness.

Two client applications: the web application, which serves staff and, under
`/portal`, customers, choosing by the signed-in actor; and one role-aware
mobile app with three surfaces — field, portal and staff — whose offline layer
opens only for a field-role session. The customer-portal logic both share
lives in `@argaman/client-core`, so the two surfaces cannot answer
differently.

## What is verified

**VERIFIED ON REAL POSTGRES.** The integration, permission and offline suites
run against a real PostgreSQL 17 with the real migrations applied from zero and
the real RLS engine enforcing policy. Tenant isolation, cross-tenant refusals,
every state machine transition, idempotency, the billing arithmetic and the
permission matrix are all proven there rather than asserted.

**TESTED LOCALLY.** The pure business rules — money, time, pricing, scheduling,
plan versioning, overage — and the Admin screen helpers.

**Not verified at all:** anything that needs a hosted environment or a handset.
See the blockers below and `TESTING_STATUS.md`.

---

## The two verdicts

### READY FOR STAGING: **YES**

Everything a Staging deploy needs is in the repository: the schema and its
migrations, the API and its two enforcement layers, two applications, the
pipelines, health and readiness endpoints, and a suite that runs from zero
against a real database.

### READY FOR PRODUCTION: **NO**

Not because anything is broken, and not because of anything in this repository.
Four things stand in the way, in order:

1. **Nothing has run on a handset.** Staging has run in a browser since
   2026-09-22; the mobile app has an EAS configuration since 2026-09-23 and
   no build has been installed yet (`RELEASE.md`).
2. **The project's own Production gate is unmet.** It requires the full E2E
   suite green against Staging. The suite runs on every Staging deploy since
   2026-09-22 and must be green on the deploy that is promoted.
3. **The restore drill has never been performed.** An untested backup is a
   hope.
4. **Alerting does not exist.** Every signal is emitted and nothing watches
   them.

Long form in `PRODUCTION_READINESS.md`.

---

## Remaining business decisions

**None open.** Eight were recorded on 2026-09-13 (`DECISIONS.md` §14–21): four
business rules from the owner's review of the specification documents, the two
client-shell decisions, the temporary CRM, and data retention. Every earlier
decision that surfaced during implementation has been made and built.

One design question is deliberately deferred rather than open: the final
Argaman design system is applied **after** internal Staging validation and
before serious external demos. The interface today is deliberately plain.

The phone's lists paged through their endpoints on the night of 2026-09-23
(`PERFORMANCE.md` §7); the budget test now refuses a phone screen that reads
a paginated endpoint and stops at page one.

## Remaining external blockers

| Blocker | Blocks |
|---|---|
| Supabase Staging configured, Vercel project created, nine deploy secrets set — confirmed by the owner 2026-09-14 | Not blockers any more |
| `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` not yet GitHub secrets | The first Staging deploy: the fixed web step pins the Vercel project with them |
| Staging values the 2026-09-15 QA round changed: `STAGING_API_BASE_URL` and Vercel's `NEXT_PUBLIC_API_BASE_URL` must end in `/functions/v1/api`; the account-link settings, templates and 1800 s token lifetime (`EXTERNAL_SETUP_CHECKLIST.md` §2a) | The first Staging deploy (the workflow refuses a base URL of the wrong shape) and the invitation flow |
| A Production Vercel project and the Production-only secrets `deploy-production.yml` names | Production only. Not now |
| No Sentry project | Error reporting. Failures are logged and not reported |
| No Expo account | `eas.json` cannot be written; it needs the project id Expo assigns. The mobile build, and Maestro |
| No Apple Developer or Google Play account | Distribution of the mobile app |
| No notification provider credentials | Push, e-mail, SMS and WhatsApp. All four have adapters and a worker; none can send |

Deferring the notification providers costs nothing and blocks nothing: the
in-app channel works, and the others fail closed and are retried. WhatsApp is
deferred furthest by explicit decision.

## Remaining owner actions

In order. Each is blocked by the one above it. Full instructions in
`STAGING_RUNBOOK.md`, tracking in `EXTERNAL_SETUP_CHECKLIST.md`.

1. ~~Create the GitHub repository and push~~ — **done 2026-09-11**
2. ~~Create the Supabase Staging project~~ — **done 2026-09-11**, ref `rxupwboaoqxcndmhusiy`, Frankfurt, Healthy
3. ~~Configure the project: auth settings, both private buckets, an access token~~ — **done**, confirmed 2026-09-14, PostgreSQL 17.6
   - ~~In parallel, Claude: the client-shell alignment~~ — **done 2026-09-14**, commits `9ac7b25` and `2fe0aaf`, verify green
   - ~~Next, Claude: the temporary-CRM import contract and importer~~ — **done 2026-09-14**, commit `9a7050d`. The owner builds the Airtable base to `TEMP_CRM_IMPORT_CONTRACT.md` §7; the import itself runs against Staging
4. ~~Create the Vercel project~~ — **done**, `argaman-admin-web`, confirmed 2026-09-14
5. Put the deploy secrets into GitHub — nine **done**; **add `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`** ← the current next action. `ARGAMAN_AUTH_REDIRECT_URL` into Supabase before step 7
   - **And the corrections from the 2026-09-15 QA round**, all dashboard values, none a secret to paste anywhere: the API base URL shape, the account-link settings and templates, the token lifetime (`EXTERNAL_SETUP_CHECKLIST.md` §2a)
6. Approve the first Staging deploy
7. Create the six test accounts, one per role — the first `owner_admin` by invitation plus `supabase/bootstrap/owner-admin.sql` (`STAGING_RUNBOOK.md` step 8a); the seed creates no login
8. Run Playwright against Staging
9. Perform the restore drill
10. Create the Sentry project
11. Create the Expo account, then the mobile builds

---

## What changed most recently

| Date | Change |
|---|---|
| 2026-09-24 (evening) | **Last round before design and Production** (tracker: `Claude outputs/argaman-round-2026-09-24.md`). SOS: a package figure is a call-out fee including the first hour, +300 per further hour (DECISIONS.md §32, cancelling §1); a management closure ends `closed_without_service`, never billed, breach kept (§33). Credits: atomic under a per-customer lock, capped at the charge with VAT and at the customer's open balance, no override (§31). Scheduling: the monthly count decides, each plan version schedules only inside its dates, surplus withdrawn (§34) — verified on Staging. Catalog layers separated on Staging; test sites moved to the real package from 2026-10-01. Visit cancellation reason now saved (it was discarded). Technician lands on "the work is done in the app"; search only for roles that may search; the app's home is today / tomorrow / later. deploy-production.yml readiness/pooler/token fixed (nothing deployed). **Waiting on the owner:** maintenance catalog plan, the override switch proposal, F-05 (needs a matrix row), senior technician on the web, the simulated day's data scope |
| 2026-09-24 (afternoon) | **The round after the owner's walk-through** (`Claude outputs/argaman-round-2026-09-24.md`). The plan catalog is the business's own price list (DECISIONS.md §29; migration rewrites the seeded rows on Staging) with 250 as a fourth SOS rate, and a price-list screen on web and phone from which a site's plan is picked. Management can close any SOS with a reason, including one nobody took (the table's handler constraint had made that impossible); reminders only 07:00–21:00 and never past three hours after the arrival target, then one hand-over to management (§30) — on Staging the call that had sent 302 reminders (4,832 deliveries) was marked at 14:30 UTC and went silent. A credit may not exceed the charge it corrects without the owner's explicit approval (§31). Amounts accept "2,400" everywhere; "אושר על ידי" on approvals; bulk mark-read on notifications; "הוספת עובד" at the top; the tenant override renamed "גישת-על חריגה" with an honest sentence; audit filters by name. Phone numbers dial; "תיעוד שיחה" on the lead card. The phone chooses the leads CSV and the expenses workbook (`expo-document-picker`; no app.json/eas.json change — its plugin is iOS-only). **Planned only, awaiting the owner:** the maintenance catalog (section 5) — tables, permissions and an SOS-pricing conflict with §1. **Found, not fixed:** a call nobody reached shows "compensation not required" because the flag is only computed on arrival |
| 2026-09-24 | **The owner's night list.** The phone mirrors nine more web areas (plans, customer users, team, checklists, audit, reconciliation, search, expense imports, the whole CRM); every phone list pages and the budget test refuses one that stops; the pipeline's reports are filed at last (a scoped token is read-only at the Management API — the pooler with the database password is not); the API reaches Postgres through the pooler after the 60-connection ceiling explained the afternoon's failures; two SQL-made test accounts repaired by migration. Open for the owner: a file picker on the phone for the two upload steps (a native module, so the APK's call) |
| 2026-09-23 | **The owner's home screen.** `owner_admin` lands on "how is the business": four rows of tiles — the business, today, the named month, the cumulative position — on the web and on the phone, every tile opening the full screen (`DECISIONS.md` §28 has the owner's rules). One additive endpoint, `GET /business-summary`, for exact counts; `GET /financial-dashboard` gains net figures and its month window now follows the business day in Jerusalem rather than UTC |
| 2026-09-23 | **The owner's one push, after the Staging QA.** Vercel's function region moved to Frankfurt (owner), and every API call went from about 2 s to about 0.4 s (`PERFORMANCE.md` §1); the web app resolves `/me` once per request, has no waterfalls, streams a shell before the data, and fits a phone with the menu closed by default. PR #3 merged and deployed. Six test accounts, one per role, created through real invitations to a mailbox the owner controls (`tests/e2e/admin/invitations.spec.ts`), and two Vault-held accounts for the roles the E2E suite lacked. `pg_cron` calls the jobs every five minutes and daily with a key generated in the database (`DECISIONS.md` §27); SOS reminders exist (§25); the visit window rolls daily (§24). A customer and a site can be added without a lead, and a customer card groups a customer's sites (§26). Every checklist item is its own row on the visit page. The dashboard separates charges created from money received and adds expected monthly billing. Push has a server adapter and the app registers devices. `scripts/staging-smoke.mjs` asks the deployed API as all six roles and uploads a real photograph on every deploy. The owner's full surface on the phone (§18, amended) |
|---|---|
| 2026-09-15 | QA fix round, every finding: the API base URL is the `api` function and the function finds its route (B1); invitations and password recovery work on the web (B2); Expo SDK 57 alignment (H1); overages raised from web and phone (H2); no password in the seed that also seeds Staging, and a safe owner_admin bootstrap (H3); the embedded harness exit code and the provisioning flake (M1, M7); SOS billing copy (M2); SOS worked from the field app (M3); RLS tests for fourteen more tables (M4); unsent offline work never silently discarded, with an office reconciliation queue (M5); the Production Vercel sequence (M6); ten lows. Two migrations added. Nothing deployed; `git status -sb` says whether it is pushed |
| 2026-09-14 | CI's first run on GitHub fixed. The harness now bootstraps Supabase's `auth` surface into every fresh test database, not only embedded ones, and asserts it; the dependency audit's two HIGH `image-size` advisories are gone with an in-range Metro 0.87.0 → 0.87.1 lockfile update, Metro having dropped the package |
| 2026-09-14 | Eight QA findings fixed. An expired token offline no longer signs a technician out, and the ordinary sign-out is this device only (`3311b5f`); the offline database is keyed with a keystore-held key and bound to its owner (`134eca7`); the importer confirms once, the nav follows the matrix, the CRM-era tables are in the permissions suite (`cf4b583`); documentation and config drift corrected. Not pushed |
| 2026-09-14 | The one-time import path from the temporary CRM: the contract, the CSV importer with a recorded dry run and an all-or-nothing confirmation, external identity on leads and activities, `/crm/import` for management. Commit `9a7050d` |
| 2026-09-14 | The customer portal on the web: `/portal` in the one web application, the shell choosing by actor; the pure portal logic shared with the mobile app through `@argaman/client-core`. Commit `2fe0aaf` |
| 2026-09-14 | One role-aware mobile app, `apps/mobile-app`, three surfaces, the offline layer opened only for a field role; every old identifier moved with it. Commit `9ac7b25` |
| 2026-09-13 | `MASTER_PLAN.md` adopted as the roadmap and reconciled with the tracked documents; decisions 14–21 recorded: four business rules from the owner's document review, one role-aware mobile app, one role-aware web surface with a customer portal, the temporary CRM with its corrected rationale, and data retention |
| 2026-09-11 | Two migrations shared a version prefix; renamed, and a unit test now holds the property. It would have failed the first hosted `supabase db push` |
| 2026-09-11 | Supabase Staging project created: `argaman-staging`, Frankfurt, ref `rxupwboaoqxcndmhusiy` |
| 2026-09-11 | GitHub remote connected, `main` pushed |
| 2026-09-10 | SOS pricing rewritten to the confirmed rule: the package sets the hourly rate, billing is proportional, no rounding, no minimum |
| 2026-09-10 | Five adversarial-review defects fixed, each with a regression test |
| 2026-09-10 | CRM built: leads, pipeline, conversion, lead-owned quotes |

Longer history in `CHANGELOG_IMPLEMENTATION.md`.
