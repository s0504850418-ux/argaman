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
| `time_overages` (R) | ✔ | ✘ | ✔ | ✔* (create + view own) |
| `time_overages` (C) | ✔ | ✘ | ✔ | ✔ (create from own ticket/visit) |
| `time_overages` (Ap — manual approval) | ✔ | ✘ | ✔ | ✘ |
| `time_overages` (Ap — management_review) | ✔ | ✘ | ✘ | ✘ |
| `quotes` (R) | ✔ | ✘ | ✔ | ✘ |
| `quotes` (C, standard) | ✔ | ✘ | ✔ | ✘ |
| `quotes` (C, non-standard) | ✔ | ✘ | ✔ (create only — see Ap) | ✘ |
| `quotes` (Ap — non-standard approval) | ✔ | ✘ | ✘ | ✘ |
| `charges` / `payments` (R, VF) | ✔ | ✘ | ✘ | ✘ |
| `expenses` (R, C, VF) | ✔ | ✘ | ✘ | ✘ |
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
| `internal_notes` | ✘ | ✘ (never visible to any customer role — hard rule, not just default) |
| `audit_log` | ✘ | ✘ |
| Other customers' data (any resource) | ✘ (enforced via RLS on `site_id` scope, tested explicitly per Doc 2 §19.1 IDOR checks) | ✘ |

## Enforcement notes

- Every row above must have a corresponding **automated test** (per Doc 2 §19.4 and §15) that asserts both the positive case (role can do X) and the negative case (role cannot do X) — especially cross-tenant negative cases (customer A cannot read customer B's data via any endpoint, not just the "obvious" ones).
- RLS policies implement the data-layer half of this table; the API-layer authorization middleware implements the second, independent half — per the "defense in depth" principle already established for Tenant Isolation (Doc 2 §3). Neither layer alone is sufficient.
- `office_staff` "✔ (U limited to non-financial fields)" on `sites` needs a concrete column-level allow-list defined at implementation time (e.g. contact info, address — not billing fields) — flagged here as a detail to finalize during Step 0, not a blocker to freezing this matrix's shape.
