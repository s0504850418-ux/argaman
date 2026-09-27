# ARGAMAN — Production Readiness

`PRE_IMPLEMENTATION_CHECKLIST.md`, walked line by line, with an honest verdict
against each. It is a record of what is true today, not a plan.

Four verdicts are used, and they mean different things:

- **Complete** — built, tested, and nothing outside this repository is needed.
- **Blocked externally** — built as far as it can be here; needs an account, a
  credential, a device or a deployed environment that cannot exist in this
  repository.
- **Blocked by a business decision** — cannot be built correctly because
  somebody has to decide something first. Guessing would put a number or a rule
  in front of a customer that nobody chose.
- **Unverified** — built, but never run against Staging or a real device, so it
  is believed rather than known.

---

## §1 Documents frozen — Complete

All five specification documents are untouched. Fifteen places where they left
something open are recorded as interpretations in `IMPLEMENTATION_PLAN.md`, each
resolved in the narrowest way consistent with every document and marked in the
code.

## §2 Business decisions confirmed — mostly Complete

Every confirmed rule is implemented and tested: site-level billing, upgrade-only
plan changes, the freeze defaults, hours not rolling over, both cancellation
windows, the twenty-minute overage tolerance, the two-stage overage approval
with management review, no partial payments, payment recording restricted to
`owner_admin`, preventive checklists, assets deferred, and an SOS late arrival
earning no compensation — the late-arrival flag (`compensation_due`, which keeps
its name) only tells management (`DECISIONS.md` §38).

**Six of these were decided after the freeze, and are now built.** Recorded
here rather than deleted, because what changed and when is the useful half:

| Item | The decision | Where it lives now |
|---|---|---|
| Leads / CRM | Build it as a full module in the same database, with no second customer store | `ERD.md` §14, eight new permission rows, ten endpoints, four Admin screens |
| Plan billing in advance or in arrears | **Advance** — the service month is billed at the start of that month | `advanceBillingPeriodFor`, and the billing run's own doc comment |
| SOS at a site with no visit history | Create it unassigned and route it to the office queue. Guess nobody | `STATE_MACHINES.md` §3, `POST /sos/:id/assign`, the "waiting to be assigned" board |
| Push device-token schema | A server-owned registry, unique per installation, revoked on logout and on disablement | `ERD.md` §14.5, `device_tokens`, three endpoints |
| Identity operations | Server-side Supabase Auth admin, behind a port, with no password in either direction | `packages/server-core/src/identity.ts`, four endpoints, the Supabase adapter |
| SOS call-out pricing | The package sets the hourly rate — 400, 300 or 200 — and billing is proportional to the actual duration, with no rounding up and no minimum | `site_plans.sos_hourly_rate`, versioned with the rest of the package |

**Four more were decided the night of 2026-09-28 — the owner asleep, a
conservative default taken and recorded, per the release-gates report's open
questions 2, 3, 5 and 6 — and are now built too:**

| Item | The decision | Where it lives now |
|---|---|---|
| A test SOS call and billing | A `test_mode` call never creates a charge — not from the billing run, not from management's decision on a call closed without a departure | `issueSosCharge` (`packages/server-core/src/billing-service.ts`), the one pricing path both call |
| A payment larger than the customer owes | Conservative default: refused with `PAYMENT_EXCEEDS_BALANCE` (422), the same ceiling a credit note already has (`DECISIONS.md` §31) | `recordPaymentRoute` (`packages/server-core/src/routes/finance.ts`); existing payments and credits are append-only and untouched |
| A role change | Ends every session at once, exactly like a disablement, rather than waiting for a token to expire | `updateEmployeeRoute` (`packages/server-core/src/routes/employees.ts`), `revokeAllSessions` |
| `NOTIFICATION_DELIVERY_MODE=sink` reaching Production | Refused at start-up rather than silently stopping every WhatsApp, SMS, e-mail and push delivery | `assertLiveDeliveryInProduction` (`packages/server-core/src/notifications/sink.ts`), called from the Edge Function's start-up |

**Still blocked by a business decision: none of the above.** One open
**contradiction between two of the owner's own decisions**, found while
implementing the third of the four above and left unresolved rather than
guessed at: the night instruction's conservative default for "a quote marked
regular" is `owner_admin` only, but `PERMISSION_MATRIX.md` line 38 already
grants `office_staff` full access to "quotes (C, standard)" — the exact
permission that lets office skip management's approval today. Implementing
the conservative default would mean editing a frozen document from code,
which is refused here the same way an editable balance formula was refused
in the release-gates round; the night report gives the two lines and the
choice.

## §3 Environment strategy — Blocked externally

The three-project separation is designed for throughout and enforced
structurally: the anon key and API URL are compiled per environment, so a
staging build cannot be re-pointed at Production.

**None of the three Supabase projects exists.** Everything here has been built
against local PostgreSQL and local Supabase. Creating them needs a Supabase
account.

## §4 Secrets management — Complete

Every rule is implemented, and as of this phase **enforced by a test** rather
than checked by eye: the four committed templates carry names and non-secret
local defaults only, no value points off the developer's machine, none looks
like a key, `.env.*` stays ignored with the templates exempted back in, and the
service role key is named by no client-side variable and read by nothing in the
two application shells.

Ownership and the rotation procedure are in `docs/OPERATIONS.md` §3. The
rotation log is empty because no production secret exists.

## §5 Migration strategy — Complete, one part unverified

Supabase CLI migrations are the single schema truth. CI applies them to a fresh
ephemeral database on every run, which proves they work from zero. Forward-fix
is the documented default. The seed never runs against Production. There is no
ad hoc Production SQL workflow.

Backward compatibility is now **enforced**: `tests/unit/api-compatibility.test.ts`
compares the live surface against a committed fixture, so a removed route or
error code fails the build and names the v2 process.

**Unverified:** the staging pipeline that auto-applies migrations on merge is
written and has never run, because there is no Staging project.

## §6 Development stack freeze — Complete, with one deliberate divergence

Every frozen choice is in use: pnpm workspaces, Next.js with Tailwind, React
Native with Expo and Expo Router, Supabase Edge Functions on Deno, Supabase
Postgres, Auth and Storage, encrypted SQLite offline with the key in the OS
keychain, Zod as the one validation source, Vitest, Sentry as the reporting
target, GitHub Actions, EAS for mobile builds, Dependabot and `npm audit`.

**Divergence, stated rather than hidden:** the checklist names **shadcn/ui** for
the Admin web. It is not used. The interface is built from one file of
components over Tailwind, because shadcn's components are client components and
this interface has no `use client` anywhere — the session is an httpOnly cookie
and the access token never reaches the browser. Adopting shadcn would have meant
either abandoning that property or importing components that cannot run. The
Argaman design system has not been decided; when it is, that one file changes
and the fifteen areas composing it do not.

## §7 The `credit_notes` fix — Complete

The table, its permission row and its endpoint all exist. It is how goodwill
waivers and corrections are recorded. A late SOS arrival is not one of them: it
earns the customer no compensation, only the flag that tells management
(`DECISIONS.md` §38).

## §8 Security baseline — mostly Complete

| Item | Verdict |
|---|---|
| RLS per table per matrix | **Complete.** Proven against real PostgreSQL, generated from the matrix |
| API authorization middleware | **Complete.** Independent second layer, generated tests |
| Tenant isolation, cross-tenant negatives | **Complete.** Every resource, not only the obvious ones |
| Disabled account rejected on next request | **Complete.** Since 2026-09-27 a disablement also ends every session the account holds. Since 2026-09-28 a role change does too, immediately rather than from the token's next refresh (`tests/integration/session-revocation.test.ts`) |
| "Logout all devices" | **Complete.** Since 2026-09-27 the API checks each token's session against `auth.sessions` on every request, so a signed-out device — every device, a password changed elsewhere, a disablement — is refused on its next request rather than at its token's expiry (`tests/integration/session-revocation.test.ts`) |
| Shortened token lifetime, refresh rotation | **Configured and pinned locally** (`tests/unit/auth-session-config.test.ts`: 1800 s, rotation, 10 s reuse, no time-box). On Staging the owner set them by hand (STAGING_RUNBOOK.md step 3); the live values are not readable without the Management API |
| Rate limiting | **Complete.** Per-actor, durable counters, on creation, approvals, finance, uploads, signed downloads, search, permission changes and the heavy jobs; a replay is never counted. Sign-in is Supabase Auth's throttle (Staging: refused at the 40th attempt from one address, 2026-09-27). There is no export endpoint |
| Input validation at every entry point | **Complete.** Zod, shared with the clients |
| Upload security | **Complete**, with a stated limitation: the API never holds the bytes, so content sniffing beyond the declared type is the bucket's allow-list |
| Audit logging, server-side only | **Complete.** Append-only enforced by grant, not by policy |
| Secrets | **Complete** (§4) |
| Offline data protection | **Complete.** Encrypted, keychain-held, rolling window, wiped on logout — and the wipe is now reachable, because the field surface had no sign-out |
| Dependency scanning | **Complete**, non-blocking in CI as the checklist specifies |
| Logging without sensitive data | **Complete as of this phase**, and now enforced by test rather than by discipline |

## §9 Testing strategy — Complete except E2E

Unit, state machine, integration against real Postgres and RLS, the generated
permission suite, and the offline scenario harness all run on every commit. The
security cases are folded into the integration suite as the checklist asks.

**Unverified — the E2E suites.** Playwright and Maestro flows are written in
full, covering the vertical slices the checklist limits them to. Neither has
run: browser binaries cannot be downloaded here and there is no device. The
exact commands and prerequisites are in `tests/e2e/README.md`.

This is the one place the checklist's own gate is not met: "required to pass
before Production deploy: the full E2E suite against Staging".

## §10 CI/CD — Complete, unverified

Pull-request checks run and are green. The staging and production deploy
workflows are written to the checklist's specification: staging on merge,
Production by manual dispatch behind a GitHub environment approval and a typed
confirmation phrase. Neither has run, because neither environment exists.

EAS builds have no `eas.json`, which cannot be written without the project ids
an Expo account assigns. The profile shape it needs is specified in
`docs/RELEASE.md` §3.1.

## §11 "Genuine remaining business blockers: None" — true again

That line was accurate at the freeze. Six decisions surfaced during
implementation, and all six have since been made and built. None was invented
by the implementation: each was a place where the documents were silent and the
code would otherwise have had to guess, and in every case the code refused
rather than guessing until somebody decided.

The last of them was SOS pricing, and its shape is worth recording. A temporary
reading of 500 an hour with a 500 minimum was in the code and reported as
unresolved; the confirmed rule turned out to be neither of those figures and
neither of those mechanics. That is the argument for refusing rather than
guessing, in one example.

---

## What has never been verified

Everything below is built and believed, not known.

**Requires Staging:**

- That the migrations apply to a hosted Supabase project rather than to local
  PostgreSQL.
- That Supabase Storage returns a working signed URL for a key. The suite
  records the signing call rather than making it, because Storage cannot run
  without Docker.
- That the Edge Function deploys, starts, and reads its secrets.
- The Playwright suite, and therefore the Production deploy gate.
- The restore drill in `docs/OPERATIONS.md` §2.5.
- Real latency against the budgets in `docs/PERFORMANCE.md`.
- That token verification against Supabase Auth on every request is fast enough
  to live with.

**Requires a real device:**

- That the mobile app starts at all, and that each role lands on its surface.
  It has never run on a handset or a simulator.
- The Hebrew right-to-left layout at a phone's width.
- The camera, the photograph pipeline, and the upload from a weak connection.
- The encrypted SQLite database, and that it survives a force-quit.
- Airplane-mode behaviour, which on a simulator is a setting rather than a
  radio.
- A session surviving a backgrounded app whose refresh timer was suspended.
- The Maestro flows.

**Requires an external credential:**

- Any notification on any channel but in-app. WhatsApp, push, SMS and e-mail
  have a port, a worker, a retry policy and failure handling; no adapter can be
  registered without a credential. Push additionally needs its client half —
  obtaining a token from the operating system — which needs `expo-notifications`
  and an Expo project id. The server half of push is built and tested.
- Error reporting. The boundary and the transport are written; a DSN is a
  credential.
- Creating a person, and resetting a password. Both are built, on both sides of
  the boundary: the endpoints, the permission checks, the audit entries and the
  Supabase adapter. What has never run is the adapter itself, because sending an
  invitation needs a project and a service role key. The same is true of the
  lock applied at the provider when an account is disabled: the call is made,
  best-effort, and whether Supabase honours `ban_duration` as expected is a
  Staging question.

---

## The two verdicts

**READY FOR STAGING: YES.**

Everything a Staging deploy needs is in the repository: the schema and its
migrations, the API and its two enforcement layers, two applications, the
pipelines, the health and readiness endpoints, and a test suite that runs from
zero against a real database. What Staging is *for* is the list above — it is
where the unverified becomes known.

**READY FOR PRODUCTION: NO.**

Not because something is broken, and not because of anything in this repository.
Four things stand in the way, in order:

1. **Nothing has ever run outside a local machine.** No hosted project, no
   device, no browser. That is not a caveat, it is the whole of the
   verification.
2. **The checklist's own Production gate is unmet.** It requires the full E2E
   suite green against Staging before a Production deploy. The suites exist and
   have not run.
3. **The restore drill has never been performed.** An untested backup is a
   hope, and the mobile re-pointing problem in `docs/OPERATIONS.md` §2.4 step 5
   is exactly the kind of thing a drill surfaces before it matters.
4. **Alerting does not exist.** Every signal is emitted and nothing watches
   them. Going live without it means the first notice of an outage is a
   customer telephoning.

The roadmap adds prerequisites of its own (`MASTER_PLAN.md`): the in-app
support screen (phase 7), monitoring and the bug watcher (phase 8), the
maintenance pack (phase 9), backups and the restore drill (phase 10), privacy
and legal review (phase 22), and a three-way gate — Business Ready, Design
Ready, Technical Ready — signed off by the owner alone (phase 24).

No business decision is outstanding. Leads and CRM — the item that did block a
verdict, because it was a confirmed MVP area with no implementation — is built,
and so are the five technical and pricing decisions that were waiting behind
one.

What is left is the same four things, in the same order, and every one of them
is outside this repository.
