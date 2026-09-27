# ARGAMAN — Operations

Status: implementation-time document. It records how this system is run, backed
up, restored, monitored and re-keyed. It adds no business rule and changes
nothing in the frozen specification.

Written for the way this business actually operates: one owner, no DevOps team,
three Supabase projects, and a system whose worst day is a lost database rather
than a slow one.

---

## 1. Environments

Three Supabase projects, decided in `PRE_IMPLEMENTATION_CHECKLIST.md` section 3
and never merged: separate databases, separate Auth instances, separate buckets,
separate keys.

| | `argaman-dev` | `argaman-staging` | `argaman-production` |
|---|---|---|---|
| Data | fake, from `supabase/seed.sql` | fake, from the seed | real customers |
| Schema | whatever is being worked on | exactly what Production has | the released schema |
| Who deploys | anyone, any time | the pipeline, on merge to `staging` | a person, manually, after Staging is green |
| Secrets | dev set | staging set | owner only |
| E2E suites | no | yes, this is where they run | never |

Day-to-day development runs against **local Supabase**, not against
`argaman-dev`. The cloud dev project exists for the things localhost cannot do:
push notifications to a real handset, a provider webhook calling back, and a
mobile build that cannot reach `127.0.0.1`.

`ARGAMAN_ENV` names the environment in logs and error reports.
`ARGAMAN_RELEASE` names the deploy, so a failure can be traced to a commit.
`ARGAMAN_DB_POOLER_HOST` names the Supavisor host; with it set, the `api`
function reaches Postgres through the pooler in transaction mode instead of
spending a direct connection per isolate (a micro instance has 60; on
2026-09-23 an afternoon of deploys, tests and one person's browsing exhausted
them some four hundred times, `PERFORMANCE.md` §2). The deploy workflow sets
it from the repository variable `SUPABASE_STAGING_POOLER_HOST`, defaulting to
Frankfurt's `aws-0-eu-central-1.pooler.supabase.com`. Unset — the local stack —
the function connects directly, as before.

`NOTIFICATION_DELIVERY_MODE` (release gates item 25, 2026-09-27) decides where
external messages go. `sink` records every WhatsApp, SMS, e-mail and push
delivery in `notification_sink` and sends none — the push adapter is not even
constructed; in-app is unchanged. Unset or `live` sends as before; any other
value fails closed to `sink`. Recommended on Staging, never on Production. It
is set by hand as an Edge Function secret (`STAGING_RUNBOOK.md` step 5c); the
dispatch run records the mode it obeyed in `job_runs.detail->>'mode'`, and
`/ready` reports it as `notification_delivery_mode`. Separately, a test SOS
call (`test_mode`, "קריאת בדיקה") sends every one of its notifications to the
sink on every environment, in-app included.

---

## 2. Backup and restore

### 2.1 What is being protected

Three things, and they do not fail together:

1. **The database.** Every customer, site, plan, visit, ticket, charge and
   audit entry. Losing it is losing the business's record of itself.
2. **The object store.** Ticket photographs and imported expense workbooks.
   Losing them loses the evidence behind completed work, not the work.
3. **Auth identities.** Who may sign in. Held by Supabase Auth, restored with
   the project rather than separately.

The repository itself is not in this list. It is on GitHub and is reproducible;
losing the working copy costs an afternoon.

### 2.2 Recovery objectives

These are **operational configuration**, proposed here and to be confirmed by
the business owner. No document in the frozen specification states a recovery
objective, and none of these is a commitment made to any customer.

| Objective | Target | What it costs to meet |
|---|---|---|
| **RPO** — how much work may be lost | 24 hours on Supabase's daily backup; under 5 minutes with Point-in-Time Recovery | PITR is a paid Supabase add-on. Without it, a failure at 16:00 loses that day's work back to the nightly backup. |
| **RTO** — how long until the business is working again | 4 hours | Restoring a Supabase project is a dashboard operation of minutes to an hour depending on size; the rest of the window is noticing, deciding, and re-pointing the clients. |

Two honest notes about these numbers:

- **A 24-hour RPO is a bad day for this business.** A maintenance company loses
  a day of visit completions, ticket updates and photographs, and the
  technicians who did that work have already gone home. If the owner considers
  that unacceptable, PITR is the answer and it is a billing decision, not an
  engineering one.
- **The RTO assumes somebody notices.** Alerting is section 4. An outage
  discovered by a customer telephoning has already spent most of the window.

### 2.3 What Supabase does automatically

- **Daily backups**, retained per plan, taken by the platform. Nothing in this
  repository schedules them and nothing here can.
- **Point-in-Time Recovery**, if enabled for the project: continuous WAL
  archiving, restore to a chosen second.
- **Storage** is backed up with the project on paid plans. Confirm this per
  project rather than assuming it — objects and rows are different systems.

**Confirm per project, in the dashboard, and record the date:** backup retention
days, whether PITR is enabled, and whether Storage is included.

**Required before Production** (`MASTER_PLAN.md` phase 10): daily database and
storage backups; several restore points kept, not only the latest; an extra
backup taken before any significant change; the drill in §2.5 run
periodically; and code rollback and data restore treated as two distinct
operations.

### 2.4 The restore procedure

Read this before you need it. The steps are ordered so that nothing is
irreversible until the data is known good.

1. **Stop writing.** Take the Admin web offline or scale it to zero, and disable
   the scheduled jobs. Restoring underneath live traffic produces a database
   that disagrees with what people were just told.
2. **Decide the target.** A point in time for PITR, or the most recent daily
   backup. Write down the exact instant chosen and why; it becomes the answer to
   "what did we lose".
3. **Restore into a new project, not over the old one.** Supabase can restore in
   place, and in place destroys the evidence of what went wrong. A parallel
   project also lets step 4 happen before anything is committed to.
4. **Verify before switching.** Against the restored project:
   - `select count(*) from public.charges where status = 'unpaid';` compared
     with what finance expects;
   - the most recent `audit_log` entry, which dates the restore precisely;
   - `select * from public.ops_failed_job_runs;` to see what was mid-flight;
   - one signed-in read per role through the API, which exercises RLS rather
     than trusting it.
5. **Re-point the clients.** The Admin web and the Edge Functions take the new
   project's URL and keys. **The mobile app cannot be re-pointed remotely** —
   its Supabase URL is compiled into the bundle. Restoring into a new project
   therefore requires a mobile release, which takes app-store time. If the RTO
   matters more than the forensics, restore in place and accept the loss of
   evidence. This trade-off is the single most important line in this document.
6. **Re-run the migrations** if the restore predates the current schema, and
   confirm `select * from supabase_migrations.schema_migrations order by version
   desc limit 5;`.
7. **Turn the jobs back on**, then confirm one dispatch run appears in
   `job_runs` with `status = 'succeeded'`.
8. **Write down what was lost.** Which window, which records, and who needs
   telling. A restore that nobody documents becomes a mystery within a month.

### 2.5 Restore drill checklist

Run against **Staging only**, twice a year and after any schema change large
enough to worry about. Tick every line; an untested backup is a hope.

- [ ] Note the current Staging row counts for `customers`, `sites`, `visits`,
      `tickets`, `charges`.
- [ ] Write a marker row: a ticket titled `restore-drill <date>`.
- [ ] Record the exact time. This is the recovery target.
- [ ] Write a second marker after that time, which the restore must **not**
      contain. This is what proves the target was honoured.
- [ ] Trigger a restore of the Staging project to the recorded time.
- [ ] Confirm the first marker is present and the second is absent.
- [ ] Confirm the row counts match what was noted.
- [ ] Sign in as each of the four staff roles and one customer role; confirm
      each sees what it should and nothing more.
- [ ] Confirm a signed download URL still resolves for a ticket photograph.
      Storage and rows restore separately and this is where they disagree.
- [ ] Run the notification dispatch job; confirm a `succeeded` row appears.
- [ ] Record the wall-clock time from decision to working system. That number,
      not the target above, is the real RTO.
- [ ] Record the outcome and the date in this file's revision history.

**This drill has never been run.** It cannot be: it requires a Supabase project,
and this repository has been built entirely against local PostgreSQL. It is the
first thing to do once Staging exists.

---

## 3. Secrets and rotation

### 3.1 Where secrets live

| Secret | Home | Reaches |
|---|---|---|
| Supabase service role key | Supabase project secrets, injected into the Edge Functions runtime | Server only. Never a bundle, never a `NEXT_PUBLIC_*` or `EXPO_PUBLIC_*` variable, never this repository |
| Supabase anon key | Project settings; committed to app config per environment | Every client, by design. Security comes from RLS, not from hiding it |
| Database connection URL | Supabase project secrets; CI secret for migrations | Edge Functions, and the deploy pipeline |
| Sentry DSN | Supabase project secrets | Edge Functions. Absent, failures are logged and not reported |
| `ALLOWED_ORIGIN` | Supabase project secrets | Edge Functions. Not a secret — a comma-separated list of exact browser origins allowed to read API responses. **Leave unset on Staging and Production:** no browser calls the API (the web app calls it from its server, the mobile app is not a browser), and unset means no page may read a response. A `*` is ignored, never honoured |
| `ARGAMAN_AUTH_REDIRECT_URL` | Supabase project secrets | Edge Functions. Not a secret — `<web URL>/auth/confirm`, where an invitation or a reset link lands. Absent, Supabase uses the project Site URL |
| WhatsApp / SMS / e-mail / push credentials | Supabase project secrets, per project | The notification adapters. **None exists today** |
| GitHub Actions deploy credentials | GitHub repository secrets | The pipeline only |
| Local development values | `.env.local`, git-ignored | The developer's machine |

Every `.env.example` in this repository carries **names and non-secret local
defaults only**. That is verified by the secret scan at the end of every phase,
and the four files are the only environment files tracked by git.

### 3.2 Ownership

- **Production secrets: the business owner alone.** Nobody else holds them, and
  no development workflow — including AI-assisted development — uses them.
- **Staging secrets:** the owner, plus whoever is deploying. They protect fake
  data, and treating them as harmless is how a habit forms; they are handled the
  same way, one tier lower.
- **Dev secrets:** whoever is developing.

### 3.3 Rotation

**On a schedule — every 12 months**, and sooner for anything a departing person
touched.

**Immediately, without waiting for a schedule:**

- a laptop holding secrets is lost or stolen;
- a key appears in a log, a screenshot, a support ticket or a commit;
- anyone with access leaves;
- a provider reports a breach.

**How to rotate the service role key** — the sharpest one, and the only one with
a real outage risk:

1. In the Supabase dashboard, generate a new service role key. Both keys are
   valid during the overlap.
2. `supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<new> --project-ref <ref>`.
3. Redeploy the Edge Functions so the runtime picks it up.
4. Update the same secret in GitHub Actions.
5. Confirm: `POST /ready` with the **new** key returns 200, and the scheduled
   jobs still run — they authenticate with this key, so a missed step here is a
   silent stop to every notification.
6. Revoke the old key.
7. Record the date below.

**How to rotate the anon key.** It is compiled into the mobile bundle, so
rotating it requires a mobile release and an adoption window. Treat it as a
release, not as an operation: plan it, ship it, wait for adoption per
`docs/RELEASE.md`, and only then revoke.

**How to rotate a provider credential.** Set the new value, redeploy, send one
test notification, revoke the old one. A failed rotation shows up as deliveries
accumulating in `ops_undeliverable_notifications`, which is the check.

**What must never happen:** a secret pasted into a commit message, an issue, a
chat, or a screenshot; a Production key used to run a test; a `.env.local`
committed. If one does, rotate first and investigate second.

### 3.4 Rotation log

| Date | Secret | Reason | By |
|---|---|---|---|
| — | — | No rotation has occurred. No production secret exists yet. | — |

---

## 4. Observability

### 4.1 What is emitted

- **Every failed request** produces one structured, single-line JSON log entry
  carrying the request id, the method, the path, the frozen error code, the
  message, and a redacted cause. Supabase collects stdout into the project logs.
- **Every request already carries a correlation id**, returned to the client in
  `meta.request_id` and shown to a person on the mobile app as the first eight
  characters. A support call quoting them finds the exact log line.
- **Server-side faults only are reported** to Sentry, when a DSN is configured.
  A refused permission, a failed validation and a version conflict are the
  system working; reporting them would bury the one entry that matters in
  thousands that do not.
- **Redaction happens before either.** Authorization headers, tokens, keys,
  passwords, cookies and anything named like them are replaced centrally, so no
  call site can forget. Signed URLs are never logged: they are produced, handed
  to the caller and not recorded.
- **Every scheduled job run writes a row** to `job_runs` — before it starts and
  again when it ends. A crash leaves a row that never finished, which is the
  signal that it died.

### 4.2 The three queries to have to hand

Run as the service role, in the Supabase SQL editor or from a monitoring job.

```sql
-- Jobs that failed, or started and never reported back.
select * from public.ops_failed_job_runs limit 50;

-- Messages nobody will ever receive: retries spent, no next attempt.
select * from public.ops_undeliverable_notifications limit 50;

-- Did the dispatcher run at all last night?
select job_name, max(started_at) as last_run
  from public.job_runs group by job_name;
```

### 4.3 Alerting

**Not yet configured, and it is the largest remaining operational gap.** The
signals exist; nothing watches them. What to set up on the first Staging deploy,
in order of how much it matters:

1. **Sentry alert on any server-side fault in Production.** Straight to the
   owner. These are 500s, and there should be none.
2. **A scheduled job that has not succeeded in 24 hours.** The third query
   above, on a timer. Silent notification failure is the outage that nobody
   notices, because its symptom is an absence.
3. **Anything in `ops_undeliverable_notifications` newer than a day.** One
   customer never learning that a technician is coming is a telephone call; a
   pattern of it is a broken provider.
4. **Supabase's own project alerts:** database CPU, disk and connection count.
   Platform-level, configured in the dashboard.

### 4.4 Health and readiness

Two endpoints, deliberately different:

- `GET /health` — unauthenticated, static, touches nothing. Returns the
  environment and release. For uptime monitoring. It queries no database
  because a public endpoint that makes the database work is an amplifier, and a
  health check that fails when the database is slow tells a monitor to restart
  the one component that was fine.
- `GET /ready` — requires one of the project's platform secret keys, on the `apikey` header (not the legacy service-role JWT). Reports the database, whether
  the object store and error reporting are configured, and which notification
  channels have adapters. For the deploy pipeline and for the operator after a
  migration. Not public, because it is a map of the deployment.

---

## 5. Scheduled jobs

Two calls, four steps, all idempotent, all authenticating as the platform
rather than as a person. None is in the permission matrix, because none is a
business action anybody takes. Wired since 2026-09-23 (`DECISIONS.md` §27):
`pg_cron` inside the project calls the api function through `pg_net`.

| Call | Schedule (UTC) | Steps, in order | `job_runs.job_name` |
|---|---|---|---|
| `POST /jobs/notifications/dispatch` | every 5 minutes | SOS reminders (`DECISIONS.md` §25), then the delivery worker: claims due deliveries with a lease, sends, retries with backoff, gives up after five attempts | `sos.reminders`, `notifications.dispatch` |
| `POST /jobs/maintenance` | daily at 01:00 | The six-month visit roll for every active site (`DECISIONS.md` §24), then pruning of expired idempotency keys and closed rate-limit windows | `visits.roll`, `maintenance.prune` |

**The key.** Migration `20260923100000_scheduled_jobs.sql` generates a bearer
token inside the database and keeps it in Vault as `argaman_jobs_key`; the
cron command reads it through `public.argaman_call_job(path)` and the function
reads the same Vault row to verify it. The platform secret keys are still
accepted, so `POST /ready` and a manual call from the deploy pipeline work as
before. Nobody copies the key anywhere.

**Per environment, once.** The function's URL must be in Vault under
`argaman_api_url` (`https://<ref>.supabase.co/functions/v1/api`) before the
migration runs, or the schedule is installed and every call logs "vault has
no argaman_api_url" and does nothing. It is not a secret; it is set from the
SQL editor: `select vault.create_secret('<url>', 'argaman_api_url')`.

**Did it run?** Three places, from the outside in: `cron.job_run_details`
(did cron fire), `net._http_response` (what the function answered),
`public.job_runs` (each step's own row, with counts). A run that fails
answers 500 and leaves a `failed` row.

**The office button stays.** `POST /scheduling/generate` runs the same roll on
demand, for one site or all, when somebody wants to see the effect of a change
now rather than tomorrow.

---

## 6. Deployment

Per `PRE_IMPLEMENTATION_CHECKLIST.md` section 10, implemented as three
workflows in `.github/workflows/`:

- **`ci.yml`** — on every pull request and push: format, lint, typecheck, unit,
  state machine, offline, integration and permission suites against a real
  Supabase started in the runner, then the builds. Required before merge.
- **`deploy-staging.yml`** — on merge to `staging`: apply migrations, deploy the
  Edge Functions, deploy the Admin web, then run the E2E suite and the role
  smoke against Staging, and file both runs' tables in `staging_e2e.reports`
  (`scripts/file-staging-reports.mjs`) — through the pooler with the database
  password, the way the migrations go. Not through the Management API: the
  pipeline's token is a *scoped* personal access token, and the Management API
  runs a scoped token's SQL in a read-only transaction whatever the request
  says; every filing of 2026-09-23 ended in Postgres's log as "cannot execute
  INSERT in a read-only transaction". A filing that fails fails the job.
- **`deploy-production.yml`** — manual dispatch only, gated on typing
  `DEPLOY-PRODUCTION`, on a release that is an existing `vX.Y.Z` tag, and on a
  GitHub environment approval. Re-runs the merge gates on the tag, then checks
  the Production Vercel project is pinned by id, is not the Staging project,
  and that its variables agree with the Production secrets — all before the
  database is touched. Then migrations, the functions, `/ready`, and the web
  app with the same pinned `vercel pull` / `vercel build` /
  `vercel deploy --prebuilt` sequence Staging uses. Its secrets are separate
  names — `VERCEL_PRODUCTION_ORG_ID`, `VERCEL_PRODUCTION_PROJECT_ID`,
  `VERCEL_PRODUCTION_TOKEN`, `PRODUCTION_SUPABASE_URL`,
  `PRODUCTION_SUPABASE_ANON_KEY`, `PRODUCTION_API_BASE_URL`,
  `SUPABASE_PRODUCTION_PROJECT_REF`, `SUPABASE_PRODUCTION_DB_PASSWORD`,
  `SUPABASE_PRODUCTION_ACCESS_TOKEN`, and the repository variable
  `SUPABASE_PRODUCTION_POOLER_HOST` — so a Production environment that
  lacks one can never fall back to a Staging value. None exists yet.

There is no automatic path to Production. That friction is the point: it is the
one environment where a mistake is expensive, and the maintainer is one person.

**Rollback.** Forward-fix is the default for the database, because a
down-migration may destroy data that arrived after the change. The Edge
Functions and the Admin web can be rolled back by re-running the production
workflow against an earlier tag. Mobile rollback is its own problem and lives in
`docs/RELEASE.md`.

---

## 6a. The second factor for management (Doc 2 §19.2)

**What is enforced.** An `owner_admin` session that has not answered its TOTP
factor (the access token's `aal` is `aal1`) is refused every endpoint but
`GET /me`, `GET /me/mfa` and `POST /me/mfa/recovery`, with 403
`MFA_REQUIRED`, as soon as the account has a verified factor — in every
environment. Whether an owner *without* a factor is allowed at all is the
switch `ARGAMAN_MFA_REQUIRED_ROLES` on the Edge Function: a comma list of
roles, or `none`. Unset, **Production requires `owner_admin` to enrol and
every other environment does not**; the function logs the policy it runs with
at start-up (`"message":"second-factor enrolment policy"`), and names any
entry it did not recognise at level `error`. Other roles are never affected.

**Staging stays off by default, deliberately.** The deploy's role smoke and
E2E suite sign in as the Vault-held owner account with a password alone
(`deploy-staging.yml`, "Load the Staging test accounts"). That account has no
factor; if one is ever enrolled on it, or the switch is turned on for Staging,
every owner row of the smoke answers 403 until the smoke can answer a TOTP
challenge (TESTING_STATUS.md, "MFA").

**A locked-out owner.** In order of preference:

1. *A recovery code.* Ten are shown once at enrolment. "אין לי גישה לאפליקציית
   האימות" on the code screen (web `/auth/mfa/recovery`, or the phone) spends
   one; the factor is removed and the owner sets it up again at once. Six
   attempts per fifteen minutes per account; every attempt is in the audit log
   (`mfa.recovery_code_used`, `mfa.recovery_code_rejected`).
2. *Another owner.* Any other `owner_admin`, signed in with their own second
   factor, presses "איפוס אימות דו-שלבי" beside the person on the staff list
   (`POST /employees/:id/mfa/reset`, audited as `mfa.reset`).
3. *No second owner and no codes.* The support procedure, for the maintainer
   with access to the Supabase project: confirm the person's identity out of
   band (a call to the number on record, not a message), then remove the
   factor through Supabase Auth Admin — `DELETE /auth/v1/admin/users/<user id>/factors/<factor id>`
   with the project's service role key, the call the API itself makes (or the
   dashboard's user panel, where it offers the same). Nothing in the database
   is edited by hand, and `auth.*` is never written by SQL. Record in the operations log who asked, how they were verified, and
   when; the owner then signs in with the password and is taken to the setup
   page. Their unused recovery codes stay in `mfa_recovery_codes` and are
   replaced when they enrol again.

---

## 7. What is not covered here

- **Uptime commitments.** None is made, because no frozen document makes one.
- **Log retention.** The periods are decided (`DECISIONS.md` §21): technical
  logs 90 days, audit and security logs at least 24 months, Sentry 90 days.
  What Supabase keeps is per plan; nothing here archives logs elsewhere, and no
  purge job enforces any period yet.
- **Disaster recovery across regions.** Out of scope for a single-tenant
  business system; the mitigation for a regional Supabase outage is to wait.
