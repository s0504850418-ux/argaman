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

### `sites` (the actual billing/operational unit — one per branch)
- `id` PK
- `customer_id` FK → customers
- `name`
- `address`
- `status` ENUM: active | frozen | cancelled
- `service_area` / `territory` (free text or FK to future `territories` table — MVP: simple text field, Jerusalem only today)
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

---

## 3. Plans, Pricing, Versioning

### `plan_templates` (the 4 base plan definitions, editable via admin UI — not hard-coded)
- `id` PK
- `name`
- `visits_per_month`
- `hours_per_visit`
- `monthly_price` NUMERIC
- `is_active` BOOLEAN

### `site_plans` (the actual plan instance applied to a site — fully versioned)
- `id` PK
- `site_id` FK
- `based_on_template_id` FK nullable (nullable = fully custom)
- `plan_type` ENUM: standard | frozen (explicit column — drives the freeze-specific fields below and the application-layer rules in STATE_MACHINES.md)
- `visits_per_month`, `hours_per_visit`, `monthly_price` (snapshot fields — can diverge from template)
- `min_visits_guaranteed` INTEGER NULL (only meaningful when `plan_type = 'frozen'`; default 2 per business decision, overridable per site)
- `discount_notes` (free text)
- `valid_from` DATE NOT NULL
- `valid_to` DATE NULL (NULL = currently active)
- `change_reason` (free text, e.g. "upgrade", "freeze", "customer request")
- `created_by` FK → employees
- Notes: **never UPDATE a row in place for a price/terms change** — insert a new row with `valid_from`, close the previous row's `valid_to`. This is the Versioning mechanism referenced throughout Doc 2 §6, §19.19.
- Business rule: downgrade not permitted (upgrade-only, per business decision). Enforce at application layer.
- Freeze default: `plan_type = 'frozen'`, reduced price (default 50% of the standard plan being frozen), `min_visits_guaranteed = 2` — both editable per-site per business decision ("משתנה לפי לקוח").
- **Confirmed business rule: a site has exactly one plan in effect at a time** — never two concurrent plans (e.g. a maintenance plan plus a separate SOS-only agreement running side by side). This is enforced by a partial unique constraint, see §13.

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
- `assigned_employee_id` FK (the regular technician, default routing target)
- `status` — see STATE_MACHINES.md
- `requested_at`
- `arrival_target_at` (requested_at + 3h business SLA)
- `technician_arrived_at` NULL
- `escalated_to_employee_id` NULL (senior technician, if escalation occurred)

### `sos_escalation_log` (append-only — never a JSON blob per Doc 2 §8)
- `id` PK
- `sos_request_id` FK
- `event_type` ENUM: created | reminder_sent | escalated_by_technician | claimed | resolved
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
- `site_id` FK
- `source` ENUM: technician_identified | customer_requested
- `description`
- `is_standard` BOOLEAN (true = a common/inexpensive part or material within a pre-approved threshold — office staff can quote and close it without management sign-off; false = a non-standard or costly part, requiring management approval before closing)
- `management_approved_by` FK NULL (employees, required if `is_standard = false`)
- `closed_outside_system` BOOLEAN DEFAULT true (per business decision — deal is closed over phone/WhatsApp)
- `closed_by_employee_id` FK NULL (who recorded the closed deal — anyone authorized)
- `outcome` ENUM: pending | accepted | declined
- `agreed_price` NUMERIC NULL
- **Scope clarification (business rule, confirmed):** a `quote` is exclusively for the cost of **parts/materials** needed to complete a repair — never for labor/work time, and never for selling a subscription plan. Labor time is always covered by one of two existing mechanisms: the site's plan hours (if the work fits within what's already allocated) or `time_overages` (if it needs more time than the plan allocates) — there is no third "quote the job itself" path. Offering a subscription plan to a prospective new customer (office staff's other pricing-facing activity) is not a `quotes` record at all — it is simply the sales conversation that, if accepted, results directly in a new `site_plans` row for that site; no separate object represents the offer itself.

---

## 8. Money — Charges, Payments, Expenses

### `charges` (the append-only financial ledger — always a snapshot, never a live pointer)
- `id` PK
- `site_id` FK
- `charge_type` ENUM: plan_monthly | sos | overage | quote_work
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
- `related_charge_id` FK NULL (optional — links a credit to the specific charge it offsets, e.g. an SOS charge receiving a late-arrival compensation credit; NULL for a general goodwill credit not tied to one charge)
- `amount` NUMERIC, `CHECK (amount >= 0)` (stored as a positive magnitude; always applied as a deduction — never mixed into `charges.amount` sign conventions, keeping the non-negative-money rule in §13 uniform across every money column in the schema)
- `reason` (free text — e.g. "SOS arrival SLA compensation", "goodwill waiver on overage")
- `issued_by_employee_id` FK → employees — **`owner_admin` only**, consistent with all other financial-authorization rules in this schema
- `issued_at`
- Notes: this is a **technical completeness fix**, not a new business policy. It gives the already-established business rules ("לקוח מפוצה" on late SOS arrival; "ויתור מוחלט על חיוב חריגה") an actual place to be recorded, without touching the `charges`/`STATE_MACHINES.md` unpaid→paid flow at all. The exact compensation amount/percentage for any given incident remains an operational judgment call made by `owner_admin` at time of issuance (per-incident), not a stored system parameter — that is expected and does not block implementation. Net amount owed by a site = `SUM(charges.amount WHERE status='unpaid')` minus `SUM(credit_notes.amount)` for that site, computed at the financial-reporting layer, not double-stored.

### `expenses`
- `id` PK
- `category` (a closed list managed by the business owner — not free text; new categories can be added by the owner as needed, per confirmed business rule)
- `date`, `amount`, `description`
- `source` ENUM: manual | excel_import
- `import_batch_id` NULL FK → `excel_import_batches`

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
- `event_type` (visit_scheduled, technician_en_route, sos_created, overage_approval_needed, etc.)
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
- `charges`: `charge_type` + `source_id` pair must resolve to exactly one existing row in the corresponding source table — enforced at the application/service layer (a single polymorphic FK cannot carry a native DB-level FK constraint across multiple target tables); covered by a mandatory integration test per `PERMISSION_MATRIX.md` enforcement notes.

### Unique assignments / duplicate prevention
- `site_plans`: **partial unique index** `UNIQUE (site_id) WHERE valid_to IS NULL` — enforces the confirmed business rule that a site has exactly one currently-active plan at a time (no concurrent plans on the same site).
- `visit_assignments`: `UNIQUE (visit_id, employee_id)` — a technician cannot be double-assigned to the same visit.
- `customer_user_site_access`: `UNIQUE (customer_user_id, site_id)`.
- `tickets`, `sos_requests`, `time_overages`, `charges`: each carries a nullable `client_change_id UUID` column with a `UNIQUE` index where present — this is the database-level backstop for the API-layer `Idempotency-Key` mechanism (`API_CONTRACTS.md` §5) and the offline `client_change_id` mechanism (`OFFLINE_SYNC_SPEC.md` §3), so a retried/replayed request cannot create a duplicate row even if the application-layer idempotency check is somehow bypassed.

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

## Open items still requiring final numeric decisions before migration (non-blocking for schema shape)
- Exact `min_visits_guaranteed` / freeze discount percentage default (50% / 2 visits) is confirmed as the applied default; per-site override already supported by schema, no further decision blocks migration.
- ~~Exact file retention policy for `ticket_attachments`~~ — **resolved in `MASTER_PLAN.md` (Phase 23):** retained for as long as the related customer/site remains active; after the relationship ends, retained for at least 24 months, unless a longer business or legal retention period applies.
