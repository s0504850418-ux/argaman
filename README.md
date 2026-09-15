# ARGAMAN

Field-service management system: one web application for staff and customers,
one role-aware mobile app, and a Supabase backend behind both.

> **Picking this up in a new session, human or otherwise? Read
> [`docs/SESSION_HANDOFF.md`](docs/SESSION_HANDOFF.md) first.** It is short, it
> says where the project actually stands, and it carries a start prompt to paste
> into a fresh assistant session.

The binding specification lives in [`docs/`](docs/) and was frozen before any
code was written. Those documents are the contract, not a sketch: where code
and document disagree, the document wins and the code is wrong.

| Document                                                                       | What it fixes                                                  |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| [`docs/ERD.md`](docs/ERD.md)                                                   | Tables, keys, constraints, tenant ownership, soft-delete rules |
| [`docs/STATE_MACHINES.md`](docs/STATE_MACHINES.md)                             | Every legal status transition, and the terminal states         |
| [`docs/API_CONTRACTS.md`](docs/API_CONTRACTS.md)                               | Response envelope, error codes, idempotency, pagination        |
| [`docs/PERMISSION_MATRIX.md`](docs/PERMISSION_MATRIX.md)                       | Role x resource x action, both Argaman-side and customer-side  |
| [`docs/OFFLINE_SYNC_SPEC.md`](docs/OFFLINE_SYNC_SPEC.md)                       | The full offline algorithm, conflict resolution, edge cases    |
| [`docs/PRE_IMPLEMENTATION_CHECKLIST.md`](docs/PRE_IMPLEMENTATION_CHECKLIST.md) | Frozen stack, environments, secrets, migrations, test strategy |

Those six are frozen. The documents below track what has happened since, and
are kept current:

| Document                                                               | What it records                                                       |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [`docs/SESSION_HANDOFF.md`](docs/SESSION_HANDOFF.md)                   | Orientation for a new session, and the rules it must work under       |
| [`docs/CURRENT_STATUS.md`](docs/CURRENT_STATUS.md)                     | Where the project stands today, and the two readiness verdicts        |
| [`docs/DECISIONS.md`](docs/DECISIONS.md)                               | Every frozen business and technical decision. Not to be reopened      |
| [`docs/MASTER_PLAN.md`](docs/MASTER_PLAN.md)                           | The execution roadmap after the freeze: what comes next, in order     |
| [`docs/TESTING_STATUS.md`](docs/TESTING_STATUS.md)                     | What is tested, against what, and what must be green before each gate |
| [`docs/STAGING_RUNBOOK.md`](docs/STAGING_RUNBOOK.md)                   | The Staging procedure, step by step                                   |
| [`docs/EXTERNAL_SETUP_CHECKLIST.md`](docs/EXTERNAL_SETUP_CHECKLIST.md) | What must be created or connected outside this repository             |
| [`docs/CHANGELOG_IMPLEMENTATION.md`](docs/CHANGELOG_IMPLEMENTATION.md) | Engineering history: milestones, review findings, rule changes        |

## Layout

```
apps/
  admin-web/         Next.js — staff screens, and the customer portal under /portal
  mobile-app/        Expo — one app, three surfaces: field (works offline), portal, staff
packages/
  shared-types/      Domain types, enums, error codes, the permission matrix as data
  shared-validation/ Zod schemas shared by server validation and client forms
  business-rules/    State machines, money, plan versioning, scheduling. Pure, no I/O
  client-core/       Customer-portal logic shared by the web portal and the mobile portal surface
  api-client/        Typed client for /api/v1, used by both apps
  server-core/       Routing, auth middleware, services. Runs on Deno and under Vitest
supabase/
  migrations/        The single source of schema truth
  functions/         Edge Functions — the business-logic-sensitive API surface
  seed.sql           Development and staging fixtures, with no password. Never runs against production
  bootstrap/         The one-off SQL that gives a new environment its first owner_admin
tests/               Integration, permission-matrix, state-machine and offline suites
docs/                The frozen specification
```

Workspace packages are consumed as TypeScript source rather than build output,
so there is no intermediate build step to keep in sync and one definition of
every type reaches the server, the web app and the mobile app.

## Getting started

Requires Node 20+ and pnpm 9 (`corepack enable`).

```bash
pnpm install
cp .env.example .env.local
cp apps/admin-web/.env.example apps/admin-web/.env.local
```

Start the local backend, which applies every migration and the seed data:

```bash
pnpm db:start
pnpm db:reset
pnpm db:local-logins   # local only: gives the seeded accounts a password, printed once
```

The seed itself sets no password, because the same file seeds Staging.
`db:local-logins` generates one (or takes `ARGAMAN_LOCAL_PASSWORD`, 12+
characters) and refuses any database that is not on this machine.

Then run whichever surface you are working on:

```bash
pnpm --filter @argaman/admin-web dev
pnpm --filter @argaman/mobile-app start
```

## Checks

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm verify          # all of the above, in the order CI runs them
```

Test suites map onto the gates in the checklist:

```bash
pnpm test:unit           # pure business logic
pnpm test:integration    # real Postgres, real migrations, real RLS
pnpm test:permissions    # generated from the permission matrix
pnpm test:offline        # the offline sync scenarios
```

The integration and permission suites need a real PostgreSQL. They use
`TEST_DATABASE_URL` or `SUPABASE_DB_URL` when either is set, which is how CI
runs them against local Supabase. With neither set they start a throwaway
PostgreSQL 17 of their own, so the suites still run on a machine without
Docker. Both paths use the real RLS engine; nothing about authorization is
simulated. They refuse to run against a non-local host.

## Environments

Development, staging and production are three separate Supabase projects with
separate databases, auth instances, storage buckets and keys. Client apps only
ever receive the anon key; the service role key never leaves the Edge Functions
runtime. Nothing secret is committed — `.env.example` files document the shape,
values live in `.env.local` and in Supabase project secrets.

Schema changes are migrations, reviewed like code and applied through the
pipeline. There is no ad hoc production SQL access, and seed data never runs
against production.
