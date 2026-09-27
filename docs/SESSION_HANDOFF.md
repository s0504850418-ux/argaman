# ARGAMAN — Session handoff

**Read this file first. It is short on purpose.** Everything it does not say is
in the documents it points at.

---

## The project

| | |
|---|---|
| Name | Argaman — field service management for a plumbing and infrastructure business |
| Repository path | `C:\Users\dell\Desktop\argaman-web\argaman-system` |
| GitHub | `https://github.com/s0504850418-ux/argaman` (private) |
| Current branch | `main` |
| Language of the product | Hebrew, right-to-left |
| Business timezone | Asia/Jerusalem |

## Architecture, in a paragraph

A pnpm 9 workspace monorepo. Eight source-only TypeScript packages hold the
business rules, the validation schemas, the API client, the offline engine and
the server core; two applications consume them — a web application built on
Next.js App Router with **no `use client` anywhere**, serving staff and, under
`/portal`, customers; and one role-aware Expo React Native app for all six
roles, whose offline layer is mounted only for a field-role session. That is
the layout decided on 2026-09-13 (`DECISIONS.md` §18–19), and both are in the
tree: `apps/mobile-app`, and the portal under `apps/admin-web/src/app/portal`,
with the portal logic they share in `packages/client-core`. The API is one Supabase Edge Function on
Deno that mounts `@argaman/server-core`, so the same routes run under Node in
the test suite. Data is PostgreSQL 17 through Supabase. Authorization is
**two independent layers** — Postgres RLS and API middleware — both generated
from the same permission matrix, so neither can be the only thing standing
between a role and a row. Money is a decimal string end to end and never
touches a float. Details in `ERD.md`, `API_CONTRACTS.md` and
`PERMISSION_MATRIX.md`.

## Source-of-truth documents, in reading order

| Document | What it settles |
|---|---|
| `docs/CURRENT_STATUS.md` | Where the project stands today |
| `docs/DECISIONS.md` | Every frozen business and technical decision. **Do not reopen these** |
| `docs/MASTER_PLAN.md` | The execution roadmap after the architecture freeze, roadmap phases 1–26. Authoritative for **what comes next**; `DECISIONS.md` stays authoritative for **what was decided** |
| `docs/TEMP_CRM_IMPORT_CONTRACT.md` | The CSV contract, the Airtable setup and the cutover procedure for the one-time import from the temporary CRM |
| `docs/TESTING_STATUS.md` | What is tested, how, and against what |
| `docs/ERD.md` | The schema |
| `docs/PERMISSION_MATRIX.md` | Who may do what. Transcribed as data in `packages/shared-types/src/permissions.ts` |
| `docs/STATE_MACHINES.md` | Every legal status transition |
| `docs/API_CONTRACTS.md` | The endpoint surface |
| `docs/IMPLEMENTATION_PLAN.md` | Phases, and the eighteen interpretations applied where the specs were silent |
| `docs/STAGING_RUNBOOK.md` | The Staging procedure, step by step |
| `docs/EXTERNAL_SETUP_CHECKLIST.md` | What the owner must create or connect |

## Status right now

- **Phases 1 to 18 done**, except phase 13's external notification channels,
  which are built and waiting on credentials.
- **2026-09-13: the client-shell decisions are recorded** (`DECISIONS.md`
  §18–19) and the four business rules from the owner's document review are
  ported (§14–17). The one-mobile-app merge (`9ac7b25`) and the customer web
  portal (`2fe0aaf`) both landed on 2026-09-14, verify green.
- **Staging is live and exercised** since 2026-09-22: `argaman-staging`
  (Frankfurt) and `argaman-admin-web.vercel.app` (Frankfurt since 2026-09-23).
  Every push to `staging` migrates, deploys, runs Playwright and the role
  smoke (`scripts/staging-smoke.mjs`) against it. **Work happens on the
  `staging` branch**; `main` follows it.
- **2026-09-23: the owner's one push** (`CURRENT_STATUS.md`, "What changed
  most recently"): the region fix and the app-level performance work
  (`PERFORMANCE.md` §1), six real invited accounts, the scheduler with SOS
  reminders and the daily visit roll (`DECISIONS.md` §24–27), customers
  without a lead and the customer card (§26), per-item checklists on the
  visit page, receipts on the dashboard, push on both sides, and the owner's
  full surface on the phone (§18, amended).
- **2026-09-24: the round after the owner's walk-through** (`CURRENT_STATUS.md`,
  `DECISIONS.md` §29–31, `Claude outputs/argaman-round-2026-09-24.md`). Open
  for the owner: the maintenance catalog (planned, not built), the SOS
  pricing wording that conflicts with §1, compensation for a call nobody
  reached, and two Staging test sites still on the retired 3,200 plan.
- **READY FOR STAGING: yes — and on it. READY FOR PRODUCTION: no.**
- **Nothing has run on a handset.** The mobile build is the remaining
  verification gap, with the restore drill and alerting.

## Current blockers

1. **An installed Android build.** `eas.json` and `google-services.json` are
   in the repository; `eas init` (which writes the Expo project id into
   `app.json`) and the first `eas build --profile preview` need the owner's
   Expo login on a machine, or the owner adding the assistant's Expo user to
   the `argaman-il` organisation. `RELEASE.md`.
2. **FCM credentials in expo.dev** (the owner is setting them) before push
   reaches a handset; the server adapter and the app's registration are done.
3. No Sentry project; no restore drill; no alerting — the Production gates.
4. Maestro has never run: it needs the build above and a handset.

## Current next task

Two tracks, independent of each other:

- **Claude:** whatever the next Staging round surfaces. The owner's checklist
  of 2026-09-23 (`Claude outputs/`) is the list of things to try by hand; a
  finding becomes a regression test, then a fix, on `staging`.
- **The owner:** installs the first Android build (blocker 1 above), sets the
  FCM key in expo.dev, and walks the checklist as each role.

## Instructions for a new session

1. **Inspect `git status --short` and `git log --oneline -10` before anything
   else.** Know what is uncommitted before you touch it.
2. **Never reset, revert, restore or discard work you did not write.**
   Unfinished work is not abandoned work.
3. **Do not invent business rules.** If a document is silent, the code refuses
   rather than guessing, and the question goes to the owner. Eighteen such
   places are already recorded in `IMPLEMENTATION_PLAN.md`; add to that list
   rather than resolving one quietly.
4. **Do not touch Production** without explicit approval in the current
   conversation. There is no Production yet, and there is no direct-fix path to
   one by design.
5. **Preserve tenant isolation, the permission matrix and the state machines.**
   All three are enforced by generated tests. If a change needs one of them to
   move, the matrix or the state-machine document changes first.
6. **Use the existing architecture.** The ports, the money type, the business
   date handling and the two authorization layers are load-bearing. See
   `DECISIONS.md` before introducing an alternative.
7. **Work in this order: implementation, then tests, then the gates, then the
   commit.** Every fix gets a regression test that reproduces the exact
   failure.
8. **Keep the working tree clean.** Small committed vertical units, never a
   pile of uncommitted work at the end of a session.
9. **`MASTER_PLAN.md` is the roadmap.** Work its phases in order. Do not start
   a later phase early, and do not start the temporary-CRM importer until the
   client-shell alignment is green and reviewed.

---

## NEW SESSION START PROMPT

Copy everything between the lines into a new Claude or ChatGPT session.

---

```
You are resuming work on Argaman, an existing, working codebase. Do not start
from scratch and do not assume anything about it from its name.

Before writing a single line of code, read these files in this order:

1. docs/SESSION_HANDOFF.md   — orientation, architecture, and the rules below
2. docs/CURRENT_STATUS.md    — exactly where the project stands
3. docs/DECISIONS.md         — every frozen decision. These are settled. Do not
                               reopen them, do not re-derive them, and do not
                               replace one with something you think is better
4. docs/TESTING_STATUS.md    — what is tested, how to run it, and what must be
                               green before Staging and before Production
5. docs/MASTER_PLAN.md       — the execution roadmap. Authoritative for what
                               comes next; do not reorder it

Then inspect the repository state yourself:

    git status --short
    git log --oneline -10

Continue only from the current repository state. Specifically:

- Do not reset, revert, restore or discard anything you did not write.
- Do not invent business rules. If the documents are silent, refuse and ask.
- Do not touch Production. Do not deploy anything without explicit approval.
- Preserve tenant isolation, the permission matrix and the state machines.
- Every fix gets a regression test that reproduces the exact failure first.
- Run `pnpm run verify` before you commit, and keep the working tree clean.

When you have read those five documents and inspected git, tell me what the
current next task is according to CURRENT_STATUS.md and MASTER_PLAN.md, and
wait for me to confirm before you begin.
```

---
