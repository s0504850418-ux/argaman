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
| `sites` (D — archive and restore a customer: the customer and its sites move to `cancelled`, their future scheduled visits are cancelled, nothing is deleted; `PATCH /customers/:id` with `archived`. Reinstated 2026-09-29 on the owner's instruction, round 2a item 4 — see Enforcement notes) | ✔ | ✘ | ✘ | ✘ |
| `site_plans` (R) | ✔ | ✘ | ✔ | ✘ |
| `site_plans` (C — change/freeze) | ✔ | ✘ | ✔ | ✘ |
| `site_maintenance_plans` (R, C, U — the preventive-maintenance plan of a site: equipment · quantity · every N months · anchored start; added 2026-09-30, round 2d part 2, mirroring the `site_plans` rows. The owner and the office write; removal is deactivation, never a delete. The technician meets what is due through the visit payload (`visits` own rows), never this screen; no customer role holds any of it — the plan is an internal work instruction) | ✔ | ✘ | ✔ | ✘ |
| `plan_templates` (C/U — edit the reusable template price list; narrowed to `owner_admin`, distinct from the `site_plans` row above) | ✔ | ✘ | ✘ | ✘ |
| `visits` (R) | ✔ | ✔ | ✔ | ✔* |
| `visits` (As — assign technician) | ✔ | ✔ | ✔ | ✘ |
| `visits` (cancel) | ✔ | ✘ | ✔ | ✘ |
| `visits` (resolve change request — mark the customer's latest change request handled, "טופל", with an optional note the portal shows the customer; `POST /visits/:id/change-request/resolve`; added 2026-09-29, round 2b item 8. Recorded append-only in `visit_change_request_resolutions`; resolving moves no visit) | ✔ | ✘ | ✔ | ✘ |
| `tickets` (R) | ✔ | ✔ | ✔ | ✔* |
| `tickets` (C on behalf of customer; technician/senior own-scope added 2026-09-30 on the owner's instruction, round 2c part ד.6 — a field technician may open a ticket **only for the site of a visit assigned to them that is currently `in_progress`**, and the ticket attaches to that visit; modelled on the own-scope of `tickets` (U status). Any other site, or outside a running visit, stays refused) | ✔ | ✔* (own running visit's site only) | ✔ | ✔* (own running visit's site only) |
| `tickets` (U status) | ✔ | ✔* (only on escalated-to-them tickets) | ✘ | ✔* (own assigned tickets) |
| `tickets` (cancel, non-customer-initiated) | ✔ | ✘ | ✔ | ✘ |
| `sos_requests` (R) | ✔ | ✔ | ✔ | ✔* |
| `sos_requests` (claim/escalate) | ✘ (views only) | ✔ (claim) | ✘ | ✔* (claim own; escalate own only) |
| `sos_requests` (As — manual assignment) | ✔ | ✔ | ✔ | ✔* (passing on a call assigned to them, while it is still open — DECISIONS.md §3) |
| `sos_requests` (close, with a reason — added 2026-09-24) | ✔ (any call not yet closed) | ✔* (the call they are working) | ✘ | ✔* (the call they are working) |
| `sos_requests` (record technician departure — added 2026-09-27, `DECISIONS.md` §39) | ✔ (any open call) | ✔* (the call they are working) | ✘ | ✔* (the call they are working) |
| `sos_requests` (billing decision — bill or waive a resolved, departed call with no charge yet; added 2026-09-27, `DECISIONS.md` §39) | ✔ | ✘ | ✘ | ✘ |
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
| `leads` (bulk CSV import from the temporary CRM; narrowed to `owner_admin`, distinct from the `leads` (C/U) row above) | ✔ | ✘ | ✘ | ✘ |
| `lead_activities` (R, C) | ✔ | ✘ | ✔ | ✘ |
| `device_tokens` (manage — register/revoke) | ✔* | ✔* | ✔* | ✔* |
| `own_profile` (U — own name and phone; fix run 2026-10-01, finding 13) | ✔* | ✔* | ✔* | ✔* |
| `impersonation` (C — display mode "הצגה כ…"; added 2026-10-01, finding 20: the owner's one account walking a flow as another user, entered and left through audited endpoints and carried as one header the server honours only for an authenticated owner. INSIDE the mode every request is checked against the DISPLAYED user's own rows, so this row widens nothing and no existing row or RLS policy changed. Device registration and the offline hand-in are refused in the mode; production is read-only in it except a demonstration customer's user; every audited act names the owner, marked "בוצע על ידי הבעלים במצב הצגה כ-<משתמש>") | ✔ | ✘ | ✘ | ✘ |
| `charges` / `payments` (R, VF; C — the billing run, and since the fix run of 2026-10-01 also its read-only preview `GET /billing/preview` (finding 14): the dialog's dry run prices the same charges, so it carries the same authority as the run button. The scheduled monthly run (finding 3א) authenticates as the platform like the notification dispatcher and sits in no row) | ✔ | ✘ | ✘ | ✘ |
| `expenses` (R — changed 2026-09-27, `DECISIONS.md` §41) | ✔ (all, payroll included) | ✘ | ✔ (every category except payroll — excluded in the API and in the database) | ✘ |
| `expenses` (C — changed 2026-09-27, `DECISIONS.md` §41) | ✔ | ✘ | ✔ (never into the payroll category) | ✘ |
| `expenses` (VF — totals and every figure built on expenses) | ✔ | ✘ | ✘ | ✘ |
| `site_contract_terms` (R, C — a site's agreed terms: service window, night coverage, SOS rate; added 2026-09-27, `DECISIONS.md` §37) | ✔ | ✘ | ✘ | ✘ |
| `credit_notes` (R, C — issue a compensation/waiver credit) | ✔ | ✘ | ✘ | ✘ |
| `expenses` import (C) | ✔ | ✘ | ✘ | ✘ |
| Financial Dashboard (R, VF) | ✔ | ✘ | ✘ | ✘ |
| `employee_salaries` (R, C — global monthly pay per employee, car and benefit lines, append-only history; added 2026-10-01, finding 19, "מאשר משכורות". The owner alone, in the API and in RLS — not the office, not a senior, and not the employee their own. Records and displays only: creates no expense, never touches the technician hour cost, the charges or any report, and enters no day data, offline cache or export) | ✔ | ✘ | ✘ | ✘ |
| `ops_summary` (R — the operations dashboard on the home screen: technicians in the field now, active customers, visits planned/done by day and business month. Counts only, none of them money; added 2026-09-30, round 2d item 1.6, its own row rather than a widening of the Financial Dashboard, which stays owner-only. No customer role holds it) | ✔ | ✘ | ✔ | ✘ |
| `internal_notes` (R, C) | ✔ | ✔ | ✔ | ✘ |
| `employees` (R) | ✔ | ✔ | ✔ | ✘ |
| `team_directory` (R — the active employees' name, role and telephone only, `GET /team/directory`; a narrowed projection distinct from `employees` (R) above, open to every staff role and to neither customer role; added 2026-09-28 on the owner's design-round instruction, item 12ב. Enforced at the API layer; RLS on `employees` deliberately unchanged, since row-level security cannot narrow columns) | ✔ | ✔ | ✔ | ✔ |
| `employees` (C/U — role changes) | ✔ | ✘ | ✘ | ✘ |
| `audit_log` (R) | ✔ | ✘ | ✘ | ✘ |
| `audit_log` (U/D) | ✘ (nobody — append-only, enforced at DB grant level) | ✘ | ✘ | ✘ |
| `customer_users` (R, manage — from Argaman side) | ✔ | ✘ | ✔ (reset access, disable — never view passwords) | ✘ |
| Global Search | ✔ | ✔ | ✔ | ✘ |
| `maintenance_checklist_templates` (C/U) | ✔ | ✘ | ✔ | ✘ |
| `maintenance_catalog` (R — tiers A/B/C, their items, surcharges, SOS reasons; added 2026-09-24) | ✔ | ✔ | ✔ | ✔ |
| `maintenance_catalog` (C/U — added 2026-09-24) | ✔ | ✘ | ✘ | ✘ |

## Customer-side resources (scoped to the customer_user's own `site_id` access list — enforced via `customer_user_site_access`)

| Resource | primary_account_owner | site_employee |
|---|---|---|
| `visits` (R, own site) | ✔ | ✔ |
| `visits` (respond — confirm an upcoming visit, or ask to move it while it is at least seven days away; `POST /portal/visits/:id/respond`; added 2026-09-29, round 2a item 8a. A request moves nothing: it puts the visit on the office's and the owner's "needs attention" lists) | ✔ | ✔ |
| Portal documents (R — `GET /portal/documents`: the visit reports of their sites, and the charges and payments of those sites; added 2026-09-29, round 2a item 8b. Composed of the rows above and below it, no new authority: visit reports under `visits` (R), charges and payments under `charges` / `payments` (R, VF)) | ✔ (visit reports, charges and payments) | ✔* (visit reports only — charges and payments stay the account owner's) |
| `tickets` (R, C, own site) | ✔ | ✔ |
| `tickets` (cancel, within window) | ✔ | ✔ |
| `charges` / `payments` (R, VF) | ✔ | ✘ |
| `site_plans` (R — read own current + summary) | ✔ | ✘ |
| `time_overages` (Ap — customer digital approval) | ✔ | ✘ (site_employee cannot approve spend) |
| `customer_user_site_access` (manage own org's users) | ✔ | ✘ |
| `device_tokens` (manage — register/revoke their own devices) | ✔* | ✔* |
| `own_profile` (U — own name and phone; fix run 2026-10-01, finding 13) | ✔* | ✔* |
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
| `leads` (D) | `sites` (D / cancel) *(that row was later removed as dead code, 2026-09-27 — see Enforcement notes; the reasoning here does not depend on it having a route)* | Destroying a record of a business relationship is management's alone. |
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

The `expenses` (R, C, VF) row was split into three on 2026-09-27 on the
owner's explicit instruction (part D.4 of that day's instruction,
`DECISIONS.md` §41), not by mirroring. "רישום פתוח, ראייה כספית סגורה": every
office employee records an expense and reads the rows; only management sees a
total, and nothing built on one. What changed, and nothing else:

| Row | Before | After |
|---|---|---|
| `expenses` (R) | owner_admin ✔ · office_staff ✘ | owner_admin ✔ (all) · office_staff ✔ except the payroll category |
| `expenses` (C) | owner_admin ✔ · office_staff ✘ | owner_admin ✔ · office_staff ✔ (never payroll) |
| `expenses` (VF) | owner_admin ✔ | unchanged |
| `expenses` import (C) | owner_admin ✔ | unchanged — the import history is read under it too |
| Financial Dashboard (R, VF) | owner_admin ✔ | unchanged |

The payroll category is closed to the office in both layers: the API leaves it
out of every read the office can make and refuses a payroll expense from them
as a category that does not exist; RLS hides payroll rows and the payroll
category from `office_staff`; and a database trigger refuses a payroll expense
whose recorder is not `owner_admin` on every connection, the server's
privileged one included. The expense-category list stays owner-managed
(`DECISIONS.md` §16): its writes are authorized under `expenses` (VF).

### Rows added 2026-09-27, found by the frozen-docs audit and confirmed by the owner

Two rows narrow a general row above to `owner_admin` alone in the code, but
had no row of their own naming that narrowing — a reader of only this
document would wrongly conclude `office_staff` can exercise them, since the
general row grants it:

| New row | General row it narrows | Why the code is stricter |
|---|---|---|
| `leads` (bulk CSV import from the temporary CRM) | `leads` (C/U) | A bulk import can create or silently overwrite many records at once from an external file; the owner confined it to `owner_admin` (`lead-imports.ts`, citing `IMPLEMENTATION_PLAN.md` interpretation 16) rather than extend the office's ordinary create/update authority to it. |
| `plan_templates` (C/U — the reusable template price list) | `site_plans` (C — change/freeze) | Editing the *template* changes what every future plan is priced from; changing one *site's* plan (the general row) does not. `plan-templates.ts` narrows editing the shared catalog to `owner_admin`. |

Two more rows exist in code (2026-09-27, `DECISIONS.md` §39 — the SOS
arrival-to-departure billing mechanism) with no row naming them at all:

| New row | Mirrors | Why that one |
|---|---|---|
| `sos_requests` (record technician departure) | `sos_requests` (close, with a reason) | Recording that the handling technician left is part of working the same call, by the same person, the same way closing it is — not a separate authority. |
| `sos_requests` (billing decision) | `charges` / `payments` (R, VF) | Deciding whether an unbillable-so-far call becomes a charge or a waiver is a financial decision on the call, not an operational one — the same authority that already gates seeing and issuing charges generally. |

### Enforcement notes (continued)

- **Initial-password mode is `owner_admin` alone (2026-09-29, round 2b item 6, `DECISIONS.md` §8 as amended).** `POST /employees/invite` with `initial_password: true` and `POST /employees/:id/password-reset` with `mode: "initial_password"` issue a credential, and issuing a credential is management's. The invite route already runs under `employees` (C), which is `owner_admin`-only; the reset route runs under `employees` (C/U), also `owner_admin`-only today — and, because §8 names the role rather than the row, the handler additionally refuses the initial-password mode to anyone but `owner_admin` explicitly (`routes/identity.ts`), so a future widening of the general row cannot silently widen this. `office_staff` holds neither employee route today (both rows are ✘ for it), and the mode's own refusal tells it plainly that issuing a password is management's while a reset *link* is the office path on the customer side. The customer-user reset has no such mode: its schema takes no `mode` at all.
- `office_staff` "✔ (U limited to non-financial fields)" on `sites` needs a concrete column-level allow-list defined at implementation time (e.g. contact info, address — not billing fields) — flagged here as a detail to finalize during Step 0, not a blocker to freezing this matrix's shape. *(Finalized in code as `SITE_NON_FINANCIAL_COLUMNS`: name, address, service area; on 2026-09-29, round 2a, the branch's contact name and telephone and its regular technician joined it — contact info is this note's own example, and choosing who is sent is the office's `visits` (As) authority.)*
- **`sites` (D) reinstated, 2026-09-29.** The 2026-09-27 audit removed the row below as having no route and said it would earn its row back "against the code that actually implements it". Round 2a item 4 built it: archiving a customer (`PATCH /customers/:id` with `archived: true` and a reason) moves the customer and all its sites to `cancelled` and cancels their future scheduled visits; restoring (`archived: false`) moves them back to `active` and regenerates their visits in the same transaction. Nothing is deleted, charges and history stay, and a cancelled site is neither rolled forward nor billed for a new month. `owner_admin` only, as the removed row said.
- **Two rows removed, found by the 2026-09-27 frozen-docs audit and confirmed by the owner as dead, not aspirational:**
  - `sites` (D / cancel) — no route anywhere in the API, and cancellation is a status change on `sites.status` (the enum already has `cancelled`), not a delete; no code path sets it either. Nobody, including `owner_admin`, could exercise this row. If a cancel action is ever built, it earns its row back then, against the code that actually implements it.
  - `tickets` (VF — cost implications shown, customer side) — was defined in `permissions.ts` but no route ever called it. The one financially-adjacent field a ticket exposes today, its quota/remaining-hours, is gated through `site_plans` (R) instead, which happens to carry the same `primary_account_owner`/`site_employee` split — correct by coincidence, not because this row was wired up.
- **Super-admin tenant-boundary override — removed, not just disabled.** The row that used to describe it (an owner_admin-only flag, off by default) is gone from this document: the capability was permanently retired by the owner's decision on 2026-09-24 (`DECISIONS.md` §35), and no code path can turn it back on (`packages/server-core/src/routes/employees.ts` refuses any request to enable it). There is nothing left to grant, so there is no row.
- **The assigned-technician list filter is staff-only (2026-09-30, round 2d item 1.2).** `GET /visits?technician_id=` and `GET /tickets?technician_id=` narrow to rows the named employee holds a live `visit_assignments` row on. No scope changes — the `visits` (R) and `tickets` (R) rows above stand as they are, and a technician's own-scope narrowing still applies on top of the filter — but a **customer caller sending the parameter is refused** (`ROLE_NOT_PERMITTED`, the `plan_template_id` precedent): who is assigned where is staff information, hidden from customers on the single-visit read as well (round 2b item 10).
