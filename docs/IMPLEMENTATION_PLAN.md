# ARGAMAN — Implementation Plan and Status

This document tracks implementation against the frozen specification. The
specification files in this directory are the contract and are never edited to
fit the code; where this document interprets something they left open, it says
so explicitly and says why.

Status legend: **done** · **in progress** · **not started**

---

## Phase status

These are **build phases**. `MASTER_PLAN.md` numbers its **roadmap phases**
separately; the two axes share numbers and not meanings.

| Phase                                | Status      | Notes                                                          |
| ------------------------------------ | ----------- | -------------------------------------------------------------- |
| 1. Repository and foundation         | done        | pnpm workspaces, strict TypeScript, ESLint, Prettier, CI        |
| 2. Supabase local foundation         | done        | config, migrations directory, seed, no production credentials   |
| 3. Database                          | done        | full ERD as migrations, constraints enforced in the database    |
| 4. Auth and authorization            | done        | RLS plus API-layer matrix, both proven independently            |
| 5. Shared business rules             | done        | money, time, state machines, plans, overage, scheduling         |
| 6. First vertical slice              | done        | one flow end to end through all three clients on the real API    |
| 7. Scheduling                        | done        | plan versioning, freeze, and the rolling generation job          |
| 8. Technician app                    | done        | day view, visit and ticket flow, completion photo, offline       |
| 9. Offline                           | done        | encrypted cache, both queues, conflict handling, section 9 tests |
| 10. SOS                              | done        | dispatch, claim, escalate, arrival SLA and the broadcast fan-out |
| 11. Overage                          | done        | tolerance, both approval routes, and the management review gate  |
| 12. Finance                          | done        | billing run, expenses, the Excel import flow and the dashboard   |
| 13. Notifications                    | in progress | inbox and delivery worker done; external channels need credentials |
| 14. Admin interface                  | done        | every operational area has a screen over the endpoints that exist  |
| 15. Customer app                     | done        | approvals, finance, SOS, plan, colleagues and the inbox           |
| 16. Hardening                        | done        | throttling, observability, the docs, and an honest readiness verdict |
| 17. CRM and the frozen decisions     | done        | leads, conversion, lead quotes, SOS routing, push and identity |
| 18. SOS pricing                      | done        | the package sets the hourly rate; billing is proportional to the actual duration |
| 19. One mobile app                   | done        | `apps/mobile-app`: the field, portal and staff surfaces; offline only for field roles (`DECISIONS.md` §18) |
| 20. Customer web portal              | done        | the web application serves customers under `/portal`; the portal helpers move to `@argaman/client-core`, shared with the mobile app (`DECISIONS.md` §19) |
| 21. Temporary-CRM import path        | done        | `TEMP_CRM_IMPORT_CONTRACT.md`, the CSV importer with preview and all-or-nothing confirmation, external identity on leads and activities, the run history (`DECISIONS.md` §20) |

---

## What exists today

**One repository, eight shared packages, two application shells.** Workspace
packages are consumed as TypeScript source rather than build output, so one
definition of every type reaches the Edge Functions, the web application and
the mobile app with no intermediate build to keep in sync.

**The schema, with its rules in the database.** Money is `numeric(12,2)`
throughout and no float column exists anywhere. Timestamps are all
`timestamptz`. Audit, status history, escalation log, approvals, payments and
credit notes reject `UPDATE` and `DELETE` at the table. Charges never delete and
a paid charge never returns to unpaid. Terminal states cannot be left. Plan
versions for one site cannot overlap. A charge resolves its polymorphic source
and refuses one belonging to another site. A payment settles its charge in full.

**Authorization enforced twice, independently.** RLS is the data layer, the API
middleware is the second, and both read the same machine-readable copy of the
permission matrix. The test suites are generated from that table rather than
hand-written, so the document and the enforcement cannot drift apart.

**The business rules, shared.** State machines, money arithmetic, plan
versioning, cancellation windows, overage tolerance and visit generation live in
one pure package used by the server, the web forms and the mobile app's
offline queue. That last one is the reason they are shared: a
change made with no signal has to be judged by the same rules as one made
online.

**One flow, end to end, with no fake backend.** A customer opens a ticket, the
office assigns a technician, the technician works and closes it with the
mandatory photo, and the customer sees the result. Every step goes through the
real router, authorization check, state machine, transaction and audit trail.

**The Admin web reads that flow through the real API.** Sign-in against Supabase
Auth, a tickets list with status filters, a ticket detail page with its
attachments and their upload state, and technician assignment. Pages render on
the server and read through the shared typed client, so the access token never
reaches the browser. No mock data anywhere.

**All three clients, on the same API.** The customer opens a ticket from their
phone, the office assigns it, the technician works it from theirs and closes it
with the photo, and the customer sees the result — each through the same
router, matrix and state machine. One shared session layer serves both installed
apps: Supabase Auth with the session in the platform keychain, identity resolved
through `GET /me`, and every business read and write through the typed client
rather than through direct table access.

**Work survives a bad signal.** The outbound queue, the separate photo queue
and the sync algorithm live in one pure package, so all fifteen scenarios
OFFLINE_SYNC_SPEC.md section 9 names run against the real router, the real
matrix and a real database rather than through a simulator. Conflicts are
decided by version and never by a clock; a refusal becomes a visible item
carrying the server's own words; nothing is discarded without a person
choosing it. On the device the cache is SQLite with SQLCipher, keyed with a
random 256-bit key that is made once and kept only in the platform keystore,
and bound to the auth user it was opened for. Linking SQLCipher encrypts
nothing by itself — `PRAGMA key` does, and until QA finding D3 nothing issued
it. A keystore that will not answer, or a build without SQLCipher, degrades to
memory and says so rather than writing a customer's addresses somewhere
unencrypted.

**Money is issued, settled and reported.** A billing run turns plans,
reviewed overages and accepted quotes into charges and cannot issue the same
one twice. A charge freezes its terms and is settled in full or not at all.
Expenses arrive by hand or through the mandatory Upload, Parse, Validate,
Preview, Errors, Confirm, Import flow — where a workbook is read by the server,
never by the tables, and a file with any bad row is fixed rather than partly
imported.

**A quote is recorded, never negotiated.** The deal is closed by telephone or
WhatsApp and written down afterwards, so there is no send, no customer decision
and no acceptance link anywhere. A price that is not the standard one cannot be
recorded as closed until management has approved it — enforced by the shared
evaluator, by the route and by a table constraint, because this is the one
place where the office could otherwise commit the business to a figure nobody
senior agreed.

**Notifications separate the event from its delivery.** The inbox reads the
in-app channel per recipient, and the recipient is the authenticated caller
rather than a parameter, so somebody else's notification reads as one that does
not exist. A delivery worker claims a batch under a lease, sends through a
channel adapter, and records what happened with backoff, a retry ceiling and a
cutoff for a provider that is plainly down. Only the in-app channel has an
adapter here; see the blockers below.

**Preventive maintenance has its checklists.** A template is a name and a list
of items, written by management or the office and readable by every employee —
a technician cannot fill in a list they may not read. The filled form belongs
to the visit, merges rather than replaces as it is filled, carries the version
and the change id every offline-editable record carries, and blocks nothing: no
document makes a checklist a gate, so an unfinished one never stops a visit
closing. The offline queue carries it too: `OFFLINE_SYNC_SPEC.md` section 1
lists marking an item among the things done with no signal, so a checklist
entry queues, orders and rebases like every other change — identified by the
visit and the template rather than by a row id, because the row may not exist
until the first send.

**The Admin interface covers every operational area.** Fifteen areas, all
server-rendered: the dashboard, sites and their plans, the visit board and one
visit, tickets, SOS, overage approvals, quotes, the money screens, expenses and
the import flow, the inbox, staff, customer users, the audit trail, checklist
templates and search. Nothing is mocked and no screen holds an access token:
reads go through the typed client on the server, and every write is a plain
form posting to a server action.

**Every row of the permission matrix has an endpoint.** The last few had none:
the staff role change, the customer-user management pair, the internal notes,
the audit trail, the checklists and the global search. What remains unbuilt is
named in the open questions rather than silently missing.

**Staff-only records are reachable.** A site carries internal notes that no
customer role can read or write, and management can read the audit trail with
filters for an entity, an action, a person, a window of days, and every use of
the super-admin boundary override. A day in that window means a day in
Jerusalem, stated in the query rather than inherited from whatever timezone the
connection happens to have.

**One term finds a customer, a site, a ticket or a visit.** Matching is a
plain case-insensitive substring done with `position` rather than `like`, so a
search for a per-cent sign finds one instead of matching everything. A visit
has no text of its own, so it matches on its site or on its date — which is
what a person looking for one actually knows.

**Attachments move through signed URLs.** A storage port sits beside the
database port, so the vendor call lives only in the Deno entrypoint. A device
never holds a storage credential — it receives a URL for one key, valid for
minutes, issued only after the same permission check the ticket itself gets.
The attachment record and its bytes stay separate, which is what lets a
technician with no signal close a job they have genuinely finished.

---

## Interpretations applied

Eighteen places where the specification left something for implementation time.
Each was resolved in the narrowest way consistent with every document, and each
is marked in the code.

### 1. `visits.update_status` has no matrix row

`PERMISSION_MATRIX.md` covers reading, assigning and cancelling a visit, but not
moving one between `scheduled`, `in_progress` and `completed`.
`STATE_MACHINES.md` section 2 has the technician doing exactly that, so
default-deny would make the machine unreachable.

Applied: the technicians assigned to the visit, plus `owner_admin`.
`office_staff` is excluded, matching their exclusion from `tickets.update_status`.
Recorded in `packages/shared-types/src/permissions.ts` as derived, not
transcribed.

### 2. "Tickets escalated to them" for a senior technician

The matrix gives `senior_technician` ticket status authority over
"escalated-to-them tickets". The schema has no ticket escalation mechanism —
escalation exists only on SOS requests.

Applied: a senior technician may work tickets on visits they are assigned to,
which is own-scope in both readings and never broader than the matrix allows.

### 3. Downgrade means service level, not price

"Upgrade only, no downgrade" is confirmed, but the schema carries both a service
level and a price. Reading it as price would block the office from applying a
discount, which they are allowed to do.

Applied: a downgrade is fewer visits a month or shorter visits. Price may move
either way at the same service level. A freeze is explicitly lateral.

### 4. The customer half of the matrix has no `sites` row

`PERMISSION_MATRIX.md` grants customer users visits, tickets, charges and
plans, but lists no `sites` row at all — while `API_CONTRACTS.md` section 4
names the customer explicitly as an audience of `GET /sites` ("customer: sites
the logged-in customer_user has access to"), and the `sites_select` RLS policy
already grants exactly that. Default-deny at the API layer alone would have
contradicted both.

Applied: read, bounded by the customer's site access list. Create, update and
delete stay absent and therefore denied. It reveals nothing new — a site's name
and address already come back inside every visit the customer may read.

### 5. Neither half of the matrix has an `sos_requests` create row

`API_CONTRACTS.md` section 4 defines `POST /api/v1/sos`, and `ERD.md` section 6
gives the row both a `created_by_customer_user_id` and a
`created_by_employee_id` — so somebody must be able to open one.
`PERMISSION_MATRIX.md` has no create row on either side, and default-deny would
have left the endpoint unreachable by anyone at all.

Applied: customer roles may raise one for a site they already reach, because
the only thing the matrix withholds from a `site_employee` is spend and an
emergency is not spend. On the staff side it mirrors
`tickets.create_on_behalf` — `owner_admin` and `office_staff`, the two roles who
answer the telephone. A technician still cannot open one; they claim.

### 6. "The site's regular technician" has no column

`ERD.md` section 6 makes `assigned_employee_id` the default routing target and
calls it the site's regular technician, but nothing in the schema records who
that is.

Applied: derived from the assignment history — whoever was most recently sent
to that site, preferring the primary technician on the visit. It is only a
default: the broadcast reaches every senior technician and management too, and
any senior may take the call. A site nobody has ever visited has no regular
technician, and opening an SOS there is refused with a message telling the
caller to contact the office, rather than routing an emergency to an arbitrary
person. Staff opening one on behalf of a customer may name the technician
themselves.

**Open for confirmation:** whether that refusal is the behaviour the business
wants for a brand-new site, or whether such a call should fall back to a
duty roster. Nothing else depends on the answer.

### 7. What a site owes includes VAT

`ERD.md` section 8 states the one financial formula in the whole document:
"Net amount owed by a site = `SUM(charges.amount WHERE status='unpaid')` minus
`SUM(credit_notes.amount)`". Read literally it omits `vat_amount` — but a
charge is binary unpaid/paid, and a payment must settle it in full, which the
schema enforces as `amount + vat_amount`. A balance excluding VAT would
understate what a customer has to pay by exactly the amount that would make
their payment bounce.

Applied: "net" is read as net of credits, not net of VAT. The balance is
unpaid charges including VAT, less credits — one implementation, shared by the
charge list and the dashboard.

### 8. A month is billed once, at the terms it started on

Nothing anywhere defines proration. No day-count, no partial-month concept, no
rule for a site that changes plan mid-month — and `charges` carries no field
that could express a part-month.

Applied: one `plan_monthly` charge per site per calendar month, at the plan
version in force on the first day of the period. The thirty-day notice on a
plan change means the office already chooses the date new terms begin. The
uniqueness that prevents a double invoice is keyed on the site and the period
rather than on the plan version, so a mid-month change cannot bill the month
twice.

### 9. The customer half of the matrix has no `time_overages` read row

`PERMISSION_MATRIX.md` gives a `primary_account_owner` the digital approval of
an overage and names no read row, so the API layer refused them the record they
were being asked to decide on — an authority to approve a spend without an
authority to see it. The data layer had already resolved this the other way:
`time_overages_select_account_owner` exists in the RLS migration, with the
comment that the person who approves spend must be able to see what they are
approving, and `overage_approvals_select_account_owner` sits beside it.

Applied: read, for the account owner alone, bounded by their site access list.
A `site_employee` is refused the record exactly as they are refused the
decision. Found while building the customer app's approval screen, which cannot
exist without it.

### 10. The permission matrix had no CRM row at all

`PRE_IMPLEMENTATION_CHECKLIST.md` section 2 confirms "Leads/CRM included in
MVP" and no other frozen document ever gave it a table, a permission row or an
endpoint. The gap could not be closed by default-deny, because default-deny
would leave a confirmed MVP area with no authority and therefore no
implementation.

Applied: eight rows, each mirroring the nearest row the matrix already held,
with the mirror stated in `PERMISSION_MATRIX.md` so the reasoning can be
checked rather than trusted. `leads` read, create, update and assign mirror
`quotes`; `leads` delete mirrors `sites` delete; `leads` convert mirrors `sites`
create, because conversion literally performs it; `lead_activities` follows
`leads`; `device_tokens` is own-scope for every role on both sides, because it
is a person registering their own handset rather than a business resource.

No customer role holds any of them, and the RLS policy names two employee roles
rather than leaning on site scope — a lead has no site to be scoped by.

### 11. The lead pipeline is an order, and the order is the rule

The stages were given as a sequence and nothing was said about moving between
them. Two readings were possible: strictly one stage at a time, or free
movement in both directions.

Applied: forward to any later stage, plus `lost` from anywhere. Skipping
forward is allowed because it is still forward — a referral can arrive with a
meeting already booked, and clicking through four stages first would write a
history that did not happen. Backwards is refused because what actually
happened is already in `lead_activities`, and rewriting the stage would erase
it. Both outcomes are terminal, in the service layer and by trigger.

### 12. A quote for a lead is not billable until the lead has a site

`charges.site_id` cannot be null, and a lead has no site. Two readings: refuse
to bill such a quote forever, or attach it at conversion.

Applied: the billing run skips a quote with no site — silently, as a stage of
the sale rather than as a problem, because there is nobody to invoice yet — and
conversion sets the site on the lead's quotes while keeping `lead_id`. The
accepted ones become billable at that moment, which is the correct business
moment. A quote that belongs to a lead which never converts is never billed,
which is also correct.

### 13. The billable window of an SOS call-out

The confirmed price is per hour and `sos_requests` records `requested_at`,
`technician_arrived_at` and `resolved_at`. Nothing says which interval the hour
is measured over.

Applied: arrival to resolution, the time the technician was actually on site.
Billing from `requested_at` would charge the customer for the travel their
three-hour arrival commitment already covers. A call-out with no recorded
arrival is reported rather than priced, because the alternative would be to
guess at travel time.

### 14. Which plan version prices a call-out

The rate is a term of the package and packages are versioned, so a call-out
raised under one version and resolved under another has two candidate rates.
The documents name neither.

Applied: the version in force when the call-out was **raised**. An emergency
rung in on the thirtieth belongs to the terms the customer had when they rang,
and a plan change landing before the technician finishes must not reprice it.
It also makes a catch-up run months later reach the same figure as a run the
same week, which is the property that lets billing be repeated at all.

### 15. A site that is not active is neither scheduled nor billed

`sites.status` is `active | frozen | cancelled` and `PATCH /sites/:id` may set
it, but no document says what a *frozen site* means for money. A frozen *plan*
is defined — half price, two guaranteed visits — and is a plan version on a site
that stays `active`. The site status is a separate, undefined switch.

Applied: the visit generator and the billing run both take only `active`
sites, so marking a site `frozen` suspends its service and its invoices
together, and a frozen plan on an active site bills at its reduced price as
intended. This is the conservative reading: an invoice that should not have
been issued needs a credit note to undo, while a month that was not billed can
be billed by the next run at the terms it started on. The review of the
product-completion delta recorded this as a question rather than a defect, and
it is listed under the open questions below.

### 16. The permission matrix has no import row for leads

`PERMISSION_MATRIX.md` grants `leads (C)` to `owner_admin` and `office_staff`
and names no import action, and `DECISIONS.md` §20 puts a one-time import from
the temporary CRM in front of the Staging cutover. An import is a lead creation
many times over, so it consults the create row. The owner then confined the
import to `owner_admin` (instruction of 2026-09-14), and that is enforced as a
second check after the matrix rather than as a new matrix row: the matrix is a
frozen document, and the narrowing is the owner's, recorded here so it is not
mistaken for the matrix's own reading. The run history is read under the same
two checks.

### 17. "Work that finished and was not billed", on the owner's home

The owner's home (instruction of 2026-09-27, evening) lists "עבודה שהסתיימה ולא
חויבה" and opens "the charge". No document defines it, and unbilled work has
no charge to open yet.

Applied: what the billing run (`billing-service.ts`) would bill and has not — a
resolved emergency call with no charge, an overage past management review, an
accepted quote that has a site, an approved surcharge — plus a resolved call
closed without a departure, which is billed only after management decides
(`DECISIONS.md` §39). Left out, as the run leaves them out: a waived call, a
call the run would price at zero, an overage inside the tolerance, a quote still
owned by a lead, and the month's subscription, which is billed in advance (§2)
and is not finished work. A row opens the call when the call lacks the times a
charge is priced from, and otherwise the billing run with the site chosen,
since that is where the charge is issued. `server-core/src/owner-attention.ts`.

### 18. "A customer late in paying", on the owner's home

The same list names "לקוח באיחור בתשלום". No document sets a due date: a charge
is unpaid or paid (`STATE_MACHINES.md` §6), nothing more.

Applied: a customer is late when a charge issued `PAYMENT_LATE_AFTER_DAYS` (30)
days ago or earlier is still unpaid after the credits tied to it, and the
customer's whole open balance (`ERD.md` §8's formula, the one the credit
ceiling reads) is above zero — a general credit that covers the debt leaves
nobody late. The amount shown is the overdue part, never more than the open
balance. Thirty days is a placeholder for the owner's own term, in one constant
(`server-core/src/owner-attention.ts`) and returned by the API so the screen
names it.

---

## Endpoints added under the additive rule

`API_CONTRACTS.md` section 4 calls itself high-level rather than exhaustive,
and section 7 permits new endpoints inside `v1`. Two exist that section 4 does
not list:

**`GET /me`** returns the actor and tenant context section 3 already has the
middleware resolving before every handler. It adds nothing to the system; it
lets a client see the answer the server computed. Without it an app cannot know
whether its token belongs to a technician or a customer, and a technician
cannot ask for their own day. No authorization row is consulted: the matrix
governs business resources, and your own name is not one of them.

**`GET /employees`** is the staff list behind the assignment form, and is the
existing `employees (R)` row and nothing wider.

**`GET /visits/:id`** is one visit with its tickets nested. Section 4 lists the
visit list and the technician day but no single-visit read, and a technician
arriving at a site has a visit id and nothing else.

**`GET /tickets/:id/attachments/:attachmentId/url`** issues the short-lived
signed link that section 4's `POST .../attachments` implies but does not name.
Objects are private, so without it an uploaded photo could never be looked at.

**`POST /scheduling/generate`** moves the rolling six-month window along. Doc 2
section 11 calls for the job; section 4 has no endpoint for invoking one.
Authorized as `site_plans` / create, which is the same row that permits
changing a plan in the first place — generating a site's visits is the schedule
half of applying one, not a new permission.

**`POST /billing/run`** issues the charges. `STATE_MACHINES.md` section 6 has a
charge created "from plan billing cycle, approved overage, resolved SOS, or
accepted quote" and Doc 2 section 11 requires critical jobs to be idempotent,
but section 4 names no endpoint to invoke one. Authorized as `charges` /
create.

**The expense endpoints.** Section 4 names `POST /api/v1/expenses` and
`POST /api/v1/expenses/import` and nothing else, so reading them, listing
categories, and the four stages the import flow needs are additive:
`GET /expenses`, `GET /expenses/totals`, the `/expense-categories` trio, and
`/expenses/import/:id/parse`, `/preview`, `/confirm` plus the batch reads. Each
stage is a separate call because Doc 2 section 12 makes each a separate stage
with a human decision in the middle.

**`GET /financial-dashboard`** serves the matrix row that grants one. Section 4
names no endpoint for it.

**`PATCH /employees/:id`.** The `employees` (C/U) row, which the matrix
annotates "includes role changes". A role, an account status and the
tenant-boundary override, each audited separately, and none of the three
appliable to yourself.

**`GET /customer-users` and `PATCH /customer-users/:id`.** Two matrix rows meet
on one endpoint and stay distinct: Argaman holds `customer_users` / manage and
disables an account; an account owner holds `customer_user_site_access` /
manage and decides which branches a colleague sees. The narrower reading of the
second is deliberate — the customer-side matrix names the site access resource
and nothing else, so an account owner cannot disable a colleague, and a
customer who needs one disabled telephones the office.

**The checklist endpoints.** `GET`/`POST /checklist-templates`,
`PATCH /checklist-templates/:id`, and `GET`/`POST /visits/:id/checklists`.
`ERD.md` section 9 puts preventive maintenance in MVP scope and the matrix has
the template rows; section 4 of the contracts names no endpoint for either.
Filling one in is authorized as `visits` / `update_status` — writing down what
was checked is part of doing the visit, and a permission of its own would be
one no document describes. Reading a filled checklist is authorized as
`maintenance_checklist_templates` / read rather than as a visit read, because a
customer holds the visit row and a checklist is staff-only, exactly as the RLS
policy has it.

**`GET` and `POST /sites/:id/internal-notes`, and `GET /audit-log`.** Three more
matrix rows with no endpoint in section 4. A note is staff-only twice over —
no customer role appears in the row, so default-deny refuses one before the
RLS policy is consulted. The audit log has no write endpoint and never will:
every entry is written by the operation it describes, and the table refuses
UPDATE and DELETE at the grant level.

**`GET /quotes`, `GET /quotes/:id` and `POST /quotes/:id/approve`.** Section 4
names creation and recording the outcome. Reading is required by the matrix's
own `quotes (R)` row, and the approval is required by its
`approve_non_standard` row: the table refuses to close a non-standard quote
without `management_approved_by`, so there has to be a way to set it. Recording
the outcome consults the same create row the quote was opened with — section 5
of `STATE_MACHINES.md` has the outcome "recorded by any authorized staff
member", which is exactly the two roles holding those rows, so reusing the row
adds no permission where inventing one would.

**`GET /sos`, `GET /sos/:id`, `PATCH /sos/:id/status` and `POST /sos/:id/arrived`.**
Section 4 lists creation, claim and escalation. Reading is required by the
matrix's own `sos_requests (R)` row; `en_route` and `resolved` are transitions
`STATE_MACHINES.md` section 3 defines with no endpoint to reach them, and are
authorized under `claim` because working a call you have taken is the same
authority as taking it. Arrival is not a state at all — section 3 has none —
but `technician_arrived_at` is what the three-hour SLA is measured against and
nothing else could set it, so it is a timestamp action rather than a
transition.

**`POST /lead-imports`, `GET /lead-imports`, `GET /lead-imports/:id` and
`POST /lead-imports/:id/confirm`.** The one-time import from the temporary CRM
(`docs/TEMP_CRM_IMPORT_CONTRACT.md`). Two steps with a person between them, the
same shape as the expense import: a preview that records the run and writes
nothing, and a confirmation that plans the stored files again inside one
transaction and writes all or nothing. Authorized as `leads` / create and
confined to `owner_admin` — interpretation 16.

---

## Finance, and the one thing it still cannot price

Charges are issued by a billing run that is safe to repeat, read back with the
snapshot they froze, settled in full or not at all, and offset by credit notes.
Expenses are recorded by hand or imported through the mandatory flow. The
dashboard reports the one formula the documents define.

**The month billed is the month in progress: billing is in advance.** A run on
the first of October issues October's subscription charges, against the plan
version in force on the first of October. Two consequences worth stating,
because somebody will rely on both: an issued charge is never rewritten — the
ledger is append-only and a unique index per source per period makes a rerun a
no-op — and a plan that changes on the tenth does not change that month's
charge, because the thirty-day notice already put the new terms in a month
whose invoice has not been issued. `advanceBillingPeriodFor` names the decision;
`previousBillingPeriod` is kept beside it so the choice is legible rather than
buried.

**SOS call-outs are billed at the package's own rate, in proportion to the
time on site.** The rate is a term of the customer's plan — three are in use,
400, 300 and 200 ILS an hour — so it is read from the plan version in force
when the call-out was **raised** and frozen into the charge snapshot beside
every other term. A February call-out billed in March is priced at February's
package.

Proportional means proportional: ninety minutes on the 200 package is 300.
There is no rounding up to the next hour and no minimum charge, and the
arithmetic runs in minor units with bigint, so `rate × minutes ÷ 60` never
passes through a float.

Two cases are reported rather than priced, and both are gaps in what was
recorded rather than free work: a call-out with no arrival time, and one whose
package carries no emergency rate at all.

**The Excel import reads `.xlsx` and CSV, not the legacy `.xls`.** The old
binary format is a different file structure entirely and needs a library that
is not available here. The bucket's MIME allow-list lets one through, so the
parser refuses it by name with a message telling the uploader to re-save —
rather than reading it as garbage.

---

## Notifications, and the channels that cannot send

Doc 2 section 10 keeps the business event apart from its delivery, and the
split holds all the way through: an operation records what happened and queues
one delivery row per recipient per channel inside its own transaction, and a
worker moves those rows afterwards. Nothing in the worker has an opinion about
who should be told what. A change of mind about recipients belongs where the
row is written.

**The retry numbers are an implementation choice.** Section 19.13 requires a
timeout, backoff, deduplication and behaviour when a provider is down, and
names no figure for any of them. Five attempts, a minute climbing to an hour, a
ten-second send timeout, a five-minute claim lease and three consecutive
failures before a channel is left for the next run — all of it lives in one
pure module so that changing a number is a visible decision rather than an edit
buried in a worker. The notifications this system sends are operational: "a
technician is on the way" is worth retrying for an hour and worthless the next
morning.

**Delivery is at-least-once, deduplicated at the provider.** A crash between
the send and the record leaves a row that will be sent again, which is the
honest guarantee of anything that talks to a network. The adapter is handed the
delivery id to pass as the provider's own idempotency key, and the unique index
on `(channel, provider_message_id)` says the same thing at the database.

**Only the in-app channel can actually send.** It needs no provider: the row
the inbox reads is the delivery. WhatsApp, push, SMS and email have the port
and the worker around them and no adapter registered, because nothing here
holds a credential for any of them. Those deliveries stay `pending` and are
counted in every run's summary rather than being marked failed — nothing was
attempted, so calling it a failure would be untrue and would spend the attempts
of a message that can still be sent once the channel is configured.

**Push now has somewhere to send to.** `device_tokens` is a server-owned
registry: RLS on with no policy at all and no grant to `authenticated`, so no
client reads it, not even the owner of the row. A token is unique, so
re-registering one that belonged to somebody else moves it — which is what stops
a handset that changed hands delivering the previous person's notifications to
the next. The worker reads the registry at send time rather than storing it on
the delivery row, so a device registered between a message being queued and sent
is included and a revoked one is not. Disabling an account revokes its devices
in the same transaction as the status change, which closes the one gap push
would otherwise leave: every other route in is already shut on the next request,
but a queued push reaches a lock screen without going through either layer.

What is still missing is the client half — obtaining a token from the operating
system — which needs `expo-notifications`, an Expo project id and a provider
credential. All three arrive with Staging.

**The job is not an API endpoint.** `POST /jobs/notifications/dispatch` on the
Edge Function authenticates as the platform rather than as a person, because
flushing a delivery queue is not a business action anybody takes and giving a
role permission to do it would invent a permission the documents do not
describe.

---

## The Admin interface, and what it refuses to do

The screens are written in one vocabulary — `components/ui.tsx` — and no screen
writes a Tailwind class of its own. The Argaman design system has not been
decided; when it is, that one file changes and the fifteen areas composing it do
not. Hebrew wordings for every enumerated value live in one place too, so a
status reads the same on a list, on a detail page and in the audit trail.

**No client components.** There is no `use client` anywhere in the interface.
The session is an httpOnly cookie and the access token never reaches the
browser, so a write is a form post to a server action and a refusal comes back
as a redirect carrying the API’s own error code, which the screen turns into
words. That is why the codes are frozen and the messages are not.

**The state machines are not repeated.** A status form offers every status and
lets the server refuse the illegal move. A second copy of the rules in the
interface would drift, and a person would eventually trust the copy.

**Money never becomes a number.** Amounts are decimal strings from the field to
the API and back to the screen, grouped for display by string surgery. Nothing
in the interface adds, halves or rounds a price — including the freeze default,
which is left blank so the server computes it.

**Role gating is courtesy, not enforcement.** The navigation and the action
forms are filtered by the signed-in role so the office is not shown buttons that
always fail. The matrix still decides, at the API and again in the database.

**Absences are stated.** Where an endpoint does not exist the screen says so and
why, rather than offering a control that would refuse. Two of those notices are
gone as of the CRM pass — creating a member of staff and resetting a password
are both real operations now, behind the identity boundary — and the customer's
own digital approval of an overage stays where it belongs, in the customer app.
The rule still holds for a figure nobody defined: the finance screen shows the
formula the documents give and no margin, trend or forecast, and the CRM
dashboard shows counts and no score.

**The Excel upload is real.** The file posts to a server action which forwards
the bytes to the object store with the short-lived URL the API issued, so the
browser never holds a credential that can write to the bucket. Where no object
store is configured the batch row still exists and the screen says the file was
not placed.

---

## The customer app, and the line it holds

Ten screens over the same API the office uses, with one difference that shapes
all of them: a customer sees their own sites and nothing else, and that is the
server's doing rather than a filter written here.

**The approval is the only thing that costs money.** It asks
`evaluateOverageTransition` — the rule the server runs before it writes the
approval — instead of restating who may approve spend. The decision carries the
version it was made against, so an answer the office already recorded by
telephone refuses it and hands back the current record. Approving and rejecting
hold separate idempotency keys, because a retry must replay the same decision
and never convert one into the other.

**The two roles differ over money and nothing else.** A `site_employee` opens
tickets, raises emergencies and reads the calendar. Finance, the plan, the
approval queue and the colleague list are the account owner's, and where one of
them would be, the screen names the person who can help instead of showing an
empty list. The gate is courtesy: the API refuses these to a site employee, and
so does RLS.

**No offline layer, deliberately.** `OFFLINE_SYNC_SPEC.md` scopes offline to the
technician app, and every one of its exclusions — live SOS state, an approval
needing a live notification — is most of what this app does. A failed request
says the connection failed and offers to try again; nothing is cached and
nothing is queued, so no figure on this app is ever older than the request that
fetched it.

**Nothing is added up on the device.** The balance is the server's figure, and
totalling the page here would produce a second number that disagrees with it as
soon as the list paginates or a credit note exists. Business dates are split
rather than parsed, so a March invoice never reads as February.

**Absences are stated.** No payment is recorded, no visit is cancelled, no
emergency is closed and no colleague is created, disabled or given a new
password from this app — each because the authority belongs elsewhere or the
endpoint does not exist. Every one of those places says so.

---

## Hardening, and what it found

Phase 16 is the checklist's required-before-production work. Five documents came
out of it — `THREAT_MODEL.md`, `OPERATIONS.md`, `RELEASE.md`, `PERFORMANCE.md`
and `PRODUCTION_READINESS.md` — and four things in the code changed.

**Throttling that actually holds.** Checklist section 8 asks for per-user limits
inside the API on sensitive endpoints. The counters are in the database rather
than in memory, because Edge Functions are short-lived and many run at once: a
counter in an instance's memory limits one instance for as long as it happens to
live, which under the load a limit exists for is indistinguishable from no limit.
Per actor rather than per IP, and on named endpoints rather than everything,
because each limited request costs a write and an ordinary read should not pay
for one.

**Failures that somebody can see.** Every scheduled run writes a row before it
starts and again when it ends, so a crash leaves one that never finished — which
is the signal, since a quiet working night and a dead job look identical in a
log. Two `ops_` views answer the questions an operator actually asks. Only
server-side faults are reported to Sentry; a reporter that receives every refused
permission is a reporter somebody mutes.

**Two rules moved from discipline to enforcement.** The `/api/v1` promise is now
a committed fixture that a test compares against, so a removed route or error
code fails the build. The secret rules are now a test too: templates carry names
only, nothing points off the developer's machine, and the service role key is
read by nothing in the two application shells.

**Three gaps the audit found, and closed.** The Admin interface had sign-in and
no sign-out, which on a shared office computer is a session that ends when
somebody clears their cookies. "Logout all devices" was listed in the checklist
as a decided mechanism and existed nowhere. And the technician app could never
sign out at all, which meant the offline wipe that
`OFFLINE_SYNC_SPEC.md` section 7 requires was unreachable code.

**What the audit did not close** is in `PRODUCTION_READINESS.md`, which walks the
checklist line by line and ends with two verdicts: ready for Staging, not ready
for Production. The reason is not a defect. Nothing in this system has ever run
outside a local machine — no hosted project, no browser, no device — and that is
the whole of the verification rather than a caveat on it.

---

## Deliberately not computed

Two numbers the system does not invent, because inventing them would put a
figure in front of a customer that nobody chose.

**The overage cost.** The technician estimates the extra time and its cost, and
that is the figure the customer approves. No hourly rate is stored anywhere in
the schema. The approval snapshot records the rate implied by the quote, so the
snapshot can never disagree with what the customer saw.

**An SOS compensation amount.** There is none. A late arrival from the fourth
hour onward earns the customer no compensation: it raises the late-arrival flag
(`compensation_due`, which keeps its name) on the call and its charge, which
only tells management and never reduces the charge (the owner's decision,
`DECISIONS.md` §38).

**Anything about a lead beyond counting it.** The CRM dashboard reports counts
of rows that exist. There is no lead score, no probability, no forecast and no
projected revenue, because each would be a claim about the future dressed as a
measurement and nobody has decided how this business would make one.

---

## CRM, and the two things it refused to duplicate

Built after the freeze, because the checklist confirmed the area and no other
document gave it a table. Two decisions shape the whole module and both are
about **not** creating a second copy of something.

**There is one customer store.** A lead is the record of a conversation before
the relationship exists. The moment it exists, `customers`, `sites` and
`customer_users` own it — the same tables everything operational already reads —
and the lead keeps a pointer to what it became. Nothing in CRM shadows a
customer, and no screen has to ask which copy is current.

**Winning is not converting.** `stage = 'won'` records that a deal was agreed
and creates nothing. Conversion is a separate endpoint and a separate screen,
available only on a won lead, idempotent by explicit check and by a unique index
on `converted_site_id`, and transactional over the customer, the site, the
lead's pointer and the lead's quotes together. Called three times it produces
one site. Nothing external is called from inside it, which is why inviting the
new customer's contact is deliberately the next screen rather than part of the
same transaction.

The quote mismatch is stated rather than hidden. The existing quote model was
anchored to `site_id NOT NULL` and a lead has no site, so `site_id` became
nullable beside a new `lead_id`, with **at least one** required rather than
exactly one — a converted lead's quote legitimately carries both, which is what
makes it billable and traceable at the same time. Every quote rule is untouched:
standard versus non-standard, management approval before closing, the deal being
closed outside the system, and the outcome machine. `docs/API_CONTRACTS.md`
section 8 records the widening and the three reasons it is safe inside `v1`.

The interface is measured in interactions. A stage move is one click, a
follow-up is one click for the three dates it usually is, and calling and
messaging are plain `tel:` and `wa.me` links — because the operating system
already knows how to open them, and anything cleverer would need a client bundle
to do what the browser does for free.

---

## The review of the product-completion delta, and what it changed

After phase 17 an independent, read-only review went over everything committed
since the last verified baseline — CRM, lead quotes, the unassigned SOS route,
the push registry, the identity boundary, advance billing and SOS pricing —
along five dimensions: authorization and tenant isolation, data integrity and
races, business-rule consistency, `/api/v1` compatibility, and security. It
found no Critical and no High issue: no cross-tenant path, no role escalation,
no double conversion, no duplicate invoice, no service-role exposure. It found
seven things worth fixing, and each was an implementation defect rather than a
decision the business had not made. All seven are fixed and tested.

**Money (Medium).** The SOS late-arrival flag was read off the request and
dropped, although `STATE_MACHINES.md` section 3 puts it on the eventual
charge; it now travels in the charge snapshot and in the run's report, as a
flag and never an amount. And the run accepted any `period_start`, so a future
month could be invoiced against a plan version still open to change under the
thirty-day notice; a period after the month in progress is now refused, and
earlier months remain a catch-up run.

**Identity (Medium and Low).** `setUserDisabled` was defined on the port and
implemented by the Supabase adapter and called by nothing, so disabling an
account left the token valid at the provider. It is applied after the status
change commits, best-effort, through a log hook the router now hands every
handler — a provider outage is logged with the request id and never undoes a
disablement. Inviting a customer user silently dropped a site belonging to
another customer and said "invited"; it is refused before any e-mail goes out,
as the access endpoint already did. Inviting an address that already signs in
for a different customer answered with that customer's record; it is a
conflict. The cross-kind address check now runs in both directions.

**Journal, registry and throttling (Low).** A hand-routed emergency wrote
itself into the escalation journal as `created`; it is its own `assigned`
event, appended to the enum by an additive migration. The audit entry for a
push token changing hands named only the new owner; it names both. The four
identity operations send e-mail on the system's behalf and were unthrottled;
they share one allowance, and lead creation and conversion gain a load limit.

**CRM (Low).** A closed lead kept reporting its old follow-up as overdue while
every list and count already excluded it; the record now agrees. The Admin
follow-up form could submit an empty date, which the API reads as "done"; it is
refused. A lead quote's Admin page titled itself with a null site name.

**Found and left as it is, with the reason.** A resolved call-out with no
recorded arrival is reported by every run until an arrival is recorded — that
is the correct outcome, and the noise is the point. `GET /health` states the
environment and release without authentication, which `OPERATIONS.md` section
4.4 chose deliberately for an uptime monitor. A lead may be assigned to any
active employee, including a technician who cannot read leads; whether the
assignee must hold the CRM row is a product question, not a defect. And the
frozen-site reading is interpretation 14 above.

---

## Open questions

Every one of these is a place where the frozen documents are silent and the code
would otherwise have to guess. `docs/PRODUCTION_READINESS.md` sorts them by what
they block; this section says what each one is.

**Alerting.** Nothing watches the signals. Every failure is emitted — a
structured log line, a Sentry report for anything server-side, a `job_runs` row
for every scheduled invocation, and two `ops_` views for the dead-letter
questions — and no alert is configured against any of it, because there is no
Supabase project to configure one in. `docs/OPERATIONS.md` section 4.3 lists the
four to set up on the first Staging deploy, in order. Until then the first notice
of an outage is somebody telephoning.

**End-to-end tests for the Admin interface.** `PRE_IMPLEMENTATION_CHECKLIST.md`
names Playwright for this, and the browsers it drives cannot be downloaded in
this environment. What is covered instead: the interface compiles under the
same strict TypeScript as the rest of the repository, every screen reads
through the typed client so a changed response shape is a compile error, and
the two pieces of real logic in it — the value formatters and the checklist item
parser — have unit tests. The screens themselves are unexercised until a
browser is available.

**Device testing for the mobile app.** It has never been run on a handset
or a simulator here: Expo needs a device or an emulator image, and neither is
available in this environment. The same substitutes apply — strict TypeScript,
the typed client, and unit tests over every piece of logic that is not
rendering — and the same gap remains. What specifically wants a real device on
the customer side: the signed photo links rendering inside `Image`, the
Hebrew right-to-left layout at a phone's width, and the session surviving a
backgrounded app whose token refresh timer was suspended.

**Photographs on a customer's ticket.** The customer portal shows the
technician's, and cannot add one. The upload path needs `expo-file-system` and
`expo-image-manipulator`, which the one app now carries for the field surface,
and the frozen scope makes a photograph mandatory on completing work rather
than on reporting a fault. Reusing the existing pipeline from a portal screen
is the whole of the work if the business wants it.

**Credentials for WhatsApp, push, SMS and email.** Blocked locally and
deliberately: `PRE_IMPLEMENTATION_CHECKLIST.md` section 4 and Doc 2 section
19.7 forbid provider keys in the repository, and none is available to this
environment. The port, the worker, the retry policy and the failure handling
are built and tested against adapters that record what they were asked to send;
registering a channel is one entry in the adapter map in the Edge Function and
changes nothing else. Until then those deliveries wait rather than being marked
sent.

**Registering a push token from the app itself.** The server half is built:
`device_tokens` is a real table, the API registers, lists and revokes, the
delivery worker hands a push adapter the devices a recipient can be reached on,
and disabling an account revokes them in the same transaction. What is missing
is the client half — obtaining the token from the operating system, which needs
`expo-notifications`, an Expo project id and a provider credential, all three of
which are deferred until Staging by the same rule that defers the other
channels. Until then a push delivery waits, exactly as WhatsApp does.

---

## Local development notes

The integration and permission suites need a real PostgreSQL. They use
`TEST_DATABASE_URL` or `SUPABASE_DB_URL` when either is set, which is how CI
runs them against local Supabase started by the Supabase CLI. With neither set
they start a throwaway PostgreSQL 17 of their own, so the suites still run on a
machine without Docker; `tests/fixtures/supabase-bootstrap.sql` recreates the
`auth` schema the Supabase services would otherwise provide. Both paths use the
real RLS engine.

Test files run one at a time, because the database-backed suites truncate
between cases.

**What the suite does not reach.** Supabase Storage has no offline stand-in and
cannot run without Docker, so the storage port is recorded rather than
contacted. Everything this system decides about an attachment is still
exercised for real — the permission check, the ticket lookup, the upload state,
the key derived server-side, and the refusal to link to bytes that never
arrived. What is unproven locally is whether Supabase returns a working URL for
a key, which is Supabase's behaviour rather than this system's, and which the
CI path against a real project does cover.
