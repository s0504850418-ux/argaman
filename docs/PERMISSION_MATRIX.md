# ARGAMAN — Permission Matrix (Implementation-Level)

Status: FINAL FOR IMPLEMENTATION

Purpose: translate the business-level permission table (Doc 1 §3.3) into a resource × action matrix precise enough to drive RLS policies and API-layer authorization checks (per Doc 2 §19.4). "RLS will handle it" is not sufficient — every resource/action pair below must have an explicit, testable rule.

Roles: `owner_admin`, `senior_technician`, `office_staff`, `technician` (Argaman side); `primary_account_owner`, `site_employee` (Customer side).

Actions: `Read` (R), `Create` (C), `Update` (U), `Delete` (D — soft-delete unless noted), `Approve` (Ap), `Assign` (As), `ViewFinancials` (VF).

Legend: ✔ = full access to all records in tenant scope · ✔* = own-scope only (e.g. own visits) · ✘ = no access.

## Argaman-side resources

| Resource | owner_admin | senior_technician | office_staff | technician |
|---|---|---|---|---|
| `sites` (R) | ✔ | ✔ | ✔ | ✔* (sites with a visit assigned to them) |
| `sites` (C/U) | ✔ | ✘ | ✔ (C only; U limited to non-financial fields) | ✘ |
| `sites` (D / cancel) | ✔ | ✘ | ✘ | ✘ |
| `site_plans` (R) | ✔ | ✘ | ✔ | ✘ |
| `site_plans` (C — change/freeze) | ✔ | ✘ | ✔ | ✘ |
| `visits` (R) | ✔ | ✔ | ✔ | ✔* |
| `visits` (As — assign technician) | ✔ | ✔ | ✔ | ✘ |
| `visits` (cancel) | ✔ | ✘ | ✔ | ✘ |
| `tickets` (R) | ✔ | ✔ | ✔ | ✔* |
| `tickets` (C on behalf of customer) | ✔ | ✘ | ✔ | ✘ |
| `tickets` (U status) | ✔ | ✔* (only on escalated-to-them tickets) | ✘ | ✔* (own assigned tickets) |
| `tickets` (cancel, non-customer-initiated) | ✔ | ✘ | ✔ | ✘ |
| `sos_requests` (R) | ✔ | ✔ | ✔ | ✔* |
| `sos_requests` (claim/escalate) | ✘ (views only) | ✔ (claim) | ✘ | ✔* (claim own; escalate own only) |
| `sos_requests` (As — manual assignment) | ✔ | ✔ | ✔ | ✘ |
| `sos_requests` (close, with a reason — added 2026-09-24) | ✔ (any call not yet closed) | ✔* (the call they are working) | ✘ | ✔* (the call they are working) |
| `time_overages` (R) | ✔ | ✘ | ✔ | ✔* (create + view own) |
| `time_overages` (C) | ✔ | ✘ | ✔ | ✔ (create from own ticket/visit) |
| `time_overages` (Ap — manual approval) | ✔ | ✘ | ✔ | ✘ |
| `time_overages` (Ap — management_review) | ✔ | ✘ | ✘ | ✘ |
| `quotes` (R) | ✔ | ✘ | ✔ | ✘ |
| `quotes` (C, standard) | ✔ | ✘ | ✔ | ✘ |
| `quotes` (C, non-standard) | ✔ | ✘ | ✔ (create only — see Ap) | ✘ |
| `quotes` (Ap — non-standard approval) | ✔ | ✘ | ✘ | ✘ |
| `leads` (R) | ✔ | ✘ | ✔ | ✘ |
| `leads` (C/U) | ✔ | ✘ | ✔ | ✘ |
| `leads` (As — assign owner) | ✔ | ✘ | ✔ | ✘ |
| `leads` (D — soft-delete) | ✔ | ✘ | ✘ | ✘ |
| `leads` (Convert to customer) | ✔ | ✘ | ✔ | ✘ |
| `lead_activities` (R, C) | ✔ | ✘ | ✔ | ✘ |
| `device_tokens` (manage — register/revoke) | ✔* | ✔* | ✔* | ✔* |
| `charges` / `payments` (R, VF) | ✔ | ✘ | ✘ | ✘ |
| `expenses` (R, C, VF) | ✔ | ✘ | ✘ | ✘ |
| `site_contract_terms` (R, C — a site's agreed terms: service window, night coverage, SOS rate; added 2026-09-27, `DECISIONS.md` §37) | ✔ | ✘ | ✘ | ✘ |
| `credit_notes` (R, C — issue a compensation/waiver credit) | ✔ | ✘ | ✘ | ✘ |
| `expenses` import (C) | ✔ | ✘ | ✘ | ✘ |
| Financial Dashboard (R, VF) | ✔ | ✘ | ✘ | ✘ |
| `internal_notes` (R, C) | ✔ | ✔ | ✔ | ✘ |
| `employees` (R) | ✔ | ✔ | ✔ | ✘ |
| `employees` (C/U — role changes) | ✔ | ✘ | ✘ | ✘ |
| `audit_log` (R) | ✔ | ✘ | ✘ | ✘ |
| `audit_log` (U/D) | ✘ (nobody — append-only, enforced at DB grant level) | ✘ | ✘ | ✘ |
| `customer_users` (R, manage — from Argaman side) | ✔ | ✘ | ✔ (reset access, disable — never view passwords) | ✘ |
| Global Search | ✔ | ✔ | ✔ | ✘ |
| `maintenance_checklist_templates` (C/U) | ✔ | ✘ | ✔ | ✘ |
| `maintenance_catalog` (R — tiers A/B/C, their items, surcharges, SOS reasons; added 2026-09-24) | ✔ | ✔ | ✔ | ✔ |
| `maintenance_catalog` (C/U — added 2026-09-24) | ✔ | ✘ | ✘ | ✘ |
| Super-admin tenant-boundary override | ✔ (only if explicitly enabled per Doc 2 §19.18 — off by default, requires separate hardened flag, always logged to `audit_log`) | ✘ | ✘ | ✘ |

## Customer-side resources (scoped to the customer_user's own `site_id` access list — enforced via `customer_user_site_access`)

| Resource | primary_account_owner | site_employee |
|---|---|---|
| `visits` (R, own site) | ✔ | ✔ |
| `tickets` (R, C, own site) | ✔ | ✔ |
| `tickets` (cancel, within window) | ✔ | ✔ |
| `tickets` (VF — cost implications shown) | ✔ | ✘ |
| `charges` / `payments` (R, VF) | ✔ | ✘ |
| `site_plans` (R — read own current + summary) | ✔ | ✘ |
| `time_overages` (Ap — customer digital approval) | ✔ | ✘ (site_employee cannot approve spend) |
| `customer_user_site_access` (manage own org's users) | ✔ | ✘ |
| `device_tokens` (manage — register/revoke their own devices) | ✔* | ✔* |
| `leads` / `lead_activities` (any action) | ✘ | ✘ (CRM is pre-sales and internal; a lead is never anybody's customer record) |
| `internal_notes` | ✘ | ✘ (never visible to any customer role — hard rule, not just default) |
| `audit_log` | ✘ | ✘ |
| Other customers' data (any resource) | ✘ (enforced via RLS on `site_id` scope, tested explicitly per Doc 2 §19.1 IDOR checks) | ✘ |

## Enforcement notes

- Every row above must have a corresponding **automated test** (per Doc 2 §19.4 and §15) that asserts both the positive case (role can do X) and the negative case (role cannot do X) — especially cross-tenant negative cases (customer A cannot read customer B's data via any endpoint, not just the "obvious" ones).
- RLS policies implement the data-layer half of this table; the API-layer authorization middleware implements the second, independent half — per the "defense in depth" principle already established for Tenant Isolation (Doc 2 §3). Neither layer alone is sufficient.
### Rows added after the freeze (CRM and technical foundations)

The eight `leads` / `lead_activities` / `device_tokens` / `sos_requests (As)`
rows above were added when CRM was built, because the frozen matrix had no CRM
row at all — the checklist confirmed the area was in the MVP and no document
ever assigned it an authority. None of them is invented from nothing; each
mirrors the closest row the matrix already contained, and the mirror is stated
so the reasoning can be checked rather than trusted:

| Added row | Mirrors | Why that one |
|---|---|---|
| `leads` (R, C/U, As) | `quotes` (R, C) | Both are commercial pre-work owned by management and the office. No technician role holds any commercial row anywhere in this matrix, and CRM does not become the first. |
| `leads` (D) | `sites` (D / cancel) | Destroying a record of a business relationship is management's alone, as it already is for a site. |
| `leads` (Convert to customer) | `sites` (C) | Conversion literally performs `sites` (C) plus `customers` (C). It can hold no wider authority than the thing it does. |
| `lead_activities` (R, C) | `leads` (R, C/U) | The timeline is the lead; splitting their audiences would let somebody act on a lead whose history they cannot read. |
| `sos_requests` (As) | `visits` (As — assign technician) | Attaching a technician to work is one authority, whether the work is a scheduled visit or an emergency. Needed because an SOS at a site with no visit history now arrives unassigned instead of being refused. |
| `device_tokens` (manage) | — | Own-scope for every role on both sides, because it is not a business resource: it is a person registering the handset in their own pocket. Nobody, at any role, can register or revoke a device for somebody else. The registry is server-owned and has no client-readable policy at all. |

The `sos_requests` (close) row was added on 2026-09-24 on the owner's explicit
instruction, not by mirroring: a call nobody took could not be closed by anyone,
because resolving was the claim authority and management holds none. It does
not touch claim or escalation, and it adds nothing to RLS — closing is a server
write, like every SOS transition. The reason is required and lands in the
call's journal (`DECISIONS.md` §30).

### Enforcement notes (continued)

- `office_staff` "✔ (U limited to non-financial fields)" on `sites` needs a concrete column-level allow-list defined at implementation time (e.g. contact info, address — not billing fields) — flagged here as a detail to finalize during Step 0, not a blocker to freezing this matrix's shape.
