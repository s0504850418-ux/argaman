# ARGAMAN — Frozen decisions

Every decision here is **settled**. A new session does not reopen one, does not
re-derive one, and does not replace one with something it considers better. If
a decision looks wrong, say so and wait for the owner; do not act on it.

Two rules govern this file:

- **Rationale is recorded only where it was actually stated.** Where the reason
  was never given, the entry says so rather than inventing a plausible one.
- **A decision is either `BUSINESS` or `TECHNICAL`.** Business decisions are the
  owner's and cost money or change what a customer is promised. Technical
  decisions are the implementation's, and may be revisited only with a stated
  reason and a migration path.

Dates are the date the decision was **recorded here or in the source document**,
not necessarily the date it was first spoken.

---

## 1. SOS call-out pricing

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-10 |
| **Source** | `STATE_MACHINES.md` §3, `IMPLEMENTATION_PLAN.md` interpretation 14, `packages/business-rules/src/sos-pricing.ts`, migration `20260910150000_sos_hourly_rate.sql` |

**Decision.** A resolved SOS call-out is billed **per hour at the rate the
customer's package sets**, in proportion to the actual time on site.

- Three rates are in use: **400, 300 and 200 ILS per hour.**
- The applicable package determines which.
- Billing is **proportional to actual duration**. 200 × 90 minutes = 300.
  300 × 30 minutes = 150. 400 × 135 minutes = 900.
- **No rounding a partial hour up to a full hour.**
- **No minimum charge.**
- The rate is read from the plan version in force when the call-out was
  **raised**, so an old emergency is priced at the terms in force on the day.

**Rationale, as stated.** The owner stated the rule directly and stated that the
earlier reading — 500 ILS per hour with a 500 ILS minimum — was wrong and had to
be removed everywhere. The reason the three rates are 400, 300 and 200 was not
stated and is not guessed at here.

**Rationale for the version choice** (implementation, recorded as interpretation
14): an emergency raised on the thirtieth belongs to the terms the customer had
when they rang, and it makes a catch-up billing run months later reach the same
figure as a run the same week, which is what allows the run to be repeated at
all.

**Consequences already built.** The rate lives on `site_plans.sos_hourly_rate`,
which is the package and is already versioned, so there is no second pricing
source. The column is nullable with **no backfill**: a plan with no rate is
reported to the office rather than priced, because stamping a default would put
a figure nobody chose in front of a customer. Arithmetic runs in minor units
with bigint; no float touches money.

**Also removed by this decision.** The old rule that routed a partial hour to
office review purely because pricing was undefined. SOS assignment and routing
behaviour is unchanged.

---

## 2. Subscription billing is in advance

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-10 |
| **Source** | `IMPLEMENTATION_PLAN.md` interpretation 8, `advanceBillingPeriodFor` |

**Decision.** The service month is billed at the **start** of that month, not in
arrears.

**Rationale, as stated.** The owner required that historical plan-version
correctness be preserved and that already-issued charges never change silently.
A month is billed once, at the terms it started on.

---

## 3. An SOS at a site with no technician history is not guessed at

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-10 |
| **Source** | `STATE_MACHINES.md` §3 note, `POST /sos/:id/assign` |

**Decision.** Do not guess a technician. The request is created and escalated
exactly as any other, in state `open` with no assigned employee, and it waits in
the office and management **urgent assignment queue** until a person assigns
somebody.

**Rationale, as stated.** No availability heuristic and no geographic rule has
ever been defined, so there is nothing to guess from.

**Consequences already built.** Assignment is not a state transition: an
unassigned request is already `open`, its three-hour clock is already running,
and the broadcast has already reached every senior technician and management.

---

## 4. CRM scope, and its exclusions

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-10 |
| **Source** | `ERD.md` §14, `STATE_MACHINES.md` §8–9, `IMPLEMENTATION_PLAN.md` interpretations 10–12 |

**In scope and built.** Lead list, detail, create and edit; the pipeline;
manual assignment; follow-up scheduling with today and overdue views; notes; an
activity timeline; the quote relationship; lost reasons; the Won conversion
flow; global search integration; the audit trail; a dashboard of direct
aggregates only.

**The pipeline.** `new → contacted → needs_discovery → visit_meeting →
quote_sent → negotiation → won | lost`. Forward skips are allowed; **backwards
is forbidden**; `won` and `lost` are terminal; `lost` requires a reason.

**Leads may exist unassigned, and there is no automatic assignment.**

**Explicitly excluded from the MVP.** Marketing campaigns, bulk e-mail,
automatic sequences, lead scoring of any kind including AI scoring, advanced
forecasting, external CRM integration, automated lead assignment, and any
second operational customer database.

**The dashboard uses direct, defensible aggregates only.** No forecasting, no
scoring, no revenue projection.

---

## 5. Winning a lead is not converting it

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-10 |
| **Source** | `STATE_MACHINES.md` §8, `POST /leads/:id/convert`, `tests/integration/lead-conversion.test.ts` |

**Decision.** `stage = 'won'` records that the deal was agreed and creates
nothing. An explicit **Convert to Customer** action creates the customer, the
site and the contact relationship, in one transaction, and is **idempotent**:
called twice it returns the same customer and the same site rather than a
second pair.

**Rationale, as stated.** Winning a lead must not silently transform the row
into a customer, there must be no second customer database, and the lead must
remain historically traceable.

**Consequences already built.** The lead row survives conversion with its whole
activity history and points at what it became through
`converted_customer_id`, `converted_site_id` and `converted_at`.

---

## 6. A quote may belong to a lead

| | |
|---|---|
| **Type** | TECHNICAL, with a business consequence |
| **Recorded** | 2026-09-10 |
| **Source** | `ERD.md` §14.3, `STATE_MACHINES.md` §5 note, `IMPLEMENTATION_PLAN.md` interpretation 12 |

**Decision.** A quote may belong to a pre-customer lead instead of a site. The
smallest clean extension was taken rather than hiding the mismatch: `quotes`
carries an optional `lead_id` beside its optional `site_id`, exactly one of
which is set.

**No quote rule changes.** Same states, same management approval for
non-standard pricing, same "closed outside the system and recorded here".

**The one consequence is downstream:** an accepted quote becomes **billable
only once it has a site**, which happens at conversion.

---

## 7. Push device tokens live in a server-owned registry

| | |
|---|---|
| **Type** | TECHNICAL |
| **Recorded** | 2026-09-10 |
| **Source** | `ERD.md` §14.5, `device_tokens`, three endpoints |

**Decision.** A server-owned token registry, unique per installation, related to
the actor that owns it, carrying platform metadata only where operationally
necessary. It supports multiple devices per person and token rotation. Tokens
are revoked on logout and on account disablement, and a disabled user cannot
receive anything. Access is governed by RLS **and** server-side authorization.

**No provider secrets in any client.**

---

## 8. Identity operations run server-side, through Supabase Auth Admin

| | |
|---|---|
| **Type** | TECHNICAL |
| **Recorded** | 2026-09-10 |
| **Source** | `packages/server-core/src/identity.ts`, four endpoints, the Supabase adapter |

**Decision.** Inviting or creating an employee or a customer user, resetting a
password, and disabling or revoking an account all happen server-side behind an
`IdentityPort`, implemented against the Supabase Auth Admin API.

- **Service-role credentials remain server-side only.**
- **No password is ever invented, and no credential is ever embedded.**
- A password travels in neither direction.

---

## 9. External notification providers are deferred until credentials exist

| | |
|---|---|
| **Type** | TECHNICAL and process |
| **Recorded** | 2026-09-10, reaffirmed 2026-09-11 |
| **Source** | `PRODUCTION_READINESS.md`, `STAGING_SETUP.md` §9 |

**Decision.** The five channels are `in_app`, `push`, `whatsapp`, `sms` and
`email`. Each sits behind a `NotificationChannelAdapter`. The in-app channel
works. The other four have a port, a delivery worker, a retry policy and
failure handling, and **no adapter is registered until a credential exists.**

**This does not block the first Staging deployment.** An unregistered channel
fails closed and is retried; nothing silently pretends to have sent.

---

## 10. WhatsApp is deferred furthest

| | |
|---|---|
| **Type** | Process |
| **Recorded** | 2026-09-11 |
| **Source** | Owner instruction |

**Decision.** WhatsApp specifically may be deferred beyond the other channels.
Push, e-mail and SMS stay behind their existing adapters until credentials are
supplied; WhatsApp need not be connected even then.

---

## 11. There is no direct fix to Production

| | |
|---|---|
| **Type** | Process |
| **Recorded** | 2026-09-11 |
| **Source** | Owner instruction, `OPERATIONS.md` §6 |

**Decision.** Nothing is ever changed directly in Production — not a schema
change, not a data fix, not a hotfix applied by hand. A correction reaches
Production the same way a feature does.

---

## 12. The delivery path is git, then Staging, then tests, then a manual gate

| | |
|---|---|
| **Type** | Process |
| **Recorded** | 2026-09-11 |
| **Source** | Owner instruction, `.github/workflows/`, `RELEASE.md` |

**Decision.** Merge to `staging` deploys Staging automatically and runs the E2E
suite against it. Production is **manual dispatch only**, behind a GitHub
environment approval and a typed confirmation phrase. There is no automatic
path from a commit to Production and none may be added.

---

## 13. The design system is applied after internal Staging validation

| | |
|---|---|
| **Type** | BUSINESS and process |
| **Recorded** | 2026-09-11 |
| **Source** | Owner instruction |

**Decision.** The final Argaman design system is applied **after** internal
Staging validation and **before** serious external demos. The interface today is
deliberately plain and is not the finished product.

**Consequence already built.** The Admin web's visual layer is one file of
components over Tailwind rather than a component library, so applying a design
system changes that file and not the fifteen areas that compose it. The related
divergence — shadcn/ui was specified and is not used, because its components are
client components and this interface has no `use client` anywhere — is recorded
in `PRODUCTION_READINESS.md` §6.

---

## Standing technical decisions

These predate the post-freeze list and are load-bearing. Changing one is a
project, not an edit.

| Decision | Type | Where |
|---|---|---|
| Two independent authorization layers — Postgres RLS **and** API middleware — both generated from the permission matrix | TECHNICAL | `PERMISSION_MATRIX.md`, `packages/shared-types/src/permissions.ts` |
| Money is a decimal string end to end, computed in minor units with bigint. `parseFloat` is banned repository-wide by lint | TECHNICAL | `packages/business-rules/src/money.ts` |
| Business dates are `YYYY-MM-DD` strings, split rather than parsed as `Date`; instants convert through the Asia/Jerusalem helpers | TECHNICAL | `packages/business-rules/src/time.ts` |
| Plan versioning is insert-new-row and close-previous, with a database exclusion constraint forbidding overlap | TECHNICAL | `site_plans`, `planInForce` |
| Charge snapshots freeze plan terms; `charges` is append-only | TECHNICAL and BUSINESS | `ERD.md`, `billing-service.ts` |
| The Admin web has no `use client` anywhere; the session is an httpOnly cookie and the access token never reaches the browser | TECHNICAL | `apps/admin-web` |
| The API runs under both Deno and Node through ports: Database, Storage, Notification, Identity | TECHNICAL | `packages/server-core` |
| Idempotency is keyed on actor, endpoint, key and a request fingerprint | TECHNICAL | `ERD.md`, `20260910090000_billing_idempotency.sql` |
| Migration version prefixes must be unique, because the Supabase CLI keys its ledger on them | TECHNICAL | `tests/unit/migration-filenames.test.ts` |

## Standing business rules confirmed before the freeze

Implemented and tested. Full statements live in the specification documents;
they are listed here so a new session knows not to re-decide them.

Site-level billing · upgrade-only plan changes with one month's notice ·
the freeze defaults · hours do not roll over · both cancellation windows ·
the twenty-minute overage tolerance · the two-stage overage approval with a
management review gate · no partial payments, a charge is binary unpaid or paid
· payment recording restricted to `owner_admin` · preventive checklists ·
assets deferred · SOS late-arrival compensation recorded as a credit note, which
never reduces the original charge.

Source: `PRE_IMPLEMENTATION_CHECKLIST.md`, `STATE_MACHINES.md`, `ERD.md`, and
`PRODUCTION_READINESS.md` §2.

---

## Where the specifications were silent

Fifteen places. Each was resolved in the narrowest way consistent with every
document, marked in the code, and listed under "Interpretations applied" in
`IMPLEMENTATION_PLAN.md`. **A new session adds to that list rather than
resolving a sixteenth quietly.**
