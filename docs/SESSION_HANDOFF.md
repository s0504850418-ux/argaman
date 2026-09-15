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
| `docs/IMPLEMENTATION_PLAN.md` | Phases, and the sixteen interpretations applied where the specs were silent |
| `docs/STAGING_RUNBOOK.md` | The Staging procedure, step by step |
| `docs/EXTERNAL_SETUP_CHECKLIST.md` | What the owner must create or connect |

## Status right now

- **Phases 1 to 18 done**, except phase 13's external notification channels,
  which are built and waiting on credentials.
- **2026-09-13: the client-shell decisions are recorded** (`DECISIONS.md`
  §18–19) and the four business rules from the owner's document review are
  ported (§14–17). The one-mobile-app merge (`9ac7b25`) and the customer web
  portal (`2fe0aaf`) both landed on 2026-09-14, verify green.
- **92 test files, 2,187 tests, `pnpm run verify` green** as of 2026-09-15, after the QA fix round (`CHANGELOG_IMPLEMENTATION.md`, 2026-09-15).
- **Latest clean commit:** see `git log -1`. Working tree should be clean.
- **READY FOR STAGING: yes. READY FOR PRODUCTION: no.**
- **Nothing has ever run outside this machine.** No hosted project, no browser,
  no handset. That is the entire remaining verification gap.

## Current blockers

All of them are external. None is a business decision; none is a code defect.

1. The first Staging deploy waits on two GitHub secrets, `VERCEL_ORG_ID` and
   `VERCEL_PROJECT_ID`. Supabase Staging, the Vercel project and nine deploy
   secrets are in place (confirmed by the owner 2026-09-14).
2. No Sentry project, no Expo account.
3. No notification provider credentials, so push, e-mail, SMS and WhatsApp have
   adapters and no way to send.
4. Playwright and Maestro have never run, because both need a deployed
   environment and Maestro also needs a handset.

## Current next task

Two tracks, independent of each other:

- **Claude:** nothing is queued in the repository. Phase 1's repository half —
  the import contract and the importer — landed on 2026-09-14 after the
  client-shell alignment. The next repository work is whatever Staging
  validation surfaces (`MASTER_PLAN.md` phase 2), once the owner's steps
  below are done.
- **The owner:** adds `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` as GitHub
  secrets (`STAGING_RUNBOOK.md` step 5a). After that, creating the `staging`
  branch — which deploys — waits for the owner's explicit go-ahead. Separately,
  builds the Airtable base to
  `TEMP_CRM_IMPORT_CONTRACT.md` §7, so the team can work leads until Staging
  is validated.

## Instructions for a new session

1. **Inspect `git status --short` and `git log --oneline -10` before anything
   else.** Know what is uncommitted before you touch it.
2. **Never reset, revert, restore or discard work you did not write.**
   Unfinished work is not abandoned work.
3. **Do not invent business rules.** If a document is silent, the code refuses
   rather than guessing, and the question goes to the owner. Sixteen such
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
