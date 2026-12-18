# ARGAMAN · Field service management

ARGAMAN connects customers who report service issues, office staff who schedule visits,
and technicians who work on site, sometimes without connectivity. A Next.js web app
and an Expo mobile app share a versioned TypeScript API backed by Supabase and PostgreSQL.

**Project status** — The [project status report](docs/CURRENT_STATUS.md) records staging
checks for sign-in across six roles, ticket and visit workflows, billing, and photo uploads.
Physical-device and production verification remain open in that report.

## My contribution and use of AI

I defined the requirements, designed the system, selected the technologies, and built
the initial infrastructure and API foundation myself. I used AI extensively to write
the remaining implementation, following that foundation and my design. I supervised
the work and tested the resulting behavior.

## Backend walkthrough

Consider a technician who marks a ticket complete while offline. Before the device
reconnects, the office cancels the ticket. How should the API handle the queued update?

1. The client sends `PATCH /api/v1/tickets/:id/status` with an `Idempotency-Key`.
   The [router](packages/server-core/src/router.ts) validates the request and handles
   retries so that replaying the same operation does not apply it twice.
2. The [ticket handler](packages/server-core/src/routes/tickets.ts) checks the actor,
   tenant, site, and relationship to the ticket. Cancellation has its own permission.
3. When the client supplies `expected_version`, the handler compares it with the
   stored version **before** checking the requested status transition. A mismatch
   returns `VERSION_CONFLICT` with the current ticket, so the device can show the
   office's change without another fetch.
4. If the version matches, the handler evaluates the transition against the
   [state machine](docs/STATE_MACHINES.md). This distinguishes a stale offline update
   from a transition the actor cannot make in the current state.

## Architecture and repository layout

Business-sensitive writes go through Supabase Edge Functions running on Deno.
The [API contract](docs/API_CONTRACTS.md) also allows simple reads directly through
Supabase when PostgreSQL row-level security (RLS) enforces the required access.

- [apps/admin-web](apps/admin-web) contains the Next.js staff interface and customer portal.
- [apps/mobile-app](apps/mobile-app) contains the Expo field, customer, and staff views.
- [packages/api-client](packages/api-client) provides typed calls to `/api/v1`.
  [client-core](packages/client-core) shares portal logic between web and mobile.
- [packages/server-core](packages/server-core/src) contains the [route registry](packages/server-core/src/routes/index.ts),
  authorization checks, services, and database access.
- [packages/business-rules](packages/business-rules) isolates state transitions,
  scheduling, and money calculations from database and network I/O.
- [shared-types](packages/shared-types) and [shared-validation](packages/shared-validation)
  provide domain types, permission data, and Zod schemas across the workspace.
- [supabase/functions](supabase/functions) hosts the API entry points.
  [supabase/migrations](supabase/migrations) defines the database schema and RLS policies.

## Local development

Use Node.js 20.11 or later, pnpm 9, and Docker for the local Supabase stack.
From the repository root, install dependencies and create local configuration files
if they do not already exist.

```sh
pnpm install
cp -n .env.example .env.local
cp -n apps/admin-web/.env.example apps/admin-web/.env.local
pnpm db:start
```

Set the local Supabase values in the environment files. The following reset
**recreates the local database** and loads seed data. Use it only on a disposable
development instance. The login script assigns local credentials to seeded users.

```sh
pnpm db:reset
pnpm db:local-logins
pnpm --filter @argaman/admin-web dev
```

Start the mobile app separately with `pnpm --filter @argaman/mobile-app start`.
Keep service-role credentials out of both clients.

## Testing

Run `pnpm run verify` for formatting, linting, type checking, Vitest, and application
builds. For a focused review, run the [test suites](tests) one at a time.

- `pnpm test:unit` checks business rules in isolation.
- `pnpm test:integration` exercises migrations and database behavior on PostgreSQL.
- `pnpm test:permissions` checks access against the [permission matrix](docs/PERMISSION_MATRIX.md).
- `pnpm test:offline` covers scenarios in the [offline sync specification](docs/OFFLINE_SYNC_SPEC.md).

The database suites use a local `TEST_DATABASE_URL` or `SUPABASE_DB_URL`, falling back
to disposable PostgreSQL 17 when neither is set. Concurrent runs can interfere with
shared fixtures. See the [testing record](docs/TESTING_STATUS.md) for scope and results.

## Planning and operations

The [documentation directory](docs/) collects the specifications and implementation history.

- **Design** — [Data model and ERD](docs/ERD.md) · [Pre-implementation checklist](docs/PRE_IMPLEMENTATION_CHECKLIST.md) · [Decisions](docs/DECISIONS.md)
- **Delivery** — [Master plan](docs/MASTER_PLAN.md) · [Implementation changelog](docs/CHANGELOG_IMPLEMENTATION.md) · [Session handoff](docs/SESSION_HANDOFF.md)
- **Environments** — [External setup](docs/EXTERNAL_SETUP_CHECKLIST.md) · [Staging runbook](docs/STAGING_RUNBOOK.md)
