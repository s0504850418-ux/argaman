# ARGAMAN — Staging setup

The first deployment of this system outside a developer's machine. Its purpose
is not to serve anybody: it is to turn the long list of things in
`docs/PRODUCTION_READINESS.md` that are *believed* into things that are *known*.

**Production is not touched by anything in this document.** There is no
Production project, no Production credential, and no step here creates either.

---

## 0. What already exists, and must not be rebuilt

Most of the deployment machinery is written and committed. The gap is accounts
and credentials, not code.

| Piece | State | Where |
|---|---|---|
| Staging deploy pipeline | **written**, never run | `.github/workflows/deploy-staging.yml` |
| Production deploy pipeline | written, manual dispatch, behind an environment approval and a typed phrase | `.github/workflows/deploy-production.yml` |
| Pull-request checks | written and green locally | `.github/workflows/ci.yml` |
| Database schema | 21 migrations, applied from zero on every test run | `supabase/migrations/` |
| Seed data | fake customers, sites, plans, visits — never runs against Production | `supabase/seed.sql` |
| Storage buckets | declared private with MIME allow-lists and a 15 MiB ceiling | `supabase/config.toml` |
| Edge Function | the whole `/api/v1` surface, plus `/health` and `/ready` | `supabase/functions/api/` |
| Admin web | builds; every page server-rendered, no client bundle holds a token | `apps/admin-web/` |
| The mobile app | typecheck and bundle; never run on a device | `apps/mobile-app/` |
| Playwright suite | written in full, never run | `tests/e2e/admin/` |
| Maestro flows | written in full, never run | `tests/e2e/mobile/` |
| Environment templates | names and non-secret local defaults only, enforced by test | the three `.env.example` files |

The pipeline reads every credential by name from GitHub secrets and fails loudly
on a missing one. It has no fallback target, deliberately: a deploy pipeline
with a fallback is one that eventually deploys somewhere it should not.

---

## 1. The order, and why it is this order

Each step is blocked by the one above it.

1. **A GitHub remote.** ✅ **Done, 2026-09-11.** `origin` is
   `https://github.com/s0504850418-ux/argaman.git`, private, and `main` is
   pushed. Nothing in `.github/workflows/` could run until the code was on
   GitHub, and the pipeline is how Staging is meant to be deployed.

   The `staging` branch is deliberately **not** created yet. Pushing it fires
   `deploy-staging.yml` immediately, and a deploy with no project and no
   secrets fails at the first step. The branch is created once §2 and §3 are
   done, so its first run is a real attempt rather than a guaranteed failure.
2. **The Supabase Staging project.** Everything points at it: the database, the
   Auth instance, the buckets, the Edge Function, and the URLs the mobile app
   compiles into its bundle.
3. **Secrets into GitHub.** Named exactly as the workflow reads them.
4. **First deploy.** Migrations, then the function, then readiness, then the web
   app — in that order, because the function is written against the schema.
5. **Test accounts**, one per role, created through the invitation flow the
   system actually has.
6. **Playwright** against the deployed site.
7. **A restore drill**, which is the only thing that turns a backup into a
   backup.
8. **Sentry**, so a failure has somewhere to go.
9. **Mobile builds**, which need an Expo account and signing material and are
   the longest pole.

Notification providers are **not** in this list. They are deferred by design —
see §9.

---

## 2. Supabase Staging project

**Region.** Frankfurt (`eu-central-1`) is the closest to Israel that Supabase
offers on the free tier. Latency to Jerusalem is roughly 60–80 ms, which is
fine for Staging and is what `docs/PERFORMANCE.md` budgets assume when they are
finally measured.

**Plan.** The free tier is enough for Staging. It pauses a project after a week
of inactivity, which is a nuisance rather than a problem: resuming is one click,
and Staging is used in bursts.

**PostgreSQL major version: 17.** `supabase/config.toml` pins 17, CI starts a
17 and applies every migration to it from zero, and the whole suite has only
ever run against 17. If the project-creation form offers a choice, 17 is the
answer; an older major would make Staging the first place a migration meets a
different engine, which is exactly the surprise Staging exists to avoid.

**Settings to change after the project exists**, none of which is a credential:

| Setting | Value | Why |
|---|---|---|
| Auth → Email → Confirm email | on | The invitation flow depends on it |
| Auth → Sessions → Access token expiry | 1800 s, as in `supabase/config.toml` | `PRE_IMPLEMENTATION_CHECKLIST.md` §8 asks for a shortened lifetime; Supabase's default of 3600 is not shortened |
| Auth → Sessions → Refresh token rotation | on | Same line of the checklist |
| Auth → URL Configuration → Site URL | the Vercel Staging URL | Where an invitation or reset link lands |
| Database → Backups | note the schedule the tier provides | §7 below |

**Buckets.** `supabase/config.toml` describes them for the local stack only and
is never applied to a hosted project. Both buckets must be created by hand,
**private**, with the same limits:

- `ticket-attachments` — private, 15 MiB, MIME allow-list `image/jpeg`,
  `image/png`, `image/heic`, `image/webp`, `application/pdf`
- `expense-imports` — private, 15 MiB, MIME allow-list
  `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`,
  `application/vnd.ms-excel`, `text/csv`

A public bucket here would undo the whole signed-URL design: reads are meant to
go through a short-lived URL issued after an authorization check.

---

## 3. The secrets the pipeline reads

Exactly these names, in **GitHub → Settings → Secrets and variables → Actions**.
The workflow fails on a missing one rather than guessing.

| Secret | Where it comes from |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | Supabase → Account → Access Tokens |
| `SUPABASE_STAGING_PROJECT_REF` | The project ref in the dashboard URL |
| `SUPABASE_STAGING_DB_PASSWORD` | Chosen when the project is created |
| `SUPABASE_STAGING_SERVICE_ROLE_KEY` | Project → Settings → API |
| `STAGING_SUPABASE_URL` | Project → Settings → API |
| `STAGING_SUPABASE_ANON_KEY` | Project → Settings → API |
| `STAGING_API_BASE_URL` | `<project url>/functions/v1/api` — the `api` function itself. The deploy checks the shape before touching the database |
| `STAGING_WEB_BASE_URL` | The Vercel deployment URL |
| `VERCEL_TOKEN` | Vercel → Account → Tokens |
| `VERCEL_ORG_ID` | Vercel → team or account → Settings → General. An identifier, not a credential |
| `VERCEL_PROJECT_ID` | Vercel → `argaman-admin-web` → Settings → General. An identifier, not a credential |
| `E2E_OWNER_EMAIL` / `E2E_OWNER_PASSWORD` | The test accounts from §5 |
| `E2E_OFFICE_EMAIL` / `E2E_OFFICE_PASSWORD` | ditto |
| `E2E_TECHNICIAN_EMAIL` / `E2E_TECHNICIAN_PASSWORD` | ditto |
| `E2E_CUSTOMER_EMAIL` / `E2E_CUSTOMER_PASSWORD` | ditto |

**The service role key is the sharp one.** It bypasses every RLS policy. It
belongs in exactly two places — Supabase's own project secrets and this GitHub
secret — and nowhere else: not in a `.env` file that is committed, not in a
`NEXT_PUBLIC_*` or `EXPO_PUBLIC_*` variable, and not in a chat message. A test
already enforces the repository half of that.

Two more go into **Supabase project secrets** rather than GitHub, because the
Edge Function reads them at runtime:

| Secret | Value |
|---|---|
| `ARGAMAN_AUTH_REDIRECT_URL` | `<web URL>/auth/confirm`. Where invitations and resets land; the Invite and Reset Password templates must be the ones in `supabase/templates/` (STAGING_RUNBOOK.md step 3e) |
| `SENTRY_DSN` | §8. Absent, failures are logged and not reported |

`ARGAMAN_ENV` and `ARGAMAN_RELEASE` are set by the pipeline itself.

---

## 4. First deploy

The pipeline does this on a push to the `staging` branch. The `staging` branch
does not exist yet and is created from `main`.

Order, and the reason for it:

1. `supabase db push` — 21 migrations onto an empty hosted database. **This is
   the single most valuable thing Staging proves.** They have only ever been
   applied to local PostgreSQL.
2. Stamp `ARGAMAN_ENV=staging` and `ARGAMAN_RELEASE=<commit>`.
3. Deploy the Edge Function. After the migrations, because the function is
   written against the schema.
4. `GET /ready` with the service role key. A 200 means the function started and
   can reach the database. The pipeline fails here rather than leaving a broken
   deploy for somebody to find.
5. Build and deploy the Admin web to Vercel.

**Seeding.** The pipeline does not seed, and should not: `supabase db push`
applies migrations only. Staging data is loaded once, by hand, with
`supabase db reset --linked` **only** on a project that holds nothing worth
keeping — it drops everything. Safer for a project already in use: run
`supabase/seed.sql` through the SQL editor, which is written to be idempotent
(`on conflict do nothing` throughout). The seed's identities have no password,
so a seeded Staging holds no login anybody can read in this repository.

---

## 5. Test accounts, one per role

Six accounts. Created through the invitation flow the system actually has, not
by inserting rows — that exercises the identity boundary at the same time.

| Role | Created by |
|---|---|
| `owner_admin` | The first one is the exception: no account exists to invite it, so it is invited from the Supabase Auth dashboard, chooses its own password through the e-mailed link, and is given its role with `supabase/bootstrap/owner-admin.sql` (STAGING_RUNBOOK.md step 8a) |
| `office_staff` | `POST /employees/invite`, from the Admin web staff screen |
| `senior_technician` | ditto |
| `technician` | ditto |
| `primary_account_owner` | `POST /customer-users/invite`, from the customer-users screen |
| `site_employee` | ditto, with one site ticked |

Every invitation sends a real e-mail and the person sets their own password —
nothing in this system chooses one. Use addresses the owner controls; a shared
mailbox with plus-addressing (`argaman+office@…`) works and keeps them together.

Passwords go into the E2E secrets in §3. They protect fake data, and they are
still handled as secrets: `docs/OPERATIONS.md` §3.2 says why.

---

## 6. Playwright

`tests/e2e/README.md` has the commands. Nothing needs writing — the suite is
complete and has simply never had a browser or a deployed site to run against.

It runs automatically as the second job of the staging pipeline, after the
deploy job. Running it by hand first, from a laptop, is worth doing once:
a failure there is easier to read than a failure in CI.

**It writes real rows.** Tickets, assignments, approvals, payments. That is why
it has no Production configuration and may never be given one.

---

## 7. The restore drill

The most-skipped step and the one that matters most. An untested backup is a
hope.

`docs/OPERATIONS.md` §2.4 has the procedure and §2.5 has the checklist. The
drill is done **on Staging**, restoring Staging into a scratch project, and the
thing it is really testing is step 5: whether the mobile app can be re-pointed
at a restored database, since the URL and anon key are compiled into its
bundle.

Until this has been done once, `docs/PRODUCTION_READINESS.md` keeps its third
reason for refusing a Production verdict.

---

## 8. Sentry

The boundary and the transport are written (`supabase/functions/api/observability.ts`)
and have never sent anything, because a DSN is a credential.

One Sentry project, `argaman-staging`, DSN into the Supabase project secrets as
`SENTRY_DSN`. Nothing else changes: the router already decides which failures
are worth reporting — server-side faults only, never a refused permission — and
hands over an entry that has already been redacted.

**Alerting is separate and is still missing.** `docs/OPERATIONS.md` §4.3 lists
the four alerts to configure on the first Staging deploy. Every signal is
emitted and nothing watches any of them; until something does, the first notice
of an outage is a telephone call.

---

## 9. Notification providers — deferred, deliberately

WhatsApp, push, SMS and e-mail have a port, a worker, a retry policy, a channel
cutoff and failure handling. None has an adapter registered, because no
credential exists.

**This does not block the first Staging deploy**, and the design is what makes
that true: a delivery on a channel with no adapter is neither claimed nor
failed. Nothing was attempted, so calling it a failure would be untrue and
would spend the retries of a message that can still be sent once the channel is
configured. Such deliveries are counted in every run's summary instead.

The in-app channel works with no provider at all — the row the inbox reads *is*
the delivery — so every notification the system raises is visible in Staging
from the first day.

Push additionally needs its client half: obtaining a token from the operating
system, which needs `expo-notifications` and an Expo project id. The server half
is complete and tested.

WhatsApp is the one worth deferring longest: Meta's business verification takes
days to weeks and is unrelated to whether anything else works.

---

## 10. Mobile

The longest pole, and the only part with no code written: `eas.json` does not
exist and cannot be written usefully without the project ids EAS assigns.
`docs/RELEASE.md` §3.1 specifies the profile shape it needs, and §3.2 the
signing material.

The property to preserve: **the channel is the environment**. The Supabase URL
and anon key are compiled into the bundle, so a Staging build cannot be
re-pointed at Production. That is a safety property, not a limitation.

Android before iOS. An Apple Developer account costs money and takes days to
approve; a Play internal testing track does not, and the field surface is the
one that most needs a real device — for the encrypted local database, the
camera, and airplane-mode behaviour on an actual radio rather than a simulator
toggle.

---

## What "ready for internal Staging testing" means

Not Production, and not customers. It means:

- the schema applied to a hosted database from zero;
- the Edge Function deployed, started, and answering `/ready`;
- the Admin web reachable, with a working sign-in for every staff role;
- one customer account able to see its own site and nobody else's;
- the Playwright suite green against the deployed site;
- errors arriving in Sentry;
- and a restore drill performed once, on Staging.

Everything on that list is currently believed rather than known. That is the
whole point of the exercise.
