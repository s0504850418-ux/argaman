# ARGAMAN — API Contracts (Pre-Implementation)

Status: FINAL FOR IMPLEMENTATION

Purpose: define the shared "language" between the client surfaces (the web application's staff screens and customer portal; the mobile app's field, portal and staff surfaces) and the backend, so all of them are built against one agreed contract instead of improvised per-screen shapes.

## 1. General principles

- All business-logic-sensitive operations (pricing, overage, SOS, approvals, notifications, imports) go through the server-side API layer — not direct Supabase table access from the client (per Doc 2 §14).
- Simple, non-sensitive reads may go directly through Supabase + RLS where appropriate (e.g. a technician fetching their own day's visits).
- All endpoints versioned under `/api/v1/...` from day one — enables backward compatibility once mobile apps are in the field with staggered update adoption (per Doc 2 §19.14). A breaking change requires a new version path, not a silent change to `v1`.

## 2. Standard response envelope

Every API response — success or failure — uses one consistent shape (per Gap Analysis §21):

```json
// success
{
  "success": true,
  "data": { ... },
  "meta": { "request_id": "uuid" }
}

// failure
{
  "success": false,
  "error": {
    "code": "OVERAGE_APPROVAL_TIMEOUT",
    "message": "Human-readable message, safe to show to end users",
    "field": "optional_field_name_if_validation_error"
  },
  "meta": { "request_id": "uuid" }
}
```

- `error.code` is a stable machine-readable string (UPPER_SNAKE_CASE), never changes across versions once shipped — clients may branch on it.
- `request_id` ties the response to a server-side log entry (correlation ID, per Doc 2 §19.12 Observability).
- Never include stack traces, internal exceptions, or secrets in any error response.

## 3. Authentication

- All requests (except login/reset) carry a Supabase-issued JWT in the `Authorization: Bearer <token>` header.
- Server-side middleware resolves the JWT to an `actor` (either `employee` or `customer_user`) and attaches `tenant_context` (site_id or list of accessible site_ids) to the request before any handler runs — this is the enforcement point that backs up RLS, not a replacement for it.

## 4. Endpoint groups (high-level — not exhaustive param-level spec, defines shape/ownership per resource)

### Auth
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/forgot-password`
- `POST /api/v1/auth/reset-password`
- `POST /api/v1/auth/logout-all-devices` (per session-security requirement, Doc 2 §19.2)
- `GET /api/v1/me` — who is signed in, as the server resolved it. For an employee it now also carries `show_demo_data` (added 2026-09-27, `DECISIONS.md` §42) and `must_change_password` (added 2026-09-29, round 2b, `DECISIONS.md` §8: true while the account still holds a management-issued initial password, and both clients then open nothing but the choose-a-new-password screen)
- `PATCH /api/v1/me/preferences` (added 2026-09-27, §42; extended 2026-09-29, round 2b, §8 — additive) — the signed-in **employee**'s own account state; a customer user is refused (`ROLE_NOT_PERMITTED`). Body carries either or both of two optional fields (an empty body is `VALIDATION_FAILED`): `show_demo_data: boolean` — the "הצג נתוני הדגמה" switch. Off, every list, count and summary this employee reads leaves rows with `is_demo` out; reads by id, the audit log, the inbox and per-customer balances are not filtered. Not a permission: nothing is refused, only left out of lists. `password_was_changed: true` — sent right after the client changed the password with the person's own Supabase session on the forced first-sign-in screen; clears `must_change_password`. Only `true` exists: no request can raise the flag — only management's initial-password operations do — and no password travels on this call. Returns `{ show_demo_data, must_change_password }`

### Sites / Customers (admin + customer-portal shared resource, different scopes)
- `GET /api/v1/sites` (admin: all in tenant scope; customer: sites the logged-in customer_user has access to)
- `GET /api/v1/sites/:id`
- `PATCH /api/v1/sites/:id` (admin only — opens as Modal per UX decision, not inline)
- Round 2a additions, 2026-09-29 (all additive under §7):
  - Every site read (`GET /sites`, `GET /sites/:id`, the sites of `GET /customers/:id`) also carries `contact_name` and `contact_phone`; for staff also `default_technician_id`, `default_technician_name` and `default_technician_active` ("טכנאי קבוע"). `PATCH /sites/:id` accepts the same three (absent = unchanged, null = none): the office may set them under the non-financial allow-list. Changing the regular technician moves the future visits the system had given the previous one (`assigned_by_employee_id` null, the only one on the visit) to the new one, audits each withdrawal as `visit.unassigned`, and gives the new one every future visit nobody holds; a visit the office assigned by hand is left alone. The regular technician must be an active technician or senior technician (`VALIDATION_FAILED` otherwise). The daily roll and every plan change give each generated visit to the site's regular technician.
  - `POST /sites` also takes `contact_name`, `contact_phone`, `default_technician_id` and `plan` — the site's first plan (`initialPlanSchema`: the plan terms, `valid_from`, and a required `pattern`), created in the same transaction under `site_plans` (C), with its visits generated at once; the answer adds `plan` and `visits_created`. Adding a site to an archived customer is `CONFLICT`.
  - `PATCH /customers/:id` also takes `archived` (true, with a required `archive_reason`; false restores) — `sites` (D), `owner_admin` only (`ROLE_NOT_PERMITTED` otherwise). Archiving moves the customer and its sites to `cancelled` and cancels their future scheduled visits with the reason; restoring moves them back to `active` and regenerates the visits in the same transaction; archiving twice or restoring a customer that is not archived is `CONFLICT`. The answer adds `sites_cancelled` / `visits_cancelled` or `sites_restored` / `visits_created`. No path generates visits for a cancelled site. Customer reads add `archived_at`, `archived_reason`, `archived_by_name` (a customer user receives the date only); `GET /customers?status=cancelled` is the "בארכיון" list.
- `GET /api/v1/service-areas` (added 2026-09-27 under §7, owner instruction part E: the choices of the "אזור שירות" list — the distinct areas already written on sites and, for a caller who may read leads, on leads; one spelling each, in Hebrew alphabetical order, as `items: [{ name }]`. Read under `sites` (R) with the same scoping as `GET /sites`; a technician is refused. A closed vocabulary, not paged. Every write of `service_area` — `POST /sites`, `PATCH /sites/:id`, `POST /leads`, `PATCH /leads/:id`, `POST /leads/:id/convert` and the lead import — trims it, collapses inner whitespace, and stores the spelling already in use when the value matches an existing area ignoring case and spacing)

- Fix-run addition, 2026-10-01 (finding 1, additive): the customer carries the BUSINESS OWNER — `owner_contact_name` / `owner_contact_phone` (columns on `customers`, migration `20261001100000`). `POST /sites` and `POST /leads/:id/convert` take them (written only when a NEW customer is created; conversion falls back to the lead's own contact), `PATCH /customers/:id` edits them, and every customer/site/visit read that already carried the site contact now also carries the owner pair — the technician's `GET /technicians/:id/day` included, as the labelled fallback contact of a site without one. `POST /sites` `name` and conversion `site_name` became optional: empty, the FIRST branch takes the business's name; a second nameless branch is `VALIDATION_FAILED`. Nothing widens: each field rides a read its caller already had.

### Plans
- `GET /api/v1/sites/:id/plan` (current + history — versioned reads)
- `POST /api/v1/sites/:id/plan/change` (server-side enforces: upgrade-only, 30-day notice, versioning insert — never a raw UPDATE)
- `POST /api/v1/sites/:id/plan/freeze`
- `GET /api/v1/plan-templates` · `POST /api/v1/plan-templates` · `PATCH /api/v1/plan-templates/:id` — the price list a site plan is filled in from (added 2026-09-24, `DECISIONS.md` §29). Read under `site_plans` (R), written under `site_plans` (C) narrowed to `owner_admin`; no matrix row added. Edited in place (a site plan snapshots its terms) and audited as `plan_template.created` / `plan_template.updated`; retired with `is_active: false`, never deleted. A closed vocabulary, unpaginated by review. Round 2c addition, 2026-09-30 (additive): each `GET /plan-templates` item also carries `linked_site_count` — the number of sites whose plan **in force today** (the version-in-effect rule, business date in `Asia/Jerusalem`) has `based_on_template_id` pointing at the template.
- Round 2c addition, 2026-09-30 (additive, staff only): `GET /api/v1/sites` takes `plan_template_id` — a template's uuid, or the literal `custom` — filtering to sites whose plan in force today was made from that template (or, for `custom`, names no template). When the filter is used each row also carries `plan_matches_template: boolean | null` — display-only: whether the in-force plan's terms still equal the template's **current** terms (`visits_per_month`, `hours_per_visit`, `monthly_price`, `sos_hourly_rate`); null for `custom`. A customer caller sending the filter is refused (`ROLE_NOT_PERMITTED`) — which plan a site is on is `site_plans` territory. Guards on the route are otherwise unchanged.
- **The preventive-maintenance plan of a site** (added 2026-09-30, round 2d part 2; the matrix's own `site_maintenance_plans` rows — owner and office; never a technician on these routes, never a customer):
  - `GET /api/v1/maintenance-plan/labels` — every "other" label ever used on any site's plan, distinct and sorted: the reusable free types of the closed list (decision 3 — no types table; a label is reusable by existing). Read by the wizard, where the site does not exist yet. Same `site_maintenance_plans` (R) row.
  - `GET /api/v1/sites/:id/maintenance-plan` — every row of the site's plan, active first, each with `next_due` (the next anchored target after the last completion), `due_now` (what the row asks for today, with its overdue flag, or null) and `last_completed`. Unpaginated by design: a site's plan is a short closed list.
  - `POST /api/v1/sites/:id/maintenance-plan/rows` (idempotent) — body `{template_id? | equipment_label?, quantity >= 1, frequency_months in 1|2|3|6|12, anchor_date?}`. A template row takes the template's name as its label (the server writes it; the two never disagree); a row without a template must bring its own label — "אחר", which becomes reusable by existing. Absent `anchor_date`, the server anchors the row to the start of the site's plan in force (else the newest version's start, else today).
  - `PATCH /api/v1/sites/:id/maintenance-plan/rows/:rowId` — edit quantity/frequency/anchor (label only on template-less rows), optional `expected_version`, and `active: false|true` — removal is deactivation with `disabled_at`/by; nothing is ever deleted and every change is audited (`maintenance_plan.row_*`).
  - **What a visit asks for** rides the visit payload (below), computed in `@argaman/business-rules`: due dates are `anchor + k*frequency` months, anchored with no drift; a row surfaces from the first visit at or past a due date and stays until marked; the latest elapsed cycle stands for missed ones; **a due at or before the row's last completed due counts as done** (owner condition 1, 2026-09-30) — editing a live row never resurrects a marked cycle.
  - **Marking rides the existing checklist write** `POST /visits/:id/checklists` (owner condition 10 — no new queue action): the body gains optional `plan_row_id` + `due_date`; with `completed: true` the server also inserts the row's completion (append-only `visit_maintenance_completions`, unique per `(plan_row_id, due_date)` — a second same-day visit's mark is an idempotent yes) in the same transaction, audited as `maintenance_plan.row_completed`, and answers with `maintenance_completion` beside the instance. `template_id` may now be **null** for exactly one case: an "other" row with no template (owner condition 2) — `results` must be empty, no instance is written, and the completion row is the record. A template row still pointing at a **retired** template opens through its plan row (the sanctioned exception; a bare write without the plan row is refused as before). A mark whose due is at or before the row's last completed due records nothing new and answers 200.
  - `POST /sites` and `POST /leads/:id/convert` take optional `maintenance_rows[]` (the wizard's step, decision 4): filled, the rows are created **in the same transaction**, anchored by default to the plan's `valid_from`; absent or empty, nothing changes.
- `GET /api/v1/maintenance-catalog` · `PATCH /api/v1/maintenance-catalog/tiers/:id` · `POST|PATCH /api/v1/maintenance-catalog/items[/:id]` · `POST|PATCH /api/v1/maintenance-catalog/surcharges[/:id]` · `POST|PATCH /api/v1/maintenance-catalog/sos-reasons[/:id]` — tiers A/B/C, their items, surcharges and SOS reasons (added 2026-09-24, `DECISIONS.md` §36). Read under `maintenance_catalog` (R) by every employee role — management also receives retired rows; written under `maintenance_catalog` (C/U), `owner_admin` only. Audited as `maintenance_catalog.created` / `maintenance_catalog.updated`. Charges nothing.

### Visits / Scheduling
- `GET /api/v1/visits?site_id=&from=&to=` (list/calendar views)
- `GET /api/v1/technicians/:id/day?date=` (technician's day view — offline-cacheable)
- `POST /api/v1/visits/:id/cancel` (enforces the 7-day and role-based rules from STATE_MACHINES.md)
- `POST /api/v1/visits/:id/assign` (assign/reassign technician(s) — office staff, senior tech, or management only)
- Round 2a additions, 2026-09-29 (additive): `GET /technicians/:id/day` carries each visit's `contact_name` and `contact_phone` (the site's); every visit read carries `customer_response` — the latest answer of the customer (`action`, `requested_date`, `note`, `responded_at`, `responded_by_name`) or null — and `GET /visits` takes `change_requested=true`: future scheduled visits whose latest answer is a change request (the office's list; a customer applying it sees only their own visits).
- Round 2b addition, 2026-09-29 (additive): `POST /api/v1/visits/:id/change-request/resolve` — body `{ note? }`; requires `Idempotency-Key`. `owner_admin` and `office_staff` only (`visits` (resolve change request); `ROLE_NOT_PERMITTED` otherwise, customers included). Marks the visit's open change request handled — "טופל". Refused with `INVALID_STATUS_TRANSITION` (409, "אין בביקור הזה בקשה פתוחה לשינוי מועד.") when the visit's latest customer answer is not an unresolved change request — never asked, confirmed since, or already marked. The answers table is frozen append-only, so the mark is its own append-only row (`visit_change_request_resolutions`: who, when, optional note), audited as `visit.change_request_resolved`; resolving moves no visit. A request counts as resolved when a resolution is newer than the latest `request_change` answer, so a NEW request after a resolution stands open again. Returns `{ id, visit_id, resolved_at, resolved_by_name, note }`. Every `customer_response` a visit read carries also carries `resolution` — `{ resolved_at, resolved_by_name, note }` or null — which is how the portal shows the customer "המשרד טיפל בבקשה" and how `change_requested=true`, the office board and the owner's attention list leave a handled request out.
- Round 2b addition, 2026-09-29 (additive, item 10): `GET /visits/:id` answers a staff caller with `assignments` — the visit's technicians as `[{ employee_id, full_name, phone, role_on_visit }]`, active assignments only, primary first, an empty array when nobody is assigned. Employee callers only: a customer's visit read carries no employee identity, as before. This is what the owner's visit and ticket screens dial ("התקשר ל<הטכנאי>") and how "שיבוץ טכנאי" is offered only on a visit nobody holds.
- Round 2d addition, 2026-09-30 (part 2, additive): `GET /technicians/:id/day` and the staff answer of `GET /visits/:id` carry `maintenance_due[]` — the preventive-maintenance rows whose anchored cycle reached the visit (`plan_row_id`, label, quantity, frequency, `due_date`, `overdue`, `template_id`) — and `maintenance_done[]` — the rows marked on it, with who, when, `found_defect` and the checklist instance when there is one. The day read stays the offline cache's one round trip; a customer's visit read carries neither.
- Round 2d addition, 2026-09-30 (item 1.2, additive, staff only): `GET /api/v1/visits` takes `technician_id` — an employee's uuid — narrowing to visits that employee actually holds a **live assignment** on (`visit_assignments`, withdrawn assignments excluded). This replaces the boards' former client-side filter over the site's regular technician. A technician's own scope still applies on top, so a technician filtering on a colleague receives an empty list. A customer caller sending the filter is refused (`ROLE_NOT_PERMITTED`) — assignment is hidden from customers on the single-visit read as well (round 2b item 10). Guards on the route are otherwise unchanged.
- Round 2c addition, 2026-09-30 (part ד.8, additive): `POST /api/v1/visits/:id/checklists` takes an optional `client_timestamp` (ISO instant — when the marks were made on the device), and every item entry written in a call is signed inside the stored results JSON with `marked_by_employee_id`, `marked_by_name` (the employee's `full_name` at write time) and `marked_at` — the device's `client_timestamp` when it is plausible (parses; at most ten minutes ahead of the server; at most thirty days old), the server clock otherwise. Merge semantics, versioning and `completed_*` are unchanged; entries written before the fields existed read back exactly as they were, and readers tolerate their absence.

### Customer portal (added 2026-09-29, round 2a item 8)
- `POST /api/v1/portal/visits/:id/respond` — body `{ action: "confirm" | "request_change", requested_date?, note? }`; requires `Idempotency-Key`. Customer roles only, both of them, on a site their access list reaches (`visits` (respond)). The visit must be scheduled and not in the past (`INVALID_STATUS_TRANSITION` otherwise). `request_change` only while the visit is at least seven days away (`VISIT_CHANGE_WINDOW_CLOSED`, 409, "לא ניתן לשנות ביקור בפחות משבוע — פנו למשרד"); `requested_date`, when given, is a future date. Records the answer (append-only `visit_customer_responses`) and audits `visit.customer_responded`; a change request moves nothing, appears on the owner's and the office's "needs attention" lists and sends management and the office an in-app notification (`visit_change_requested`). Returns the answer. A request leaves the lists when the office marks it handled (`POST /visits/:id/change-request/resolve`, round 2b item 8 — see Visits / Scheduling), when the visit is cancelled or done, when the customer confirms, or when its date passes.
- `GET /api/v1/portal/documents?cursor&limit&site_id` — the customer's documents, newest first, paged: `visit_report` (a completed visit of their sites), and for the account owner only `charge` and `payment` (the `charges` / `payments` (R) row; a site employee receives visit reports only). Each item: `kind`, `id`, `date`, `site_id`, `site_name`, `title`, and for money `amount` (and `charge_id` for a payment). There is no document file behind these: they are the records the portal already shows, listed together. Staff are refused (`ROLE_NOT_PERMITTED`).

### Tickets
- `POST /api/v1/tickets` (customer or technician creation — duplicate-detection check runs server-side before insert, per the double-click prevention rule). Technician creation, defined exactly (2026-09-30, round 2c part ד.6): a technician or senior technician may create a ticket **only for the site of a visit assigned to them that is currently `in_progress`**, and the ticket attaches to that visit (`tickets` (C on behalf), own-scope for both field roles). Creating for any other site, outside a running visit, or naming a different `visit_id` is refused with the standard authorization codes. Office and management creation is unchanged.
- `PATCH /api/v1/tickets/:id/status` (enforces STATE_MACHINES.md transitions server-side, rejects illegal transitions with `error.code = INVALID_STATUS_TRANSITION`). Closing as `done` requires evidence — an `after` attachment record **or** a non-empty `note` on the closing request (owner decision 2026-09-30, round 2c part ד.7; previously the photo alone); neither is `TICKET_PHOTO_REQUIRED`, enforced by the shared evaluator and by the database trigger, which accepts the note through the same-transaction `ticket_status_history` row.
- Round 2c addition, 2026-09-30 (part ד.6 continuation, additive): when a visit is completed, every ticket of it still `incomplete` whose creator is a technician or senior technician moves automatically — as a system act, in the completing transaction, with history and audit as usual — to the site's next **scheduled** visit (status back to `assigned_to_visit`, `incomplete_reason` kept). With no future scheduled visit it stays in the office-decision flow exactly as before; office- and customer-created tickets are never moved. The tickets nested in a visit read (`GET /visits/:id`, `GET /technicians/:id/day`) gain optional `carried_from_visit_id: string | null` — the visit the ticket was left unfinished on, derived from its status history — so the app can show "הועבר מביקור קודם".
- `POST /api/v1/tickets/:id/attachments`
- `POST /api/v1/tickets/:id/cancel` (customer self-cancel — server enforces the 1-day/16:00 cutoff, returns `error.code = CANCELLATION_WINDOW_CLOSED` if past it)
- Round 2d addition, 2026-09-30 (item 1.2, additive, staff only): `GET /api/v1/tickets` takes `technician_id` — an employee's uuid — narrowing to tickets riding a visit that employee actually holds a live assignment on (`tickets.visit_id` → `visit_assignments`; an unlinked open ticket matches nobody). Same rules as the visits filter: the technician's own scope applies on top, and a customer caller sending it is refused (`ROLE_NOT_PERMITTED`).

### The maintenance catalog at work (stage 2, `DECISIONS.md` §40)
- `GET /api/v1/sites/:id/quota?period` — the quota ledger for a business month: the plan's quota, the actual minutes of every completed visit, the balance. `site_plans` (R): management, the office, the account owner
- `PATCH /api/v1/tickets/:id/tier` — plans a ticket against a catalog tier (or clears it): the office and management (`tickets` create_on_behalf), a technician on their own ticket (`tickets` update_status). `POST /tickets` accepts `maintenance_tier_id` from staff. Tickets carry `maintenance_tier`, `actual_minutes`, and for staff `tier_gap_percent` / `tier_gap_flagged`; `GET /tickets/:id` adds `quota` (fits / approval_required) for those who read the plan and the technician on it. Moving to `in_progress` is refused with `QUOTA_APPROVAL_REQUIRED` when the tier's hour does not fit the quota left and no overage for the ticket is approved
- `GET|POST /api/v1/surcharge-applications`, `POST /api/v1/surcharge-applications/:id/customer-decision` (account owner, in the app), `POST /api/v1/surcharge-applications/:id/record-decision` (office: decision, channel, approver name), `POST /api/v1/surcharge-applications/:id/cancel` — a catalog surcharge on one ticket, visit or call, charged by the billing run (`surcharge`) only once approved; `time_overages` rows
- `POST /api/v1/lead-imports` returns `duplicate_of` / `duplicate_warning` when the same files were imported before; `POST /lead-imports/:id/confirm` then requires `confirm_duplicate: true` (`IMPORT_DUPLICATE_UNCONFIRMED` otherwise) and records who confirmed. The expense import does the same: `/expenses/import/:id/parse` and `/preview` return `duplicate_of` / `duplicate_warning`, and `/confirm` takes `confirm_duplicate`

### Contract terms
- `GET /api/v1/sites/:id/contract-terms` · `POST /api/v1/sites/:id/contract-terms` (added 2026-09-27, `DECISIONS.md` §37: a site's weekly service window, night coverage and agreed SOS rate, versioned by date — a new version closes the one in force and is never edited in place; an empty field means the price list or the default window, never zero; Friday is refused. `site_contract_terms` (R, C), owner_admin only, in the API and RLS)

### SOS

- Fix-run addition, 2026-10-01 (finding 4): the TREATMENT stage. `POST /api/v1/sos/:id/treatment` (idempotent; the handler's own "claim" authority, field roles) documents what was done on site after the arrival — `completed` with a required note, or not-completed with a required reason — into the append-only `sos_treatments` table (migration `20261001110000`). Every SOS read now carries the latest record: `treated_at`/`treatment_completed` for everyone, the words (`treatment_note`, `treatment_incomplete_reason`, `treated_by_name`) staff-only. Closing (`resolved`, not a closure-without-service) is refused without documentation: a treatment record, or the closing note itself. The recorded events, their times and the charge (arrival→departure) are untouched.
- `POST /api/v1/sos` (creation triggers the broadcast notification fan-out — WhatsApp + Push + In-App to technician, senior, management). A site with no visit history produces an **unassigned** request rather than a refusal, per the frozen decision recorded in `STATE_MACHINES.md` §3.
- `POST /api/v1/sos/:id/assign` (office/management/senior attach a technician to an unassigned or misrouted request — added with the same decision)
- `GET /api/v1/sos/arrival-commitment?site_id` (added 2026-09-27, `DECISIONS.md` §38: the commitment a call opened **now** at that site would get — `commitment_starts_at`, `arrival_target_at`, `opened_inside_window` and the site's weekly window — shown before the call is sent. Authorized as opening a call: `sos_requests` (C) for the customer on a site they reach, (create_on_behalf) for staff. Never returns the agreed rate)
- `POST /api/v1/sos` also records `commitment_starts_at` (from `sosCommitmentStart`: the opening time inside the site's service window, otherwise its next opening), `contract_terms_id` (the terms version in force) and an optional `sos_trigger_reason_id` from the catalog's list; a call is never refused for the hour it is opened at
- `POST /api/v1/sos/:id/departed` (added 2026-09-27, `DECISIONS.md` §39: the technician signs their departure from the site, separately from closing; server clock; once; only while the call is open and after an arrival. Same authority as arrival. The call is billed from arrival to departure)
- `POST /api/v1/sos/:id/billing-decision` (added 2026-09-27, `DECISIONS.md` §39: management decides a call closed with an arrival and no departure — `{decision: 'bill', departed_at, reason}` records the departure that is billed, between arrival and closing, and issues the charge at once; `{decision: 'waive', reason}` records that it is not billed. `charges` (C), owner_admin only. When the call's earlier charge was fully credited, the new charge carries `replaces_charge_id`; refused while a charge is live. `GET /sos?awaiting_billing_decision=true` is the queue)
- `POST /api/v1/sos/:id/claim`
- `POST /api/v1/sos/:id/escalate` (technician-only, per state machine)
- `POST /api/v1/sos/:id/close` (added 2026-09-24, `DECISIONS.md` §30: closes the call with a **required** `reason`, written to its journal. `owner_admin` on any call not yet closed, including one nobody took; a technician or senior on the call they are working. Records `closed_by_employee_id`.)
- Round 2c addition, 2026-09-30 (part ו.2, additive): every SOS read — the list and the single call — also carries `assigned_employee_name`, the routed technician's `full_name` resolved the same way `closed_by_name` is (a correlated subselect on `employees`), null when the call is unassigned. Ids are unchanged and permissions are unchanged: the same audiences that already receive `assigned_employee_id` now get its name beside it.

### Overages
- `POST /api/v1/overages` (technician creates from a ticket/visit/SOS — triggers customer approval request)
- `POST /api/v1/overages/:id/customer-decision` (customer surfaces only)
- `POST /api/v1/overages/:id/manual-approval` (office staff only — enforced server-side by role check, not just UI hiding)
- `POST /api/v1/overages/:id/management-review`

### Quotes
- `POST /api/v1/quotes` (body carries **either** `site_id` **or** `lead_id` — see the CRM delta in §8)
- `POST /api/v1/quotes/:id/record-outcome` (records deal closed outside the system — requires `management_approved_by` if `is_standard=false`)

### CRM — Leads (added after the freeze; see §8)
- `GET /api/v1/leads` (filters: `stage`, `source`, `assigned_employee_id`, `unassigned`, `follow_up` = `today` | `overdue` | `scheduled`, `q`)
- `POST /api/v1/leads`
- `GET /api/v1/leads/:id` (the lead, its activity timeline and its quotes)
- `PATCH /api/v1/leads/:id` (details; optimistic `expected_version`)
- `POST /api/v1/leads/:id/stage` (pipeline movement — `lost_reason` required when moving to `lost`)
- `POST /api/v1/leads/:id/assign` (manual assignment; `assigned_employee_id: null` unassigns. Nothing assigns automatically)
- `POST /api/v1/leads/:id/follow-up` (schedule, change or complete the single next follow-up)
- `POST /api/v1/leads/:id/notes` (a quick note, appended to the timeline)
- `POST /api/v1/leads/:id/calls` (added 2026-09-24: "תיעוד שיחה" — `outcome` = `answered` | `no_answer` | `call_back`, optional `note`; the time is the server's. No telephony integration: the business rings from private phones)
- `POST /api/v1/leads/:id/convert` (**explicit**, idempotent, transaction-safe — since round 2b, 2026-09-29 (`DECISIONS.md` §5 and §26 amended) the set-up wizard's finish for a won lead: the body is the same set-up `POST /sites` takes — `customer_id` or `customer_name`/`legal_name`, `site_name`, `site_address`, `service_area`, `contact_name`, `contact_phone`, `default_technician_id` and a **required** `plan` (`initialPlanSchema`) — plus `contact_email`, echoed for the invitation screen. One transaction, through the same set-up function as `POST /sites` (customer-service.ts): creates or reuses the customer, creates the site with its contact and regular technician, creates the plan with its pattern and its visits assigned to that technician, attaches the lead's quotes, and stamps `converted_customer_id`/`converted_site_id`/`converted_at`, exactly once. The answer adds `plan` and `visits_created`. A plan-less body is `VALIDATION_FAILED` — the old plan-less conversion is removed and no screen creates a site without a plan. Converting an already-converted lead answers the same customer and site with `already_converted: true`, creating nothing; guarded by `leads` (convert) **and** `site_plans` (C). No customer user is created — the contact is echoed, not acted on)
- `GET /api/v1/crm/dashboard` (direct aggregates only: new leads, count per stage, won, lost, follow-ups due today, overdue)

### Own profile (fix-run addition, 2026-10-01, finding 13)

- `PATCH /api/v1/profile` — the caller's OWN name and telephone (`full_name?`, `phone?`; at least one), for every role on both sides under the new own-scope matrix row `own_profile` (U). The route carries no id, so nobody can aim it at another record; the change is audited (`employee.updated` with `self: true`, or the new `customer_user.updated`). The sign-in email is NOT editable here — it moves only through the identity operations.
- `POST /api/v1/profile/password-reset` — the existing reset flow pointed at oneself: sends the provider's reset link to the address on the caller's own record (no password crosses the API). Same `own_profile` row; rate-limited like the other reset senders.

### Display mode — "הצגה כ…" (fix-run addition, 2026-10-01, finding 20, "מאשר הצגה")

- The mechanism: one request header, `X-Display-As: <employee|customer_user>:<uuid>`, honoured **only** when the authenticated caller is an active `owner_admin` — anyone else presenting it is refused outright (`FORBIDDEN`), which a forged-header test pins. With the header on, the request's context is rebuilt as the DISPLAYED user — actor, tenant scope, demo switch — by the same `buildRequestContext` every request uses, so every permission check inside the mode asks about the displayed user and **no matrix row and no RLS policy changed**. The header carries no credential: its lifetime is the owner's own token's.
- `POST /api/v1/impersonation/start` `{user_type, user_id}` — validates the target (active, with an identity), audits `impersonation.started`, and answers the exact header value plus the displayed user's name, role and `is_demo`. `POST /api/v1/impersonation/stop` — audits `impersonation.ended`; accepted with the header still on (leaving is never blocked harder than entering). Both under the new `impersonation` (C) row, `owner_admin` only.
- Boundaries, server-enforced: `POST`/`DELETE` under `/device-tokens` and `/offline-reconciliation` are refused in the mode (the displayed user's push and devices are never touched); in production every non-GET is refused in words except for a displayed customer user of a demonstration customer (`is_demo`); the rate limit charges the real owner. Every `audit_log` entry written inside the mode carries the OWNER as the actor with `display_mode: "בוצע על ידי הבעלים במצב הצגה כ-<משתמש>"` merged into `new_value` — the mask is never the recorded actor.
- Clients: the web keeps the choice in one cookie that only ever holds what the server answered, shows a constant top bar with "חזרה לבעלים", and offers the role→user picker on the owner's profile page; the phone holds it in memory only (never persisted, never cached as the device identity), shows the same constant strip under the one header, and keeps the offline layer OFF for as long as the mode is on — display mode is live-only, as approved.

### Push device registry (added after the freeze; see §8)
- `GET /api/v1/device-tokens` (the caller's own devices, never anybody else's)
- `POST /api/v1/device-tokens` (register or rotate — upsert on the token itself)
- `POST /api/v1/device-tokens/revoke`

### Identity operations (added after the freeze; see §8)
- `POST /api/v1/employees/invite` (creates the auth identity and the employee record together — `owner_admin` only)
- `POST /api/v1/customer-users/invite` (the same for a customer-side user)
- `POST /api/v1/customer-users/:id/password-reset`, `POST /api/v1/employees/:id/password-reset`

All four run entirely server-side against Supabase Auth's admin API with the
service role key, which never leaves the Edge Functions runtime. An invitation
and a reset are a link Supabase sends to the address on the record — except for
an employee created or reset with an initial password (`owner_admin` only,
DECISIONS.md §8): `POST /employees/invite` with `initial_password: true`
creates the identity with `email_confirm: true` and answers the generated
password once; `POST /employees/:id/password-reset` with
`mode: "initial_password"` does the same for an existing employee. The password
is never stored or logged; the account must change it at first sign-in
(`GET /me` carries `must_change_password`). "Never stored" includes the
idempotency replay store: the invite answers
`{ employee_id, invited: false, already_existed: false, must_change_password: true, initial_password }`
and the reset `{ employee_id, must_change_password: true, initial_password }`,
but what is stored against the `Idempotency-Key` is that same body **without**
`initial_password` — so a retried request replays the confirmation (with
`meta.replayed: true`) and never the password, which exists in no store to
replay from. A lost password is recovered only by issuing a new one. Clearing
the flag after the person chose their own password rides
`PATCH /me/preferences` with `password_was_changed: true` (this round added no
endpoints).

Round 2a additions, 2026-09-29 (additive): `PATCH /api/v1/employees/:id` also takes `full_name`, `phone` and `territory` (the employee's service area, stored in the spelling already in use, like a site's) — any of them may be sent alone, and they may be corrected on one's own record, unlike role and status — and `status_reason` beside `status: "disabled"`. Disabling ends every session and device (as before) and returns each future scheduled visit the employee was assigned to to "waiting for assignment" (the assignment is withdrawn, audited as `visit.unassigned`; the visit is not cancelled); re-enabling gives back the unassigned future visits of the sites where the employee is the regular technician. When the status changes the answer adds `visits_unassigned` / `visits_assigned`. `GET /api/v1/employees` takes `status` (`active`, the default, or `disabled`) and each row carries `status`. The item that asked for an initial password set by management, and for a management password reset through the same mechanism, was not built in round 2a — `DECISIONS.md` §8 then forbade it. The owner amended §8 and round 2b item 6 (2026-09-29) built it, as the paragraph above now describes.

### Finance
- `GET /api/v1/sites/:id/charges`
- `GET /api/v1/sites/:id/charges/:charge_id` (drill-down breakdown)
- `POST /api/v1/charges/:id/payment` (manual payment recording — **`owner_admin` only**, enforced server-side by role check per `PERMISSION_MATRIX.md`; not accessible to `office_staff` despite office_staff's broad access elsewhere, since financial/`ViewFinancials` scope is owner_admin-exclusive)
- `POST /api/v1/expenses` / `POST /api/v1/expenses/import` (the Upload→Parse→Validate→Preview→Confirm→Import flow, multi-step)
- **Expenses: open entry, closed financial view** (changed 2026-09-27, `DECISIONS.md` §41; additive only):
  - `POST /api/v1/expenses/:id/correct` (added 2026-09-27, `DECISIONS.md` §41 item 10): a correction row — `{reason, void?, category_id, date, amount, description?, cost_class?, fixed_kind?, customer_id?, site_id?, visit_id?}`; it cancels the original and replaces it, or with `void` cancels it (amount zero). `expenses` (C); the office only on a row it recorded (`ROLE_NOT_PERMITTED` otherwise), the owner on any, payroll the owner only (`NOT_FOUND` to the office). A replaced or cancelled row is `INVALID_STATUS_TRANSITION`. Every expense row gains `corrects_expense_id`, `correction_reason`, `is_void`, `superseded_by_expense_id` and `status` (effective | superseded | void); `GET /expenses/:id` adds `history`, the chain oldest first. Totals, the financial dashboard and the technician hour cost count effective rows only
  - `GET /api/v1/expenses`, `GET /api/v1/expenses/:id` (new), `POST /api/v1/expenses` — **`owner_admin` and `office_staff`**. Every row now carries `recorded_by_name` beside `recorded_by_employee_id` and `created_at`, the required `cost_class` (`direct` | `fixed`) and `fixed_kind` (`field_crew` | `overhead`, present exactly on a fixed cost), and the optional attribution `customer_id`/`customer_name`, `site_id`/`site_name`, `visit_id`/`visit_date`. The create body takes optional `cost_class`/`fixed_kind` — omitted, the category's default — and optional `customer_id`/`site_id`/`visit_id`, on a direct cost only; a visit fills its site and a site its customer, and a contradiction is `VALIDATION_FAILED`. The list takes the new filters `cost_class`, `fixed_kind`, `customer_id`, `site_id`, `visit_id`. **Payroll** — for anybody without `expenses` (VF), i.e. the office: every read leaves payroll rows out, a payroll row read by id is `NOT_FOUND` (the same answer as an id that does not exist), and a create into the payroll category is `NOT_FOUND` as a category that does not exist
  - `GET /api/v1/expense-categories` — owner and office; the office never receives the payroll category. Each category now carries `default_cost_class`, `default_fixed_kind` and `is_payroll`. `POST` and `PATCH /api/v1/expense-categories` — **`owner_admin` only** (authorized under `expenses` (VF) since the office gained `expenses` (C)); optional `default_cost_class`/`default_fixed_kind` (omitted on create: fixed / overhead) and `is_payroll`, which is never cleared once set (`VALIDATION_FAILED`)
  - `GET /api/v1/expenses/totals` — `owner_admin` only, unchanged. `GET /api/v1/expenses/imports` and `GET /api/v1/expenses/import/:id` — `owner_admin` only, now authorized under the import row, so widening `expenses` (R) did not hand the office the import history
  - Round 2d addition, 2026-09-30 (item 1.3, additive): `GET /api/v1/expenses` takes `q` — free text over the description, the category name, the recorder's name and the attributed customer/site names, the same case-insensitive substring idiom as `/search` (no index added; the `position()` choice documented there). The payroll rule applies **before** the search, so an office search never returns a payroll row, whatever the words. `GET /expenses/totals` shares the query schema and ignores `q`, like the other row filters
  - `GET /api/v1/technician-hour-cost?month=YYYY-MM` (new; **`owner_admin` only**, the financial dashboard row; month omitted = the current month in `Asia/Jerusalem`) — `computed` is `{ status: 'computed', amount }` or `{ status: 'insufficient_data', amount: null, reasons }` (fewer than 5 field-crew expense rows or 20 worked hours); `derivation` (field-crew total and row count, worked hours from completed visits and from SOS calls with arrival and departure); `thresholds`; `override` (the figure typed in and in force, or null) and `overrides` (every one for the month, newest first)
  - `POST /api/v1/technician-hour-cost/overrides` (new; **`owner_admin` only**, under `expenses` (VF); requires `Idempotency-Key`) — `{ month, amount, reason }`, reason required, amount above zero; a new row every time, never an edit
- `POST /api/v1/credit-notes` (issue a compensation/goodwill credit — **`owner_admin` only**; added during Final Architecture Freeze alongside the `credit_notes` table in `ERD.md` §8)
- Round 2d additions, 2026-09-30 (part 3, items א–ד, each read-only and additive; owner approval of 2026-09-30):
  - `GET /api/v1/credit-notes?site_id&cursor&limit` (item א; **`owner_admin` only**, the existing `credit_notes` (R) row): every credit issued, newest first, keyset on `(issued_at, id)` — including the general credits tied to no charge, which until now appeared on no screen. Each row carries `site_name`, `customer_name` and `issued_by_name`
  - `GET /api/v1/charges?status&charge_type&customer_id&site_id&from&to&cursor&limit` (item ב; **employee-only by construction and `owner_admin` alone by the matrix's `charges` (R) row** — the portal reads its own sites' lists, never a cross path): every customer's charges in one keyset-paged list on `(created_at, id)`, each row carrying `site_name`, `customer_id` and `customer_name`. Replaces the screens' per-site sweeps and their 25/30-site caps; no balance in the answer — a balance belongs to a site or a customer, not to a page of everyone's charges
  - `GET /api/v1/sites/:id/plan` gains `next_billing_date` (item ג): the earliest first-of-month after today on which a version is in force whose price the billing run bills, for an active site — `billPlans`' own conditions (`nextPlanBillingDate`, business-rules), so the fact and the run agree; null says no run is in sight
  - Every charge shape gains `due_date` (item ד): the business date payment is due, stamped by the payment-terms trigger since `20260927500000` and held out of the wire shape until now. The staff screens tag an unpaid charge past it "באיחור"; the customer portal shows the date alone, never the tag (owner ruling) — which also makes `PERMISSION_MATRIX.md`'s claim that the customer sees the due date on their own charges true
- Fix-run additions, 2026-10-01 (findings 3 and 14, each approved by the owner in writing that day; additive):
  - **The run completes and prorates (finding 3).** `POST /api/v1/billing/run` anchored by the server clock (no `period_start`) now also completes the previous calendar month where a site's plan was in force and no plan charge exists — bounded to that one month, skipping silently what is already billed; a run for a named month bills that month alone, and anything earlier than the previous month is `VALIDATION_FAILED`. A site's very FIRST plan starting mid-month bills its first month pro rata from the start day (days inclusive of it ÷ days of the month, agora rounding half away from zero, VAT on top as ever) as a charge whose period begins on the plan's first day; a plan replaced mid-month on an existing site stays a full month at the version in force on the 1st, unchanged. The response gains `completion_period`, `total_amount` and `total_with_vat`
  - **The run runs itself (finding 3א).** `POST /jobs/billing/monthly` — a platform job endpoint beside the dispatcher, behind the same scheduler keys and in no permission row — runs the same `runBilling` when Jerusalem reads 06:00 on the first; pg_cron fires it at 03:00 and 04:00 UTC (migration `20261001120000`) and exactly one of the two passes, whichever season. Every run is a `job_runs` row and an owner notification (in-app + push): period, count, totals before and with VAT, what was skipped; a failed run sends its own failure alert in a fresh transaction
  - **The dialog's dry run (finding 14).** `GET /api/v1/billing/preview?period_start&site_id` — the run itself inside a transaction that always rolls back, so the numbers the confirm dialog shows are by construction the numbers the confirmed run then issues. Same guards, same window, same `charges` (C) authority as the run button; answers `preview: true` plus the run's own response shape, and writes nothing — no charge, no audit row, no event, no delivery
  - `GET /api/v1/sites/:id/plan` also gains `first_prorated_period` (finding 3ב): the still-unbilled first partial month of the site's first plan, so a screen says "חיוב יחסי על <תקופה>" beside `next_billing_date` instead of letting the figure surprise. `GET /financial-dashboard`'s expected-billing rows gain `customer_id` / `customer_name` (finding 3.2)
- Fix-run addition, 2026-10-01 (finding 19, "מאשר משכורות"; additive): **salaries** — `GET /api/v1/salaries` (every active employee with the record in force: wage, car, benefit lines, and the server-computed monthly total), `GET /api/v1/salaries/:employeeId` (the append-only history, newest first), `POST /api/v1/salaries` (a new record with its benefits and effective date; requires `Idempotency-Key`). All three **`owner_admin` only** (the matrix's `employee_salaries` (R, C) row); tables `employee_salaries` / `employee_salary_benefits` (migration `20261001130000`), RLS owner-only, append-only triggers. Audited as `salary.recorded` — who and when, never the amounts. Deliberately unlinked: no expense is created, the technician hour cost and every report are untouched, and nothing of it enters day data, offline caches or exports
- `GET /api/v1/financial-dashboard?from&to` (**`owner_admin` only** — the matrix's "Financial Dashboard" row: the open balance per site and in total (ERD.md §8's formula), charges created in the window by type and as one net figure, receipts with both the gross and the net read from the settled charges, credits issued, expenses by category, and the billing expected from the plans in force. The window is bounded by the business day in `Asia/Jerusalem`, never by UTC. Since 2026-09-27 it also carries `cash_flow` — "תזרים", never profit: `money_in` (the payments received, gross, `money_in_includes_vat: true`), `money_out` (the expenses recorded, as recorded), `difference`, and the counts behind both; `DECISIONS.md` §41)
- `GET /api/v1/business-summary` (**`owner_admin` only**, the read half of the same matrix row; added 2026-09-23 under §7 — the counts on the owner's home screen: active customers and sites, today's visits by status, tickets still open by status, open emergencies and the one waiting longest. `DECISIONS.md` §28)
- Round 2b addition, 2026-09-29 (additive, item 2; `DECISIONS.md` §28 as amended the same day): `GET /api/v1/business-summary` also carries `technicians_in_field` — "technicians in the field now", the fourth of the phone's four large numbers. It is `count(distinct employee_id)` over the live (non-deleted) `visit_assignments` of visits whose `status` is `in_progress` and whose `scheduled_date` is today by the business calendar (`Asia/Jerusalem`); one technician on two such visits counts once, and a withdrawn assignment counts nobody. Demonstration visits are left out when the viewer's switch is off (§42), like every other count on the endpoint. Same endpoint, same matrix row; no permission is added and none is widened.
- `GET /api/v1/ops-summary` (added 2026-09-30, round 2d item 1.6; **`owner_admin` and `office_staff`**, the matrix's own `ops_summary` (R) row — not the Financial Dashboard row, which stays the owner's alone; a technician or any customer role is refused). The operations dashboard on the home screen, counts with no money in them: `as_of` (instant), `today`, `month {from,to}` (the business month in `Asia/Jerusalem`), `technicians_in_field` — arrived and not finished right now: distinct employees on live assignments of today's `in_progress` visits, **plus** the handler of an open SOS whose `technician_arrived_at` is set and `technician_departed_at` is not (the owner's definition: a visit is an arrival, for any reason) — `customers.active`, and `visits.today` / `visits.month` each `{planned, done}`: planned = scheduled in the window, cancelled left out; done = the arrival happened (`actual_start_at` set — in progress or completed). Demonstration rows follow the viewer's switch (§42). Read-only, no migration, no new table.

### Notifications
- `GET /api/v1/notifications` (read/unread list, per recipient)
- `POST /api/v1/notifications/:id/read`
- `POST /api/v1/notifications/read` (added 2026-09-24: `ids` or `all_unread: true`; only the caller's own in-app deliveries; returns `{ marked }`)
- Delivery timing (round 2a item 1, 2026-09-29; no endpoint changes): a request that queued deliveries has them dispatched within seconds, in the background after the answer has gone and its transaction has committed; the five-minute scheduled dispatch stays as the safety net. A push is sent on the Android channel of its event — `sos` ("קריאות חירום", high importance) for a new, escalated or reassigned SOS call, its reminders and the notice to management that the reminders stopped; `updates` ("עדכונים") for everything else — with Expo priority `high` (FCM high) on `sos` and `default` (FCM normal; APNs unchanged) on `updates`. Neither channel bypasses Do Not Disturb.

### Global Search (admin only)
- `GET /api/v1/search?q=` — returns grouped results by entity type (customer, site, ticket, visit). Since 2026-09-30 (round 2c part ו.1) the sites group also matches on the owning customer's `name` and `legal_name`, the same case-insensitive substring as every other field — "the office searches by the customer" — with the site's own name and address matching unchanged. Same endpoint, same permission row (never a technician, never a customer).

### Staff records (the audit trail)
- `GET /api/v1/audit-log` — `owner_admin` only (the matrix's `audit_log` row), newest first, keyset-paged. Filters: `entity_type`, `entity_id`, `site_id`, `action`, `actor_employee_id`, `from`/`to` (business days in `Asia/Jerusalem`), `override_used`.
- Round 2d addition, 2026-09-30 (item 1.3, additive): it also takes `q` — free text answered by the server over the whole journal: the actor's name (the one joined text), the **Hebrew words** of the action and the entity — the rows hold codes such as `plan.changed`, and the shared label table (`AUDIT_ACTION_LABELS` / `AUDIT_ENTITY_LABELS`, moved to `@argaman/shared-types` for exactly this) answers which codes the typed words name — the raw codes themselves, and the entity/request ids by substring. No index added; the codes-by-list shape keeps the SQL on the existing order index.

## 5. Idempotency

Every state-changing POST endpoint that creates a financial or business-critical record (tickets, overages, SOS, charges, quotes) requires an `Idempotency-Key` header from the client. Server stores the key with the resulting response for a rolling window (e.g. 24h) and returns the cached response on retry instead of creating a duplicate — this is the mechanism backing the "no double-click duplicate" requirement (Doc 2 §19.11).

## 6. Pagination

Every list endpoint returns:
```json
{ "data": [...], "meta": { "next_cursor": "opaque_string_or_null", "request_id": "uuid" } }
```
Cursor-based, not offset-based (avoids skip/duplicate issues under concurrent writes — relevant given visits are generated in bulk).

## 7. Backward compatibility rule

Once `/api/v1/...` ships to production and mobile apps are installed in the field:
- Additive changes only (new optional fields, new endpoints) are safe within `v1`.
- Any breaking change (removing/renaming a field, changing a field's type or meaning) requires a new `/api/v2/...` path, with `v1` kept functional until app-store adoption of the new client version is confirmed sufficient (per mobile release strategy, Doc 2 §19.15).

## 8. The CRM delta, stated rather than hidden

CRM was confirmed in the MVP by `PRE_IMPLEMENTATION_CHECKLIST.md` §2 and given
no endpoint by this document. The endpoints listed above close that. Almost all
of it is purely additive and therefore safe inside `v1` by §7. Two changes are
not purely additive, and both are recorded here rather than left for somebody
to discover:

**1. `quotes.site_id` widens from always-present to nullable.**

A lead must be able to reach `quote sent` before it is a customer, and the
existing quote model is anchored to a site. The smallest clean extension is a
nullable `site_id` alongside a new nullable `lead_id`, with at least one of the
two required (`ERD.md` §14.3). Every quote rule — standard versus non-standard,
management approval before closing, the outcome machine, the deal being closed
outside the system — is preserved exactly.

Strictly read, widening a field's type is the kind of change §7 sends to
`/api/v2`. It is being made inside `v1` deliberately, and the reasons are
narrow enough to check:

- Nothing has shipped. There is no production deployment and no installed
  client in the field, so there is no lagging consumer for the rule to protect.
- Quotes are staff-only in every layer — the permission matrix, the RLS policy
  and the API all confine them to `owner_admin` and `office_staff` — and the
  only client that reads them is the Admin web, which deploys as a single unit
  with the server. The mobile app has never called a quote endpoint.
- The direction is a widening, not a removal. A caller that always sends a
  `site_id` and always reads one keeps working unchanged.

If any of those three stops being true, the same change becomes a `v2` change.

**2. `sos_requests.assigned_employee_id` widens the same way**, for the reason
in `STATE_MACHINES.md` §3, and with the same three justifications: the field is
read by the technician and admin clients, neither of which is installed
anywhere yet, and a request that has a technician still reports one.

Everything else in the CRM pass adds endpoints, adds optional request fields
and adds response fields, all of which §7 already permits without qualification.
