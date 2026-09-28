# ARGAMAN — Testing status

A complete testing record, so a new session does not have to reconstruct one
from logs. Last full run: **2026-09-15**, `pnpm run verify` exit 0.

---

## The one command

```bash
pnpm run verify
```

That is format check, lint, typecheck, the **whole** test suite, and a build of
every application, in that order. It is the only gate that counts, and nothing
is committed without it.

> **Run only one at a time.** Two concurrent runs share the embedded PostgreSQL
> data directory and truncate each other's fixtures mid-test. The failure looks
> like a genuine authorization bug, which is worse than an obvious crash.

---

## The current numbers

| | |
|---|---|
| Test files | **94** |
| Tests | **2,196** |
| Last green run | 2026-09-15 |
| Suites failing | none |
| Suites skipped | none |

Files by suite:

| Suite | Files | Location |
|---|---|---|
| unit | 27 + 19 co-located in `packages/*/src` — 991 tests | `tests/unit`, `packages/*/src/**/*.test.ts` |
| statemachine | 2 — 159 tests | `tests/state-machines` |
| integration | 41 — 821 tests | `tests/integration` |
| permissions | 3 — 197 tests | `tests/permissions` |
| offline | 2 — 28 tests | `tests/offline` |

---

## Checks outside the suite, 2026-09-15

Run by hand during the QA fix round, and again after the two blockers of the
independent QA were fixed. **PASS** means it ran and passed here;
**NOT EXECUTED** means it did not run at all, and says why.

| Check | Result |
|---|---|
| `pnpm install --frozen-lockfile` | PASS |
| `pnpm --filter @argaman/mobile-app check:deps` — the mobile dependency gate, `expo install --check` in offline mode against the installed `expo`'s `bundledNativeModules.json` | PASS — "Dependencies are up to date". This is the check the `build` script runs; it depends on package.json and the lockfile alone |
| `npx expo install --check` (mobile, with a network) | PASS on 2026-09-15 after the bump to expo 57.0.23. Informational: its answer moves whenever Expo publishes a patch, which is why it is no longer the gate |
| `npx expo export --platform android` (mobile) | PASS — one Hermes bundle; also part of the mobile `build` script |
| `expo config --type introspect` | PASS — `expo.sqlite.useSQLCipher` still true |
| `deno check` on `supabase/functions/api` (Deno 2.5.6, the function's import map) | PASS, after fixing the one type error it found |
| `deno lint` on the function | PASS, after removing two needless `async` |
| `actionlint` 1.7.7 on every workflow | PASS. shellcheck was not installed, so the shell inside `run:` blocks was not linted by it |
| Supabase CLI 2.117.0 reading `supabase/config.toml` | PASS, with one warning: `[inbucket]` is deprecated for `[local_smtp]`. Left as is: renaming it could not be tried without Docker |
| `supabase db lint`, `supabase start` | **NOT EXECUTED** — both need Docker, which this machine does not have. CI runs `supabase start` |
| The database suites on the real Supabase image | **NOT EXECUTED here** — no Docker. CI's database job is the only proof that the extensions migration works where the migrating role does not own the extension; see `CHANGELOG_IMPLEMENTATION.md` |
| `pnpm audit --audit-level high` | PASS. One **moderate** remains: `decode-uri-component` 0.2.2 through expo-router's `query-string@7`, which requires it as CommonJS; every patched version is ESM-only, so forcing it would break URL parsing in the app at runtime. No ignore rule was added |
| Playwright | **NOT EXECUTED** — the suite targets a deployed Staging with real accounts; nothing is deployed |
| Maestro | **NOT EXECUTED** — no Maestro flows exist in the repository, and there is no device or emulator here |

---

## What each suite is, and what it runs against

| Suite | Command | Runs against | Verification level |
|---|---|---|---|
| **unit** | `pnpm run test:unit` | Pure functions. No I/O, no database | TESTED LOCALLY |
| **statemachine** | `pnpm exec vitest run --project statemachine` | Pure. Exhaustive transition tables | TESTED LOCALLY |
| **integration** | `pnpm run test:integration` | **Real PostgreSQL 17**, real migrations from zero, **real RLS** | VERIFIED ON REAL POSTGRES |
| **permissions** | `pnpm run test:permissions` | **Real PostgreSQL 17**, **real RLS**, data-driven from the permission matrix | VERIFIED ON REAL POSTGRES |
| **offline** | `pnpm run test:offline` | The real sync engine against the real API and a **real database** | VERIFIED ON REAL POSTGRES |
| **Playwright** | see below | Staging, on every deploy (`deploy-staging.yml`) and from a laptop | VERIFIED ON STAGING since 2026-09-22 |
| **Role smoke** | `node scripts/staging-smoke.mjs` | Staging, on every deploy, as all six roles straight at the API | VERIFIED ON STAGING since 2026-09-23 |
| **Maestro** | see below | A physical or emulated handset | **NEVER RUN** |

Nothing is mocked in the database-backed suites. That is deliberate: tenant
isolation cannot be proven against a stub, because the stub is not the thing
that would fail.

### unit

Money arithmetic, business dates and the Asia/Jerusalem conversions, SOS
pricing, overage tolerance, scheduling and visit generation, plan versioning,
the notification rules, the API compatibility fixture, secret hygiene, the
Admin screen helpers, the mobile role surfaces, the offline gate and the
offline field bootstrap, the
workbook parser, the temporary-CRM row reader, and the migration filename
rules.

### statemachine

Every transition listed in `STATE_MACHINES.md` succeeds and **every unlisted
one is rejected**. Both directions are asserted; a state machine that only
proves the happy path proves nothing.

### integration

Thirty-four files covering every resource: schema shape against the ERD, the
seed, constraints, sites, plans, scheduling, tickets and checklists, SOS,
overages, quotes, billing, finance, expenses, both dashboards, search,
notifications and dispatch, device tokens, employees and staff records,
customer users, identity operations, leads, the CRM dashboard, lead conversion,
attachment URLs, rate limiting, observability, performance budgets, the offline
contract, the temporary-CRM import, and one full vertical slice.

Each resource carries, at minimum: authorization, tenant isolation, validation,
audit, idempotency where it applies, a positive and a negative permission case,
a cross-tenant refusal, and its state transitions.

### permissions

Generated from `PERMISSION_MATRIX.md` transcribed as data. One positive, one
negative and one cross-tenant case per role per resource per action, run
against real RLS. If a matrix row changes and the code does not, this fails.

### offline

The `OFFLINE_SYNC_SPEC.md` §9 scenario harness. Queued changes colliding with
online edits, replay ordering, and conflict handling — questions that only exist
where the engine and the database meet, so a stub cannot answer them.

Added 2026-09-27 (release gates, item 23), with the network simulated on the
wire (`tests/helpers/offline.ts`: a request dropped, an answer dropped after the
server committed, a stalled connection with and without a commit) and the app
killed before or after any store write (`tests/helpers/killable-store.ts`):
`network-faults` (re-sync without duplicates), `photo-retry` (one attachment,
bytes present), `close-offline` (a job photographed and closed with no signal
reaches `done`), `conflicts` (§5 as written: status surfaced, checklist items
merged where safe, retry and discard that settle), `session-change` (a drain
never continues under the next person's token; a revoked session seals) and
`log-content` (the device log never carries what the technician wrote).
What only a device build can prove — SQLCipher encrypting the file on disk, the
key in the Keychain/Keystore — is not covered here: see `offline-database.test.ts`
for the model and its stated limits.

---

## How the database-backed suites get a database

Two paths, chosen automatically:

| Mode | When | What it is |
|---|---|---|
| `provided` | `TEST_DATABASE_URL` or `SUPABASE_DB_URL` is set | An existing PostgreSQL server. **This is what CI uses**, via `supabase start` |
| `embedded` | Neither is set | A throwaway PostgreSQL 17 this process starts itself, for machines without Docker |

**Either way, each Vitest project gets a brand-new database on that server**, and
`tests/fixtures/supabase-bootstrap.sql` is applied to it before any migration.
A new database is cloned from `template1`, and Supabase keeps its real `auth`
schema in the `postgres` database, so a fresh database on a Supabase server has
the cluster's roles and no `auth` at all — the same as on the embedded server.
The harness then checks that `auth`, `auth.users`, `auth.uid()` and the
`authenticated` role are really there, and stops with a sentence naming what is
missing if they are not.

Both then apply **every migration from zero**, one transaction per file, so a
failure names the file that broke. What proves the migrations against
Supabase's *real* `auth` schema is `supabase start` in CI, which applies them to
the `postgres` database first, and the hosted `supabase db push` after it.

To run against a local Supabase instead of the embedded server:

```bash
pnpm run db:start
SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm run test:integration
pnpm run db:stop
```

---

## Playwright — current status

**RUNS ON EVERY STAGING DEPLOY** since 2026-09-22, and from a laptop in
Israel since 2026-09-23.

- Suites: `tests/e2e/admin/vertical-slice.spec.ts` (the office's slice),
  `tests/e2e/admin/customer-portal.spec.ts` (a customer lands in the portal
  and opens a ticket), `tests/e2e/admin/invitations.spec.ts` (one invitation
  per role, to plus-addresses of a mailbox the owner controls; re-runs answer
  `already_existed`), and `tests/e2e/admin/timing.spec.ts` (first paint and
  load, cold and warm, for the main screens — a table, never a gate), config
  `tests/e2e/playwright.config.ts`. The timing spec and the role smoke write
  their tables under `test-reports/`, and the deploy workflow files them in
  `staging_e2e.reports`, a Staging-only table, so they can be read from the
  database without the CI log (`scripts/file-staging-reports.mjs`, through the
  pooler with the database password — the Management API runs the pipeline's
  scoped token read-only). A sign-in that fails is a row of the smoke's table,
  not the end of the run.
- The six Staging accounts the deploy job signs in with live in Vault
  (`e2e_<persona>_email` / `_password`, read through `staging_e2e.accounts()`),
  one per role since 2026-09-23. No person and no chat holds a password.
- It is **outside** the TypeScript project on purpose: `@playwright/test` is not
  a dependency, because installing it downloads browser binaries that could not
  be fetched on the development machine, and an uninstallable dependency breaks
  `pnpm install` for everybody including CI. The cost is that these files are
  not typechecked by `pnpm run verify`.
- It targets **Staging, always**. It writes real rows. It has no Production
  configuration and may not be given one.

To run it, on a machine with a network:

```bash
pnpm add -D -w @playwright/test
npx playwright install --with-deps chromium
npx playwright test --config tests/e2e/playwright.config.ts
```

It needs `E2E_BASE_URL` and an e-mail and password for each of the office,
owner, technician and customer accounts. There are no default credentials and
no fallback base URL: a missing variable fails the run and names itself.

## Maestro — current status

**BUILT. NEVER RUN.**

- Flows: `tests/e2e/mobile/technician-day.yaml`,
  `technician-offline.yaml`, `customer-approval.yaml`.
- Needs, in order: Maestro installed, an EAS build of the one mobile app on
  the target — the custom development build, always — and a device or
  emulator with it installed. All three flows target `co.il.argaman.app`.
- The flows assert the strings the screens render. They were rewritten on
  2026-09-13 to the actual labels and field ids; before that they asserted
  wording no screen had ever shown and tapped ids no field carried.
- The offline flow proves the product decision of 2026-09-14 (`DECISIONS.md`
  §22) end to end: one online sign-in, the app fully closed, the device
  offline, a relaunch with no credential prompt and the cached day open, then
  a queued change surviving a force-quit and draining on reconnect. The
  cold-start gap recorded on 2026-09-13 is closed by that decision.
- Blocked by the absence of an Expo account, which is what assigns the project
  ids `eas.json` needs.

---

## Known local environment limitations

| Limitation | Effect | Status |
|---|---|---|
| No Docker on the development machine | Supabase Storage and the Edge Runtime cannot start locally | Storage is exercised through its port; the suite records the signing call rather than making it. **Signed URLs are unverified until Staging** |
| No browser binaries | Playwright cannot run | Deferred to a machine with a network, against Staging |
| No handset or simulator | The mobile app has never started | Deferred to a real device |
| Windows file handles | See the flake below | Fixed |
| No hosted project | Migrations have never been applied by the Supabase CLI to a hosted database, only by the harness | **This is the single biggest untested seam.** See the migration-version flake below |

---

## Historical flaky and latent issues, and their fixes

Recorded because each one cost time and each could return.

**Two `verify` runs at once looked like an authorization bug.** Concurrent runs
share the embedded data directory and truncate each other's fixtures mid-test.
The symptom is a plausible-looking permission failure in an unrelated suite.
*Fix:* run one at a time. `fileParallelism: false` handles the within-run case.

**The embedded PostgreSQL directory would not delete on Windows.** The library
removed its own data directory immediately after force-killing the server,
before the backend released its file handles; removal failed with `ENOTEMPTY`
from inside `stop()`, so a run with every test green exited red before the
build step. *Fix, commit `1ff7513`:* the harness owns the directory and removes
it with Node's retry backoff, leaving a temporary directory behind rather than
failing a green suite.

**Device-token tests were passing vacuously.** Fixture tokens were shorter than
the schema's eight-character minimum, so the setup rows were silently rejected
and every assertion afterwards asserted nothing. *Fix:* longer fixture tokens.
The lesson generalises: a test whose setup can fail quietly is not a test.

**CI's first run could not apply a single migration.** GitHub Actions stopped
at `20260909100100_organizations.sql` with `schema "auth" does not exist`,
while every suite passed locally. The harness gives each Vitest project a
brand-new database and applied the Supabase bootstrap only to *embedded* ones,
on the belief that a Supabase server already had `auth` everywhere. It has it
only in the `postgres` database; a new one is cloned from `template1`. Locally
provisioning is always embedded, so nothing could notice. *Fix:* the bootstrap
is applied to every fresh database, its role grants run only where a membership
is missing (Supabase's `postgres` role is not a superuser), and the surface is
asserted before the first migration. `tests/integration/database-provisioning.test.ts`
applies the schema to a fresh database as `provided` on every run, so the local
gate now takes the path only CI used to take; on the old harness it fails with
the CI error. Reproduced before the fix against a PostgreSQL shaped like
Supabase's — API roles cluster-wide, `auth` only in `postgres`, a non-superuser
connection — where both database suites then passed.

**Two migrations shared a version prefix.** `20260910140000` belonged to both
`sos_assigned_event` and `sos_hourly_rate`. The harness sorts by filename, so
both applied in a stable order and every suite passed; the Supabase CLI keys
`schema_migrations` on the version alone, so the pair would have collided on the
first hosted `supabase db push` — during the Staging deploy. *Fix, commit
`1dffb18`:* renamed, plus `tests/unit/migration-filenames.test.ts`, which holds
uniqueness, the naming shape, and the agreement between filename order and
version order.

**Performance budgets flagged two endpoints as unpaginated.** `/crm/dashboard`
and `/device-tokens` are aggregates and small fixed lists respectively. *Fix:*
added to the stated exemption set **with reasons**, rather than adding a
meaningless page cap.

---

## What must be green before Staging

All of it is green today.

- [x] `pnpm run format:check`, `pnpm run lint`, `pnpm run typecheck`
- [x] unit and statemachine
- [x] integration against real PostgreSQL with real RLS
- [x] permissions, generated from the matrix
- [x] offline scenario harness
- [x] `pnpm run build` for both applications
- [x] secret scan: no tracked environment file with values, no key-shaped string
- [x] migrations apply from zero, with unique version prefixes
- [x] working tree clean, commit pushed
- [x] the client-shell alignment (`DECISIONS.md` §18–19): one mobile app, the
      customer web portal, and `pnpm run verify` green after both — 2026-09-14

## MFA (Doc 2 §19.2)

What the suite proves, against the real router and a real `auth.mfa_factors`
(modelled in `tests/fixtures/supabase-bootstrap.sql` with Supabase's own enum
values): the enforcement matrix (an enrolled owner at `aal1` is 403
`MFA_REQUIRED` everywhere but the way to answer it; `aal2` passes; other roles
are untouched; with enrolment required an owner with no factor reaches only
`/me` and `/me/mfa`), recovery codes (issued at `aal2`, stored only as salted
PBKDF2 hashes, single use under a race, rate-limited and audited, the factor
removed through the identity port), removing one's own factor and another
owner's reset — `tests/integration/mfa.test.ts`. The whole flow also runs
through supabase-js against the suite's model of Supabase Auth
(`tests/helpers/fake-gotrue.ts`), whose TOTP is held to RFC 6238's vectors
(`tests/unit/totp.test.ts`); the web and phone steps are
`tests/unit/admin-mfa-flow.test.ts` and `tests/unit/mobile-mfa.test.ts`.

Not proven here: that hosted Supabase Auth answers the MFA endpoints the way
the model does, and that the Edge Function's `deleteMfaFactor` works with the
real service key. Both are Staging checks.

**The deploy's smoke and an owner with a factor.** `scripts/staging-smoke.mjs`
signs the owner in with the password alone, so it would be refused the moment
that account had a factor. To let Staging run with enforcement on, the
proposed change is: store the factor's base-32 secret in the Staging Vault as
`e2e_owner_totp_secret` (returned by `staging_e2e.accounts()` like the other
two fields, and masked the same way in "Load the Staging test accounts"); in
the smoke's `signIn`, when `E2E_OWNER_TOTP_SECRET` is set, follow the
password grant with `POST /auth/v1/factors/<id>/challenge` and
`POST /auth/v1/factors/<id>/verify` with the RFC 6238 code
(`tests/helpers/totp.ts` is the whole computation, in thirty lines), and use
the `aal2` access token that returns. Until then Staging keeps
`ARGAMAN_MFA_REQUIRED_ROLES` unset and the Vault owner account unenrolled.

## What must be green before Production

Everything above, **plus** the four things that need an environment this
repository has never had:

- [ ] The **full Playwright suite green against Staging.** This is the
      project's own stated Production gate and it is currently unmet.
- [ ] The **Maestro flows green on a real device**, all three.
- [ ] A **restore drill actually performed**, per `OPERATIONS.md` §2.5. An
      untested backup is a hope.
- [ ] **Alerting exists and fires.** Every signal is emitted today and nothing
      watches them; without it the first notice of an outage is a customer
      telephoning.

Also required, and currently unverified rather than failing:

- [ ] Migrations applied by the Supabase CLI to a hosted project
- [ ] Supabase Storage returning a working signed URL
- [ ] The Edge Function deploying, starting, and reading its secrets
- [ ] Real latency measured against `PERFORMANCE.md`
- [ ] Token verification against hosted Supabase Auth proving fast enough
