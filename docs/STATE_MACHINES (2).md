# ARGAMAN — State Machines (Pre-Implementation)

Status: FINAL FOR IMPLEMENTATION

Purpose: every entity with a `status` field must only move between states via the transitions defined here. No status field is free-text-settable from any value to any value (per Doc 2 §19.10). Enforce at the API/service layer (not just DB constraint), and log every transition to the entity's own history table (e.g. `ticket_status_history`) or to `audit_log` where noted.

---

## 1. Ticket

States: `open` → `assigned_to_visit` → `in_progress` → `done` | `incomplete` → `cancelled`

Allowed transitions:
- `open` → `assigned_to_visit` (system, on creation — default visit assignment or customer's manual choice)
- `assigned_to_visit` → `in_progress` (technician starts work)
- `in_progress` → `done` (technician closes; **requires photo attachment**, business rule)
- `in_progress` → `incomplete` (technician closes with `incomplete_reason` populated; requires management decision on next step — cancel / defer / move to next visit, per business rule)
- `incomplete` → `assigned_to_visit` (management moves it to a future visit)
- `incomplete` → `cancelled` (management cancels)
- `open` | `assigned_to_visit` → `cancelled` (customer self-cancel, only allowed until: 1 day before visit, until 16:00 — enforced at API layer, not DB)
- `assigned_to_visit` → `cancelled` (management/office cancel, any time)

Explicitly forbidden: `done` → anything (terminal state). `cancelled` → anything (terminal state).

---

## 2. Visit

States: `scheduled` → `in_progress` → `completed` | `cancelled`

Allowed transitions:
- `scheduled` → `in_progress` (first ticket/technician activity starts, or explicit technician check-in equivalent)
- `in_progress` → `completed` (all assigned tickets reach a terminal state)
- `scheduled` → `cancelled` (customer, only if ≥7 days ahead — enforced at API layer; triggers `waitlist_entries` row) | (management, any time)

Explicitly forbidden: `completed` → anything. `cancelled` → anything.

Note: cancelling/regenerating visits via plan changes only affects `scheduled` visits with `scheduled_date` in the future; `completed`/`in_progress`/past `cancelled` visits are never rewritten (per business decision).

---

## 3. SOS Request

States: `open` → `claimed` → `en_route` → `resolved` | `escalated` → `claimed` (by senior) → ... → `resolved`

Allowed transitions:
- `open` → `claimed` (any of: assigned technician, senior technician — first to update status "claims" it, stopping reminder escalation)
- `claimed` → `en_route` → `resolved`
- `claimed` (by regular technician) → `escalated` (technician-initiated only, per business rule — never automatic, never management-initiated)
- `escalated` → `claimed` (senior technician picks it up; original technician's assignment remains visible for audit but is no longer the active handler)
- any pre-`resolved` state → `resolved`

Explicitly forbidden: `resolved` → anything (terminal). Escalation can only be triggered by the assigned technician, never skipped directly to senior without a `claimed` state first.

Reminder/escalation timer logic (not a status per se, but governs `sos_escalation_log` events): reminders fire on a schedule until `claimed`; arriving after the 3-hour SLA (specifically from the 4th hour onward) triggers an automatic compensation flag on the eventual `charges` record — this is a side-effect, not a state transition.

---

## 4. Time Overage

States: `pending_customer_approval` | `pending_manual_approval` → `approved` | `rejected` → (if approved) `management_reviewed`

Allowed transitions:
- created → `pending_customer_approval` (default path — system sent digital approval request to customer)
- created → `pending_manual_approval` (fallback path — customer unreachable, office staff records manual approval per business rule: **only office staff**, not technicians, can record manual approval)
- `pending_customer_approval` → `approved` (customer accepts in-app)
- `pending_customer_approval` → `rejected` (customer declines in-app) — **work does not proceed on the additional/paid portion**; the underlying ticket is marked `done` with a reason noting the declined overage (per business rule: "completed with reason")
- `pending_customer_approval` → `pending_manual_approval` (timeout / customer unreachable — no auto-approval ever, per business rule)
- `pending_manual_approval` → `approved` | `rejected` (office staff decision, fully logged with approver identity)
- `approved` → `management_reviewed` (final management sign-off before becoming a `charges` record — required for every approved overage per the two-stage model)

Special case: urgent situation where stopping work is unsafe — technician may proceed before approval **only** with subsequent management sign-off (`pending_manual_approval` path with a `emergency_proceed = true` flag, still requires `management_reviewed`).

Explicitly forbidden: no overage becomes a `charges` record without passing through `management_reviewed`.

---

## 5. Quote

States: `pending` → `accepted` | `declined`

Allowed transitions:
- created → `pending`
- `pending` → `accepted` (recorded by any authorized staff member after deal closed by phone/WhatsApp, per business rule — the system never negotiates or digitally approves quotes)
- `pending` → `declined`

Note: if `is_standard = false` (a non-standard or costly part/material — see `ERD.md` for the parts-only scope of Quotes), a `management_approved_by` value is required **before** the quote can be sent/recorded as closed — enforced at API layer, not just documented.

---

## 6. Charge

States: `unpaid` → `paid`

Allowed transitions:
- created (from plan billing cycle, approved overage, resolved SOS, or accepted quote) → `unpaid`
- `unpaid` → `paid` (manual payment recording by **`owner_admin` only** — corrected during final consistency review; see `PERMISSION_MATRIX.md` and `ERD.md` `payments` table, both of which now state this restriction explicitly rather than the previously inconsistent "staff" wording)

Explicitly forbidden: no transition back to `unpaid` once `paid` (correction requires a new offsetting/adjustment record, never rewriting the original — preserves the append-only financial audit trail). **No `partially_paid` state exists in MVP** — partial payments are not supported; a charge is binary unpaid/paid (confirmed, not an open decision — see `ERD.md` §Open items).

---

## 7. Site Plan (versioning, not a traditional state machine, but governed by rules)

Not a status-transition state machine — governed by **insert-new-row, close-previous-row** versioning (see ERD.md `site_plans`). Business rules enforced at API layer:
- Downgrade not permitted — only upgrade or lateral (freeze) changes.
- Any change requires the "1 month notice" business rule to be respected (enforced as a `valid_from` date ≥ today + 30 days for standard changes; freeze may have different lead time per the customer-specific negotiation already established).
