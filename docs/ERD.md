# ARGAMAN — Entity Relationship Diagram (Pre-Implementation)

Status: FINAL FOR IMPLEMENTATION
Target DB: PostgreSQL (Supabase) — all tables carry `tenant`-aware ownership where relevant.

General conventions:
- All primary keys: `id UUID DEFAULT gen_random_uuid()`.
- All tables (unless noted): `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- Money fields: `NUMERIC(12,2)`, never float. Currency assumed ILS unless stated.
- All timestamps stored UTC; displayed per Asia/Jerusalem business rules.
- Soft-delete via `deleted_at TIMESTAMPTZ NULL` on tables holding business-history-relevant data (see Data Lifecycle in Doc 2 §19.5). Hard-delete only where explicitly noted.
- Tenant ownership: the effective billing/tenant unit is the **site** (per business decision: contracts/plans are per-site, not per network). RLS policies must key off `site_id` (directly or via `customer_id` for org-wide identity/user records).

---

## 1. Organizations, Sites, Users

### `customers` (the business/network — organizational umbrella, NOT the billing unit)
- `id` PK
- `name` (business name)
- `legal_name` (optional)
- `status` ENUM: active | frozen | cancelled
- `notes` — free text (public-facing, not internal)
- `archived_at` TIMESTAMPTZ NULL, `archived_reason` NULL, `archived_by_employee_id` FK → employees NULL (added 2026-09-29, round 2a: archiving a customer = `status` `cancelled`; the three are set together and cleared together on restore)

### `sites` (the actual billing/operational unit — one per branch)
- `id` PK
- `customer_id` FK → customers
- `name`
- `address`
- `status` ENUM: active | frozen | cancelled
- `service_area` / `territory` (free text or FK to future `territories` table — MVP: simple text field, Jerusalem only today)
- `contact_name`, `contact_phone` (text, optional — added 2026-09-29, round 2a)
- `default_technician_id` FK → employees NULL (added 2026-09-29, round 2a: the site's regular technician; the rolling visits are assigned to them, and a new SOS routes to them — DECISIONS.md §3)
- Notes: **plan, billing, visits, tickets all attach to `site_id`, not `customer_id`.**

### `customer_users` (people on the customer side)
- `id` PK
- `customer_id` FK → customers
- `auth_user_id` FK → Supabase auth.users
- `role` ENUM: primary_account_owner | site_employee
- `full_name`, `phone`, `email`
- `status` ENUM: active | disabled
- Notes: primary_account_owner manages site_employee records for their org. A `customer_user_site_access` join table maps which sites a given user (mainly site_employee) may access, since accounts can span sites under one customer.

### `customer_user_site_access`
- `id` PK
- `customer_user_id` FK
- `site_id` FK
- Notes: primary_account_owner implicitly has access to all sites under their customer; site_employee explicit rows only.

---

## 2. Argaman Staff

### `employees`
- `id` PK
- `auth_user_id` FK → Supabase auth.users
- `role` ENUM: owner_admin | senior_technician | office_staff | technician
- `full_name`, `phone`
- `territory` (text, MVP: Jerusalem)
- `status` ENUM: active | disabled
- `must_change_password` BOOLEAN NOT NULL DEFAULT false

---

## 3. Plans, Pricing, Versioning

### `plan_templates` (the 4 base plan definitions, editable via admin UI — not hard-coded)
- `id` PK
- `name`
- `visits_per_month`
- `hours_per_visit`
- `monthly_price` NUMERIC
- `sos_hourly_rate` NUMERIC NULL — **added after the freeze.** The emergency hourly rate this package charges. Four are in use: 400, 300, 250 and 200 ILS (250 added 2026-09-24 with the owner's price list, `DECISIONS.md` §1/§29 — it is שירות שבועי's rate). Copied into a `site_plans` row as a snapshot, so a template edit never rewrites what a site agreed to.
- `is_active` BOOLEAN

### `site_plans` (the actual plan instance applied to a site — fully versioned)
- `id` PK
- `site_id` FK
- `based_on_template_id` FK nullable (nullable = fully custom)
- `plan_type` ENUM: standard | frozen (explicit column — drives the freeze-specific fields below and the application-layer rules in STATE_MACHINES.md)
- `visits_per_month`, `hours_per_visit`, `monthly_price` (snapshot fields — can diverge from template)
- `sos_hourly_rate` NUMERIC NULL — **added after the freeze.** What an emergency call-out costs per hour under these terms. A snapshot like every other field here, which is what makes an old call-out billable at the rate its package carried on the day rather than at today's. Nullable because a package whose emergency terms nobody has set yet is a real state; such a call-out is reported by the billing run rather than priced.
- `min_visits_guaranteed` INTEGER NULL (only meaningful when `plan_type = 'frozen'`; default 2 per business decision, overridable per site)
- `discount_notes` (free text)
- `valid_from` DATE NOT NULL
- `valid_to` DATE NULL (NULL = currently active)
- `change_reason` (free text, e.g. "upgrade", "freeze", "customer request")
- `created_by` FK → employees
- Notes: **never UPDATE a row in place for a price/terms change** — insert a new row with `valid_from`, close the previous row's `valid_to`. This is the Versioning mechanism referenced throughout Doc 2 §6, §19.19.
- Business rule: downgrade not permitted (upgrade-only, per business decision). Enforce at application layer.
- Freeze default: `plan_type = 'frozen'`, reduced price (default 50% of the standard plan being frozen), `min_visits_guaranteed = 2` — both editable per-site per business decision ("משתנה לפי לקוח").
- **Confirmed business rule (2026-09-13, `DECISIONS.md` §14): a site has exactly one plan in effect at a time** — never two concurrent plans (e.g. a maintenance plan plus a separate SOS-only agreement running side by side). Enforced twice in `20260909100200_plans.sql`: the partial unique index `site_plans_one_current_per_site` (`UNIQUE (site_id) WHERE valid_to IS NULL`) and a GiST exclusion constraint on the `daterange(valid_from, valid_to)` of one site. See §13.

### `recurring_visit_patterns`
- `id` PK
- `site_plan_id` FK
- `frequency` (weekly / biweekly / custom)
- `day_of_week`
- `active` BOOLEAN
- Notes: source pattern from which `visits` are generated 6 months forward. Regenerated on any relevant change (plan change, freeze, cancellation) — future visits only, past visits untouched.

---

## 4. Visits & Scheduling

### `visits`
- `id` PK
- `site_id` FK
- `site_plan_id` FK
- `scheduled_date`, `scheduled_start_time`, `planned_duration_minutes`
- `status` — see STATE_MACHINES.md
- `actual_start_at`, `actual_end_at` TIMESTAMPTZ NULL
- `cancelled_reason` NULL
- `waitlist_flag` BOOLEAN (true if this visit was cancelled ≥7 days ahead and site is on waitlist for replacement)

### `visit_assignments` (many-to-many — supports multiple technicians per visit from day one)
- `id` PK
- `visit_id` FK
- `employee_id` FK
- `role_on_visit` (primary / assisting)

### `waitlist_entries`
- `id` PK
- `site_id` FK
- `original_visit_id` FK
- `requested_at`
- `status`: pending | fulfilled | expired
- Notes: management-managed only (no auto-matching in MVP, per business decision).

### `visit_customer_responses` (added 2026-09-29, round 2a — the customer's answer to a scheduled visit, from the portal)
- `id` PK
- `visit_id` FK
- `site_id` FK
- `customer_user_id` FK
- `action` ENUM: confirm | request_change
- `requested_date` NULL (only for request_change)
- `note` NULL
- `created_at`
- Notes: append-only.

### `visit_change_request_resolutions` (added 2026-09-29, round 2b — the office's "handled" mark on a customer's change request)
- `id` PK
- `visit_id` FK
- `site_id` FK
- `resolved_by_employee_id` FK
- `resolution_note` NULL
- `created_at`
- Notes: append-only. The companion of `visit_customer_responses`, which is append-only and takes no resolved_* columns: a change request counts as resolved when a resolution row here is newer than the visit's latest `request_change` answer, and a newer answer stands open again. Written by `owner_admin` / `office_staff` through `POST /visits/:id/change-request/resolve` only; customers may read it (the portal shows "המשרד טיפל בבקשה" with the office's note).

---

## 5. Tickets (Requests/Tasks)

### `tickets`
- `id` PK
- `site_id` FK
- `visit_id` FK NULL (must eventually be non-null; nullable only transiently before assignment — business rule requires every ticket tied to a visit)
- `title`, `description`
- `priority` ENUM: low | normal | high | sos
- `estimated_minutes` NULL (advisory only, never blocking)
- `status` — see STATE_MACHINES.md
- `created_by_type` ENUM: customer_user | employee
- `created_by_id` (polymorphic — store both `created_by_customer_user_id` and `created_by_employee_id`, nullable pair, exactly one set)
- `incomplete_reason` NULL (populated when status marked incomplete — see business rule)
- `cancelled_by` NULL (customer_user_id, if customer self-cancelled)

### `ticket_attachments`
- `id` PK
- `ticket_id` FK
- `uploaded_by_customer_user_id` FK NULL, `uploaded_by_employee_id` FK NULL (polymorphic — exactly one populated, see §13 CHECK constraint)
- `file_path` (Storage object key — never public)
- `file_type`, `file_size_bytes`
- `tag` ENUM: before | after | general (business rule: "after" photo mandatory when closing ticket as done)

### `ticket_status_history` (append-only, supports the State Machine + audit)
- `id` PK
- `ticket_id` FK
- `from_status`, `to_status`
- `changed_by_type` / `changed_by_id`
- `changed_at`
- `note` NULL

---

## 6. SOS

### `sos_requests`
- `id` PK
- `site_id` FK
- `assigned_employee_id` FK **NULL** (the site's regular technician — `sites.default_technician_id`, otherwise the one most recently sent there; DECISIONS.md §3). **Amended by the CRM/foundations pass — see §14.4.** Nullable because a site with neither has no one to route to. Such a request is created normally and left unassigned, which is what places it in the office/management urgent assignment queue; a technician is attached later by `POST /sos/:id/assign`. The system never guesses one.
- `status` — see STATE_MACHINES.md
- `requested_at`
- `arrival_target_at` (commitment start + 3h business SLA). **Amended 2026-09-27 (`DECISIONS.md` §38):** the commitment start is `sosCommitmentStart(opened_at, site)` — the opening time if it falls inside the site's service window, otherwise the opening of the site's next window — and not `requested_at`
- `commitment_starts_at` (2026-09-27) — the start that function returned, recorded when the call is opened
- `contract_terms_id` FK NULL → `site_contract_terms` (2026-09-27) — the version of the site's contract terms in force when the call was opened; NULL when the site had none. A snapshot pointer: versions are never edited in place
- `technician_arrived_at` NULL
- `escalated_to_employee_id` NULL (senior technician, if escalation occurred)

### `sos_escalation_log` (append-only — never a JSON blob per Doc 2 §8)
- `id` PK
- `sos_request_id` FK
- `event_type` ENUM: created | reminder_sent | escalated_by_technician | claimed | resolved | assigned (**added with `POST /sos/:id/assign`, see §14.4** — a technician attached by hand is its own event, not a second `created`)
- `actor_employee_id` NULL
- `previous_state`, `new_state`
- `occurred_at`

---

## 7. Overages, Approvals, Quotes

### `time_overages`
- `id` PK
- `visit_id` FK NULL, `ticket_id` FK NULL, `sos_request_id` FK NULL (exactly one set — the overage source)
- `estimated_extra_minutes`
- `estimated_extra_cost` NUMERIC
- `status`: pending_customer_approval | pending_manual_approval | approved | rejected | management_reviewed
- `reason` (free text, entered by technician)
- `tolerance_applied` BOOLEAN (true if within the 20-minute standard deviation and thus auto-not-an-overage)

### `overage_approvals` (append-only audit of the approval itself)
- `id` PK
- `time_overage_id` FK
- `approval_channel` ENUM: customer_digital | manual_by_staff
- `approved_by_customer_user_id` NULL
- `approved_by_employee_id` NULL (office staff only, per business rule — manual approvals are office-only)
- `decision` ENUM: approved | rejected
- `rate_at_time_of_approval` NUMERIC (snapshot)
- `decided_at`

### `quotes`
- `id` PK
- `site_id` FK **NULL** — **amended by the CRM pass, see §14.3.** A quote may belong to an operational site *or* to a pre-customer `leads` row, so exactly one of the two was not enough: at conversion a lead's quote gains a `site_id` while keeping its `lead_id`, which is what keeps it billable and historically traceable at the same time. Constraint is therefore `CHECK (site_id IS NOT NULL OR lead_id IS NOT NULL)`.
- `lead_id` FK → leads, NULL — **added by the CRM pass.** Set when the quote was raised against a lead rather than an existing site.
- `source` ENUM: technician_identified | customer_requested
- `description`
- `is_standard` BOOLEAN (true = a common/inexpensive part or material — office staff can quote and close it without management sign-off; false = a non-standard or costly part, requiring management approval before closing). **No numeric threshold separates the two**; the flag is the office's judgement and the approval gate is the whole mechanism (`DECISIONS.md` §17). The earlier wording, "standard plan pricing", conflated plan pricing with a standard part and was corrected 2026-09-13.
- `management_approved_by` FK NULL (employees, required if `is_standard = false`)
- `closed_outside_system` BOOLEAN DEFAULT true (per business decision — deal is closed over phone/WhatsApp)
- `closed_by_employee_id` FK NULL (who recorded the closed deal — anyone authorized)
- `outcome` ENUM: pending | accepted | declined
- `agreed_price` NUMERIC NULL
- **Scope clarification (business rule, confirmed 2026-09-13 — `DECISIONS.md` §17):** a `quote` is exclusively for the cost of **parts/materials** needed to complete a repair — never for labor/work time, and never for selling a subscription plan. Labor time is always covered by one of two existing mechanisms: the site's plan hours (if the work fits within what's already allocated) or `time_overages` (if it needs more time than the plan allocates) — there is no third "quote the job itself" path. Offering a subscription plan to a prospective new customer (office staff's other pricing-facing activity) is not a `quotes` record at all — it is simply the sales conversation that, if accepted, results directly in a new `site_plans` row for that site; no separate object represents the offer itself. A lead-owned quote (§14.3) is still a parts/materials quote, and the CRM stage `quote_sent` is a sales-stage label that does not require a `quotes` row to exist.

---

## 8. Money — Charges, Payments, Expenses

### `charges` (the append-only financial ledger — always a snapshot, never a live pointer)
- `id` PK
- `site_id` FK
- `charge_type` ENUM: plan_monthly | sos | overage | quote_work | surcharge (added 2026-09-27, `DECISIONS.md` §40)
- `replaces_charge_id` FK NULL → `charges` (added 2026-09-27, `DECISIONS.md` §39): the fully credited charge this one corrects
- `source_id` (polymorphic ref to site_plans/sos_requests/time_overages/quotes)
- `amount` NUMERIC
- `vat_amount` NUMERIC
- `plan_snapshot` JSONB (frozen copy of plan terms at charge time — price, discount, terms — never re-derived from current `site_plans`)
- `status` ENUM: unpaid | paid
- `payment_method` NULL (manual entry)
- `paid_at` NULL

### `payments`
- `id` PK
- `charge_id` FK
- `amount`, `method`, `recorded_by_employee_id`, `paid_at`
- Authorization rule (resolves a cross-document inconsistency found during final review): recording a payment is restricted to **`owner_admin` only**, consistent with `PERMISSION_MATRIX.md` (`charges`/`payments` R+VF = owner_admin only). `API_CONTRACTS.md` previously said "staff" generically — corrected there too. No business decision was found that justifies wider access, so `owner_admin`-only is the applied default per the instruction to default conservatively absent an explicit decision.
- Partial payments: **not supported in MVP.** A `charges` row is either `unpaid` or `paid` in full — see the `charges` table `status` field above and `STATE_MACHINES.md` §6, both of which already only define these two states. This was implicit in the original design (no partial-payment fields existed) and is now stated explicitly rather than left to be inferred.

### `credit_notes` (new — added during Final Architecture Freeze to close a gap: no mechanism previously existed to represent compensation/goodwill waivers)
- `id` PK
- `site_id` FK
- `related_charge_id` FK NULL (optional — links a credit to the specific charge it offsets, e.g. an overage charge waived as a goodwill gesture; NULL for a general goodwill credit not tied to one charge)
- `amount` NUMERIC, `CHECK (amount >= 0)` (stored as a positive magnitude; always applied as a deduction — never mixed into `charges.amount` sign conventions, keeping the non-negative-money rule in §13 uniform across every money column in the schema)
- `reason` (free text — e.g. "goodwill waiver on overage", "correction of a billing error")
- `issued_by_employee_id` FK → employees — **`owner_admin` only**, consistent with all other financial-authorization rules in this schema
- `issued_at`
- Notes: this is a **technical completeness fix**, not a new business policy. It gives the already-established business rule ("ויתור מוחלט על חיוב חריגה") and goodwill credits generally an actual place to be recorded, without touching the `charges`/`STATE_MACHINES.md` unpaid→paid flow at all. The amount of any credit is an operational judgment call made by `owner_admin` at time of issuance, not a stored system parameter — that is expected and does not block implementation. A late SOS arrival is not a reason for a credit: it earns the customer no compensation, and the late-arrival flag (`compensation_due`, which keeps its name) only tells management and never reduces the charge (the owner's decision, `DECISIONS.md` §38). Net amount owed by a site = `SUM(charges.amount WHERE status='unpaid')` minus `SUM(credit_notes.amount)` for that site, computed at the financial-reporting layer, not double-stored.

### `quota_ledger_entries` (added 2026-09-27, `DECISIONS.md` §40)
- `id` PK, `site_id` FK, `visit_id` FK UNIQUE, `period_start` (first of the business month), `actual_start_at`, `actual_end_at`, `minutes`
- One row per completed visit, written by a trigger on `visits`; the grant is the plan in force, not stored

### `surcharge_applications` (added 2026-09-27, `DECISIONS.md` §40)
- `id` PK, `site_id` FK, `surcharge_id` FK → `maintenance_surcharges`, exactly one of `ticket_id` / `visit_id` / `sos_request_id`
- `name`, `amount` (snapshot of the catalog line, before VAT), `status` pending_approval | approved | declined | cancelled
- `decided_at`, `approval_channel` in_app | phone | whatsapp | email | in_person, `approved_by_customer_user_id` or `approver_name` + `recorded_by_employee_id` — required for a decision; a `charges` row of type `surcharge` must point at an approved one

### `expenses`
- `id` PK
- `category_id` FK → `expense_categories` — **a closed list managed by the business owner, not free text; new categories can be added by the owner as needed** (confirmed business rule, 2026-09-13, `DECISIONS.md` §16). The migration models the list as its own table rather than an enum, which is what makes it editable without a schema change.
- `date`, `amount`, `description`
- `source` ENUM: manual | excel_import
- `import_batch_id` NULL FK → `excel_import_batches`
- `recorded_by_employee_id` FK → `employees` — shown with its name and `created_at` on the row itself in every list (added to the lists 2026-09-27, `DECISIONS.md` §41)
- `cost_class` ENUM `expense_cost_class`: direct | fixed — **required** (added 2026-09-27, `DECISIONS.md` §41). Preselected from the category, changeable on the row; an imported row, or a request naming none, takes the category's default
- `fixed_kind` NULL ENUM `expense_fixed_kind`: field_crew | overhead — present exactly when `cost_class = fixed` (`CHECK`)
- `customer_id`, `site_id`, `visit_id` NULL FKs — the optional attribution of a **direct** cost only (`CHECK`); a trigger fills the parents from the child (visit → site → customer) and refuses a contradiction
- Payroll: a row in a payroll category is recorded by `owner_admin` only (trigger, every connection) and is invisible to `office_staff` (RLS and API)

### `expense_categories`
- `id` PK, `name` (unique, case- and space-insensitive, among the not deleted), `is_active` (a retired category keeps its expenses and takes no new ones)
- `default_cost_class` ENUM `expense_cost_class` NOT NULL, `default_fixed_kind` NULL ENUM `expense_fixed_kind` — present exactly when the default is fixed (added 2026-09-27, `DECISIONS.md` §41). A category created with a name alone is "other": fixed / overhead
- `is_payroll` BOOLEAN — closed to the office in RLS and the API; never cleared once set (trigger). The ready "שכר" is payroll
- Managed by the owner alone (`DECISIONS.md` §16)

### `technician_hour_cost_overrides` (new, 2026-09-27 — `DECISIONS.md` §41; append-only)
- `id` PK, `period_month` DATE (the first of the month), `amount` NUMERIC(12,2) `CHECK (> 0)`, `reason` (required)
- `set_by_employee_id` FK → `employees`, `set_at`
- A technician hour cost typed in by management for a month. The latest row for a month is in force; rows are never updated or deleted. Shown beside the computed figure, marked as an input, never in its place. The computed figure itself is never stored

- Correction rows (2026-09-27, `DECISIONS.md` §41 item 10): `corrects_expense_id` FK NULL → `expenses` (UNIQUE where set: a row is corrected once), `correction_reason` (required on a correction), `is_void` (a correction that cancels; amount 0). No expense is updated in place (trigger). The view `expenses_effective` holds the rows that count: live, not void, not superseded

### `excel_import_batches`
- `id` PK
- `uploaded_by_employee_id`, `uploaded_at`
- `status`: uploaded | validated | previewed | confirmed | imported | failed
- `raw_file_path`, `error_report` JSONB NULL
- Notes: implements the mandatory Upload→Parse→Validate→Preview→Confirm→Import flow (Doc 2 §12).

---

## 9. Preventive Maintenance (now MVP, per latest decision)

### `maintenance_checklist_templates`
- `id` PK
- `name`, `items` JSONB (array of checklist item labels)

### `visit_checklist_instances`
- `id` PK
- `visit_id` FK
- `template_id` FK
- `results` JSONB (per-item pass/fail/note, filled by technician)

### `site_maintenance_plan_rows` (added 2026-09-30, `DECISIONS.md` §46 — the site's preventive-maintenance plan)
- `id` PK
- `site_id` FK → sites (RESTRICT) — the plan is per branch
- `template_id` FK NULL → maintenance_checklist_templates (RESTRICT) — NULL for a free "other" row
- `equipment_label` TEXT NOT NULL, non-empty — the type in Hebrew; the closed list in the UI is the active templates plus the labels already used, with no separate types table
- `quantity` INTEGER NOT NULL >= 1 — information for the technician, never per-unit marks
- `frequency_months` INTEGER NOT NULL IN (1, 2, 3, 6, 12)
- `anchor_date` DATE NOT NULL — due dates are anchor + k×frequency, clamped month arithmetic, no drift
- `active` BOOLEAN NOT NULL DEFAULT true; `disabled_at` / `disabled_by_employee_id` NULL (CHECK: active OR disabled_at IS NOT NULL) — removal is deactivation; nothing is deleted
- `created_by_employee_id` FK; `client_change_id` UUID NULL with a partial UNIQUE (creation idempotency); `version` + bump trigger; `is_demo` inherited from sites (§42)
- RLS: SELECT for staff via `auth_can_read_site(site_id)`; no customer access; carries `live_session_required` itself; writes only through the server
- Indexes: (site_id) WHERE active, and (site_id)

### `visit_maintenance_completions` (added 2026-09-30, `DECISIONS.md` §46 — append-only)
- `id` PK
- `plan_row_id` FK → site_maintenance_plan_rows (RESTRICT)
- `visit_id` FK → visits (RESTRICT); `site_id` FK → sites (RESTRICT) — deliberate denormalisation for RLS and demo filtering
- `due_date` DATE NOT NULL — the cycle's target date that was marked, not the day of the work
- `completed_by_employee_id` FK; `completed_at` TIMESTAMPTZ NOT NULL
- `checklist_instance_id` FK NULL → visit_checklist_instances (RESTRICT) — set when a template row was filled as a checklist; NULL for an "other" row, whose completion row is its whole record
- `found_defect` BOOLEAN NOT NULL DEFAULT false
- `client_change_id` UUID NULL with a partial UNIQUE (offline replay); `is_demo`
- **UNIQUE (plan_row_id, due_date)** — a cycle is marked once; a second same-day visit is answered "already done", never a duplicate
- Append-only by trigger (no UPDATE/DELETE), like `credit_notes`

---

## 10. Assets (Phase 2 — schema ready, feature not built in MVP)

### `assets`
- `id` PK
- `site_id` FK
- `name`, `model`, `manufacturer`, `serial_number`
- `location_note`
- `warranty_until` DATE NULL
- Notes: table created at MVP schema time per business decision, screens/features deferred.

---

## 11. Notifications

### `business_events` (the event itself — decoupled from delivery, per Doc 2 §10)
- `id` PK
- `event_type` (visit_scheduled, technician_en_route, sos_created, overage_approval_needed, visit_change_requested — added 2026-09-29, round 2a — etc.)
- `related_entity_type`, `related_entity_id`
- `occurred_at`

### `notification_deliveries`
- `id` PK
- `business_event_id` FK
- `recipient_type` ENUM: employee | customer_user
- `recipient_id`
- `channel` ENUM: in_app | push | whatsapp | sms | email
- `status` ENUM: pending | sent | failed | delivered
- `read_at` NULL (for in-app read/unread tracking)
- `retry_count`

---

## 12. Internal Notes & Audit

### `internal_notes`
- `id` PK
- `site_id` FK
- `body`
- `created_by_employee_id`
- Notes: never exposed to customer portal, enforced via RLS.

### `audit_log` (append-only, no UPDATE/DELETE grants to any role)
- `id` PK
- `actor_type` / `actor_id`
- `action` (e.g. "plan.changed", "overage.approved", "role.changed")
- `entity_type`, `entity_id`
- `previous_value` JSONB NULL, `new_value` JSONB NULL
- `occurred_at`
- Covers at minimum: plans, prices, overages, approvals, permission changes, assignments, charges, cancellations, freezes (per Doc 2 §9).

---

## 13. Explicit Constraints (Data Integrity — required at migration time, not left implicit)

### Exactly-one polymorphic ownership (CHECK constraints)
- `tickets`: `CHECK ( (created_by_customer_user_id IS NOT NULL)::int + (created_by_employee_id IS NOT NULL)::int = 1 )`
- `ticket_attachments`: same pattern on `uploaded_by_customer_user_id` / `uploaded_by_employee_id`.
- `time_overages`: `CHECK ( (visit_id IS NOT NULL)::int + (ticket_id IS NOT NULL)::int + (sos_request_id IS NOT NULL)::int = 1 )` — exactly one source.
- `overage_approvals`: `CHECK ( (approved_by_customer_user_id IS NOT NULL)::int + (approved_by_employee_id IS NOT NULL)::int = 1 )`.
- `device_tokens` (§14.5): same pattern on `owner_employee_id` / `owner_customer_user_id`, plus a check that `owner_type` agrees with whichever is set.
- `quotes` (§14.3): **not** exactly-one. `CHECK (site_id IS NOT NULL OR lead_id IS NOT NULL)` — a converted lead's quote legitimately carries both.
- `charges`: `charge_type` + `source_id` pair must resolve to exactly one existing row in the corresponding source table — enforced at the application/service layer (a single polymorphic FK cannot carry a native DB-level FK constraint across multiple target tables); covered by a mandatory integration test per `PERMISSION_MATRIX.md` enforcement notes.

### Unique assignments / duplicate prevention
- `visit_assignments`: `UNIQUE (visit_id, employee_id)` — a technician cannot be double-assigned to the same visit.
- `customer_user_site_access`: `UNIQUE (customer_user_id, site_id)`.
- `site_plans`: **partial unique index** `UNIQUE (site_id) WHERE valid_to IS NULL` (`site_plans_one_current_per_site`), plus a GiST exclusion constraint on overlapping `daterange(valid_from, valid_to)` rows of one site — together they enforce the confirmed business rule that a site has exactly one plan in effect at a time (§3, `DECISIONS.md` §14).
- `leads` (§14.1): `UNIQUE (converted_site_id) WHERE converted_site_id IS NOT NULL` — a retried conversion cannot produce a second site.
- `device_tokens` (§14.5): `UNIQUE (token)` — one row per installation, moved rather than duplicated when the device changes hands.
- `tickets`, `sos_requests`, `time_overages`, `charges`, `leads`: each carries a nullable `client_change_id UUID` column with a `UNIQUE` index where present — this is the database-level backstop for the API-layer `Idempotency-Key` mechanism (`API_CONTRACTS.md` §5) and the offline `client_change_id` mechanism (`OFFLINE_SYNC_SPEC.md` §3), so a retried/replayed request cannot create a duplicate row even if the application-layer idempotency check is somehow bypassed.

### Non-negative money values
- `CHECK (amount >= 0)` on: `site_plans.monthly_price`, `charges.amount`, `charges.vat_amount`, `payments.amount`, `expenses.amount`, `time_overages.estimated_extra_cost`, `quotes.agreed_price`, `credit_notes.amount`.

### Valid date ranges
- `site_plans`: `CHECK (valid_to IS NULL OR valid_to > valid_from)`.
- `visits`: `CHECK (actual_end_at IS NULL OR actual_start_at IS NULL OR actual_end_at >= actual_start_at)`.
- `waitlist_entries`: implicit via `original_visit_id` referencing a visit whose `scheduled_date` is in the future at creation time — enforced at application layer (not a static CHECK, since "future" is time-dependent).
- `assets.warranty_until`: no CHECK needed (nullable, no paired start date in MVP schema).

### Row-Level Security anchor columns
Every table above that is tenant-scoped carries (directly or via a one-hop join) a resolvable `site_id` for RLS policy purposes. Tables without a direct `site_id` column (e.g. `overage_approvals`, `ticket_status_history`, `sos_escalation_log`) resolve tenant scope via their parent FK (`time_overage_id` → `time_overages.visit_id/ticket_id/sos_request_id` → `site_id`, etc.) — each such join path must have a corresponding RLS policy and a negative-case test per `PERMISSION_MATRIX.md` enforcement notes, not just the directly-scoped tables.

---

## 14. CRM (Leads) — added after the freeze

`PRE_IMPLEMENTATION_CHECKLIST.md` §2 confirms "Leads/CRM included in MVP", and no
other frozen document ever gave it a table, a permission row or an endpoint.
This section closes that gap. Everything here is **additive**: no existing
column changes meaning, and the two amendments made to existing tables (§14.3
and §14.4) only widen a `NOT NULL` to nullable, which no existing row violates.

CRM lives in the same database as the operational system, and there is
deliberately **no second customer store**. A lead is a record of a conversation
before the business relationship exists; the moment it exists, the operational
`customers` / `sites` / `customer_users` tables own it, and the lead keeps a
pointer to them.

### 14.1 `leads`
- `id` PK
- `business_name` (required — the only required field, because a lead arriving from a web form or a WhatsApp message may carry nothing else yet)
- `contact_name`, `phone`, `email`, `address`, `service_area` — all NULL-able
- `source` ENUM: website | whatsapp | phone | referral | outbound | other
- `notes` — free text, the current state of the conversation
- `assigned_employee_id` FK → employees, NULL — **a lead may exist unassigned, and nothing assigns one automatically.** Assignment is a deliberate manual act.
- `stage` ENUM: new | contacted | needs_discovery | visit_meeting | quote_sent | negotiation | won | lost — see `STATE_MACHINES.md` §8
- `next_follow_up_at` TIMESTAMPTZ NULL — the single "next action" date. Past follow-ups are not rows; they are entries in `lead_activities`, which is where the history of the conversation is read.
- `lost_reason` TEXT NULL — required when `stage = 'lost'`
- `won_at`, `lost_at` TIMESTAMPTZ NULL
- `converted_customer_id` FK → customers NULL, `converted_site_id` FK → sites NULL, `converted_at` TIMESTAMPTZ NULL — the operational records this lead became. All three are set together or none of them is.
- `created_by_employee_id` FK → employees
- `client_change_id` UUID NULL (unique where present — the idempotency backstop, same mechanism as every other business-critical create)
- `version` INTEGER — optimistic concurrency, same as `tickets` / `sos_requests` / `time_overages`
- `created_at`, `updated_at`, `deleted_at`

Constraints:
- `CHECK (stage <> 'lost' OR (lost_reason IS NOT NULL AND length(btrim(lost_reason)) > 0))`
- `CHECK (stage <> 'lost' OR lost_at IS NOT NULL)` and `CHECK (stage <> 'won' OR won_at IS NOT NULL)`
- `CHECK` — the three conversion columns are all NULL or all populated
- `CHECK (converted_at IS NULL OR stage = 'won')` — a lead cannot become a customer without first being won
- `UNIQUE (converted_site_id) WHERE converted_site_id IS NOT NULL` — the database half of "retrying conversion cannot create a second site"

Tenant note: a lead has **no `site_id` and no tenant**, because it is not yet
anybody's customer. It belongs to the Argaman tenant, exactly as `employees`
and `audit_log` do, and no customer-side role can read one under any
circumstance.

### 14.2 `lead_activities` (append-only)
- `id` PK
- `lead_id` FK → leads
- `activity_type` ENUM: created | details_changed | assignment_changed | stage_changed | follow_up_scheduled | follow_up_changed | follow_up_completed | note_added | quote_linked | won | lost | converted
- `actor_employee_id` FK NULL (NULL for a system-generated entry)
- `body` TEXT NULL — the note, where the activity is a note
- `previous_value`, `new_value` JSONB NULL — **the changed fields only, never a copy of the record.** A lead's notes and contact details are not duplicated into history on every edit; what is kept is which field moved and between which two values.
- `occurred_at`, `created_at`

No UPDATE and no DELETE, enforced by trigger, the same way `audit_log`,
`business_events` and `sos_escalation_log` are. This is the CRM's own timeline;
`audit_log` still receives the significant actions separately, because the two
answer different questions (§12).

### 14.3 `quotes` — amended for pre-customer leads
See the amended field list in §7. The mismatch this closes, stated plainly
rather than hidden: **the existing quote model is anchored to `site_id NOT
NULL`, and a lead has no site.** A lead must be able to reach `quote_sent`
before it is a customer, so:

- `site_id` becomes nullable, `lead_id` is added, and `CHECK (site_id IS NOT NULL OR lead_id IS NOT NULL)` replaces the implicit "always a site".
- Every existing quote rule is untouched: standard versus non-standard pricing, management approval before a non-standard quote can be recorded as closed, the deal being closed outside the system, and the `pending → accepted | declined` outcome machine.
- **A lead quote is not billable while it is only a lead quote.** The billing run reads `charges.site_id`, which cannot be NULL, so `billQuotes` skips any quote with no site. Conversion sets `site_id` on the lead's quotes, and the accepted ones become billable at that moment — which is the correct business moment, since there was nobody to invoice before it.

### 14.4 `sos_requests` — amended for a site with no technician history
See §6. `assigned_employee_id` becomes nullable so that an emergency at a site
nobody has visited is *created* rather than refused. It is routed to the
office/management urgent assignment queue instead of to a guessed technician.

### 14.5 `device_tokens` — the push registry
Added by the same pass, closing the other gap the readiness audit recorded: the
ERD defined no table for device registrations, so push could not send even with
a credential.

- `id` PK
- `owner_type` ENUM: employee | customer_user, with `owner_employee_id` / `owner_customer_user_id` (exactly one populated, matching `owner_type` — the same polymorphic pattern as `notification_deliveries`)
- `platform` ENUM: ios | android | web
- `token` TEXT — **`UNIQUE`**, because a token identifies one installation of the app on one device. Re-registering a token that belonged to somebody else moves it rather than duplicating it, which is what makes a shared handset safe.
- `device_name`, `app_version` TEXT NULL — operational metadata only. No advertising identifier, no location, nothing that is not needed to tell two of a person's devices apart in a support call.
- `last_seen_at`, `revoked_at` TIMESTAMPTZ, `created_at`, `updated_at`

Multiple devices per user are supported by construction. Rotation is an upsert
on `token`. Logout and account disablement revoke; a revoked row is kept rather
than deleted, so "this device stopped receiving on this date" stays answerable.
The table has RLS enabled and **no policy at all** — it is server-owned, and no
client, not even the token's own owner, reads it directly. No provider
credential is ever stored here or anywhere a client can reach.

### 14.6 External identity — the one-time import from the temporary CRM
Added 2026-09-14 for `DECISIONS.md` §20 and `docs/TEMP_CRM_IMPORT_CONTRACT.md`.

- `leads.external_source` TEXT NULL, `leads.external_id` TEXT NULL — where an imported lead came from (`airtable`) and what it was called there. Both set or both null (`CHECK`); the pair is **unique where present** (`leads_external_identity_unique`), which is the database half of "a second import of the same export creates nothing". A lead opened in Argaman has neither.
- `lead_activities.external_source`, `lead_activities.external_id` — the same pair on a timeline entry, unique where present, so an imported entry is imported once. The timeline stays append-only; an imported entry is never rewritten.

### 14.7 `lead_import_runs`
Every run of the import, dry or real.

- `id` PK
- `run_by_employee_id` FK → employees (`owner_admin` only — `IMPLEMENTATION_PLAN.md` interpretation 16)
- `external_source` TEXT
- `leads_file_name`, `activities_file_name` TEXT NULL
- `leads_csv` TEXT, `activities_csv` TEXT NULL — the files as read, kept so a confirmation imports exactly what was previewed. Never returned by the API
- `status` TEXT: previewed | failed | imported (`CHECK`)
- `summary` JSONB — counts and the unmapped owner addresses; never a lead's contents
- `row_results` JSONB — one entry per row: the action, or every error on it
- `created_at`, `imported_at` — the latter set exactly when `status = 'imported'` (`CHECK`)

RLS enabled; `owner_admin` reads; only the service role writes. No permission-matrix row, for the reason interpretation 16 gives.

### 14.8 Demonstration data (added 2026-09-27, `DECISIONS.md` §42)
- `is_demo` BOOLEAN NOT NULL DEFAULT false on `customers`, `sites`, `site_plans`, `site_contract_terms`, `recurring_visit_patterns`, `visits`, `visit_assignments`, `tickets`, `ticket_status_history`, `sos_requests`, `sos_escalation_log`, `time_overages`, `overage_approvals`, `quotes`, `charges`, `payments`, `credit_notes`, `expenses`, `leads`, `lead_activities`, `surcharge_applications`, `quota_ledger_entries`. Marks and filters; never deletes
- On insert the flag follows the parent (trigger `inherit_demo_flag`, one per table but `customers` and `leads`): a row of a demonstration site, customer, visit, ticket, call, overage, charge or lead is demonstration data
- `employees.show_demo_data` BOOLEAN NOT NULL DEFAULT true — the employee's own "הצג נתוני הדגמה" switch
- `expenses_effective` is recreated so it carries the flag

---

## Open items still requiring final numeric decisions before migration (non-blocking for schema shape)
- ~~Exact file retention policy for `ticket_attachments`~~ — **resolved 2026-09-13** (`DECISIONS.md` §21): retained for as long as the related customer/site remains active; after the relationship ends, retained for **at least 24 months** unless a longer business or legal retention period applies. Not yet enforced by any job.
- Exact `min_visits_guaranteed` / freeze discount percentage default (50% / 2 visits) is confirmed as the applied default; per-site override already supported by schema, no further decision blocks migration.
