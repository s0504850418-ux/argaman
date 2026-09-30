# ARGAMAN — State Machines (Pre-Implementation)

Status: FINAL FOR IMPLEMENTATION

Purpose: every entity with a `status` field must only move between states via the transitions defined here. No status field is free-text-settable from any value to any value (per Doc 2 §19.10). Enforce at the API/service layer (not just DB constraint), and log every transition to the entity's own history table (e.g. `ticket_status_history`) or to `audit_log` where noted.

---

## 1. Ticket

States: `open` → `assigned_to_visit` → `in_progress` → `done` | `incomplete` → `cancelled`

Allowed transitions:
- `open` → `assigned_to_visit` (system, on creation — default visit assignment or customer's manual choice)
- `assigned_to_visit` → `in_progress` (technician starts work)
- `in_progress` → `done` (technician closes; **requires closure evidence: an "after" photo attachment OR a non-empty closing note**, business rule — the note alternative added 2026-09-30 on the owner's decision, round 2c part ד.7; until then the photo alone. Enforced in the shared evaluator and backstopped in the database, which accepts the note through the same-transaction `ticket_status_history` row)
- `in_progress` → `incomplete` (technician closes with `incomplete_reason` populated; requires management decision on next step — cancel / defer / move to next visit, per business rule. Since 2026-09-30 (round 2c part ד.6) a technician- or senior-created ticket left `incomplete` is moved **automatically, as the system**, to the site's next scheduled visit when its visit completes, keeping the technician's note; with no future scheduled visit, and for office- or customer-created tickets, the management-decision flow above is unchanged)
- `incomplete` → `assigned_to_visit` (management moves it to a future visit; also the system's automatic carry-over above)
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
- any pre-`resolved` state → `closed_without_service` (added 2026-09-24, `DECISIONS.md` §33: closed administratively **without service**, through `POST /sos/:id/close` only, with a required reason; who, when and whether the arrival target was missed are recorded. Terminal. Never billed; never counted as handled)

Who may take `→ resolved`: the technician or senior working the call. Management never marks a call handled; it closes one **without service** instead (`closed_without_service`, `DECISIONS.md` §33).

Explicitly forbidden: `resolved` → anything (terminal); `closed_without_service` → anything (terminal). Escalation can only be triggered by the assigned technician, never skipped directly to senior without a `claimed` state first.

Note (frozen decision, amended 2026-09-29): **a new request goes to the site's regular technician** (`DECISIONS.md` §3: the one set on the site, otherwise the one most recently sent there), **and a site with neither gets no guess.** The request is created and escalated exactly as any other, in state `open` with `assigned_employee_id` null, and it sits in the office/management urgent assignment queue until somebody assigns a technician through `POST /sos/:id/assign`. Assignment is not a state transition — an unassigned request is already `open`, its three-hour commitment is already fixed, measured from the commitment start (`DECISIONS.md` §38: the opening time if inside the site's service window, otherwise the opening of its next window), not from `requested_at`, and the broadcast has already reached every senior technician and management. No availability heuristic and no geographic rule is applied, because none has been defined.

Reminder/escalation timer logic (not a status per se, but governs `sos_escalation_log` events): reminders fire on a schedule until `claimed` — only inside the site's service window (`DECISIONS.md` §37–38, amended 2026-09-27: by default Sunday to Thursday 07:00–21:00 Jerusalem; a site with night coverage is reminded at night too), and never later than three hours after the arrival target, when the call is marked for manual handling instead (`DECISIONS.md` §30); arriving after the 3-hour SLA (specifically from the 4th hour onward) raises the late-arrival flag (`compensation_due`, which keeps its name) on the call and on its eventual `charges` record, so that management is told — it earns the customer no compensation (the owner's decision, recorded in `DECISIONS.md` §38); this is a side-effect, not a state transition.

Note (pricing, **as amended 2026-09-27, `DECISIONS.md` §32**): the site's SOS rate is the call-out fee, which includes the first hour, **and** the rate of every hour beyond it, in proportion to the time worked to the second — no rounding to the hour, half an hour beyond the first is half the rate. The rate is read from the site's contract terms in force when the call was opened (`DECISIONS.md` §37), and if they set none, from the plan version in force then. The time runs from the technician's **arrival to their departure** from the site (`DECISIONS.md` §39); closing the call is an administrative act and is not billed, and a call closed with an arrival but no departure waits for a management decision instead of being billed. The late-arrival flag above is unaffected: it tells management of the late arrival, and it never reduces the charge or calls for a credit note. (Until 2026-09-24 the package figure was an hourly rate; from 2026-09-24 to 2026-09-27 every hour beyond the first cost a fixed 300.)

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

Note: if `is_standard = false` (a non-standard or costly part/material — see `ERD.md` §7 for the parts-only scope of Quotes, `DECISIONS.md` §17), a `management_approved_by` value is required **before** the quote can be sent/recorded as closed — enforced at API layer, not just documented. No numeric threshold separates standard from non-standard; the flag is the office's judgement and the approval gate is the whole mechanism.

Note (CRM pass): a quote may now belong to a pre-customer `leads` row instead of a `site` (`ERD.md` §14.3). **None of the rules above changes.** The same states, the same management approval, the same "closed outside the system and recorded here". The one consequence is downstream rather than in this machine: an accepted quote becomes billable only once it has a site, which happens at conversion. A lead-owned quote is still a parts/materials quote (`DECISIONS.md` §17).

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

---

## 8. Lead (CRM) — added after the freeze

States: `new` → `contacted` → `needs_discovery` → `visit_meeting` → `quote_sent` → `negotiation` → `won` | `lost`

The pipeline is an **order**, and the order is the rule. Allowed transitions:

- Any stage → any **later** stage in the list above. Skipping forward is allowed and is not a separate kind of move: a referral can arrive with a meeting already booked, and forcing it to be clicked through four stages first would only produce a false history.
- Any non-terminal stage → `lost`, at any point, with a `lost_reason`. A conversation can go cold anywhere.
- `new` is the only initial state.

**`quote_sent` is a sales-stage label.** It records where the conversation is; it does not require that a `quotes` row exists for the lead, and reaching it creates none (`DECISIONS.md` §17). When a lead does own a quote, that quote is for parts/materials like every other (§5).

Explicitly forbidden:

- **Backwards.** A lead does not return from `negotiation` to `contacted`. What actually happened stays visible in `lead_activities`; rewriting the stage would erase it.
- `won` → anything, and `lost` → anything. Both are terminal (enforced by trigger as well as by the service layer, like every other terminal state in this document).
- `lost` without a reason — refused with `VALIDATION_FAILED` on the `lost_reason` field, not silently accepted.

**Winning is not converting.** `stage = 'won'` records that the deal was agreed; it creates nothing. The operational records are created by a separate, explicit `POST /leads/:id/convert`, which is only available once the lead is won, and which is idempotent: called twice it returns the same customer and the same site rather than a second pair. The lead row survives conversion and keeps its whole activity history, with `converted_customer_id` / `converted_site_id` / `converted_at` pointing at what it became.

## 9. Follow-ups (CRM)

Not a status machine. A lead carries one `next_follow_up_at`, which is the next action somebody owes it. Scheduling, changing and completing are all recorded in `lead_activities`; completing simply clears the date. "Today" and "overdue" are therefore comparisons against that single column in the business timezone, not a separate table with its own lifecycle.
