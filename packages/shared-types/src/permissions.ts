import type { CustomerUserRole, EmployeeRole } from './enums.ts';

/**
 * PERMISSION_MATRIX.md, transcribed as data.
 *
 * This file is the single machine-readable copy of the matrix. Three things
 * read it and must never disagree:
 *   1. the API-layer authorization middleware,
 *   2. the RLS policy migrations (asserted against this table by the
 *      integration suite),
 *   3. the data-driven permission test suite, which generates a positive, a
 *      negative and — where relevant — a cross-tenant case from every entry.
 *
 * Because the tests are generated from here rather than hand-written, the
 * matrix document and the enforcement cannot silently drift apart.
 */

export const PERMISSION_RESOURCES = [
  'sites',
  'site_plans',
  /**
   * The preventive-maintenance plan of a site (round 2d part 2): what each
   * visit asks for — equipment, quantity, every N months, anchored start.
   * Written by the owner and the office; the technician meets the due rows
   * through the visit payload, never through the plan screen.
   */
  'site_maintenance_plans',
  /** A site's agreed terms: service window, night coverage, SOS rate (2026-09-27). */
  'site_contract_terms',
  /** A customer's billing method, due-date rule, late-fee percent and credit limit (2026-09-27). */
  'customer_payment_terms',
  'visits',
  'tickets',
  'sos_requests',
  'time_overages',
  'quotes',
  'leads',
  'lead_activities',
  'device_tokens',
  /**
   * The caller's own name and telephone (fix run 2026-10-01, finding 13).
   * Own-scope for every role on both sides, like the device registry: a
   * person corrects their own card and nobody else's. The sign-in email is
   * not part of it - it moves only through the office's identity operations.
   */
  'own_profile',
  'charges',
  'payments',
  'expenses',
  'credit_notes',
  'financial_dashboard',
  /**
   * The operations dashboard (owner instruction, round 2d item 1.6): counts
   * with no money in them — technicians in the field now, active customers,
   * visits planned and carried out. Its own row rather than a widening of
   * `financial_dashboard`, which stays owner-only: the office reads
   * operations, never money.
   */
  'ops_summary',
  /**
   * Employee salaries (owner approval 2026-10-01, finding 19): global
   * monthly pay, car and benefits, append-only. The owner's alone — not the
   * office, not a senior, not the employee their own — and never linked to
   * the money tables: it records and displays, nothing more.
   */
  'employee_salaries',
  /**
   * Display mode (finding 20, 2026-10-01): entering "הצגה כ…". The mode
   * itself changes no permission - every request in it is checked against
   * the DISPLAYED user's own rows - and only the owner may enter.
   */
  'impersonation',
  'internal_notes',
  'employees',
  /**
   * The team directory: name, role and telephone of active colleagues — the
   * narrowed projection every staff role may read (owner instruction,
   * 2026-09-28, item 12ב), unlike the full `employees` resource, which a
   * technician may not.
   */
  'team_directory',
  'audit_log',
  'customer_users',
  'customer_user_site_access',
  'global_search',
  'maintenance_checklist_templates',
  /** Tiers A/B/C, their items, surcharges and SOS reasons (2026-09-24). */
  'maintenance_catalog',
  'tenant_boundary',
  'offline_reconciliation',
] as const;
export type PermissionResource = (typeof PERMISSION_RESOURCES)[number];

export const PERMISSION_ACTIONS = [
  'read',
  'create',
  'update',
  'delete',
  'cancel',
  'assign',
  'claim',
  'escalate',
  /** Closing an SOS with a stated reason (2026-09-24). */
  'close',
  'update_status',
  'create_on_behalf',
  'create_standard',
  'create_non_standard',
  'approve_customer',
  'approve_manual',
  'approve_management_review',
  'approve_non_standard',
  /** Lead → customer. Its own action because it creates operational records. */
  'convert',
  'record_payment',
  'import',
  'manage',
  'view_financials',
  'override',
  /** A customer's answer to an upcoming visit: confirm it, or ask to move it (2026-09-29). */
  'respond',
  /** The office marks a customer's change request handled — "טופל" (round 2b, 2026-09-29). */
  'resolve_change',
] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

/**
 * `all`  — every record inside the actor's tenant scope (matrix check mark)
 * `own`  — only records the actor is personally attached to (matrix check*)
 * `none` — no access at all (matrix cross)
 *
 * `all` is never global: it is always bounded by tenant isolation. The only
 * escape hatch is the `tenant_boundary/override` entry, which is off by
 * default and always audited (Doc 2 section 19.18).
 */
export const PERMISSION_SCOPES = ['all', 'own', 'none'] as const;
export type PermissionScope = (typeof PERMISSION_SCOPES)[number];

export interface EmployeePermissionEntry {
  resource: PermissionResource;
  action: PermissionAction;
  scopes: Readonly<Record<EmployeeRole, PermissionScope>>;
  /** Verbatim qualifier from the matrix, kept so the two stay traceable. */
  note?: string;
}

export interface CustomerPermissionEntry {
  resource: PermissionResource;
  action: PermissionAction;
  scopes: Readonly<Record<CustomerUserRole, PermissionScope>>;
  note?: string;
}

const N = 'none' as const;
const A = 'all' as const;
const O = 'own' as const;

/** PERMISSION_MATRIX.md — "Argaman-side resources". */
export const EMPLOYEE_PERMISSION_MATRIX: readonly EmployeePermissionEntry[] = [
  {
    resource: 'sites',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: O },
    note: 'technician: sites with a visit assigned to them',
  },
  {
    resource: 'sites',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'sites',
    action: 'update',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'office_staff limited to the non-financial column allow-list (SITE_NON_FINANCIAL_COLUMNS)',
  },
  {
    resource: 'sites',
    action: 'delete',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note:
      'Archive (and restore) a customer: the customer and its sites move to status cancelled and ' +
      'their future scheduled visits are cancelled — nothing is deleted. The row the frozen-docs ' +
      'audit removed from PERMISSION_MATRIX.md on 2026-09-27 as having no route; it earned the ' +
      "route back on the owner's instruction of 2026-09-29 (round 2a, item 4): PATCH " +
      '/customers/:id with `archived`.',
  },
  {
    resource: 'site_plans',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'site_plans',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'plan change / freeze — always a new version row, never an in-place update',
  },
  {
    resource: 'site_maintenance_plans',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note:
      'Added 2026-09-30 (round 2d part 2), mirroring site_plans (R): the plan screen on the ' +
      "site card. The technician reads what is due through the visit payload (visits' own " +
      'rows), never this screen.',
  },
  {
    resource: 'site_maintenance_plans',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'adding a plan row; the owner and the office write (owner decision, round 2d)',
  },
  {
    resource: 'site_maintenance_plans',
    action: 'update',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'editing a row, deactivating it, bringing it back; nothing is ever deleted',
  },
  {
    resource: 'site_contract_terms',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note:
      "Added 2026-09-27 on the owner's decision (DECISIONS.md section 37): contract terms are a " +
      'separate entity from plan versions and are management only. "Two entities, two ' +
      'permissions" — the office keeps site_plans (C) unchanged.',
  },
  {
    resource: 'site_contract_terms',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'a new version closes the previous one; a version is never edited in place',
  },
  {
    resource: 'customer_payment_terms',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note:
      'Not yet transcribed into PERMISSION_MATRIX.md (owner instruction, 2026-09-27, ' +
      '"תנאי תשלום לפי חוזה" — see the pending report for the exact row to add). Mirrors ' +
      "site_contract_terms exactly: a customer's payment terms are a separate, versioned " +
      'entity, management only, in the API and in RLS.',
  },
  {
    resource: 'customer_payment_terms',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'a new version closes the previous one; a version is never edited in place',
  },
  {
    resource: 'visits',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: O },
  },
  {
    resource: 'visits',
    action: 'assign',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: N },
  },
  {
    resource: 'visits',
    action: 'cancel',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'visits',
    action: 'resolve_change',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note:
      "Added 2026-09-29 on the owner's instruction (round 2b, item 8): POST " +
      "/visits/:id/change-request/resolve — mark the customer's latest change request handled " +
      '("טופל"), with an optional note. The office answers the customer and clears its own ' +
      'list, so it mirrors visits (cancel): owner_admin and office_staff, the people who move ' +
      'visits. Technicians are not the ones who call the customer back, and a customer does ' +
      'not resolve their own request — the office does, and the portal shows them it was ' +
      'handled. Recorded append-only (visit_change_request_resolutions); resolving moves no ' +
      'visit.',
  },
  {
    resource: 'visits',
    action: 'update_status',
    scopes: { owner_admin: A, senior_technician: O, office_staff: N, technician: O },
    note:
      'Derived, not transcribed. PERMISSION_MATRIX.md has no row for moving a visit between ' +
      'scheduled, in_progress and completed, but STATE_MACHINES.md section 2 has the technician ' +
      'doing it, so default-deny would make the state machine unreachable. Filled in the ' +
      'narrowest way consistent with both: the technicians on the job, plus owner_admin. ' +
      'office_staff is excluded to match their exclusion from tickets.update_status.',
  },
  {
    resource: 'tickets',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: O },
  },
  {
    resource: 'tickets',
    action: 'create_on_behalf',
    scopes: { owner_admin: A, senior_technician: O, office_staff: A, technician: O },
    note:
      "technician/senior own-scope added 2026-09-30 on the owner's instruction (round 2c, part " +
      'ד.6): a technician on site may open a ticket for work they meet mid-visit. "Own" here ' +
      'means the site of a visit assigned to them that is currently in_progress, and the ticket ' +
      'attaches to that visit — modelled on visits.update_status, which already scopes the ' +
      'technician to the job they are standing on. Creating for any other site, or outside a ' +
      'running visit, stays refused; the office and management are unchanged.',
  },
  {
    resource: 'tickets',
    action: 'update_status',
    scopes: { owner_admin: A, senior_technician: O, office_staff: N, technician: O },
    note: 'senior_technician: only tickets escalated to them. technician: own assigned tickets',
  },
  {
    resource: 'tickets',
    action: 'cancel',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'non-customer-initiated cancellation',
  },
  {
    resource: 'sos_requests',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: O },
  },
  {
    resource: 'sos_requests',
    action: 'create_on_behalf',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note:
      'Derived, not transcribed. PERMISSION_MATRIX.md has no create row for sos_requests on ' +
      'either side, but API_CONTRACTS.md section 4 defines POST /api/v1/sos and ERD.md section ' +
      '6 gives the row both a created_by_customer_user_id and a created_by_employee_id — so a ' +
      'default-deny here would make the endpoint unreachable by anyone. Filled in by mirroring ' +
      'tickets.create_on_behalf, which is the same act: staff raising a request for a customer ' +
      'who telephoned. A technician still cannot open one; they claim.',
  },
  {
    resource: 'sos_requests',
    action: 'claim',
    scopes: { owner_admin: N, senior_technician: A, office_staff: N, technician: O },
    note: 'owner_admin views only',
  },
  {
    resource: 'sos_requests',
    action: 'close',
    scopes: { owner_admin: A, senior_technician: O, office_staff: N, technician: O },
    note:
      "Added 2026-09-24 on the owner's instruction (owner_admin is always permitted). A call " +
      'nobody took could never be closed: resolving was the claim authority, which management ' +
      "does not hold. Closing always carries a reason, written to the call's journal. Management " +
      'may close any call still open; a technician or senior only the call they are working, ' +
      'exactly as they already could through the status route.',
  },
  {
    resource: 'sos_requests',
    action: 'escalate',
    scopes: { owner_admin: N, senior_technician: N, office_staff: N, technician: O },
    note: 'technician-initiated only, on their own claimed request (STATE_MACHINES.md section 3)',
  },
  {
    resource: 'sos_requests',
    action: 'assign',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: O },
    note:
      'Added with the frozen decision on a site with no previous technician. Such a request is ' +
      'now created unassigned rather than refused, so somebody has to be able to route it. ' +
      'Mirrors visits (As — assign technician): attaching a technician to work is one ' +
      'authority whether the work is a scheduled visit or an emergency. Technician own-scope ' +
      'added 2026-09-29 per DECISIONS.md section 3 (amended): when the regular technician cannot ' +
      'take a call, they pass it on through this same route — only a call assigned to them, and ' +
      'only while it is still open. The one passed to is told directly; the broadcast is not ' +
      'repeated. Not the same as claim: a technician still cannot route calls that are not theirs.',
  },
  {
    resource: 'time_overages',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: O },
  },
  {
    resource: 'time_overages',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: O },
    note: 'technician: from their own ticket/visit/SOS only',
  },
  {
    resource: 'time_overages',
    action: 'approve_manual',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'time_overages',
    action: 'approve_management_review',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'quotes',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'quotes',
    action: 'create_standard',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'quotes',
    action: 'create_non_standard',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'office_staff may create but not approve',
  },
  {
    resource: 'quotes',
    action: 'approve_non_standard',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },

  /*
   * CRM.
   *
   * PERMISSION_MATRIX.md had no leads row at all until the CRM pass, which is
   * the gap the readiness audit recorded: the checklist confirmed the area was
   * in the MVP and no document ever assigned it an authority. Every row below
   * mirrors the nearest row the matrix already held, and says which one, so
   * the reasoning can be checked rather than taken on trust.
   */
  {
    resource: 'leads',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note:
      'Mirrors quotes (R). Both are commercial pre-work owned by management and the office; no ' +
      'technician role holds a commercial row anywhere in this matrix, and CRM is not the first.',
  },
  {
    resource: 'leads',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'leads',
    action: 'update',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'details, pipeline stage and follow-up are all this row',
  },
  {
    resource: 'leads',
    action: 'assign',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'manual only — nothing in this system assigns a lead automatically',
  },
  {
    resource: 'leads',
    action: 'delete',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'soft-delete. Mirrors sites (D / cancel): destroying a record of a relationship is management alone.',
  },
  {
    resource: 'leads',
    action: 'convert',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note:
      'Mirrors sites (C), because conversion performs exactly that plus customers (C). It can ' +
      'hold no wider authority than the thing it does.',
  },
  {
    resource: 'lead_activities',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'the timeline is the lead; splitting their audiences would let somebody act on a lead whose history they cannot read',
  },
  {
    resource: 'lead_activities',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },

  /*
   * The push registry.
   *
   * Own-scope for every role, and it is not a business resource: it is a
   * person registering the handset in their own pocket. Nobody at any role can
   * register or revoke a device for somebody else, which is why there is no
   * `all` anywhere in this row and no separate management authority over it.
   */
  {
    resource: 'device_tokens',
    action: 'manage',
    scopes: { owner_admin: O, senior_technician: O, office_staff: O, technician: O },
    note: 'their own devices only, on both sides of the matrix',
  },
  {
    resource: 'own_profile',
    action: 'update',
    scopes: { owner_admin: O, senior_technician: O, office_staff: O, technician: O },
    note: 'their own name and phone only (finding 13, 2026-10-01); the sign-in email is identity-operations territory',
  },
  {
    resource: 'offline_reconciliation',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: A },
    note:
      'Derived, not transcribed: OFFLINE_SYNC_SPEC.md section 7. Whoever is signed in on a phone ' +
      'that holds another person’s sealed, unsent work hands it to the office queue. The phone ' +
      'shows the submitter nothing of it; submitting is the only act.',
  },
  {
    resource: 'offline_reconciliation',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'the admin/office-staff queue section 7 names',
  },
  {
    resource: 'offline_reconciliation',
    action: 'update',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'recording what was done with an item: applied by hand, or dismissed, always with a note',
  },
  {
    resource: 'charges',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'charges',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note:
      'Derived, not transcribed. PERMISSION_MATRIX.md gives charges R and VF to owner_admin ' +
      'alone but names no create row, while STATE_MACHINES.md section 6 has a charge created ' +
      'from a plan billing cycle, an approved overage, a resolved SOS or an accepted quote — ' +
      'so something must be permitted to issue one. Filled in at the narrowest scope the ' +
      'document supports: every financial row in the matrix is owner_admin-exclusive, and ' +
      'API_CONTRACTS.md section 4 restates that office_staff is excluded from finance despite ' +
      'their breadth elsewhere. Issuing an invoice is not a wider act than reading one.',
  },
  {
    resource: 'charges',
    action: 'view_financials',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'payments',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'payments',
    action: 'record_payment',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'owner_admin only — no partial payments exist in MVP',
  },
  {
    resource: 'expenses',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note:
      'changed 2026-09-27 on the owner instruction (part D.4, DECISIONS.md §41): office_staff ' +
      'reads every expense except the payroll category, which is excluded in the API and in ' +
      'the database (RLS and a trigger). The office has no totals: those are view_financials',
  },
  {
    resource: 'expenses',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note:
      'changed 2026-09-27 on the owner instruction (part D.4): every office employee records an ' +
      'expense; a payroll-category expense is refused to anybody but owner_admin',
  },
  {
    resource: 'expenses',
    action: 'view_financials',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'expenses',
    action: 'import',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'credit_notes',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'credit_notes',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'financial_dashboard',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'financial_dashboard',
    action: 'view_financials',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'employee_salaries',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'finding 19 (2026-10-01): what each employee costs a month is the owner’s alone, like every financial figure',
  },
  {
    resource: 'employee_salaries',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'a change is a new record with its own effective date; nothing is edited or deleted',
  },
  {
    resource: 'impersonation',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'display mode (finding 20): one account, the owner’s, walking a flow as another user; every request inside it is checked against the displayed user’s own rows',
  },
  {
    resource: 'ops_summary',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note:
      'Added 2026-09-30 (round 2d item 1.6): the operations dashboard on the home screen, for ' +
      'the owner and the office. Counts only, none of them money. No customer role holds it.',
  },
  {
    resource: 'internal_notes',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: N },
  },
  {
    resource: 'internal_notes',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: N },
  },
  {
    resource: 'employees',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: N },
  },
  {
    resource: 'employees',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'employees',
    action: 'update',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'includes role changes',
  },
  {
    resource: 'team_directory',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: A },
    note:
      "Added 2026-09-28 on the owner's instruction (design round, item 12ב): every staff role " +
      'reads the directory — name, role, telephone of active employees, nothing else. It does ' +
      'not widen employees (R), which still excludes the technician from the full staff list; ' +
      'the API returns only the projection fields (plus, since 2026-09-29 round 2b item 7, the ' +
      'employee id, which the SOS pass-on picker acts on — never email, pay or territory). ' +
      'Enforced at the API layer; RLS on employees is deliberately unchanged (a technician ' +
      'still reads only their own row at the data layer, since row-level security cannot ' +
      'narrow columns).',
  },
  {
    resource: 'audit_log',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
  },
  {
    resource: 'audit_log',
    action: 'update',
    scopes: { owner_admin: N, senior_technician: N, office_staff: N, technician: N },
    note: 'nobody — append-only, enforced at DB grant level',
  },
  {
    resource: 'audit_log',
    action: 'delete',
    scopes: { owner_admin: N, senior_technician: N, office_staff: N, technician: N },
    note: 'nobody — append-only, enforced at DB grant level',
  },
  {
    resource: 'customer_users',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'customer_users',
    action: 'manage',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
    note: 'reset access, disable — never view passwords',
  },
  {
    resource: 'global_search',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: N },
  },
  {
    resource: 'maintenance_checklist_templates',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: A },
    note: 'technicians must be able to read the checklist they are asked to fill in',
  },
  {
    resource: 'maintenance_checklist_templates',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'maintenance_checklist_templates',
    action: 'update',
    scopes: { owner_admin: A, senior_technician: N, office_staff: A, technician: N },
  },
  {
    resource: 'maintenance_catalog',
    action: 'read',
    scopes: { owner_admin: A, senior_technician: A, office_staff: A, technician: A },
    note: 'added 2026-09-24 on the owner approval: a technician must see what a tier includes',
  },
  {
    resource: 'maintenance_catalog',
    action: 'create',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'added 2026-09-24: editing the catalog is management only',
  },
  {
    resource: 'maintenance_catalog',
    action: 'update',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'added 2026-09-24: editing the catalog is management only',
  },
  {
    resource: 'tenant_boundary',
    action: 'override',
    scopes: { owner_admin: A, senior_technician: N, office_staff: N, technician: N },
    note: 'off by default; requires the hardened super-admin flag; always audited',
  },
];

/**
 * PERMISSION_MATRIX.md — "Customer-side resources".
 * Every `all` here is still bounded by `customer_user_site_access`.
 */
export const CUSTOMER_PERMISSION_MATRIX: readonly CustomerPermissionEntry[] = [
  {
    resource: 'sites',
    action: 'read',
    scopes: { primary_account_owner: A, site_employee: A },
    note:
      'Derived, not transcribed. The customer half of PERMISSION_MATRIX.md has no sites row, ' +
      'but its own heading scopes every customer permission to the site access list held by ' +
      'the customer_user, API_CONTRACTS.md section 4 names the customer explicitly as an ' +
      'audience of GET /sites (customer: sites the logged-in customer_user has access to), ' +
      'and the RLS policy sites_select already grants exactly that. Default-deny here would ' +
      'leave the API layer alone contradicting both the contract and the data layer. Read ' +
      'only: create, update and delete stay absent and therefore denied. Bounded by tenant ' +
      'scope, so it reveals nothing a customer cannot already read — site name and address ' +
      'are returned inside every visit they may see.',
  },
  {
    resource: 'visits',
    action: 'read',
    scopes: { primary_account_owner: A, site_employee: A },
    note: 'accessible sites only',
  },
  {
    resource: 'visits',
    action: 'respond',
    scopes: { primary_account_owner: A, site_employee: A },
    note:
      "Added 2026-09-29 on the owner's instruction (round 2a, item 8a): POST " +
      '/portal/visits/:id/respond — confirm an upcoming visit, or ask to move it while it is at ' +
      'least seven days away (the customer visit window of STATE_MACHINES.md section 2). Both ' +
      'roles, bounded by the site access list: an answer moves nothing and spends nothing — a ' +
      'change request only puts the visit in front of the office.',
  },
  {
    resource: 'sos_requests',
    action: 'create',
    scopes: { primary_account_owner: A, site_employee: A },
    note:
      'Derived, not transcribed, for the same reason as the staff row above. Both customer ' +
      'roles, because the only thing the matrix withholds from a site_employee is spend — ' +
      'raising an emergency is not spend, and tickets (C) is granted to both. Bounded by the ' +
      'site access list, so it can only ever be raised for a site they already reach.',
  },
  {
    resource: 'sos_requests',
    action: 'read',
    scopes: { primary_account_owner: A, site_employee: A },
    note: 'A customer who raised an emergency can see what happened to it.',
  },
  { resource: 'tickets', action: 'read', scopes: { primary_account_owner: A, site_employee: A } },
  { resource: 'tickets', action: 'create', scopes: { primary_account_owner: A, site_employee: A } },
  {
    resource: 'tickets',
    action: 'cancel',
    scopes: { primary_account_owner: A, site_employee: A },
    note: 'only inside the cancellation window',
  },
  {
    resource: 'tickets',
    action: 'view_financials',
    scopes: { primary_account_owner: A, site_employee: N },
    note: 'cost implications shown to the account owner only',
  },
  { resource: 'charges', action: 'read', scopes: { primary_account_owner: A, site_employee: N } },
  {
    resource: 'charges',
    action: 'view_financials',
    scopes: { primary_account_owner: A, site_employee: N },
  },
  { resource: 'payments', action: 'read', scopes: { primary_account_owner: A, site_employee: N } },
  {
    resource: 'site_plans',
    action: 'read',
    scopes: { primary_account_owner: A, site_employee: N },
    note: 'own current plan and summary',
  },
  {
    resource: 'time_overages',
    action: 'read',
    scopes: { primary_account_owner: A, site_employee: N },
    note:
      'Derived, not transcribed. The customer half of PERMISSION_MATRIX.md names only the ' +
      'approval row below, but an authority to approve a spend without an authority to read ' +
      'what is being spent is not a coherent permission: the account owner would be asked for ' +
      'a decision on a figure they cannot see. The data layer already resolved this the same ' +
      'way — rls_policies.sql carries time_overages_select_account_owner with the comment ' +
      '"the account owner is the one who approves spend, so they must be able to see what ' +
      'they are approving", and overage_approvals_select_account_owner beside it — so without ' +
      'this row the API layer alone would contradict both the data layer and the approval row ' +
      'it sits next to. Read only, and refused to a site_employee exactly as the approval is.',
  },
  {
    resource: 'time_overages',
    action: 'approve_customer',
    scopes: { primary_account_owner: A, site_employee: N },
    note: 'site_employee cannot approve spend',
  },
  {
    resource: 'customer_user_site_access',
    action: 'manage',
    scopes: { primary_account_owner: A, site_employee: N },
    note: 'manages the users of their own organisation',
  },
  {
    resource: 'internal_notes',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'hard rule — never visible to any customer role',
  },
  {
    resource: 'internal_notes',
    action: 'create',
    scopes: { primary_account_owner: N, site_employee: N },
  },
  { resource: 'audit_log', action: 'read', scopes: { primary_account_owner: N, site_employee: N } },
  { resource: 'employees', action: 'read', scopes: { primary_account_owner: N, site_employee: N } },
  {
    resource: 'team_directory',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'the staff directory is internal; a customer reaches the office through the published number',
  },
  { resource: 'expenses', action: 'read', scopes: { primary_account_owner: N, site_employee: N } },
  {
    resource: 'site_contract_terms',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'the customer sees the commitment computed from them, not the terms as a record',
  },
  {
    resource: 'customer_payment_terms',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'the customer sees the due date on their own charges, not the terms as a record',
  },
  {
    resource: 'credit_notes',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'credits reach the customer through the balance the account owner already sees, not as a managed resource',
  },
  {
    resource: 'global_search',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'admin only',
  },
  {
    resource: 'device_tokens',
    action: 'manage',
    scopes: { primary_account_owner: O, site_employee: O },
    note: 'their own devices only. An account owner has no authority over a colleague’s handset.',
  },
  {
    resource: 'own_profile',
    action: 'update',
    scopes: { primary_account_owner: O, site_employee: O },
    note: 'their own name and phone only (finding 13, 2026-10-01); the office changes the email',
  },
  {
    resource: 'leads',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'CRM is pre-sales and internal. A lead is never anybody’s customer record, and by the time it is, it is a site.',
  },
  {
    resource: 'lead_activities',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
  },
  {
    resource: 'quotes',
    action: 'read',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'unchanged by the CRM pass — the customer half of the matrix has never had a quote row',
  },
  {
    resource: 'offline_reconciliation',
    action: 'create',
    scopes: { primary_account_owner: N, site_employee: N },
    note: 'a customer never holds a technician’s offline queue',
  },
];

/**
 * The concrete column allow-list behind "office_staff may update sites, limited
 * to non-financial fields". PERMISSION_MATRIX.md flags this as a detail to pin
 * down at implementation time; anything not listed here is owner_admin-only.
 */
export const SITE_NON_FINANCIAL_COLUMNS = [
  'name',
  'address',
  'service_area',
  // Added 2026-09-29 (round 2a, items 4, 7 and 9). The matrix's own example
  // of a non-financial field is "contact info"; the regular technician is
  // who is sent, the authority `visits` (As) already gives the office.
  'contact_name',
  'contact_phone',
  'default_technician_id',
] as const;
export type SiteNonFinancialColumn = (typeof SITE_NON_FINANCIAL_COLUMNS)[number];

export function employeePermissionScope(
  role: EmployeeRole,
  resource: PermissionResource,
  action: PermissionAction,
): PermissionScope {
  const entry = EMPLOYEE_PERMISSION_MATRIX.find(
    (candidate) => candidate.resource === resource && candidate.action === action,
  );
  // Default-deny: an action with no matrix row is forbidden, never permitted.
  return entry ? entry.scopes[role] : 'none';
}

export function customerPermissionScope(
  role: CustomerUserRole,
  resource: PermissionResource,
  action: PermissionAction,
): PermissionScope {
  const entry = CUSTOMER_PERMISSION_MATRIX.find(
    (candidate) => candidate.resource === resource && candidate.action === action,
  );
  return entry ? entry.scopes[role] : 'none';
}
