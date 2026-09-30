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

## 1. SOS call-out pricing — SUPERSEDED by §32 (2026-09-24)

> **No longer in force.** On 2026-09-24 the owner replaced this rule with §32,
> and on 2026-09-27 amended §32: the site's rate is the call-out fee, which
> includes the first hour, **and** the rate of every hour beyond it, in
> proportion to the second worked. There is no second, fixed rate. The text
> below is kept as the record of what applied until 2026-09-24.

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-10 |
| **Source** | `STATE_MACHINES.md` §3, `IMPLEMENTATION_PLAN.md` interpretation 14, `packages/business-rules/src/sos-pricing.ts`, migration `20260910150000_sos_hourly_rate.sql` |

**Decision.** A resolved SOS call-out is billed **per hour at the rate the
customer's package sets**, in proportion to the actual time on site.

- Four rates are in use: **400, 300, 250 and 200 ILS per hour** (250 added
  2026-09-24 with the owner's price list, §29 — it is שירות שבועי's rate).
- The applicable package determines which.
- Billing is **proportional to actual duration**. 200 × 90 minutes = 300.
  300 × 30 minutes = 150. 400 × 135 minutes = 900.
- **No rounding a partial hour up to a full hour.**
- **No minimum charge.**
- The rate is read from the plan version in force when the call-out was
  **raised**, so an old emergency is priced at the terms in force on the day.

**Rationale, as stated.** The owner stated the rule directly and stated that the
earlier reading — 500 ILS per hour with a 500 ILS minimum — was wrong and had to
be removed everywhere. The reason the rates are 400, 300, 250 and 200 was not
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

## 3. An SOS goes to the site's regular technician; a site without one is not guessed at

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-10; amended 2026-09-29 (owner) |
| **Source** | `STATE_MACHINES.md` §3 note, `POST /sos`, `POST /sos/:id/assign`, `sites.default_technician_id` |

**Decision.** A new SOS is assigned, when it is created, to the site's regular
technician: the technician set on the site (`sites.default_technician_id` —
chosen in the customer set-up wizard, or with "החלפה" on the site card), if that
employee is active. A site with no regular technician set — every site created
before 2026-09-29 — goes, as before, to the technician most recently assigned
to a visit there. A site with neither is not guessed at: the request is created
and escalated exactly as any other, in state `open` with no assigned employee,
and waits in the office and management urgent assignment queue until a person
assigns somebody.

**When the regular technician cannot take it,** the call is passed on through
the existing manual assignment (`POST /sos/:id/assign`) — by the regular
technician themself, while the call is still `open` and assigned to them; by a
senior technician; or by the owner. The office keeps the assignment right it
already has. Passing a call on is not a state transition: the three-hour
commitment does not move; the technician it is passed to is told directly, and
the broadcast to seniors and management is not repeated.

**Rationale, as stated.** The owner names the technician who knows the site. No
availability heuristic and no geographic rule has ever been defined, so beyond
that choice there is nothing to guess from.

**Consequences.** Assignment is not a state transition: an unassigned request
is already `open`, its three-hour commitment is already fixed — measured from
`sosCommitmentStart` (§38), not from `requested_at` — and the broadcast has
already reached every senior technician and management. Any senior may still
claim the call.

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
| **Recorded** | 2026-09-10; amended 2026-09-29 (owner) |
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

**Amended 2026-09-29 (round 2b).** The explicit Convert action opens the
customer set-up wizard prefilled from the lead; conversion happens at the
wizard's finish, still in one transaction and still idempotent — called
twice it returns the same customer and the same site, never a second pair —
and the site it creates carries a plan and its weekly visit day. The old
conversion form, which created a site with no plan, is removed.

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
- **No password is invented, except one.** Management (`owner_admin` only) may
  create an employee who has no mailbox with a one-time initial password instead
  of an e-mail invitation, and may reset an employee's password the same way
  from the employee card. The password is generated server-side, shown once to
  the owner who set it and never again, never stored or logged by this system,
  and the account is marked `must_change_password`: the first sign-in, on the
  web or the phone, allows nothing but choosing a new password. The username is
  `<first-name>@argaman-business.co.il` — an identifier, not a mailbox; no
  e-mail is sent. Every such act is audited ("נוצר עם סיסמה ראשונית על ידי
  <שם>" / "סיסמה אופסה על ידי <שם>").
- Otherwise a password travels in neither direction.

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

**Reaffirmed 2026-09-13.** SOS launches on push and in-app. WhatsApp joins the
same fan-out only once the owner has completed the WhatsApp Business Platform
setup, and this repository holds no evidence that that setup has begun, so no
document may describe it as in progress. The adapter stays wired and inactive.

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

## 14. A site has one plan in effect at a time

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-13 |
| **Source** | Owner confirmation, ported from the owner's reviewed copy of `ERD.md` §3; migration `20260909100200_plans.sql` |

**Decision.** A site has **exactly one plan in effect at any moment**. Never two
concurrent plans — a maintenance plan and a separate SOS-only agreement running
side by side is not a state the system holds.

**Already enforced.** Two constraints in the plans migration: the partial unique
index `site_plans_one_current_per_site` on `(site_id) where valid_to is null`,
and the GiST exclusion constraint forbidding overlapping
`daterange(valid_from, valid_to)` rows for one site. Plan versioning — a new
row, the previous one closed — is unchanged. Nothing was built for this
decision; it confirms what the schema already refused.

---

## 15. Parts and materials are passed on to the customer by default

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-13 |
| **Source** | Owner confirmation, ported from the owner's reviewed copy of `PRE_IMPLEMENTATION_CHECKLIST.md` §2 |

**Decision.** The cost of parts and materials needed to complete a repair is
**normally charged to the customer**. Where the owner chooses to absorb it as a
goodwill gesture, the existing `credit_notes` mechanism records the exception.

**Consequence.** No new mechanism. A parts cost reaches the customer through a
quote (decision 17) and the charge it produces; a waiver is a credit note, which
never reduces the original charge.

---

## 16. Expense categories are an owner-managed closed list

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-13 |
| **Source** | Owner confirmation, ported from the owner's reviewed copy of `ERD.md` §8; `expense_categories` in `20260909100700_finance.sql` |

**Decision.** An expense's category comes from a **closed list managed by the
business owner**, not from free text. The owner adds categories as needed.

**Already enforced.** `expenses.category_id` is a foreign key to
`expense_categories`. Nothing was built for this decision.

**Amended 2026-09-27 (§41).** The category endpoints used to sit under the
same authority as recording an expense. Since the office may now record one,
the category **writes** (`POST` and `PATCH /expense-categories`) are
authorized under `expenses` (VF), which is still `owner_admin` alone, so the
list stays the owner's. The category **read** stays under `expenses` (R): the
office sees the list to pick from, **never the payroll category** — the API
leaves it out and RLS hides it. A category also carries the default cost
classification an expense in it starts with, and the payroll flag (§41).

---

## 17. Quotes are for parts and materials only

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-13 |
| **Source** | Owner confirmation, ported from the owner's reviewed copies of `ERD.md` §7, `STATE_MACHINES.md` §5 and `PRE_IMPLEMENTATION_CHECKLIST.md` §2; owner clarification of the same date |

**Decision.** A `quotes` row is **exclusively for the cost of parts and
materials** needed to complete a repair.

- **Never for labour or work time.** Labour is always covered by one of two
  existing mechanisms: the site's plan hours, or `time_overages` when the work
  needs more. There is no third "quote the job itself" path.
- **Never for selling a subscription plan.** Offering a plan to a prospective
  customer is a sales conversation that, if accepted, creates a `site_plans`
  row directly. No object represents the offer itself.
- **`is_standard`** distinguishes a common, inexpensive part that office staff
  may quote and close without management sign-off (`true`) from a non-standard
  or costly one that requires management approval before closing (`false`).
  The earlier description, which read the flag as "standard plan pricing", was
  a modelling error and is corrected in `ERD.md`.
- **No numeric threshold is defined** for standard versus non-standard, and
  none may be invented. The existing boolean and the existing management
  approval gate are the whole mechanism.
- **A lead may still own a quote before conversion** (decision 6). Such a
  quote is still a parts-and-materials quote. The CRM stage `quote_sent` is a
  sales-stage label; it does **not** require that a lead at that stage has a
  `quotes` row.

**Rationale, as stated.** Quoting the job itself, or the subscription, would
open a second pricing path beside the plan and the overage mechanism, and the
owner ruled that out.

**Consequences.** Documentation only. The state machine, the approval gate, the
schema and the endpoints are unchanged.

---

## 18. One role-aware mobile application

| | |
|---|---|
| **Type** | TECHNICAL and process |
| **Recorded** | 2026-09-13 |
| **Source** | Owner instruction; `MASTER_PLAN.md` "Client shells" |

**Decision.** The separate technician and customer Expo applications are
**merged into one** role-aware application, `apps/mobile-app`, bundle and
package id `co.il.argaman.app`, **before Staging validation**. Navigation and
screens adapt to the authenticated role: `owner_admin`, `office_staff`,
`senior_technician`, `technician`, `primary_account_owner` and `site_employee`.

- **`senior_technician` is a field role** and uses the technician surface,
  including the offline capability.
- **The offline layer is isolated and lazy.** The encrypted SQLite store and
  the sync engine are mounted **only for a field-role session** and are never
  initialised for any other role. The offline logic stays in its own package,
  `@argaman/offline-core`, and the store module is loaded on demand from
  inside the technician surface. The native SQLCipher module is still linked
  into the one binary, which a single application cannot avoid; what is
  guaranteed is that nothing opens it for a non-technician session. Linked is
  not keyed: the database is encrypted by the key `offline-database.ts` makes,
  keeps in the keystore and applies on every connection, not by the plugin.
- **The owner gets the full surface on the phone; the office does not.**
  Amended 2026-09-23 by the owner, closing the question this bullet left to
  phase 3: `owner_admin`'s mobile surface is a mirror of what the owner sees
  and does on the web — the dashboard, customers and sites, tickets, visits
  and their scheduling, quotes, charges and receipts, expenses, SOS — through
  the same endpoints, the same matrix and the same money rules. Nothing is
  invented for the phone that the web does not have, and nothing the web has
  is left out on purpose. `office_staff` keeps the minimal surface (identity,
  the inbox, a pointer to the web): the owner split the "owner and office"
  grouping, and only the owner gets the phone.
  *(Superseded wording: "Owner and office roles get a minimal mobile surface
  … until the hands-on review says what they need on a phone.")*
- **Every mobile build is the custom EAS development build.** The plain Expo
  Go path no longer applies, because the technician role's encrypted layer is
  part of the one codebase.
- Server-side enforcement — RLS and the permission matrix — is unaffected by
  which shell a request came through. This is a client decision, not a
  security one.

**Supersedes** the two-application layout described in every document dated
before 2026-09-13.

---

## 19. One role-aware desktop surface; web at Staging, Electron later

| | |
|---|---|
| **Type** | TECHNICAL and process |
| **Recorded** | 2026-09-13 |
| **Source** | Owner instruction; `MASTER_PLAN.md` "Client shells" and phase 11 |

**Decision.** There is **one desktop surface**, role-aware, for `owner_admin`,
`office_staff` and the customer roles.

- **At Staging it is the web application** (`apps/admin-web`, which keeps its
  directory name for now), extended with a **customer portal** under
  `/portal`. The shell chooses by the resolved actor type, never by hostname:
  a customer signing in lands in the portal and an employee in the staff
  screens. `app.argaman.co.il` and `admin.argaman.co.il`, when they exist,
  front the same deployment.
- The portal is server-rendered like the rest of the web application: no
  `use client`, an httpOnly cookie session, the token never in the browser.
- **Electron is deferred** to the pre-Production desktop phase
  (`MASTER_PLAN.md` phase 11). No installer work happens at the Staging stage.

---

## 20. The temporary CRM is Airtable, with a one-time import

| | |
|---|---|
| **Type** | BUSINESS and process |
| **Recorded** | 2026-09-13 |
| **Source** | Owner instruction; `MASTER_PLAN.md` phase 1 |

**Decision.** Until Argaman is deployed for staff use, the team works leads in
**Airtable**. Before Airtable is set up, an import contract and an importer are
prepared inside Argaman so the cutover is a one-time, verified migration.

**Rationale, as stated and corrected.** The real Argaman CRM **is already
built** (decision 4, build phase 17) and verified on real PostgreSQL. Airtable
is a temporary operational stopgap because Argaman is not yet deployed or
Production-ready for staff use — not because the feature is missing. This does
**not** reverse "Leads/CRM included in MVP".

**Consequences.**

- `TEMP_CRM_IMPORT_CONTRACT.md` and an importer covering leads, activities,
  follow-ups, stage, source, owner, won/lost with the lost reason, and original
  dates; with dry run, validation, duplicate prevention, idempotency, audit
  logging, external ids and owner mapping by e-mail.
- Airtable is then built to that contract. **No live sync.** Cutover is
  export, dry run, import, verification, retire.
- The importer work **starts only after** the client-shell alignment
  (decisions 18 and 19) is green and reviewed.
- The website lead form points at the real CRM in Production, never at
  Airtable.

**Status 2026-09-14.** The contract (`docs/TEMP_CRM_IMPORT_CONTRACT.md`) and
the importer behind it are built and verified on real PostgreSQL. The
Airtable base is the owner's next action, field by field per the contract's
§7; the import itself waits for Staging, because it runs against the deployed
system.

---

## 21. Data retention

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-13 |
| **Source** | `MASTER_PLAN.md` phase 23 |

**Decision.** The retention periods are:

| Data | Retained |
|---|---|
| Core business data — customers, sites, tickets, charges and the like | Per business and legal need; no fixed expiry |
| A user who has left | Disabled, sessions and devices revoked. **History is not deleted** |
| Lost leads | 24 months |
| Technical logs | 90 days |
| Audit and security logs | At least 24 months |
| Sentry and crash diagnostics | 90 days |
| Support reports | 12 months after closure, unless a longer period is specifically needed |
| Offline technician data | Per `OFFLINE_SYNC_SPEC.md` |
| Ticket attachments and photographs | For as long as the related customer or site is active; **at least 24 months** after the relationship ends, unless a longer business or legal period applies |

**Consequence.** This closes the open retention item in `ERD.md`. **Nothing
enforces these periods yet**: no purge job exists, and building one is roadmap
work under phase 23, not part of the current alignment.

---

## 22. A technician signs in once; the phone recognises them offline afterwards

| | |
|---|---|
| **Type** | TECHNICAL, with a security consequence |
| **Recorded** | 2026-09-14 |
| **Source** | Owner instruction; `packages/mobile-core/src/bootstrap.ts` |

**Decision.** A technician or senior technician signs in online once. The
Supabase session is persisted in the platform's secure store and restored on
every later launch, so the sign-in form is not shown again while the session
holds. At every successful online resolution of a field role the app keeps a
**minimal bootstrap record** — the auth user id the session belongs to, the
employee id, a name and the role — in the same secure store, never in
AsyncStorage. On a launch with no network, a field role whose record matches
the restored session's auth user opens the field surface and the encrypted
offline store on that record.

- **The record routes the app; it authorizes nothing.** Every request still
  carries the session's token, and the API and RLS remain authoritative.
- **Field roles only.** `owner_admin`, `office_staff`, `primary_account_owner`
  and `site_employee` never get a record and never enter offline field mode.
- **Bound to the auth user.** A record for user A with a restored session for
  user B is discarded and opens nothing.
- **Only a network failure is offline.** A dead session, a disabled account or
  a refused identity on `GET /me` ends the session; a server fault leaves the
  identity unresolved. Neither falls back to the record.
- **Reconnect asks the server again.** A valid field role continues and syncs;
  a revoked or disabled account, or a role that is no longer a field role,
  clears the offline cache and the record and signs out — unsent work is
  sealed, not wiped (§23).
- **Sign-out, global sign-out and a user change clear the record** and close
  the offline store; what happens to unsent work is §23.
- **No expiry of its own.** No specification defines one, so none was invented;
  the session's refresh lifetime and the server's word on reconnect are the
  bounds.

**Consequences.** The cold-start gap recorded on 2026-09-13 is closed. The
unsynced-work path `OFFLINE_SYNC_SPEC.md` §7 describes was not part of this
decision; it is §23.

---

## 23. Unsent offline work is never silently discarded

| | |
|---|---|
| **Type** | TECHNICAL, implementing a stated requirement |
| **Recorded** | 2026-09-15 |
| **Source** | `OFFLINE_SYNC_SPEC.md` §2 and §7, QA finding M5, `packages/offline-core/src/custody.ts`, migration `20260915100000_offline_reconciliation.sql` |

**What the specification requires.** When a technician logs out or is disabled
with work still queued: sync it with the previous session if that is still
valid; if it is revoked, surface the unsynced items to an admin/office-staff
queue for manual reconciliation rather than silently discarding them. §2 also
says a logged-out employee's data leaves the device.

**What was built.**

- **A session ending** (sign-out, revoked token, disabled account, a role no
  longer a field role) removes the cached days and acknowledged conflicts — the
  customers' data §2 is about — and keeps the unsent changes, photos and
  unresolved conflicts sealed in that person's encrypted database.
- **Signing out from the sync screen** first sends the queue when there is a
  network. Anything still unsent is then the technician's choice: keep it on
  the phone, or discard it after a second confirmation. Only that explicit
  choice deletes unsent work.
- **One encrypted database per person** on the phone, named by auth user, with a
  keystore list of whose files exist. A second person signing in opens their
  own file and is never shown the first person's rows; the database also
  refuses another owner while unsent rows remain, rather than wiping them.
- **The same person signing in again** finds their queue as they left it, and
  it syncs with their new session.
- **Somebody else signing in** with a session the server has confirmed — any
  employee — hands every other person's sealed work to the office queue
  (`POST /offline-reconciliation`), and only once the server has it is it
  removed from the phone. A failure keeps it for the next attempt; a retry is
  one hand-over, not two. The submitter receives counts only.
- **The office queue** (`/reconciliation` in the web app, owner_admin and
  office_staff) shows what each item was, whose it was and who handed it over.
  Nothing is applied automatically: the office applies what still applies
  through the normal screens and records "applied manually" or "dismissed",
  always with a note. Both acts are audited.

**Limits, stated.** A photo's bytes are not uploaded by the hand-over; the
office is told a photo was taken and never arrived. A customer's session on a
phone never hands work over (a customer may not). A device whose keystore key
is lost cannot decrypt any database, sealed work included — that was already
so and is unchanged.

---

## 24. The visit window rolls forward every day

| | |
|---|---|
| **Type** | BUSINESS, operational |
| **Recorded** | 2026-09-23 |
| **Source** | Owner instruction, 2026-09-23 |

**The two sources that disagreed, both recorded.** `packages/shared-types/src/constants.ts`
cites Doc 2 §11 for `VISIT_GENERATION_HORIZON_MONTHS = 6` with the word
*rolling*, and the header of `routes/scheduling.ts` describes "the entry point
a scheduled invocation calls". `docs/OPERATIONS.md` §5, an implementation-time
document that declares itself free of business rules, said the opposite:
generation is office-triggered because "generating six months of visits is a
decision about a site". Neither document is frozen on this point.

**Decision.** The window rolls **automatically, once a day**, six months
forward, for every active site with a plan in force. The office button
(`POST /scheduling/generate`) remains for seeing the effect of a change now.
Both run the same idempotent `rollVisitWindow`, so a day's roll after a manual
run creates nothing and reports zero. The roll is the first step of the daily
maintenance job (§27) and writes its own `job_runs` row, `visits.roll`.

---

## 25. SOS reminders: minute 5, then every 5 minutes, until claimed (bounded by §30)

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-23 |
| **Source** | `STATE_MACHINES.md` §3 ("reminders fire on a schedule until `claimed`"), which named no schedule; owner instruction, 2026-09-23 |

**Decision.** Measured from the moment the call is waiting for somebody:

- **minute 0** — the broadcast the request itself sends (`routes/sos.ts`),
  unchanged and not repeated;
- **minute 5** — the routed technician and every senior technician;
- **minute 10, then every 5 minutes** — management as well.

`claimed` stops it — not `en_route`, which comes after it, exactly as §3 says
twice. An escalated request is waiting again, for a senior, so its clock
restarts at the escalation and the same schedule runs until a senior claims
it. Each reminder is one `reminder_sent` row in `sos_escalation_log` (with
the state it was waiting in and the minute), one `sos_reminder_due` business
event and one delivery per recipient on in-app and push. WhatsApp is not
repeated every five minutes (§10). A late sweep sends the slot it is in, never
the slots it missed. `packages/server-core/src/sos-reminders.ts`.

---

## 26. A customer and a site can be added without a lead

| | |
|---|---|
| **Type** | BUSINESS, resolving decision 6 of the 2026-09-22 QA report |
| **Recorded** | 2026-09-23 |
| **Source** | Owner instruction, 2026-09-23; `PERMISSION_MATRIX.md` rows `sites` (C) and `sites` (U) |

**Decision.** `POST /sites` adds a customer and its first site, or a site to
an existing customer, and `PATCH /sites/:id` corrects a site's name, address
and service area. Both ride on the matrix rows that already existed for
management and the office; the matrix is untouched. Conversion of a lead and
the direct door share one set-up function (`customer-service.ts`), so a
customer who came through the CRM and one who did not are made the same way,
with the same audit entries. `GET /customers` and `GET /customers/:id` give the
customer card — the umbrella above the sites, never a holder of money or work —
and `PATCH /customers/:id` corrects its name and notes under `sites` (U).

Since 2026-09-29 (round 2a) the screens set a customer up through one wizard
that may not finish without a plan and its weekly visit day. Amended in
round 2b (2026-09-29): a lead still holds no plan — that is correct and
unchanged — but converting one ("המרה ללקוח") now opens the same wizard,
prefilled with the lead's business name, contact, telephone, address and
service area; the site is created with its plan when the wizard finishes,
through the same set-up function (`customer-service.ts`), and the lead is
marked converted with a link to the site, exactly once. No screen creates a
site without a plan any more.

---

## 27. Scheduled jobs run inside the platform, with a key nobody copies

| | |
|---|---|
| **Type** | TECHNICAL and operational |
| **Recorded** | 2026-09-23 |
| **Source** | `docs/OPERATIONS.md` §5, which described the jobs and left the scheduler to the operator; owner instruction, 2026-09-23 |

**Decision.** `pg_cron` calls the api function through `pg_net`: every five
minutes `POST /jobs/notifications/dispatch` (which first sweeps the SOS
reminders of §25), and daily `POST /jobs/maintenance` (which first rolls the
visit window of §24). The bearer token is generated inside the database by
migration `20260923100000_scheduled_jobs.sql`, kept in Vault as
`argaman_jobs_key`, and read back by the function from the same Vault row to
verify it. No person copies a key anywhere, and the deploy pipeline holds
nothing new. The one per-environment value an operator sets is the function's
own URL, `argaman_api_url`, in Vault. Every step is guarded, so the test
databases — no `pg_cron`, no `pg_net`, no Vault — apply the migration unchanged
and the function still accepts the platform keys.

A request that queued deliveries dispatches them at once, in the background
after its transaction commits; the five-minute pg_cron call stays as the
safety net.

---

## 28. The owner's home screen: what it shows, and the rules it may not break

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-23; amended 2026-09-29 and 2026-09-30 (owner) |
| **Source** | Owner instruction, 2026-09-23; `PERMISSION_MATRIX.md` row "Financial Dashboard (R, VF)"; §18 (the phone mirrors the web) |

**Decision.** After signing in, `owner_admin` lands on a summary that answers
"how is the business" at a glance, on the web (`/dashboard`) and on the phone
(`/staff`), the same tiles from the same endpoints. Every tile opens the full
screen behind it. Four rows:

1. **The business** — active customers, active sites, active plans (a plan in
   force today on an active site; a frozen one is counted apart).
2. **Today** — visits today as *planned / done*, tickets still open, open
   emergencies. An open emergency stands out and opens the call that has
   waited longest.
3. **This month**, named, bounded by `BUSINESS_TIMEZONE` and never by UTC —
   charges created, money actually received, expenses recorded.
4. **The position** — open balances (cumulative, all time, and marked so),
   and the billing expected from the plans in force.

**On the phone (amended 2026-09-29, owner).** `/staff` is one open scroll,
nothing collapsed: four large numbers in two rows — visits today as *done /
planned* · awaiting payment · open emergencies, red when above zero ·
technicians in the field now — then **"דורש טיפול"**, open, the urgent items
as rows split **"ממתין לך"** / **"ממתין ללקוח"**, then one **"כסף החודש"**
row (money in · money out · the difference) and one **"העסק במבט"** row
(customers · sites · plans). The technician hour cost and the detailed cash
flow sit behind **"פירוט"**, not on the home screen. The web keeps the four
rows above, unchanged. Both surfaces read the same endpoints; no permission
is added and none is widened.

The rules the owner fixed, which no later screen may bend:

- **"Charges created" and "money received" are two numbers.** Never merged,
  never one shown as the other. The first is the sum of the charges the
  ledger holds for the window; the second is the sum of the payments ledger.
- **An open balance is a position, not a flow.** It is cumulative over all
  time and is never placed in a month's row without saying so.
- **Every amount is before VAT.** `VAT_RATE` lives in the constants; where a
  figure is with VAT — the open balance, which follows ERD.md §8's formula on
  charge totals, and the gross of what was received — the screen says so
  beside it. The net of a receipt is read from the charge it settled, never
  divided out of the gross.
- **Costs are classified, and the month shows its cash flow** (replaced
  2026-09-27 on the owner's approval, §41). Every expense is **direct** — it
  belongs to a job: parts, a subcontractor — or **fixed** — it belongs to no
  customer — and a fixed cost is further marked **field crew** (technician
  pay, vehicle, fuel, equipment) or **overhead** (office pay, rent,
  communications). On that classification the owner's home shows — on the web
  on its face, on the phone behind "פירוט" (2026-09-29) — **"תזרים"**
  for the month: money in (the payments received, gross, marked "כולל מע״מ")
  against money out (the expenses recorded, as recorded) and the difference —
  never called profit — and the **technician hour cost**, computed from
  field-crew costs and hours actually worked, or "אין מספיק נתונים". **No
  break-even and no client profitability yet:** §41 records what they will be
  computed from; neither is built.

The counts are `GET /business-summary` — `count(*)` over statuses the state
machines define, owner only under the matrix's one dashboard row — and the
money is `GET /financial-dashboard` bounded to the month by the client — its
`cash_flow` block since 2026-09-27 — and the hour cost is
`GET /technician-hour-cost` (§41). No permission is added and none is widened.
The office and a senior technician keep the attention board ("what needs a
person now").

**Amended 2026-09-30 (owner, round 2d item 1.6).** Operations come first
and the money moved down, on both surfaces. The home opens with an
operations dashboard that holds no money — the period's visits as
*planned / carried out* behind a "היום / החודש" pair, technicians in the
field now, and active customers — read from `GET /ops-summary`, a new
matrix row (`ops_summary` R: owner and office; never a technician or a
customer), because the office reads operations and never money. A visit
counts as carried out from the technician's **arrival**
(`visits.actual_start_at`, the check-in that moves it to in-progress), and
"in the field" includes the handler of an open emergency whose arrival is
recorded and departure is not — the owner's definition: a visit is an
arrival at a site, for any reason. The money — the open balance, the
month, the cash flow and the hour cost — keeps every rule above and every
reader it had, lower on the screen. On the phone the dashboard shows the
last loaded numbers with their hour when there is no signal; the field
offline layer is untouched. The office's **web** board carries the same
operations dashboard on top; its phone surface stays §18's minimal one.

---

## 29. The plan catalog is the business's own price list

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-24 |
| **Source** | Owner instruction, 2026-09-24 (the round after the owner's Staging walk-through) |

**Decision.** The packages the business sells, every price before VAT:

| Package | Visits a month | Hours a visit | Monthly price | SOS per hour |
|---|---|---|---|---|
| שירות בסיס | 2 (every two weeks) | 1 | 1,000 | 400 |
| שירות דו חודשי | 2 (every two weeks) | 2 | 1,600 | 300 |
| שירות שבועי | 4 (weekly) | 2 | 2,400 | 250 |
| שירות מקצועי | 4 (weekly) | 4 | 4,400 | 200 |

**What it replaced.** The seed's four invented packages (בסיסי / סטנדרט /
מורחב / פרימיום), which the business never sold. A Staging charge of 3,200
came from "מורחב".

**Consequences.** `supabase/seed.sql` carries the list above, and migration
`20260924100000_plan_templates_real_price_list.sql` rewrites the four seeded
rows on a database the old seed built. It is keyed on the seed's ids and the
invented names, so it does nothing to a template anyone has since edited, or
on Production. Site plans and charges already made from the old catalog keep
their terms, because a plan version and a charge are snapshots (ERD.md §3). The
250 rate joins `SOS_HOURLY_RATE_OPTIONS` (§1).

**Three layers, kept apart** (owner instruction, the same day). The approved
price list is what Argaman sells: the active `plan_templates`. A site's terms
are what was agreed with that customer: a `site_plans` version, a snapshot that
a template edit never reaches. Test data is marked as such, never passed off as
policy. The first price-list migration renamed the invented seed rows in
place, which left the old site plans (4 × 3h × 3,200 and the like) pointing at
rows that now read "שירות שבועי". Migration `20260925100200` restores the
invented packages as inactive templates named "נתוני בדיקה: … (מחירון שבוטל)"
and points those plans back at them; only the pointer moves. It moves the two
test sites on 3,200 to the real "שירות שבועי" through a new version from
2026-10-01, without rewriting history or any charge and without loosening the
API's downgrade rule. It also marks the seed customers "נתוני בדיקה (seed)".
The frozen test site (850, derived from the invented 1,700) was moved the same
way on the owner's instruction (second message, 2026-09-24): migration
`20260925100300` closes the 850 version on 2026-10-01 and opens a frozen one
derived from the real "שירות דו חודשי" (2 × 2h, SOS 300) with the confirmed
freeze defaults: 800, two visits guaranteed. History is untouched.

**The list is managed on screen** (`/plan-templates` on the web, the same on
the owner's phone): list, add, edit, retire. A site's plan screen offers
"מסלול מהמחירון", which takes all four terms from the chosen package and
records which package it came from, so nobody retypes them per site; the
upgrade-only and notice rules still apply to it. No permission row was added.
The catalog is read under `site_plans` (R), the office and management, which
is exactly what the RLS policy on `plan_templates` already grants. It is
written under `site_plans` (C) narrowed to `owner_admin`, because the table was
built "editable by management". Editing a package never reaches a plan already
made from it.

---

## 30. SOS: who may close a call, and when reminders stop

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-24 |
| **Source** | Owner instruction, 2026-09-24, after the Staging walk-through; amends §25 |

**What went wrong.** The owner could not close an emergency call: the API
answered `ROLE_NOT_PERMITTED`, because resolving a call was the *claim*
authority and management holds none. A call nobody took could therefore never
be closed by anyone. Meanwhile one such call sent over 200 reminders to eight
people for more than twenty hours, at 05:50 and 06:35 among other times.

**Decision — closing** (amended the same day by §33: a closure ends in
`closed_without_service`, not `resolved`). `owner_admin` may always close a call that is not yet
closed, whatever its state. A technician or senior may close the call they are
working, as they already could. Every closure goes through `POST /sos/:id/close`
with a **required reason**, which becomes the closure's line in the call's
journal. It is the existing `→ resolved` transition (STATE_MACHINES.md §3
allows it from every earlier state); the matrix gains one row,
`sos_requests` (close), and RLS is untouched. The table used to demand a
handler on every call that is not open, which is why such a call could not be
closed at all. Now `sos_requests.closed_by_employee_id` records who closed it
and stands in for a handler on a call that never had one. A call closed with no recorded
arrival is not billed and is reported by the billing run, as before.

**Decision — the reminder ceiling.**

- Reminders go out **only inside the site's service window** (§37;
  amended 2026-09-27). The default window — Sunday to Thursday, 07:00–21:00
  Jerusalem — is a default, no longer a global constant: a site whose
  contract gives it night coverage is reminded, and its call escalated, at
  night as well. Outside the site's window nothing is sent. When the window
  opens the schedule carries on with the slot the call is in (one reminder,
  not the ones it missed). Owner, 2026-09-27: "אין טעם בהתחייבות חוזית
  שהמערכת לא מזכירה עליה."
- **Three hours after the arrival target** the reminders stop for good. The
  call is marked "דורשת טיפול ידני" (`sos_requests.manual_handling_required_at`),
  its journal says so, and management gets **one** notification. After that
  no reminder is sent for it again. The mark is set by the first sweep inside
  service hours, so that notification never arrives at night either.

The mark is a timestamp, not a state. A marked call can still be assigned,
claimed or closed. Constants: `SOS_SERVICE_HOURS_START_LOCAL_HOUR`,
`SOS_SERVICE_HOURS_END_LOCAL_HOUR`, `SOS_REMINDER_CEILING_HOURS_AFTER_TARGET`;
code `packages/server-core/src/sos-reminders.ts`; migration
`20260924110000_sos_reminder_ceiling.sql`.

---

## 31. A credit corrects what the customer owes, and never creates money Argaman owes

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-24; amended the same day |
| **Source** | Owner instructions, 2026-09-24 (two rounds); a 99,999 credit issued on Staging against a charge of a few thousand |

**Decision, as amended.** A credit corrects money the customer owes and never
creates money Argaman owes them:

- A credit tied to a charge may not exceed **what is left of that charge,
  with VAT** (3,776, not 3,200, on a 3,200 charge), less every credit
  already issued against it.
- **Any** credit — tied to a charge or not — may not exceed the **customer's
  open balance**: every unpaid charge of every site of the customer, with
  VAT, less every credit. So a general credit cannot move the problem to
  another door, and a credit on a charge already paid is refused when
  nothing else is owed.
- **There is no override.** The first version of this decision let the owner
  approve a larger credit explicitly; the amendment removed that. The field
  `exceeds_charge_approved` is still accepted from older clients and ignored.
- **Atomic.** The check and the insert run in one transaction under a lock
  per customer, so two credits sent at once (two of 2,000 against 3,000) are
  decided one after the other. A test holds the lock from outside, writes the
  first credit, and proves the second waits and is refused. The same test
  fails when the lock is removed.

Refusals: `CREDIT_EXCEEDS_CHARGE` (with the charge total and what is left)
and `CREDIT_EXCEEDS_BALANCE` (with the open balance). The charge screen shows
the credited total and warns when credits exceed the charge.
`creditCeiling` and `customerOpenBalance`
(`packages/business-rules/src/finance.ts`, `routes/finance.ts`).

**Left as it is, on purpose.** The 99,999 credit on Staging, issued before the
rule, is the test case: its charge shows the warning, and that customer's
balance is now negative, so no further credit to it passes.

---

## 32. SOS pricing: one rate for the whole call — replaces §1 (amended 2026-09-27)

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-24; amended 2026-09-27 |
| **Source** | Owner decision, 2026-09-24: "the price list wins over DECISIONS.md §1"; owner decision, 2026-09-27, part 0.1–0.3 of that day's instruction |

**Decision, as amended on 2026-09-27.** The site's SOS rate is used both for
the call-out fee, which includes the first hour, **and** for every hour beyond
the first, in proportion to the time worked, to the second. No rounding to the
hour: half an hour beyond the first is half the rate. The owner's words: "התעריף
של הסניף משמש גם לדמי הקריאה, שכוללים את השעה הראשונה, וגם לכל שעה שמעבר, לפי
חלק יחסי מהשנייה הראשונה. לא עיגול לשעה. חצי שעה = חצי תעריף."

| Rate | Time on site | Before VAT |
|---|---|---|
| 250 | an hour and a half | 375 |
| 400 | three hours | 1,200 |
| 200 | three hours | 600 |
| 300 | half an hour | 300 (the call-out fee covers the first hour) |
| 300 | an hour and twenty minutes | 400 |
| agreed 500 on a plan whose rate is 200 | two hours | 1,000 |

**Rationale, as stated — recorded so this is not reopened.** The price list is
built so that a more expensive plan buys a cheaper emergency call: 400 on the
cheapest, 200 on the premium. The rule of 2026-09-24 (every hour beyond the
first at a fixed 300, on every package) inverted that on long calls — the
premium customer paid 200 and then 300, more than the rate they were
promised. If a rate turns out to be below cost, it is corrected in the price
list. A second rate is not pasted on to correct the first. ("אם תעריף יימצא
מתחת לעלות, מתקנים אותו במחירון. לא מדביקים תעריף שני שמתקן את הראשון.")

**Which rate.** "התעריף נקרא מתנאי החוזה של הסניף שהיו בתוקף בעת פתיחת הקריאה,
ואם אין — מגרסת התוכנית שהייתה בתוקף." The rate is read from the site's
contract terms (§37) in force when the call was opened, and if they set none,
from the plan version in force then. An empty agreed rate means "the price
list", never zero.

**The clock.** "הזמן נמדד מהגעת הטכנאי ועד יציאתו מהסניף. סגירת הקריאה היא
פעולה מנהלית ואינה מחייבת." Time is measured from the technician's arrival to
their departure from the site, which the technician signs separately (§39).
Closing the call is an administrative act and is not billed.

**Unchanged.** A call with no recorded arrival is not priced and is reported,
because nothing invents an arrival, a working time or a charge. A call closed
administratively without service is never billed (§33). Arithmetic is exact,
in agorot: rate × milliseconds ÷ milliseconds-per-hour, rounded half away from
zero at the last agora.

**Replaced on 2026-09-27.** From 2026-09-24 to 2026-09-27 every hour beyond
the first cost a fixed 300 ILS on every package, and the time ran from arrival
to the call's closure. The fixed constant is deleted from the code, not left
unused. Charges issued before 2026-09-27 keep their amounts and descriptions;
nothing is repriced by the change of rule. The one call that was billed wrongly
under the old clock is dealt with in §39.

**Consequences.** `sos_hourly_rate` keeps its column name (the API is
additive only) and means the plan's SOS rate. `SOS_INCLUDED_MINUTES = 60`
stays: the call-out fee covers the first hour. The charge's description names
the rate, where it came from (contract or plan) and the time; its snapshot
records the same.

---

## 33. Closing without service is not "handled"; a call nobody reached earns no automatic compensation

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-24 |
| **Source** | Owner decisions, 2026-09-24 (the round after §30) |

**Decision — a separate end state.** A call closed by management through
`POST /sos/:id/close` ends in **`closed_without_service`** ("נסגרה מנהלית ללא
ביצוע"), never in `resolved`. A call nobody reached, closed as "handled",
would report work that was never done. The call records the reason (required,
and also the journal line), who closed it and when, and whether the arrival
target had already been missed (`arrival_target_missed`). The breach stays on
the record and is shown on the call; nothing erases it. **Nothing invents an
arrival, a working time or a charge.** Billing reads `resolved` only, so such a
call is never billed and never appears in a billing run's problems.
`STATE_MACHINES.md` §3 lists the transition from every earlier state. The
handler constraint accepts the closer in place of a handler for this state
only. Calls closed through the route before this decision were moved to the
new state by migration `20260925100100`, and their journal gained a line
saying so; the old lines stay as written.

**Decision — compensation when nobody arrived: none automatic.** When no
technician ever arrives, the system **does not** mark the call for
compensation. Management is told: the reminder ceiling of §30 sends one
notification, and the call shows the missed target. `compensation_due`
remains computed at arrival only (`routes/sos.ts`, the arrival route), so a
call nobody reached shows "לא נדרש" / no compensation flag.

**The gap, recorded on purpose and not closed in code.** No document decides
what a customer is owed when nobody came at all. §3 and ERD.md §8 speak of a
*late arrival*. The shared rule `isCompensationDue` would count a missing
arrival against the clock, but the server never calls it for one. Until the
owner decides otherwise, a credit for such a call is a manual decision on the
finance screen, within the credit ceiling of §31.

---

## 34. A plan's monthly count decides the schedule; the spread follows from it

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-24 |
| **Source** | Owner instruction, 2026-09-24: "the monthly quota decides, not every 14 days" |

**What went wrong.** Generation stepped a fixed cadence from an anchor
("every fourteen days"). A two-visit plan got visits on the 1st, 15th and
29th, three in a month where two were promised.

**Decision.** `visits_per_month` (for a frozen plan, the guaranteed floor of
`guaranteedVisitsForMonth`) is the number of visits in every calendar month.
The pattern supplies the weekday and the time. The month's occurrences of that
weekday are the candidates, and the count is spread over them evenly
(`floor(i × n ÷ k)`): two a month are the 1st and 3rd occurrence, four the
first four and never a fifth, one the first. A custom interval keeps its
cadence and takes only the first `k` of the month. Visits already in the
month, from any pattern or plan version, count toward it. A month the window
reaches after its dates have passed is not back-filled.

**The surplus the old rule left.** The roll (and every plan change) now
withdraws future visits over the month's count, latest first. It touches only
visits it generated itself (`generated_from_pattern_id`), still `scheduled`,
strictly in the future and with no ticket. They are cancelled, not deleted,
with the reason "חורג ממספר הביקורים החודשי של המסלול" on the visit and an
audit entry by the system. Code: `monthlyVisitDates`,
`generateMonthlyVisits` (business-rules), `withdrawSurplusVisits`
(scheduling-service).

**Each plan version schedules only inside its own dates.** A version ending on
the 1st generates nothing after it, and its successor nothing before it. The
daily roll covers every version that overlaps the six-month window, including
one agreed to start later, as the plan-change transaction already did. Before
this, a version ending on the 1st kept generating visits under its old terms
until the day its successor took effect.

---

## 35. The "גישת-על חריגה" switch is removed: it opened nothing

| | |
|---|---|
| **Type** | TECHNICAL |
| **Recorded** | 2026-09-24 |
| **Source** | Owner instruction, 2026-09-24: "do what's right; if it opens nothing, better to remove it than keep a switch that lies in the log" |

**What it did.** `employees.tenant_boundary_override_enabled` (Doc 2 §19.18)
was built for a multi-tenant system. The table allows it only on
`owner_admin`, and `owner_admin` already reads every site
(`auth_can_read_site`), so turning it on opened no screen and no row. What it
did change was the log: every entry written by somebody holding it was marked
`tenant_boundary_override_used`, claiming an override that never happened.

**Decision.** Removed from use, not from the schema. The API refuses to turn it
on (422, for anybody); turning off a flag set before is still accepted and
logged, and a demotion turns it off instead of failing. New audit entries are
never marked. The switch and its explanation are gone from the employees
screens (web and phone), and the "override only" filter and column from the
audit screens. The column, the RLS helper and the API's `override_used` filter
stay, so nothing written before is lost; on Staging no employee held it and no
entry was ever marked (checked 2026-09-24).

**Left as it is, deliberately.** The row "Super-admin tenant-boundary override"
in PERMISSION_MATRIX.md and the helper in `auth_can_read_site`: the owner's
instruction forbids touching the matrix or RLS in this round, and with the
flag impossible to set neither grants anything. Removing them is a separate
decision for the owner.

---

## 36. The maintenance catalog (tiers A/B/C), stage 1: a managed list, nothing charged yet

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-24 |
| **Source** | Owner instruction, 2026-09-24 (round 1, section 5), and the owner's approval of the plan the same evening: "build the four tables; the new matrix row is approved only for read access to the catalog, and editing for management" |

**The rule the catalog records** (lines replaced 2026-09-27, §40). Each tier
is an **estimate** of about one hour of the site's monthly quota, for planning
and pre-approval only; what leaves the quota is the actual time of the work.
What differs between tiers is how much that hour covers: tier A up to 5
items and up to 3 repairs of each, tier B up to 2 items and 2 repairs of each,
tier C one item. The items are the owner's list, verbatim, with the limits
written next to some of them ("עד 2 מ"ר", "עד 6 עבודות"). The surcharge "פתיחת
סתימת צנרת" is 400 before VAT. The SOS reasons are הפסקת חשמל, תקלת מיזוג,
הפסקת קירור, בית/חדר נעול, הצפת מים/ביוב.

**What was built.** Four tables (`maintenance_rate_tiers`,
`maintenance_catalog_items`, `maintenance_surcharges`, `sos_trigger_reasons`,
migration `20260925100400`), filled with the list in the migration itself so
every environment starts with it. `GET/PATCH/POST /maintenance-catalog…`; the
screen "מחירון אחזקה" on the web and the owner's phone; "מה נכלל" in the field
app, from the day screen and from a visit. The three tiers are edited, never
added; items, surcharges and reasons are added and retired, never deleted.
Every edit is audited with the row before and after.

**Permissions: one new row, nothing else.** `maintenance_catalog` (R) for
every employee role, (C/U) for `owner_admin` alone; no customer role. RLS gives
the four tables a SELECT policy for employees only. No existing row or policy
changed.

**Not built, deliberately (stage 2).** Linking a ticket or visit to a tier,
taking hours off the quota, charging a surcharge separately, and recording a
reason on an SOS call. Each is a money or workflow rule the owner has not yet
decided (questions 3 and 4 of 2026-09-24). Until then the catalog tells the
technician what a tier includes and the office what belongs where, and bills
nothing.

---

## 37. A site's contract terms, and its weekly service window

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-27 |
| **Source** | Owner decisions, 2026-09-27, parts 0.3 and 0.6 and part B of that day's instruction |

**Where the agreed terms live — a separate table, not a plan version.** "תנאי
חוזה הם לא מחירון. אם כל הסכם פרטני הופך לגרסת תוכנית, היסטוריית הגרסאות בלתי
קריאה בתוך חודשיים." A site's contract terms are their own entity,
`site_contract_terms`, versioned by date exactly as plans are: a change
inserts a new version and closes the previous one; a version is never edited
in place, and a database exclusion constraint forbids two versions of one site
overlapping. Three fields, each of which may be empty:

- **weekly service window** — a schedule, day by day;
- **night coverage** — the site's window runs through the whole of each of its
  service days;
- **agreed SOS rate** — the rate §32 bills by.

**An empty field means the price list, not zero.** No schedule means the
default window; no agreed rate means the plan's rate; a site with no terms at
all is served exactly as before.

**Two entities, two permissions.** The office keeps creating plan versions
(`PERMISSION_MATRIX.md`, `site_plans` (C), unchanged). Contract terms are
management only — read and written by `owner_admin` alone, in the API and in
RLS; this is the one matrix row the decision adds.

**The service window is a weekly schedule, day by day.** The default is Sunday
to Thursday, 07:00–21:00 Jerusalem; Friday and Saturday are closed. **Argaman
does not work on Friday at all — that is closed and not open to discussion**:
no schedule may open Friday, and the database refuses one that does. Saturday
is closed by default and may be opened by a contract. So a night, a Friday and
a Saturday are one mechanism — the site's window — not three corrections.

**Snapshot semantics, as with plans.** An emergency call records the version of
the terms in force when it was opened, and the moment its commitment started.
Changing a site's terms (a new version) does not change a call already opened,
and never a call already billed.

**Calls are never blocked.** A customer may open an emergency call at any
hour, on any day. The window decides when the commitment starts (§38), never
whether the call may be opened.

---

## 38. The arrival commitment starts at one function, and everything reads from it

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-27 |
| **Source** | Owner decisions, 2026-09-27, parts 0.4 and 0.5 and B.2–B.5 of that day's instruction |

**Decision.** One function, in one place (`sosCommitmentStart`,
`packages/business-rules/src/service-window.ts`), and everyone who needs the
commitment reads from it:

    commitment_start(opened_at, site) =
      opened_at, if it falls inside the site's service window
      otherwise: the opening of the site's next service window

    arrival commitment = commitment_start + 3 hours

`sos_requests.arrival_target_at` is written from it when the call is opened,
and `sos_requests.commitment_starts_at` records the start. The reminder
schedule of §25 runs from the commitment start, and its ceiling (§30) is three
hours after the arrival commitment. The late-arrival flag is measured against
the same clock (see the note below).

**The customer sees it before sending.** Opening a call shows the commitment
computed for that site at that moment — the date and the hour — before the
call is sent, on the web and on the phone, for the customer and for the office
opening one on their behalf. Not a message afterwards.

**Night coverage is not a flag on the call.** A night call at a site with night
coverage is an ordinary call: its commitment runs from the moment it was
opened, and its rate is its contract's. Were this global, a customer who paid
for nights would be told "arrival by 10:00 tomorrow" — a breach of contract the
system would have created by itself.

**Reminders follow the site's window** (§30 as amended): inside it they run on
the §25 schedule; outside it nothing is sent.

**The late-arrival flag: no compensation, management is told.** The flag of
`STATE_MACHINES.md` §3 ("from the 4th hour onward") is measured from the
commitment start, because the clock it measures is this one. The owner's
decision: there is no compensation at all for a late arrival; Argaman's
manager must know of it. The flag (`compensation_due`, which keeps its name)
is that report, on the call and on its charge; it never reduces the charge and
never calls for a credit note. The decision had not been written down;
`PRE_IMPLEMENTATION_CHECKLIST.md` line 33, `STATE_MACHINES.md` §3 and the
standing rules below record it since 2026-09-27.

---

## 39. The technician signs departure; a call closed without it waits for management

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-27 |
| **Source** | Owner instruction, 2026-09-27, part A.3–A.6 |

**What went wrong.** A call was billed 17.7 consecutive hours because the
technician forgot to close it — on Staging a charge of 6,215.64 with VAT for a
call nobody worked all night. In Production that is an invoice of thousands
for two hours of work, and technicians forgetting to close is the default, not
an edge case.

**Decision.**

- **Departure is its own signature**, separate from closing:
  `POST /sos/:id/departed` stamps `technician_departed_at` from the server
  clock, by the technician or senior working the call. Billing runs from
  arrival to departure (§32).
- **Closed without a departure: not billed on its own.** A resolved call with
  an arrival and no departure produces no charge. It waits in the management
  queue "ממתין להחלטת הנהלה" with the times that were recorded — arrival,
  closure, how long the call stayed open — and management decides: record the
  departure time that is billed (between arrival and closure), or waive the
  charge with a reason. Either decision is recorded on the call with who and
  when, and is audited. Nothing is billed until one is made.
- **Open more than six hours** from its commitment start: the call is on the
  owner's home list the same day, while it is still open — not after it has
  been billed.
- **A corrected charge sits beside the wrong one.** `charges` is append-only.
  When a call's charge was fully offset by a credit and the call is decided
  again, the new charge names the one it replaces (`replaces_charge_id`); the
  old charge and its credit stay in history. A replacement is refused while
  the old charge is not fully credited, so a call is never billed twice.

**Call 1 on Staging** (`61dcfcbe…`, קפה הדגמה — סניף א): charged 5,267.49 +
948.15 VAT on 2026-09-25 for 17.72 hours, and credited 6,215.64 the same
minute on the owner's instruction. The charge and the credit stay. Under the
rules above the call has an arrival and no departure, so it is in the
management queue with its recorded times; no new charge is made until
management records the departure that is billed.

---

## 40. The maintenance catalog, stage 2: actual time leaves the quota; surcharges are approved first

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-27 |
| **Source** | Owner instruction, 2026-09-27, part C; replaces §36 lines 1077-1078 |

**Actual time takes hours off the quota; the catalog hour is an estimate.**
"שני ספרים על אותה מכסה יסתרו זה את זה והלקוח יתקשר." A month's quota is the
plan in force on the first of the month (visits per month, a frozen plan's
guaranteed floor, times hours per visit). The **quota ledger**
(`quota_ledger_entries`) holds one entry per completed visit — its actual
time, in the business month it started — written by a trigger on `visits`,
so every path that completes a visit writes it and a withdrawn completion
removes it. Balance = quota - used; hours do not roll over. `GET
/sites/:id/quota` shows it to the office, management and the account owner
(`site_plans` (R)).

**The ticket card** shows the tier (the estimate) and the actual time, from the
ticket's own status history (in progress to done). A gap of more than 50% of
the tier's hour (`TIER_GAP_FLAG_RATIO`) is flagged to management: on the
ticket for staff, and on the owner's home list for the month.

**Approval before the work.** A ticket planned against a tier whose hour does
not fit what is left of the month's quota may not move to `in_progress` until
an overage for it is approved (or proceeded on in an emergency, which still
goes to management review) — `QUOTA_APPROVAL_REQUIRED`. The card says "בערך
שעה, נכנסת במכסה שנשארה" or that approval is needed.

**A surcharge** ("פתיחת סתימת צנרת", 400) is its own charge, VAT on top, only
after the customer's approval is recorded: who, when and through which
channel. The customer approves in the app (account owner only); the office
records a decision given by telephone, WhatsApp, e-mail or in person, with the
decider's name. The database refuses an approved status without those fields,
and a surcharge charge for anything not approved: no recorded approval, no
charge. Permissions ride the rows that govern the same act for overages
(`time_overages` C / approve_customer / approve_manual / R); no row is added.

**Duplicate imports are a warning.** A file identical (SHA-256) to one already
imported is shown in the preview as "הקובץ נראה זהה לייבוא מ-<תאריך> על ידי
<שם>", and the confirmation must say so explicitly; who confirmed and when is
recorded and audited, on the lead import and the expense import alike (the
fingerprint is of the files as uploaded). Lead rows stay protected by their
external ids.

**An SOS call may record its reason** from the catalog's list
(`sos_requests.sos_trigger_reason_id`), optional so a caller who cannot name
it still gets through.

**Interaction to know, not a contradiction.** The twenty-minute overage
tolerance still decides whether a visit's extra time is an overage; the
minutes inside the tolerance still leave the month's quota, because the
quota is actual time.

---

## 41. Expenses: open entry, closed financial view

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-27 |
| **Source** | Owner instruction, 2026-09-27, part D (D.1–D.9); `PERMISSION_MATRIX.md`, the `expenses` rows; migrations `20260927200000`, `20260927200100` |

**Why.** "היום ההוצאות הן רשימה חלקית שרק הבעלים נוגע בה. בלי לשנות את זה אי
אפשר לחשב רווח."

**1. Open entry, closed financial view (D.1).** Every office employee records
an expense and reads the rows. Only the owner sees totals, income and every
figure built on them. "זו הפרדה בין הזנת נתונים לראייה כספית." The office has
no totals endpoint (`GET /expenses/totals` stays `expenses` (VF)), no
financial dashboard, no hour cost, and does not reach the import or its
history.

**2. The recorder is on the row (D.2).** Every expense carries who recorded it
and when, shown on the row itself in the lists on the web and on the phone
(`recorded_by_name`, `created_at`) — not only in the audit log.

**3. Payroll is closed to the office completely (D.3).** "לא רואה, לא רושמת,
ולא נכללת בשום סיכום שהיא כן רואה. האכיפה במסד, לא רק בממשק. זה מידע אישי של
עובדים." A category carries `is_payroll`; the ready "שכר" is one. Enforced
three times, independently:

- **API** — for anybody without `expenses` (VF): every expense read leaves
  payroll out (the list, a filter on the category or on its classification,
  a read by id, which answers "not found" exactly as for an id that does not
  exist); the category list leaves the payroll category out, name and all; a
  payroll expense is refused as a category that does not exist.
- **RLS** — `office_staff` reads `expenses` and `expense_categories` except
  payroll rows and the payroll category; an aggregate over the table can only
  add up what the office may read.
- **Trigger** — a payroll expense whose recorder is not `owner_admin` is
  refused on insert and on update, on every connection, the server's
  privileged one included (RLS does not see that one).

A payroll category never becomes an ordinary one again: clearing the flag
would hand the office every salary recorded under it. The API refuses it and
a trigger refuses it. The owner may mark another category payroll.

**4. The matrix (D.4)** — exactly the approved change: `expenses` (R) and (C)
gain `office_staff` (never payroll); `expenses` (VF), the import and the
financial dashboard are unchanged. Stated row by row in
`PERMISSION_MATRIX.md`. The category writes moved to `expenses` (VF) so the
list stays the owner's (§16, amended).

**5. Cost classification, required (D.5)** — replaces §28's "No break-even
and no cash-flow forecast" bullet.

- `cost_class`: **direct** ("ישירה" — belongs to a job: parts, a
  subcontractor) or **fixed** ("קבועה" — belongs to no customer: pay, rent,
  insurance). Never null, on every path.
- `fixed_kind`, on a fixed cost and only on one: **field_crew** ("צוות שטח" —
  technician pay, vehicle, fuel, equipment) or **overhead** ("תקורה" — office
  pay, rent, communications). A database check holds both rules.
- A category carries `default_cost_class` / `default_fixed_kind`. The entry
  form preselects them and the person may change them. A request that names
  no classification gets the category's default, so the row is never
  unclassified and an older app keeps working (`API_CONTRACTS.md` §7). An
  imported row takes its category's default.
- **"שכר" defaults to field crew**, because most of the payroll is the
  technicians'. **Office salaries are marked "תקורה" on the row** when they
  are recorded.
- Existing rows were classified from their category's default. A category
  matching none of the ready names defaults to fixed / overhead ("אחר"); the
  migration names each one in a NOTICE. On Staging on 2026-09-27 that is
  **"דלק"** (one expense) and **"חלפים"** (none). The owner may change a
  category's default; an existing expense is not edited in place — there is
  no expense edit route — so the one "דלק" row stays fixed / overhead unless
  the owner decides otherwise.

**6. The technician hour cost is computed, never typed (D.6).**

    hour cost = field-crew costs in the month / hours actually worked in it

- **Field-crew costs:** expenses with `cost_class = fixed` and
  `fixed_kind = field_crew` whose date is in the month (payroll included —
  it is the owner's figure).
- **Hours actually worked:** completed visits with both clocks,
  `actual_end_at − actual_start_at`, by the Jerusalem date the visit started;
  plus SOS calls with both `technician_arrived_at` and
  `technician_departed_at` (§39), departure − arrival, by the Jerusalem date
  of the departure. **Never planned time.** A visit is counted by its own
  clock once, whatever the number of technicians on it; the figure is per
  worked visit-hour, which is what the owner's definition measures.
- **"אין מספיק נתונים" is a stated rule**, in
  `packages/shared-types/src/constants.ts`: fewer than **5** field-crew
  expense rows, or fewer than **20** worked hours, in the month. Below either,
  the API returns no number and every reason; the screen says "אין מספיק
  נתונים" and why. No number that looks reliable and rests on two rows.
- **Where it comes from** is shown beside it: "עלויות צוות שטח X ÷ Y שעות
  מ-N ביקורים ו-M קריאות".
- **A figure typed in** by the owner for a month, with a reason, lives in
  `technician_hour_cost_overrides`: append-only, the latest row for a month in
  force, every earlier one kept with who entered it and when. It is shown
  **beside** the computed figure (or beside "אין מספיק נתונים"), marked
  "הוזן ידנית" — never in its place. Written under `expenses` (VF); read with
  the figure under the financial dashboard row.

**7. Attribution of a direct cost (D.7).** A direct expense may name a
customer, a site or a visit — optional. Only a direct cost may (database
check). A trigger keeps the chain whole: a visit names its site and a site
its customer; whatever is left out is filled from the child, and a parent that
contradicts its child is refused. "בלי זה אי אפשר לדעת איזה לקוח מרוויח."

**8. The ready categories (D.8)**, each with its default, created by the
migration where no category of that name exists, and otherwise given the
default and the payroll flag it lacked:

| Category | Default | Payroll |
|---|---|---|
| שכר | fixed · field crew | yes |
| שכירות | fixed · overhead | |
| ביטוח | fixed · overhead | |
| רכב ודלק | fixed · field crew | |
| חלקים וחומרים | direct | |
| קבלני משנה | direct | |
| ציוד | fixed · field crew | |
| תקשורת | fixed · overhead | |
| אחר | fixed · overhead | |

**9. Cash flow, on the owner's home only (D.9).** "תזרים", never "רווח": for
the month, money in — the payments received, gross as received, marked
"כולל מע״מ" — against money out — the expenses recorded, as recorded, with no
VAT split — and the difference. `GET /financial-dashboard` carries it as
`cash_flow`, built from the same two figures its receipts and expenses blocks
already report; §28's rules hold (two numbers never merged, VAT marked, the
month bounded by Jerusalem).

**10. A wrong expense is corrected by a correction row (owner, 2026-09-27,
before part G).** "לא עריכה ולא מחיקה — שורת תיקון: מבטלת את המקורית ומחליפה
אותה, עם סיבה, עם מי תיקן ומתי, ושתי השורות נשארות בהיסטוריה. אותה סמנטיקה של
זיכוי מול חיוב." An expense is never edited in place (a database trigger
refuses it on every connection) and never deleted. `POST
/expenses/:id/correct` writes a new row that names the one it corrects
(`corrects_expense_id`), with the required reason; its recorder and time are
who corrected and when. It either replaces the original with corrected values
or, with `void`, cancels it with nothing in its place (amount zero). Both rows
stay; a row is corrected at most once, and the latest row of a chain is the
one that counts. Every total, the cash flow and the technician hour cost read
`public.expenses_effective` — live, not a cancellation, not superseded — so a
corrected row never counts twice and a wrong one never counts at all. The
screens show each row's state and the whole chain. Who: the person who
recorded an expense corrects their own; the owner, any; payroll, the owner
only — the same rules in the API and in the database (`expenses_correction_rules`
and the payroll trigger). Migration `20260927200200`.

**Break-even and client profitability: the structure, not the figures.** The
owner: "תכין את המבנה, אל תבנה אותן עדיין." Neither has an endpoint or a
screen. What they will be computed from, now recorded on every expense:

- **Break-even** — per month: fixed costs (`cost_class = fixed`, both kinds)
  against what revenue contributes after direct costs (`cost_class = direct`).
  Not built: which revenue it compares against — charges created or money
  received, which §28 keeps as two numbers — is the owner's decision, and the
  classification has only just started.
- **Client profitability** — per customer and per site: the charges issued to
  it (before VAT) less the direct costs attributed to it (`customer_id`,
  `site_id`, `visit_id`) less the field-crew hours worked at its sites
  (visits' and attended SOS calls' clocks) at the month's technician hour
  cost. Not built: attribution starts now, so every earlier expense is
  unattributed, and the labour side needs months with enough data for an
  hour cost.

---

## 42. Demonstration data: a flag that marks and filters, and a switch for each viewer

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-27 |
| **Source** | Owner instruction, 2026-09-27, decision 0.7 and part G; migration `20260927300000` |

**The rule (0.7).** "הדגל מסמן ומסנן, לא מוחק." Every row of the
demonstration month carries `is_demo = true`. One action, the switch "הצג
נתוני הדגמה", leaves all of it out of what a viewer reads. Nothing is deleted
by the flag or by the switch. Production starts clean because it is a separate
database, not because anything is removed.

**Where the flag lives.** `is_demo boolean not null default false` on
customers, sites, site plans, contract terms, recurring visit patterns,
visits and their assignments, tickets and their status history, SOS calls
and their escalation log, time overages and their approvals, quotes,
charges, payments, credit notes, expenses, leads and their activities,
surcharge applications and quota ledger entries. Migration `20260927300000`.

**The flag follows its parent.** On insert, a row whose parent is
demonstration data is marked too (`inherit_demo_flag`): a site of a
demonstration customer, a visit, ticket, call, plan or charge of a
demonstration site, a payment of a demonstration charge, an activity of a
demonstration lead. This is what keeps "one action" true after the month is
loaded: the nightly visit roll, the billing run and a ticket opened while
showing the system all produce rows the switch already hides. A row is never
un-marked, and marking a parent later does not reach back into its children.

**The switch.** A personal preference of each employee
(`employees.show_demo_data`, on by default), kept by the server so it follows
the person between the web and the phone. It sits at the top of the dashboard
on both. Off, every list, count and summary leaves demonstration rows out:
customers, sites, visits, tickets, SOS calls, quotes, overages, surcharges,
leads and the CRM dashboard, expenses and their totals, the owner's summary,
the financial dashboard, the technician hour cost and global search. It is
read with the identity on every request (`GET /me`, `PATCH /me/preferences`),
so no request pays an extra query. A customer has no such setting and always
sees their own records.

**What the switch does not hide.** A record opened by its id still opens: the
switch decides what is listed and counted, not what exists. The audit log,
the notification inbox and money computed for one customer (the open balance
the credit ceiling reads) are never filtered. They are history and
arithmetic, not views.

**Nobody real is told.** The five-minute sweep sends no SOS reminder about a
demonstration call. The people on Staging are real, and the demonstration is
not. The demonstration month is written straight into the tables by a
migration, so it raises no business events and queues no messages.

**The month itself** is migration `20260927300100`, September 2026. It runs
on Staging alone: it does nothing unless the seed's fictitious staff and the
owner's price list are already there, which is true of Staging and of no
other database (Production never ran the seed; a local reset runs it after the
migrations). It uses those fictitious employees, fictitious customers with no
phone number or e-mail, and it is deleted by nobody: the switch is how it is
set aside. What it holds:

- six customers and seven sites on all four plans of the price list; two came
  from leads converted in August;
- the hotel's contract terms: night coverage and an agreed SOS rate of 500 on
  a plan whose rate is 200;
- 23 visits: 17 completed with their clocks (the quota ledger records them;
  the hotel spent 945 of its 960 minutes), two cancelled with a reason, four
  scheduled;
- six tickets on the catalog's tiers, one of them two and a half hours on a
  one-hour tier, which the owner's summary flags;
- seven SOS calls, each resolved with arrival and departure and priced by the
  one rate: inside hours, after 21:00, on a Friday (commitment from Sunday
  07:00), one that arrived late, one at night under the hotel's terms (500 x
  2 h), one of half an hour (the first hour), and one with the pipe surcharge
  of 400 approved by phone before it was charged;
- charges for August and September, ten paid in full, one credit of 240
  inside its charge and the customer's balance, one overage approved and
  reviewed (charged 225), one rejected;
- a month of classified expenses: payroll recorded by the owner, the van, fuel
  and tools (field crew), rent, insurance, communications and bookkeeping
  (overhead), parts and a subcontractor attributed to their site and visit,
  and one fuel receipt corrected from 540 to 450 with both rows kept. The
  technician hour cost for September is 11,690.00 over 50 h 55 m;
- eight leads at every stage, with calls, notes and follow-ups.

The test `tests/integration/demo-month.test.ts` loads it onto a database shaped
like Staging and checks every call's price against the pricing rule and every
commitment against the one function.

---

## 43. A technician opens a ticket on the job they are standing on; unfinished work follows the site

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-30 |
| **Source** | Owner instruction, round 2c, part ד.6 |

**Decision — creation.** A technician or senior technician may open a ticket
**only for the site of a visit assigned to them that is currently
`in_progress`**, and the new ticket attaches to that visit. That is the whole
of the grant: any other site, any time outside a running visit, and any
attempt to aim the ticket at a different visit are refused exactly as before.
The office and management are unchanged. In the matrix this is `tickets` (C on
behalf) widened to own-scope (✔*) for both field roles, modelled on `tickets`
(U status), whose own-scope already confines the technician to the job that is
theirs. Enforced in the route (`createTicketRoute`) through the same ownership
check every other own-scope grant uses; RLS is untouched, because ticket
creation is a server write.

**Decision — the carry-over.** When a visit is completed, every ticket of it
still `incomplete` whose creator is a technician or senior technician moves
**automatically** to the site's next scheduled visit: status back to
`assigned_to_visit` on that visit, the technician's `incomplete_reason` kept,
judged by the shared transition machinery as the **system** (the person
completing the visit decided nothing), with the status history and the audit
entry every ticket move writes. With no future scheduled visit the ticket
stays exactly where the office-decision flow of STATE_MACHINES.md §1 has it,
and an office- or customer-created incomplete ticket is never moved — deciding
those remains management's. Clients see where a ticket came from through
`carried_from_visit_id` on a visit's nested tickets ("הועבר מביקור קודם"),
derived from the ticket's own status history. Code:
`carryTechnicianIncompleteTickets` (routes/tickets.ts), called inside the
completing transaction of `updateVisitStatusRoute`.

## 44. Closing a ticket takes evidence: an "after" photo, or a written summary

| | |
|---|---|
| **Type** | BUSINESS |
| **Recorded** | 2026-09-30 |
| **Source** | Owner instruction, round 2c, part ד.7; amends the photo rule of STATE_MACHINES.md §1 |

**Decision.** A ticket moves to `done` when it carries evidence of the work:
an `after` attachment record — not a finished upload, so offline completion
keeps working — **or** a non-empty closing note on the very transition that
closes it. Neither is `TICKET_PHOTO_REQUIRED`, at the route and at the
database. The note is not a new field: it is the `note` the status route
already writes to `ticket_status_history`, which is where the closure's line
has always lived. The database backstop (`enforce_ticket_completion_photo`,
replaced by migration `20260930100000`) accepts the note only from the closing
transaction itself — the history row is written before the status update,
inside the same transaction, and is tied to it by transaction id — so a note
from some earlier attempt, or one inserted afterwards, excuses nothing. The
down script restores the photo-only original. Nothing about `incomplete`
changes: unfinished work still takes a reason, never a photo.

## 45. A checklist mark says who made it and when, inside the record itself

| | |
|---|---|
| **Type** | TECHNICAL |
| **Recorded** | 2026-09-30 |
| **Source** | Owner instruction, round 2c, part ד.8 |

**Decision.** Every checklist item written through
`POST /visits/:id/checklists` is signed inside the stored results JSON:
`marked_by_employee_id`, `marked_by_name` (the employee's full name as it read
at the moment of writing — a later rename does not rewrite history), and
`marked_at`. The time is the device's, because the mark may have been made
offline hours before the queue drained — but a device clock is a claim, not a
fact, so the request's optional `client_timestamp` is used only when it is
**plausible**: it parses as an ISO instant, is at most ten minutes ahead of
the server, and at most thirty days old (`isPlausibleClientInstant`,
@argaman/business-rules). Otherwise the server's clock stands. The signature
travels with the entry through the existing per-item merge, so two technicians
on one visit each sign their own items; entries written before this decision
have no signature and are read back exactly as they were — readers tolerate
absence, and nothing is backfilled. ERD.md §9's shape is unchanged: this is
content inside the `results` JSON, not a column.

## 46. Preventive maintenance is the site's plan: anchored cycles, marked once

| | |
|---|---|
| **Type** | BUSINESS and TECHNICAL |
| **Recorded** | 2026-09-30 |
| **Source** | Owner instruction, round 2d part 2 (ten decisions) and the phase-B approval of 2026-09-30 with its conditions; migration `20260930210000_site_maintenance_plans` |

**Decision.** Every site carries a preventive-maintenance plan: rows on the
site card (`site_maintenance_plan_rows`, ERD.md §9), written at setup — a
wizard step on both surfaces — and edited on the site card later; an empty
plan changes nothing. The owner's ten rulings, fixed as given:

1. A row is a type of equipment, a quantity, a frequency from the closed
   list — every 1, 2, 3, 6 or 12 months — and an anchor date, defaulting to
   the site plan's start.
2. The plan is per site (branch), never per customer.
3. The type list is closed but self-feeding: the active checklist templates
   plus every label already used on any site's rows ("שימשו בעבר"); "אחר"
   takes free text that becomes reusable by existing. No separate types
   table.
4. Removal is deactivation with a way back — nothing is deleted, and a
   disabled row stays readable under its own heading.
5. **The plan decides what a visit asks for.** The old behaviour — every
   active template offered on every visit, the technician choosing — is
   replaced: a visit lists the plan rows whose cycle has reached it. Opening
   an extra check not in the plan remains possible, as its own row.
6. Cycles are anchored: due dates are `anchor + k × frequency_months`
   (`addMonthsToIsoDate`, clamped month-ends, no drift). A visit shows the
   **latest** elapsed due date not yet marked — missed cycles are absorbed,
   never stacked.
7. Marking is a check. A row behind a template opens its checklist as ever;
   a defect is a **blocking gate** — "נמצא ליקוי" is not saved until it
   carries a note or the item was handed to the repairs, where photographs
   ride the ticket's existing camera flow; offline the note is the path.
   `found_defect` is recorded at row level.
8. The owner and the office see, on the visit, which rows were included and
   what state each is in — read-only on the web and the staff phone.
9. The quantity is information for the technician; marks are per row, never
   per unit.
10. Offline marks ride the existing `checklist_results` queue action —
    `templateId` gains null and `planRowId`/`dueDate` ride along; **no new
    operation kind**.

**The completion record** (`visit_maintenance_completions`, append-only)
holds the cycle's target `due_date`, who and when, `found_defect`, and the
checklist instance where one exists. `UNIQUE (plan_row_id, due_date)` makes a
cycle markable once: a second visit the same day is answered "already done",
never a duplicate — offline replays included.

**Condition 1 (owner, phase-B approval).** Editing a live row's frequency or
anchor never resurrects marked cycles: a due date at or before the row's last
completed due date **is history** and is never served as due again, whatever
the new arithmetic says. A focused test holds this.

**Condition 2 (owner, phase-B approval) — the sanctioned deviation.** An
"other" row (no template) opens **no checklist instance**; the completion row
is its entire record. The mark is one confirming tap carrying no item
results, on the same endpoint and the same queue action as every other mark.

The technician reads the day's due rows inside the visit payload
(`maintenance_due[]` / `maintenance_done[]` on `GET /technicians/:id/day` and
the staff `GET /visits/:id`), not through the plan screen; the plan screen
itself (matrix resource `site_maintenance_plans`: owner and office) lives on
the site card, web and phone. The customer has no access: the plan is an
internal work instruction; what the customer agreed to lives in the contract.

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
| The Admin web has no `use client` anywhere except the two error boundaries Next requires as client components (`app/error.tsx`, `app/global-error.tsx`), which import nothing of the application; the session is an httpOnly cookie and the access token never reaches the browser | TECHNICAL | `apps/admin-web`, `tests/unit/admin-error-pages.test.ts` |
| The API runs under both Deno and Node through ports: Database, Storage, Notification, Identity | TECHNICAL | `packages/server-core` |
| The `api` function reaches Postgres through Supavisor in transaction mode when the deployment names the pooler host; a micro instance's 60 direct connections are not a budget many isolates can share (2026-09-23) | TECHNICAL | `supabase/functions/api/index.ts`, `OPERATIONS.md` §1, `PERFORMANCE.md` §2 |
| Staging test reports are filed through the pooler with the database password, never through the Management API, which runs a scoped token read-only (2026-09-23) | TECHNICAL | `scripts/file-staging-reports.mjs`, `deploy-staging.yml` |
| Every list on the phone pages through its endpoint (`usePagedList`), and the budget test refuses a screen that stops at page one (2026-09-23) | TECHNICAL | `packages/mobile-core/src/paging.ts`, `tests/integration/performance-budgets.test.ts` |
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
assets deferred · an SOS late arrival earns no compensation: it is flagged so
that management is told, and the flag never reduces the charge (§38).

Source: `PRE_IMPLEMENTATION_CHECKLIST.md`, `STATE_MACHINES.md`, `ERD.md`, and
`PRODUCTION_READINESS.md` §2.

---

## Where the specifications were silent

Sixteen places. Each was resolved in the narrowest way consistent with every
document, marked in the code, and listed under "Interpretations applied" in
`IMPLEMENTATION_PLAN.md`. **A new session adds to that list rather than
resolving a sixteenth quietly.**
