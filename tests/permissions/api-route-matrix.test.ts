import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';

import {
  allRoutes,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from '@argaman/server-core';
import {
  CUSTOMER_USER_ROLES,
  EMPLOYEE_ROLES,
  TICKET_ATTACHMENTS_BUCKET,
  customerPermissionScope,
  employeePermissionScope,
} from '@argaman/shared-types';
import type {
  CustomerUserRole,
  EmployeeRole,
  PermissionAction,
  PermissionResource,
} from '@argaman/shared-types';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomerUser,
  createLead,
  createPlanTemplate,
  createSite,
  createSitePlan,
  createTicket,
  createVisit,
} from '../helpers/factories.ts';
import { changedTables, createIsolatedApi } from '../helpers/isolated-api.ts';
import type { IsolatedApi } from '../helpers/isolated-api.ts';
import { accessTokenFor } from '../helpers/mfa.ts';
import { buildPermissionWorld } from '../helpers/permission-fixture.ts';
import type { PermissionWorld, TenantFixture } from '../helpers/permission-fixture.ts';

/**
 * Every route the router serves, for every role, sent through the real API.
 *
 * `tests/unit/authorization-matrix.test.ts` proves `checkAuthorization` agrees
 * with PERMISSION_MATRIX.md; the RLS suites prove the policies do. Neither
 * proves that each of the 138 handlers actually asks the question, asks it
 * about the right record, and asks it before it writes. This file does, from
 * the outside:
 *
 *   * the list of routes is read from the router itself (`allRoutes`), and a
 *     route with no case below fails the first test — nothing can be added to
 *     the API without saying who may call it;
 *   * every route is called by each of the six roles, by a caller with no
 *     token, by a disabled employee and by a disabled customer user;
 *   * a combination the case forbids must be refused (401, 403 or 404 with an
 *     authorization code) **and leave every public table exactly as it was** —
 *     the fingerprint is an md5 over every row of every public table, taken in
 *     the same transaction before and after the request;
 *   * a combination the case allows must succeed (a 2xx, or one of the
 *     business-rule codes the case names for a state the world cannot be in
 *     for every role at once), and a customer's successful answer must contain
 *     no id belonging to another customer — or, for a site employee, to a
 *     branch of their own customer they have no access to;
 *   * every route that names a tenant-scoped record is also sent by each
 *     customer role at the other customer's record, both ways (A at B and B at
 *     A), by a site employee at the branch of their own customer they cannot
 *     reach, and — where the technician's grant is own-scope — by the
 *     technician at a record they are not attached to.
 *
 * Each case names the matrix rows its handler checks (`guards`), and a
 * separate test holds those rows to the case: a role the case lets through must
 * hold one of them, and a role the case refuses although every row grants it
 * must carry a stated reason (`narrower`). A route that checks no row at all
 * names why (`untraceable`); those are the findings the report lists.
 *
 * Every request runs inside a transaction that is rolled back
 * (`isolated-api.ts`), so every role meets the same world.
 */

type Role = EmployeeRole | CustomerUserRole;
const ROLES: readonly Role[] = [...EMPLOYEE_ROLES, ...CUSTOMER_USER_ROLES];

function isEmployeeRole(role: Role): role is EmployeeRole {
  return (EMPLOYEE_ROLES as readonly string[]).includes(role);
}

/** The codes that mean "refused on who you are or what you may reach". */
const REFUSAL_CODES = new Set([
  'UNAUTHENTICATED',
  'ACCOUNT_DISABLED',
  'FORBIDDEN',
  'ROLE_NOT_PERMITTED',
  'CROSS_TENANT_ACCESS_DENIED',
  'NOT_FOUND',
  // Role refusals the state machines phrase in their own words. Each is a 403.
  'MANUAL_APPROVAL_REQUIRES_OFFICE_STAFF',
  'SOS_ESCALATION_TECHNICIAN_ONLY',
  'PAYMENT_RECORDING_OWNER_ADMIN_ONLY',
  // The second-factor gate (mfa.ts): a management session that has not
  // passed it. Each is a 403.
  'MFA_REQUIRED',
  'MFA_ENROLLMENT_REQUIRED',
]);

interface Guard {
  side: 'employee' | 'customer';
  resource: PermissionResource;
  action: PermissionAction;
}
const E = (resource: PermissionResource, action: PermissionAction): Guard => ({
  side: 'employee',
  resource,
  action,
});
const C = (resource: PermissionResource, action: PermissionAction): Guard => ({
  side: 'customer',
  resource,
  action,
});

/** The records of one customer the requests aim at. */
interface TenantView {
  label: string;
  customerId: string;
  siteId: string;
  site2Id: string;
  visitId: string;
  ticketId: string;
  uploadedAttachmentId: string;
  pendingAttachmentId: string;
  sosOpenId: string;
  sosClaimedId: string;
  sosArrivedId: string;
  sosResolvedId: string;
  overagePendingCustomerId: string;
  overagePendingManualId: string;
  overageApprovedId: string;
  quoteStandardId: string;
  quoteNonStandardId: string;
  chargeUnpaidId: string;
  /** Untouched by the credit-notes fixture, so a full-settlement payment against it always matches its own face value (PAYMENT_EXCEEDS_BALANCE, night round 2026-09-28). */
  chargeForPaymentId: string;
  chargePaidId: string;
  /** Open, on no visit yet: inside every cancellation window. */
  cancellableTicketId: string;
  surchargeApplicationId: string;
  /** A preventive-maintenance plan row of the tenant's site (round 2d part 2). */
  maintenancePlanRowId: string;
  siteEmployeeUserId: string;
  accountOwnerUserId: string;
}

interface Actor {
  authUserId: string;
  employeeId?: string;
  customerUserId?: string;
}

interface World {
  base: PermissionWorld;
  A: TenantView;
  B: TenantView;
  /** Tenant A seen through its second branch, which A's site employee cannot reach. */
  A2: TenantView;
  actors: Record<'A' | 'B', Record<Role, Actor>>;
  disabledCustomer: Actor;
  notificationFor: Map<string, string>;
  deviceTokenFor: Map<string, string>;
  planTemplateId: string;
  tierId: string;
  catalogItemId: string;
  surchargeId: string;
  sosReasonId: string;
  checklistTemplateId: string;
  ordinaryCategoryId: string;
  officeExpenseId: string;
  leadId: string;
  wonLeadId: string;
  leadImportRunId: string;
  leadImportRows: number;
  batchUploadedId: string;
  batchValidatedId: string;
  batchPreviewedId: string;
  batchPreviewedRows: number;
  batchUploadedPath: string;
  reconciliationItemId: string;
  targetEmployeeId: string;
  /** A second factor the owner is given, inside the request's own transaction, where a case needs one. */
  mfaFactorId: string;
  recoveryCode: string;
  recoveryCodeHash: string;
  /** Ids a customer of A must never see. */
  foreignToA: string[];
  /** Ids A's site employee must never see (the second branch, on top of tenant B). */
  foreignToSiteEmployeeA: string[];
}

interface Ctx {
  w: World;
  /** The customer whose records the request names. */
  t: TenantView;
  role: Role;
  me: Actor;
}

interface Built {
  path: string;
  body?: unknown;
}

interface RouteCase {
  route: string;
  guards: readonly Guard[];
  /** The roles that succeed on their own customer's records (tenant A). */
  allow: readonly Role[];
  build: (ctx: Ctx) => Built;
  /**
   * The request names a tenant-scoped record. `refused`: aimed at another
   * customer it must be refused. `filtered`: it answers, with nothing of the
   * other customer in it (a list whose filter is not itself checked).
   */
  cross?: 'refused' | 'filtered';
  /** The technician's grant here is own-scope: aimed at tenant B it must be refused. */
  technicianOwn?: boolean;
  /** Business-rule codes a permitted request may end in, and why. */
  accept?: readonly string[];
  /** Why a role every guard row grants is still refused here. */
  narrower?: string;
  /** Why no matrix row governs this route. */
  untraceable?: string;
  /**
   * The route manages the second factor and answers only a session at aal2
   * (`mfa: 'aal2'`, routes/mfa.ts). Every caller presents an aal2 token, and
   * owner_admin is also sent at aal1, where it must be refused.
   */
  aal2?: boolean;
  /** Rows the request needs, written inside its own rolled-back transaction. */
  prepare?: (client: PoolClient, w: World) => Promise<void>;
}

const ALL: readonly Role[] = ROLES;
const STAFF: readonly Role[] = EMPLOYEE_ROLES;
const OWNER: readonly Role[] = ['owner_admin'];
const OWNER_OFFICE: readonly Role[] = ['owner_admin', 'office_staff'];
const q = encodeURIComponent;

// ---------------------------------------------------------------------------
// The cases, one per route the router serves.
// ---------------------------------------------------------------------------

const CASES: readonly RouteCase[] = [
  // --- me ------------------------------------------------------------------
  {
    route: 'GET /me',
    guards: [],
    allow: ALL,
    build: () => ({ path: '/me' }),
    untraceable: 'the caller reading their own identity; no business resource',
  },
  {
    route: 'PATCH /me/preferences',
    guards: [],
    allow: STAFF,
    build: () => ({ path: '/me/preferences', body: { show_demo_data: false } }),
    untraceable:
      'a staff member’s own display switch (DECISIONS.md §42); refused to customers in the handler',
  },

  // --- the second factor (Doc 2 §19.2; owner_admin is MFA_ROLES) ---------------
  {
    route: 'GET /me/mfa',
    guards: [],
    allow: ALL,
    build: () => ({ path: '/me/mfa' }),
    untraceable:
      'the caller’s own second-factor state; every role reads it, and a role outside MFA_ROLES reads "does not apply"',
  },
  {
    route: 'POST /me/mfa/recovery-codes',
    guards: [],
    allow: OWNER,
    build: () => ({ path: '/me/mfa/recovery-codes', body: {} }),
    aal2: true,
    prepare: (client, w) =>
      addFactorOn(client, w.base.employees.owner_admin.authUserId, w.mfaFactorId),
    untraceable:
      'the caller’s own recovery codes; MFA_ROLES (owner_admin) only, refused to every other role in the handler',
  },
  {
    route: 'POST /me/mfa/recovery',
    guards: [],
    allow: OWNER,
    build: ({ w }) => ({ path: '/me/mfa/recovery', body: { code: w.recoveryCode } }),
    prepare: async (client, w) => {
      const owner = w.base.employees.owner_admin.authUserId;
      await addFactorOn(client, owner, w.mfaFactorId);
      await client.query(
        `insert into public.mfa_recovery_codes (auth_user_id, code_hash) values ($1, $2)`,
        [owner, w.recoveryCodeHash],
      );
    },
    untraceable:
      'the caller’s own way back in when the phone is lost; MFA_ROLES (owner_admin) only, refused to every other role in the handler',
  },
  {
    route: 'DELETE /me/mfa/factors/:id',
    guards: [],
    allow: OWNER,
    build: ({ w }) => ({ path: `/me/mfa/factors/${w.mfaFactorId}` }),
    aal2: true,
    prepare: (client, w) =>
      addFactorOn(client, w.base.employees.owner_admin.authUserId, w.mfaFactorId),
    untraceable:
      'the caller’s own second factor; MFA_ROLES (owner_admin) only, refused to every other role in the handler',
  },
  {
    route: 'POST /employees/:id/mfa/reset',
    guards: [E('employees', 'update')],
    allow: OWNER,
    build: ({ w }) => ({ path: `/employees/${w.targetEmployeeId}/mfa/reset`, body: {} }),
    aal2: true,
  },

  // --- sites and customers --------------------------------------------------
  {
    route: 'GET /sites',
    guards: [E('sites', 'read'), C('sites', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/sites?customer_id=${t.customerId}` }),
    cross: 'filtered',
  },
  {
    route: 'GET /sites/:id',
    guards: [E('sites', 'read'), C('sites', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/sites/${t.siteId}` }),
    cross: 'refused',
    technicianOwn: true,
  },
  {
    route: 'POST /sites',
    guards: [E('sites', 'create')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: '/sites',
      body: { customer_id: t.customerId, name: 'סניף חדש', address: 'רחוב הבדיקה 1' },
    }),
  },
  {
    route: 'PATCH /sites/:id',
    guards: [E('sites', 'update')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({ path: `/sites/${t.siteId}`, body: { name: 'שם מעודכן' } }),
  },
  {
    route: 'GET /service-areas',
    guards: [E('sites', 'read'), C('sites', 'read')],
    allow: [
      'owner_admin',
      'senior_technician',
      'office_staff',
      'primary_account_owner',
      'site_employee',
    ],
    build: () => ({ path: '/service-areas' }),
    narrower:
      'technician: sites (R) is own-scope and the handler supplies no ownership, so it fails closed',
  },
  {
    route: 'GET /customers',
    guards: [E('sites', 'read'), C('sites', 'read')],
    allow: [
      'owner_admin',
      'senior_technician',
      'office_staff',
      'primary_account_owner',
      'site_employee',
    ],
    build: () => ({ path: '/customers' }),
    narrower:
      'technician: a customer is not a site they were sent to (customers.ts assertStaffWide)',
  },
  {
    route: 'GET /customers/:id',
    guards: [E('sites', 'read'), C('sites', 'read')],
    allow: [
      'owner_admin',
      'senior_technician',
      'office_staff',
      'primary_account_owner',
      'site_employee',
    ],
    build: ({ t }) => ({ path: `/customers/${t.customerId}` }),
    cross: 'refused',
    narrower:
      'technician: a customer is not a site they were sent to (customers.ts assertStaffWide)',
  },
  {
    route: 'PATCH /customers/:id',
    guards: [E('sites', 'update')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({ path: `/customers/${t.customerId}`, body: { name: 'לקוח מעודכן' } }),
  },

  // --- plans -----------------------------------------------------------------
  {
    route: 'GET /sites/:id/plan',
    guards: [E('site_plans', 'read'), C('site_plans', 'read')],
    allow: ['owner_admin', 'office_staff', 'primary_account_owner'],
    build: ({ t }) => ({ path: `/sites/${t.siteId}/plan` }),
    cross: 'refused',
  },

  // --- the preventive-maintenance plan (round 2d part 2) --------------------
  {
    route: 'GET /maintenance-plan/labels',
    guards: [E('site_maintenance_plans', 'read')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/maintenance-plan/labels' }),
  },
  {
    route: 'GET /sites/:id/maintenance-plan',
    guards: [E('site_maintenance_plans', 'read')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({ path: `/sites/${t.siteId}/maintenance-plan` }),
    cross: 'refused',
  },
  {
    route: 'POST /sites/:id/maintenance-plan/rows',
    guards: [E('site_maintenance_plans', 'create')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/sites/${t.siteId}/maintenance-plan/rows`,
      body: { equipment_label: 'תנורים', quantity: 2, frequency_months: 2 },
    }),
    cross: 'refused',
  },
  {
    route: 'PATCH /sites/:id/maintenance-plan/rows/:rowId',
    guards: [E('site_maintenance_plans', 'update')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/sites/${t.siteId}/maintenance-plan/rows/${t.maintenancePlanRowId}`,
      body: { quantity: 5 },
    }),
    cross: 'refused',
  },
  {
    route: 'POST /sites/:id/plan/change',
    guards: [E('site_plans', 'create')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/sites/${t.siteId}/plan/change`,
      body: {
        visits_per_month: 4,
        hours_per_visit: '3',
        monthly_price: '2500.00',
        valid_from: '2026-12-01',
      },
    }),
  },
  {
    route: 'POST /sites/:id/plan/freeze',
    guards: [E('site_plans', 'create')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/sites/${t.siteId}/plan/freeze`,
      body: { valid_from: '2026-12-01' },
    }),
  },
  {
    route: 'GET /plan-templates',
    guards: [E('site_plans', 'read'), C('site_plans', 'read')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/plan-templates' }),
    narrower:
      'primary_account_owner: reads their own plan, never the price list (plan-templates.ts, employees only)',
  },
  {
    route: 'POST /plan-templates',
    guards: [E('site_plans', 'create')],
    allow: OWNER,
    build: () => ({
      path: '/plan-templates',
      body: {
        name: 'מסלול בדיקה',
        visits_per_month: 4,
        hours_per_visit: '3',
        monthly_price: '2600.00',
      },
    }),
    narrower:
      'office_staff: the price list is management’s (plan-templates.ts assertMayEditCatalog)',
  },
  {
    route: 'PATCH /plan-templates/:id',
    guards: [E('site_plans', 'create')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/plan-templates/${w.planTemplateId}`,
      body: { name: 'מסלול מעודכן' },
    }),
    narrower:
      'office_staff: the price list is management’s (plan-templates.ts assertMayEditCatalog)',
  },

  // --- maintenance catalog ----------------------------------------------------
  {
    route: 'GET /maintenance-catalog',
    guards: [E('maintenance_catalog', 'read')],
    allow: STAFF,
    build: () => ({ path: '/maintenance-catalog' }),
  },
  {
    route: 'PATCH /maintenance-catalog/tiers/:id',
    guards: [E('maintenance_catalog', 'update')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/maintenance-catalog/tiers/${w.tierId}`,
      body: { name: 'תעריף מעודכן' },
    }),
  },
  {
    route: 'POST /maintenance-catalog/items',
    guards: [E('maintenance_catalog', 'create')],
    allow: OWNER,
    build: ({ w }) => ({
      path: '/maintenance-catalog/items',
      body: { tier_id: w.tierId, name: 'פריט חדש' },
    }),
  },
  {
    route: 'PATCH /maintenance-catalog/items/:id',
    guards: [E('maintenance_catalog', 'update')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/maintenance-catalog/items/${w.catalogItemId}`,
      body: { name: 'פריט מעודכן' },
    }),
  },
  {
    route: 'POST /maintenance-catalog/surcharges',
    guards: [E('maintenance_catalog', 'create')],
    allow: OWNER,
    build: () => ({
      path: '/maintenance-catalog/surcharges',
      body: { name: 'תוספת חדשה', amount: '75.00' },
    }),
  },
  {
    route: 'PATCH /maintenance-catalog/surcharges/:id',
    guards: [E('maintenance_catalog', 'update')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/maintenance-catalog/surcharges/${w.surchargeId}`,
      body: { name: 'תוספת מעודכנת' },
    }),
  },
  {
    route: 'POST /maintenance-catalog/sos-reasons',
    guards: [E('maintenance_catalog', 'create')],
    allow: OWNER,
    build: () => ({ path: '/maintenance-catalog/sos-reasons', body: { name: 'עילה חדשה' } }),
  },
  {
    route: 'PATCH /maintenance-catalog/sos-reasons/:id',
    guards: [E('maintenance_catalog', 'update')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/maintenance-catalog/sos-reasons/${w.sosReasonId}`,
      body: { name: 'עילה מעודכנת' },
    }),
  },

  // --- scheduling and contract terms -----------------------------------------
  {
    route: 'POST /scheduling/generate',
    guards: [E('site_plans', 'create')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({ path: '/scheduling/generate', body: { site_id: t.siteId } }),
  },
  {
    route: 'GET /sites/:id/contract-terms',
    guards: [E('site_contract_terms', 'read'), C('site_contract_terms', 'read')],
    allow: OWNER,
    build: ({ t }) => ({ path: `/sites/${t.siteId}/contract-terms` }),
  },
  {
    route: 'POST /sites/:id/contract-terms',
    guards: [E('site_contract_terms', 'create')],
    allow: OWNER,
    build: ({ t }) => ({
      path: `/sites/${t.siteId}/contract-terms`,
      body: { valid_from: '2026-10-01', night_coverage: false },
    }),
  },
  {
    route: 'GET /customers/:id/payment-terms',
    guards: [E('customer_payment_terms', 'read'), C('customer_payment_terms', 'read')],
    allow: OWNER,
    build: ({ t }) => ({ path: `/customers/${t.customerId}/payment-terms` }),
  },
  {
    route: 'POST /customers/:id/payment-terms',
    guards: [E('customer_payment_terms', 'create')],
    allow: OWNER,
    build: ({ t }) => ({
      path: `/customers/${t.customerId}/payment-terms`,
      body: { billing_method: 'per_charge', due_days_after_charge: 30, valid_from: '2026-10-01' },
    }),
  },
  {
    route: 'GET /sos/arrival-commitment',
    guards: [E('sos_requests', 'create_on_behalf'), C('sos_requests', 'create')],
    allow: ['owner_admin', 'office_staff', 'primary_account_owner', 'site_employee'],
    build: ({ t }) => ({ path: `/sos/arrival-commitment?site_id=${t.siteId}` }),
    cross: 'refused',
  },

  // --- catalog work: quota and surcharges -------------------------------------
  {
    route: 'GET /sites/:id/quota',
    guards: [E('site_plans', 'read'), C('site_plans', 'read')],
    allow: ['owner_admin', 'office_staff', 'primary_account_owner'],
    build: ({ t }) => ({ path: `/sites/${t.siteId}/quota` }),
    cross: 'refused',
  },
  {
    route: 'GET /surcharge-applications',
    guards: [E('time_overages', 'read'), C('time_overages', 'read')],
    allow: ['owner_admin', 'office_staff', 'technician', 'primary_account_owner'],
    build: ({ t }) => ({ path: `/surcharge-applications?site_id=${t.siteId}` }),
    cross: 'refused',
  },
  {
    route: 'POST /surcharge-applications',
    guards: [E('time_overages', 'create')],
    allow: ['owner_admin', 'office_staff', 'technician'],
    build: ({ w, t }) => ({
      path: '/surcharge-applications',
      body: { surcharge_id: w.surchargeId, ticket_id: t.ticketId },
    }),
    technicianOwn: true,
  },
  {
    route: 'POST /surcharge-applications/:id/customer-decision',
    guards: [C('time_overages', 'approve_customer')],
    allow: ['primary_account_owner'],
    build: ({ t }) => ({
      path: `/surcharge-applications/${t.surchargeApplicationId}/customer-decision`,
      body: { decision: 'approved' },
    }),
    cross: 'refused',
  },
  {
    route: 'POST /surcharge-applications/:id/record-decision',
    guards: [E('time_overages', 'approve_manual')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/surcharge-applications/${t.surchargeApplicationId}/record-decision`,
      body: { decision: 'approved', channel: 'phone', approver_name: 'דנה' },
    }),
  },
  {
    route: 'POST /surcharge-applications/:id/cancel',
    guards: [E('time_overages', 'create')],
    allow: ['owner_admin', 'office_staff', 'technician'],
    build: ({ t }) => ({ path: `/surcharge-applications/${t.surchargeApplicationId}/cancel` }),
    technicianOwn: true,
  },

  // --- SOS ---------------------------------------------------------------------
  {
    route: 'POST /sos',
    guards: [E('sos_requests', 'create_on_behalf'), C('sos_requests', 'create')],
    allow: ['owner_admin', 'office_staff', 'primary_account_owner', 'site_employee'],
    build: ({ t }) => ({ path: '/sos', body: { site_id: t.siteId, description: 'נזילה' } }),
    cross: 'refused',
  },
  {
    route: 'GET /sos',
    guards: [E('sos_requests', 'read'), C('sos_requests', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/sos?site_id=${t.siteId}` }),
    cross: 'refused',
  },
  {
    route: 'GET /sos/:id',
    guards: [E('sos_requests', 'read'), C('sos_requests', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/sos/${t.sosOpenId}` }),
    cross: 'refused',
    technicianOwn: true,
  },
  {
    route: 'POST /sos/:id/claim',
    guards: [E('sos_requests', 'claim')],
    allow: ['senior_technician', 'technician'],
    build: ({ t }) => ({ path: `/sos/${t.sosOpenId}/claim`, body: {} }),
    technicianOwn: true,
  },
  {
    route: 'POST /sos/:id/escalate',
    guards: [E('sos_requests', 'escalate')],
    allow: ['technician'],
    build: ({ t }) => ({ path: `/sos/${t.sosClaimedId}/escalate`, body: { reason: 'צריך עזרה' } }),
    technicianOwn: true,
  },
  {
    // Technician own-scope (DECISIONS.md §3, amended 2026-09-29): the regular
    // technician passes on a call assigned to them while it is still open.
    // A.sosOpenId is routed to the technician and open; B's is routed to the
    // senior, so the technicianOwn probe meets a call that is not theirs.
    route: 'POST /sos/:id/assign',
    guards: [E('sos_requests', 'assign')],
    allow: ['owner_admin', 'senior_technician', 'office_staff', 'technician'],
    build: ({ w, t }) => ({
      path: `/sos/${t.sosOpenId}/assign`,
      body: { assigned_employee_id: w.base.employees.technician.employeeId },
    }),
    technicianOwn: true,
  },
  {
    route: 'POST /sos/:id/arrived',
    guards: [E('sos_requests', 'claim')],
    allow: ['senior_technician', 'technician'],
    build: ({ t }) => ({ path: `/sos/${t.sosClaimedId}/arrived`, body: {} }),
    technicianOwn: true,
  },
  {
    // The treatment stage (finding 4, 2026-10-01): the handler documents
    // what was done, after arrival — the same "claim" authority as working
    // the call.
    route: 'POST /sos/:id/treatment',
    guards: [E('sos_requests', 'claim')],
    allow: ['senior_technician', 'technician'],
    build: ({ t }) => ({
      path: `/sos/${t.sosArrivedId}/treatment`,
      body: { completed: true, note: 'הוחלף מדחס' },
    }),
    technicianOwn: true,
  },
  {
    route: 'POST /sos/:id/departed',
    guards: [E('sos_requests', 'claim')],
    allow: ['senior_technician', 'technician'],
    build: ({ t }) => ({ path: `/sos/${t.sosArrivedId}/departed`, body: {} }),
    technicianOwn: true,
  },
  {
    route: 'POST /sos/:id/billing-decision',
    guards: [E('charges', 'create')],
    allow: OWNER,
    build: ({ t }) => ({
      path: `/sos/${t.sosResolvedId}/billing-decision`,
      body: { decision: 'waive', reason: 'ויתור בבדיקה' },
    }),
  },
  {
    route: 'PATCH /sos/:id/status',
    guards: [E('sos_requests', 'claim')],
    allow: ['technician'],
    build: ({ t }) => ({ path: `/sos/${t.sosClaimedId}/status`, body: { status: 'en_route' } }),
    technicianOwn: true,
    narrower:
      'senior_technician: holds claim in full, but moving a call on is its current handler’s (STATE_MACHINES.md §3, evaluateSosTransition); this call is the technician’s',
  },
  {
    route: 'POST /sos/:id/close',
    guards: [E('sos_requests', 'close')],
    allow: ['owner_admin', 'technician'],
    build: ({ t }) => ({ path: `/sos/${t.sosClaimedId}/close`, body: { reason: 'נסגר בבדיקה' } }),
    technicianOwn: true,
  },

  // --- overages ------------------------------------------------------------------
  {
    route: 'POST /overages',
    guards: [E('time_overages', 'create')],
    allow: ['owner_admin', 'office_staff', 'technician'],
    build: ({ t }) => ({
      path: '/overages',
      body: {
        ticket_id: t.ticketId,
        estimated_extra_minutes: 30,
        estimated_extra_cost: '120.00',
        reason: 'עבודה נוספת',
      },
    }),
    technicianOwn: true,
  },
  {
    route: 'GET /overages',
    guards: [E('time_overages', 'read'), C('time_overages', 'read')],
    allow: ['owner_admin', 'office_staff', 'technician', 'primary_account_owner'],
    build: ({ t }) => ({ path: `/overages?site_id=${t.siteId}` }),
    cross: 'refused',
  },
  {
    route: 'GET /overages/:id',
    guards: [E('time_overages', 'read'), C('time_overages', 'read')],
    allow: ['owner_admin', 'office_staff', 'technician', 'primary_account_owner'],
    build: ({ t }) => ({ path: `/overages/${t.overagePendingCustomerId}` }),
    cross: 'refused',
    technicianOwn: true,
  },
  {
    route: 'POST /overages/:id/customer-decision',
    guards: [C('time_overages', 'approve_customer')],
    allow: ['primary_account_owner'],
    build: ({ t }) => ({
      path: `/overages/${t.overagePendingCustomerId}/customer-decision`,
      body: { decision: 'approved' },
    }),
    cross: 'refused',
  },
  {
    route: 'POST /overages/:id/manual-approval',
    guards: [E('time_overages', 'approve_manual')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/overages/${t.overagePendingManualId}/manual-approval`,
      body: { decision: 'approved', note: 'אושר בטלפון' },
    }),
  },
  {
    route: 'POST /overages/:id/manual-fallback',
    guards: [E('time_overages', 'approve_manual')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/overages/${t.overagePendingCustomerId}/manual-fallback`,
      body: { note: 'הלקוח לא ענה' },
    }),
  },
  {
    route: 'POST /overages/:id/management-review',
    guards: [E('time_overages', 'approve_management_review')],
    allow: OWNER,
    build: ({ t }) => ({ path: `/overages/${t.overageApprovedId}/management-review`, body: {} }),
  },

  // --- quotes -------------------------------------------------------------------------
  {
    route: 'POST /quotes',
    guards: [E('quotes', 'create_standard'), E('quotes', 'create_non_standard')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: '/quotes',
      body: { site_id: t.siteId, source: 'customer_requested', description: 'החלפת צנרת' },
    }),
  },
  {
    route: 'GET /quotes',
    guards: [E('quotes', 'read'), C('quotes', 'read')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({ path: `/quotes?site_id=${t.siteId}` }),
  },
  {
    route: 'GET /quotes/:id',
    guards: [E('quotes', 'read'), C('quotes', 'read')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({ path: `/quotes/${t.quoteStandardId}` }),
  },
  {
    route: 'POST /quotes/:id/approve',
    guards: [E('quotes', 'approve_non_standard')],
    allow: OWNER,
    build: ({ t }) => ({ path: `/quotes/${t.quoteNonStandardId}/approve`, body: {} }),
  },
  {
    route: 'POST /quotes/:id/record-outcome',
    guards: [E('quotes', 'create_standard'), E('quotes', 'create_non_standard')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/quotes/${t.quoteStandardId}/record-outcome`,
      body: { outcome: 'accepted', agreed_price: '900.00' },
    }),
  },

  // --- CRM ------------------------------------------------------------------------------
  {
    route: 'POST /leads',
    guards: [E('leads', 'create')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/leads', body: { business_name: 'עסק חדש' } }),
  },
  {
    route: 'GET /leads',
    guards: [E('leads', 'read'), C('leads', 'read')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/leads' }),
  },
  {
    route: 'GET /leads/:id',
    guards: [E('leads', 'read'), C('leads', 'read')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({ path: `/leads/${w.leadId}` }),
  },
  {
    route: 'PATCH /leads/:id',
    guards: [E('leads', 'update')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({
      path: `/leads/${w.leadId}`,
      body: { business_name: 'שם מעודכן', source: 'phone' },
    }),
  },
  {
    route: 'POST /leads/:id/stage',
    guards: [E('leads', 'update')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({ path: `/leads/${w.leadId}/stage`, body: { stage: 'contacted' } }),
  },
  {
    route: 'POST /leads/:id/assign',
    guards: [E('leads', 'assign')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({
      path: `/leads/${w.leadId}/assign`,
      body: { assigned_employee_id: w.base.employees.office_staff.employeeId },
    }),
  },
  {
    route: 'POST /leads/:id/follow-up',
    guards: [E('leads', 'update')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({
      path: `/leads/${w.leadId}/follow-up`,
      body: { at: '2026-10-05T09:00:00+03:00' },
    }),
  },
  {
    route: 'POST /leads/:id/notes',
    guards: [E('lead_activities', 'create')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({ path: `/leads/${w.leadId}/notes`, body: { body: 'שוחחנו' } }),
  },
  {
    route: 'POST /leads/:id/calls',
    guards: [E('lead_activities', 'create')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({ path: `/leads/${w.leadId}/calls`, body: { outcome: 'answered' } }),
  },
  {
    route: 'POST /leads/:id/convert',
    // Round 2b (DECISIONS.md §5 amended): conversion is the set-up wizard's
    // finish, so the body carries the required first plan and the handler
    // also asks about site_plans (C), exactly as POST /sites does.
    guards: [E('leads', 'convert'), E('site_plans', 'create')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({
      path: `/leads/${w.wonLeadId}/convert`,
      body: {
        customer_name: 'לקוח מליד',
        site_address: 'רחוב ההמרה 3',
        plan: {
          visits_per_month: 4,
          hours_per_visit: '2',
          monthly_price: '2400.00',
          valid_from: '2026-10-04',
          pattern: {
            frequency: 'weekly',
            day_of_week: 0,
            start_time_local: '08:00',
            duration_minutes: 120,
            anchor_date: '2026-10-04',
          },
        },
      },
    }),
  },
  {
    route: 'DELETE /leads/:id',
    guards: [E('leads', 'delete')],
    allow: OWNER,
    build: ({ w }) => ({ path: `/leads/${w.leadId}` }),
  },
  {
    route: 'POST /lead-imports',
    guards: [E('leads', 'create')],
    allow: OWNER,
    build: () => ({
      path: '/lead-imports',
      body: {
        external_source: 'airtable',
        leads_csv: 'external_id,business_name,source,stage\nrecNEW,עסק מיובא,phone,new',
      },
    }),
    narrower:
      'office_staff: importing leads is management’s (lead-imports.ts assertImportAuthority)',
  },
  {
    route: 'GET /lead-imports',
    guards: [E('leads', 'read')],
    allow: OWNER,
    build: () => ({ path: '/lead-imports' }),
    narrower:
      'office_staff: the import history is management’s (lead-imports.ts assertImportAuthority)',
  },
  {
    route: 'GET /lead-imports/:id',
    guards: [E('leads', 'read')],
    allow: OWNER,
    build: ({ w }) => ({ path: `/lead-imports/${w.leadImportRunId}` }),
    narrower:
      'office_staff: the import history is management’s (lead-imports.ts assertImportAuthority)',
  },
  {
    route: 'POST /lead-imports/:id/confirm',
    guards: [E('leads', 'create')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/lead-imports/${w.leadImportRunId}/confirm`,
      body: { expected_lead_rows: w.leadImportRows },
    }),
    narrower:
      'office_staff: importing leads is management’s (lead-imports.ts assertImportAuthority)',
  },
  {
    route: 'GET /crm/dashboard',
    guards: [E('leads', 'read'), C('leads', 'read')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/crm/dashboard' }),
  },

  // --- the caller's own profile (finding 13, 2026-10-01) ----------------------------------
  {
    route: 'PATCH /profile',
    guards: [E('own_profile', 'update'), C('own_profile', 'update')],
    allow: ALL,
    build: ({ role }) => ({
      path: '/profile',
      body: { full_name: `פרופיל של ${role}` },
    }),
  },

  // --- the caller's own devices and notifications -----------------------------------------
  {
    route: 'GET /device-tokens',
    guards: [E('device_tokens', 'manage'), C('device_tokens', 'manage')],
    allow: ALL,
    build: () => ({ path: '/device-tokens' }),
  },
  {
    route: 'POST /device-tokens',
    guards: [E('device_tokens', 'manage'), C('device_tokens', 'manage')],
    allow: ALL,
    build: ({ role }) => ({
      path: '/device-tokens',
      body: { token: `route-matrix-new-${role}-${randomUUID()}`, platform: 'android' },
    }),
  },
  {
    route: 'POST /device-tokens/revoke',
    guards: [E('device_tokens', 'manage'), C('device_tokens', 'manage')],
    allow: ALL,
    build: ({ w, me }) => ({
      path: '/device-tokens/revoke',
      body: { token: w.deviceTokenFor.get(me.authUserId) ?? 'no-token-for-this-caller' },
    }),
  },
  {
    route: 'GET /notifications',
    guards: [],
    allow: ALL,
    build: () => ({ path: '/notifications' }),
    untraceable: 'the caller’s own inbox; the WHERE clause is the recipient, no business resource',
  },
  {
    route: 'POST /notifications/:id/read',
    guards: [],
    allow: ALL,
    build: ({ w, me }) => ({
      path: `/notifications/${w.notificationFor.get(me.authUserId) ?? randomUUID()}/read`,
    }),
    untraceable: 'the caller’s own notification; anybody else’s reads as not found',
  },
  {
    route: 'POST /notifications/read',
    guards: [],
    allow: ALL,
    build: () => ({ path: '/notifications/read', body: { all_unread: true } }),
    untraceable: 'the caller’s own inbox; the WHERE clause is the recipient',
  },

  // --- identity -------------------------------------------------------------------------------
  {
    route: 'POST /employees/invite',
    guards: [E('employees', 'create')],
    allow: OWNER,
    build: () => ({
      path: '/employees/invite',
      body: { email: 'new.employee@example.test', full_name: 'עובד חדש', role: 'technician' },
    }),
  },
  {
    route: 'POST /customer-users/invite',
    guards: [E('customer_users', 'manage')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: '/customer-users/invite',
      body: {
        customer_id: t.customerId,
        email: 'new.customer.user@example.test',
        full_name: 'משתמש חדש',
        role: 'site_employee',
        site_ids: [t.siteId],
      },
    }),
    narrower:
      'primary_account_owner: invitations are Argaman’s (customer_users manage is staff-side; the customer manages site access of existing users)',
  },
  {
    route: 'POST /employees/:id/password-reset',
    guards: [E('employees', 'update')],
    allow: OWNER,
    build: ({ w }) => ({ path: `/employees/${w.targetEmployeeId}/password-reset`, body: {} }),
  },
  {
    route: 'POST /customer-users/:id/password-reset',
    guards: [E('customer_users', 'manage')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/customer-users/${t.siteEmployeeUserId}/password-reset`,
      body: {},
    }),
  },
  {
    // The existing reset flow pointed at oneself (finding 13, 2026-10-01):
    // a link to the caller's own address, every role on both sides.
    route: 'POST /profile/password-reset',
    guards: [E('own_profile', 'update'), C('own_profile', 'update')],
    allow: ALL,
    build: () => ({ path: '/profile/password-reset', body: {} }),
  },

  // --- search and staff records ----------------------------------------------------------------
  {
    route: 'GET /search',
    guards: [E('global_search', 'read'), C('global_search', 'read')],
    allow: ['owner_admin', 'senior_technician', 'office_staff'],
    build: () => ({ path: `/search?q=${q('Site')}` }),
  },
  {
    route: 'GET /sites/:id/internal-notes',
    guards: [E('internal_notes', 'read'), C('internal_notes', 'read')],
    allow: ['owner_admin', 'senior_technician', 'office_staff'],
    build: ({ t }) => ({ path: `/sites/${t.siteId}/internal-notes` }),
  },
  {
    route: 'POST /sites/:id/internal-notes',
    guards: [E('internal_notes', 'create'), C('internal_notes', 'create')],
    allow: ['owner_admin', 'senior_technician', 'office_staff'],
    build: ({ t }) => ({
      path: `/sites/${t.siteId}/internal-notes`,
      body: { body: 'הערה פנימית' },
    }),
  },
  {
    route: 'GET /audit-log',
    guards: [E('audit_log', 'read'), C('audit_log', 'read')],
    allow: OWNER,
    build: () => ({ path: '/audit-log' }),
  },
  {
    route: 'GET /notification-sink',
    guards: [E('audit_log', 'read'), C('audit_log', 'read')],
    allow: OWNER,
    build: () => ({ path: '/notification-sink' }),
  },

  // --- checklists ---------------------------------------------------------------------------------
  {
    route: 'GET /checklist-templates',
    guards: [E('maintenance_checklist_templates', 'read')],
    allow: STAFF,
    build: () => ({ path: '/checklist-templates' }),
  },
  {
    route: 'POST /checklist-templates',
    guards: [E('maintenance_checklist_templates', 'create')],
    allow: OWNER_OFFICE,
    build: () => ({
      path: '/checklist-templates',
      body: { name: 'רשימה חדשה', items: [{ key: 'x', label: 'בדיקה' }] },
    }),
  },
  {
    route: 'PATCH /checklist-templates/:id',
    guards: [E('maintenance_checklist_templates', 'update')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({
      path: `/checklist-templates/${w.checklistTemplateId}`,
      body: { name: 'רשימה מעודכנת' },
    }),
  },
  {
    route: 'GET /visits/:id/checklists',
    guards: [E('maintenance_checklist_templates', 'read'), E('visits', 'read')],
    allow: STAFF,
    build: ({ t }) => ({ path: `/visits/${t.visitId}/checklists` }),
    technicianOwn: true,
  },
  {
    route: 'POST /visits/:id/checklists',
    guards: [E('visits', 'update_status')],
    allow: ['owner_admin', 'technician'],
    build: ({ w, t }) => ({
      path: `/visits/${t.visitId}/checklists`,
      body: { template_id: w.checklistTemplateId, results: { a: { result: 'pass' } } },
    }),
    technicianOwn: true,
  },

  // --- customer users ----------------------------------------------------------------------------
  {
    route: 'GET /customer-users',
    guards: [E('customer_users', 'read'), C('customer_user_site_access', 'manage')],
    allow: ['owner_admin', 'office_staff', 'primary_account_owner'],
    build: ({ t }) => ({ path: `/customer-users?customer_id=${t.customerId}` }),
    cross: 'filtered',
  },
  {
    route: 'PATCH /customer-users/:id',
    guards: [E('customer_users', 'manage'), C('customer_user_site_access', 'manage')],
    allow: ['owner_admin', 'office_staff', 'primary_account_owner'],
    build: ({ t }) => ({
      path: `/customer-users/${t.siteEmployeeUserId}`,
      body: { site_ids: [t.siteId, t.site2Id] },
    }),
    cross: 'refused',
  },

  // --- finance ---------------------------------------------------------------------------------
  {
    route: 'GET /sites/:id/charges',
    guards: [E('charges', 'read'), C('charges', 'read')],
    allow: ['owner_admin', 'primary_account_owner'],
    build: ({ t }) => ({ path: `/sites/${t.siteId}/charges` }),
    cross: 'refused',
  },
  {
    route: 'GET /sites/:id/charges/:chargeId',
    guards: [E('charges', 'view_financials'), C('charges', 'view_financials')],
    allow: ['owner_admin', 'primary_account_owner'],
    build: ({ t }) => ({ path: `/sites/${t.siteId}/charges/${t.chargePaidId}` }),
    cross: 'refused',
  },
  {
    route: 'POST /charges/:id/payment',
    guards: [E('payments', 'record_payment')],
    allow: OWNER,
    build: ({ t }) => ({
      path: `/charges/${t.chargeForPaymentId}/payment`,
      body: { amount: '590.00', method: 'bank_transfer' },
    }),
  },
  {
    // The cross-customer charges list (round 2d part 3, item ב):
    // employee-only by construction, the owner alone by the matrix.
    route: 'GET /charges',
    guards: [E('charges', 'read')],
    allow: OWNER,
    build: () => ({ path: '/charges' }),
  },
  {
    // The owner's credits list (round 2d part 3, item א): every credit,
    // including the general ones tied to no charge.
    route: 'GET /credit-notes',
    guards: [E('credit_notes', 'read')],
    allow: OWNER,
    build: () => ({ path: '/credit-notes' }),
  },
  {
    route: 'POST /credit-notes',
    guards: [E('credit_notes', 'create')],
    allow: OWNER,
    build: ({ t }) => ({
      path: '/credit-notes',
      body: {
        site_id: t.siteId,
        related_charge_id: t.chargeUnpaidId,
        amount: '10.00',
        reason: 'זיכוי בבדיקה',
      },
    }),
  },
  {
    route: 'POST /billing/run',
    guards: [E('charges', 'create')],
    allow: OWNER,
    build: ({ t }) => ({ path: '/billing/run', body: { site_id: t.siteId } }),
  },
  {
    // The confirm dialog's read-only dry run (finding 14, 2026-10-01): it
    // prices the same charges the run would issue, so it is gated exactly
    // like the run button.
    route: 'GET /billing/preview',
    guards: [E('charges', 'create')],
    allow: OWNER,
    build: ({ t }) => ({ path: `/billing/preview?site_id=${t.siteId}` }),
  },

  // --- salaries (finding 19, 2026-10-01): the owner's alone, every path ---
  {
    route: 'GET /salaries',
    guards: [E('employee_salaries', 'read')],
    allow: OWNER,
    build: () => ({ path: '/salaries' }),
  },
  {
    route: 'GET /salaries/:employeeId',
    guards: [E('employee_salaries', 'read')],
    allow: OWNER,
    build: ({ w }) => ({ path: `/salaries/${w.base.employees.technician.employeeId}` }),
  },
  {
    route: 'POST /salaries',
    guards: [E('employee_salaries', 'create')],
    allow: OWNER,
    build: ({ w }) => ({
      path: '/salaries',
      body: {
        employee_id: w.base.employees.technician.employeeId,
        monthly_salary: '9000.00',
        car_provided: false,
        effective_from: '2026-10-01',
      },
    }),
  },

  // --- display mode (finding 20, 2026-10-01): entering is the owner's alone ---
  {
    route: 'POST /impersonation/start',
    guards: [E('impersonation', 'create')],
    allow: OWNER,
    build: ({ w }) => ({
      path: '/impersonation/start',
      body: { user_type: 'employee', user_id: w.base.employees.technician.employeeId },
    }),
  },
  {
    route: 'POST /impersonation/stop',
    guards: [E('impersonation', 'create')],
    allow: OWNER,
    build: ({ w }) => ({
      path: '/impersonation/stop',
      body: { user_type: 'employee', user_id: w.base.employees.technician.employeeId },
    }),
  },

  // --- expenses --------------------------------------------------------------------------------
  {
    route: 'GET /expenses/totals',
    guards: [E('expenses', 'view_financials')],
    allow: OWNER,
    build: () => ({ path: '/expenses/totals' }),
  },
  {
    route: 'POST /expenses/:id/correct',
    guards: [E('expenses', 'create')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({
      path: `/expenses/${w.officeExpenseId}/correct`,
      body: { reason: 'נרשם בטעות', void: true },
    }),
  },
  {
    route: 'GET /expenses',
    guards: [E('expenses', 'read'), C('expenses', 'read')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/expenses' }),
  },
  {
    route: 'POST /expenses',
    guards: [E('expenses', 'create')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({
      path: '/expenses',
      body: { category_id: w.ordinaryCategoryId, date: '2026-09-01', amount: '45.00' },
    }),
  },
  {
    route: 'GET /expense-categories',
    guards: [E('expenses', 'read'), C('expenses', 'read')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/expense-categories' }),
  },
  {
    route: 'POST /expense-categories',
    guards: [E('expenses', 'view_financials')],
    allow: OWNER,
    build: () => ({ path: '/expense-categories', body: { name: 'קטגוריה חדשה' } }),
  },
  {
    route: 'PATCH /expense-categories/:id',
    guards: [E('expenses', 'view_financials')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/expense-categories/${w.ordinaryCategoryId}`,
      body: { name: 'שם חדש' },
    }),
  },
  {
    route: 'POST /expenses/import',
    guards: [E('expenses', 'import')],
    allow: OWNER,
    build: () => ({
      path: '/expenses/import',
      body: { file_name: 'expenses.csv', declared_mime_type: 'text/csv', file_size_bytes: 512 },
    }),
  },
  {
    route: 'GET /expenses/imports',
    guards: [E('expenses', 'import')],
    allow: OWNER,
    build: () => ({ path: '/expenses/imports' }),
  },
  {
    route: 'POST /expenses/import/:id/parse',
    guards: [E('expenses', 'import')],
    allow: OWNER,
    build: ({ w }) => ({ path: `/expenses/import/${w.batchUploadedId}/parse` }),
  },
  {
    route: 'POST /expenses/import/:id/preview',
    guards: [E('expenses', 'import')],
    allow: OWNER,
    build: ({ w }) => ({ path: `/expenses/import/${w.batchValidatedId}/preview` }),
  },
  {
    route: 'POST /expenses/import/:id/confirm',
    guards: [E('expenses', 'import')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/expenses/import/${w.batchPreviewedId}/confirm`,
      body: { expected_row_count: w.batchPreviewedRows },
    }),
  },
  {
    route: 'GET /expenses/import/:id',
    guards: [E('expenses', 'import')],
    allow: OWNER,
    build: ({ w }) => ({ path: `/expenses/import/${w.batchPreviewedId}` }),
  },
  {
    route: 'GET /expenses/:id',
    guards: [E('expenses', 'read'), C('expenses', 'read')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({ path: `/expenses/${w.officeExpenseId}` }),
  },
  {
    route: 'GET /technician-hour-cost',
    guards: [E('financial_dashboard', 'view_financials')],
    allow: OWNER,
    build: () => ({ path: '/technician-hour-cost?month=2026-09' }),
  },
  {
    route: 'POST /technician-hour-cost/overrides',
    guards: [E('expenses', 'view_financials')],
    allow: OWNER,
    build: () => ({
      path: '/technician-hour-cost/overrides',
      body: { month: '2026-08', amount: '180.00', reason: 'תיקון בבדיקה' },
    }),
  },
  {
    route: 'GET /financial-dashboard',
    guards: [E('financial_dashboard', 'view_financials')],
    allow: OWNER,
    build: () => ({ path: '/financial-dashboard' }),
  },
  {
    route: 'GET /business-summary',
    guards: [E('financial_dashboard', 'read')],
    allow: OWNER,
    build: () => ({ path: '/business-summary' }),
  },
  {
    // The operations dashboard (round 2d item 1.6): the owner and the office,
    // counts with no money in them; a technician or a customer is refused.
    route: 'GET /ops-summary',
    guards: [E('ops_summary', 'read')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/ops-summary' }),
  },

  // --- tickets ------------------------------------------------------------------------------------
  {
    route: 'POST /tickets',
    guards: [E('tickets', 'create_on_behalf'), C('tickets', 'create')],
    allow: [
      'owner_admin',
      'office_staff',
      'technician',
      'senior_technician',
      'primary_account_owner',
      'site_employee',
    ],
    build: ({ t }) => ({ path: '/tickets', body: { site_id: t.siteId, title: 'ברז מטפטף' } }),
    cross: 'refused',
    // The field roles' grant is own-scope (2026-09-30, round 2c part ד.6):
    // only the site of a visit assigned to them that is in progress, and the
    // ticket lands on that visit. Aimed at tenant B — where the technician
    // holds nothing running — it must be refused.
    technicianOwn: true,
    prepare: async (client, w) => {
      await client.query(
        `update public.visits set status = 'in_progress', actual_start_at = now() where id = $1`,
        [w.base.tenantA.visitId],
      );
      // The senior joins the running visit, so their own-scope positive case
      // has a visit that is theirs; the technician is assigned by the fixture.
      await client.query(
        `insert into public.visit_assignments (visit_id, employee_id, role_on_visit)
         values ($1, $2, 'assisting')`,
        [w.base.tenantA.visitId, w.base.employees.senior_technician.employeeId],
      );
    },
  },
  {
    route: 'GET /tickets',
    guards: [E('tickets', 'read'), C('tickets', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/tickets?site_id=${t.siteId}` }),
    cross: 'refused',
  },
  {
    route: 'GET /tickets/:id',
    guards: [E('tickets', 'read'), C('tickets', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/tickets/${t.ticketId}` }),
    cross: 'refused',
    technicianOwn: true,
  },
  {
    route: 'PATCH /tickets/:id/status',
    guards: [E('tickets', 'update_status'), C('tickets', 'update_status')],
    allow: ['owner_admin', 'technician'],
    build: ({ t }) => ({ path: `/tickets/${t.ticketId}/status`, body: { status: 'in_progress' } }),
    technicianOwn: true,
  },
  {
    route: 'PATCH /tickets/:id/tier',
    guards: [E('tickets', 'create_on_behalf'), E('tickets', 'update_status')],
    allow: ['owner_admin', 'office_staff', 'technician'],
    build: ({ t }) => ({
      path: `/tickets/${t.ticketId}/tier`,
      body: { maintenance_tier_id: null },
    }),
    technicianOwn: true,
  },
  {
    route: 'POST /tickets/:id/cancel',
    guards: [E('tickets', 'cancel'), C('tickets', 'cancel')],
    allow: ['owner_admin', 'office_staff', 'primary_account_owner', 'site_employee'],
    build: ({ t }) => ({ path: `/tickets/${t.cancellableTicketId}/cancel`, body: {} }),
    cross: 'refused',
  },

  // --- visits ---------------------------------------------------------------------------------------
  {
    route: 'GET /visits',
    guards: [E('visits', 'read'), C('visits', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/visits?site_id=${t.siteId}` }),
    cross: 'refused',
  },
  {
    route: 'GET /visits/:id',
    guards: [E('visits', 'read'), C('visits', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/visits/${t.visitId}` }),
    cross: 'refused',
    technicianOwn: true,
  },
  {
    route: 'GET /technicians/:id/day',
    guards: [E('visits', 'read')],
    allow: STAFF,
    build: ({ w }) => ({
      path: `/technicians/${w.base.employees.technician.employeeId}/day?date=2026-03-01`,
    }),
  },
  {
    route: 'POST /visits/:id/assign',
    guards: [E('visits', 'assign')],
    allow: ['owner_admin', 'senior_technician', 'office_staff'],
    build: ({ w, t }) => ({
      path: `/visits/${t.visitId}/assign`,
      body: { assignments: [{ employee_id: w.base.unassignedTechnician.employeeId }] },
    }),
  },
  {
    route: 'PATCH /visits/:id/status',
    guards: [E('visits', 'update_status')],
    allow: ['owner_admin', 'technician'],
    build: ({ t }) => ({ path: `/visits/${t.visitId}/status`, body: { status: 'in_progress' } }),
    technicianOwn: true,
  },
  {
    route: 'POST /visits/:id/cancel',
    guards: [E('visits', 'cancel')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({ path: `/visits/${t.visitId}/cancel`, body: { reason: 'בוטל בבדיקה' } }),
  },
  {
    // "טופל" on a customer's change request (round 2b item 8, 2026-09-29).
    route: 'POST /visits/:id/change-request/resolve',
    guards: [E('visits', 'resolve_change')],
    allow: OWNER_OFFICE,
    build: ({ t }) => ({
      path: `/visits/${t.visitId}/change-request/resolve`,
      body: { note: 'תואם עם הלקוח' },
    }),
    cross: 'refused',
    // The handler refuses a visit with no open change request, so one is
    // written for each tenant's visit inside the request's own transaction.
    prepare: openChangeRequests,
  },

  // --- the customer portal (owner instruction, round 2a item 8, 2026-09-29) ----------------------
  {
    route: 'POST /portal/visits/:id/respond',
    guards: [C('visits', 'respond')],
    allow: ['primary_account_owner', 'site_employee'],
    build: ({ t }) => ({
      path: `/portal/visits/${t.visitId}/respond`,
      body: { action: 'confirm' },
    }),
    cross: 'refused',
    // The fixture's visits are in March; an answer needs a visit still to come.
    prepare: visitsStillToCome,
  },
  {
    route: 'GET /portal/documents',
    // Composed of rows the customer already holds: visit reports under
    // visits (R), and — for the account owner — charges and payments (R).
    guards: [C('visits', 'read'), C('charges', 'read'), C('payments', 'read')],
    allow: ['primary_account_owner', 'site_employee'],
    build: ({ t }) => ({ path: `/portal/documents?site_id=${t.siteId}` }),
    cross: 'refused',
  },

  // --- attachments ------------------------------------------------------------------------------------
  {
    route: 'POST /tickets/:id/attachments',
    guards: [E('tickets', 'update_status'), C('tickets', 'create')],
    allow: ['owner_admin', 'technician', 'primary_account_owner', 'site_employee'],
    build: ({ t }) => ({
      path: `/tickets/${t.ticketId}/attachments`,
      body: { file_name: 'photo.jpg', declared_mime_type: 'image/jpeg', file_size_bytes: 2048 },
    }),
    cross: 'refused',
    technicianOwn: true,
  },
  {
    route: 'POST /tickets/:id/attachments/:attachmentId/confirm',
    guards: [E('tickets', 'update_status'), C('tickets', 'create')],
    allow: ['owner_admin', 'technician', 'primary_account_owner', 'site_employee'],
    build: ({ t }) => ({
      path: `/tickets/${t.ticketId}/attachments/${t.pendingAttachmentId}/confirm`,
    }),
    cross: 'refused',
    technicianOwn: true,
  },
  {
    route: 'GET /tickets/:id/attachments/:attachmentId/url',
    guards: [E('tickets', 'read'), C('tickets', 'read')],
    allow: ALL,
    build: ({ t }) => ({
      path: `/tickets/${t.ticketId}/attachments/${t.uploadedAttachmentId}/url`,
    }),
    cross: 'refused',
    technicianOwn: true,
  },
  {
    route: 'GET /tickets/:id/attachments',
    guards: [E('tickets', 'read'), C('tickets', 'read')],
    allow: ALL,
    build: ({ t }) => ({ path: `/tickets/${t.ticketId}/attachments` }),
    cross: 'refused',
    technicianOwn: true,
  },

  // --- staff and offline queue --------------------------------------------------------------------------
  {
    route: 'GET /employees',
    guards: [E('employees', 'read'), C('employees', 'read')],
    allow: ['owner_admin', 'senior_technician', 'office_staff'],
    build: () => ({ path: '/employees' }),
  },
  {
    route: 'GET /team/directory',
    guards: [E('team_directory', 'read')],
    allow: STAFF,
    build: () => ({ path: '/team/directory' }),
  },
  {
    route: 'PATCH /employees/:id',
    guards: [E('employees', 'update')],
    allow: OWNER,
    build: ({ w }) => ({
      path: `/employees/${w.targetEmployeeId}`,
      body: { role: 'senior_technician' },
    }),
  },
  {
    route: 'POST /offline-reconciliation',
    guards: [E('offline_reconciliation', 'create'), C('offline_reconciliation', 'create')],
    allow: STAFF,
    build: ({ w }) => ({
      path: '/offline-reconciliation',
      body: {
        original_auth_user_id: w.base.unassignedTechnician.authUserId,
        items: [
          {
            kind: 'change',
            client_change_id: randomUUID(),
            entity: 'ticket',
            entity_id: 'probe',
            payload: {},
          },
        ],
      },
    }),
  },
  {
    route: 'GET /offline-reconciliation',
    guards: [E('offline_reconciliation', 'read')],
    allow: OWNER_OFFICE,
    build: () => ({ path: '/offline-reconciliation' }),
  },
  {
    route: 'POST /offline-reconciliation/:id/resolve',
    guards: [E('offline_reconciliation', 'update')],
    allow: OWNER_OFFICE,
    build: ({ w }) => ({
      path: `/offline-reconciliation/${w.reconciliationItemId}/resolve`,
      body: { outcome: 'dismissed', note: 'טופל בבדיקה' },
    }),
  },
];

// ---------------------------------------------------------------------------
// The world.
// ---------------------------------------------------------------------------

let pool: Pool;
let world: World;
let setupApi: TestApi;
let isolatedApi: IsolatedApi;

interface Outcome {
  route: string;
  caller: string;
  target: string;
  expected: 'allowed' | 'refused' | 'no leak';
  status: number;
  code: string;
  changed: string[];
  pass: boolean;
}
const outcomes: Outcome[] = [];

async function one(sql: string, params: unknown[] = []): Promise<string> {
  const result = await pool.query<{ id: string }>(sql, params);
  return result.rows[0]!.id;
}

/** Real JPEG magic bytes — confirm now reads a pending attachment's object back and checks them. */
const JPEG_MAGIC_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]);

/** A verified TOTP factor, as Supabase Auth would hold it, on the given connection. */
/** Moves the fixture's visits a month ahead, inside the request's own rolled-back transaction. */
async function visitsStillToCome(client: PoolClient, w: World): Promise<void> {
  await client.query(
    `update public.visits
        set scheduled_date = (now() at time zone 'Asia/Jerusalem')::date + 30
      where id = any($1::uuid[])`,
    [[w.A.visitId, w.B.visitId, w.A2.visitId]],
  );
}

/**
 * An open change request on each tenant's visit, inside the request's own
 * rolled-back transaction: POST /visits/:id/change-request/resolve refuses a
 * visit whose latest answer is not one.
 */
async function openChangeRequests(client: PoolClient, w: World): Promise<void> {
  for (const t of [w.A, w.B, w.A2]) {
    await client.query(
      `insert into public.visit_customer_responses
         (visit_id, site_id, customer_user_id, action)
       select v.id, v.site_id, $2, 'request_change'
         from public.visits v where v.id = $1`,
      [t.visitId, t.accountOwnerUserId],
    );
  }
}

async function addFactorOn(
  client: PoolClient,
  authUserId: string,
  factorId: string,
): Promise<void> {
  await client.query(
    `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status)
     values ($1, $2, 'route matrix', 'totp'::auth.factor_type, 'verified'::auth.factor_status)`,
    [factorId, authUserId],
  );
}

async function viewOf(
  base: PermissionWorld,
  fixture: TenantFixture,
  handler: { employeeId: string; authUserId: string },
  surchargeId: string,
): Promise<TenantView> {
  const owner = base.employees.owner_admin.employeeId;
  const site2Id = await createSite(pool, fixture.customerId, `Second branch ${fixture.label}`);

  // Claimed by the tenant's handler; `arrived` also carries the arrival stamp.
  const insertClaimedSos = (arrived: boolean) =>
    one(
      `insert into public.sos_requests
         (site_id, assigned_employee_id, arrival_target_at, created_by_employee_id, status,
          claimed_by_employee_id, claimed_at, technician_arrived_at)
       values ($1, $2, now() + interval '3 hours', $3, 'claimed', $2, now(),
               case when $4::boolean then now() end)
       returning id`,
      [fixture.siteId, handler.employeeId, owner, arrived],
    );

  const sosClaimedId = await insertClaimedSos(false);
  const sosArrivedId = await insertClaimedSos(true);
  const sosResolvedId = await one(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, arrival_target_at, created_by_employee_id, status,
        claimed_by_employee_id, claimed_at, technician_arrived_at, resolved_at, requested_at)
     values ($1, $2, now() + interval '1 hour', $3, 'resolved', $2, now() - interval '2 hours',
             now() - interval '90 minutes', now() - interval '10 minutes', now() - interval '2 hours')
     returning id`,
    [fixture.siteId, handler.employeeId, owner],
  );

  const overage = (status: string) =>
    one(
      `insert into public.time_overages
         (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason,
          created_by_employee_id, status)
       values ($1, $2, 30, 120, 'בדיקה', $3, $4::public.overage_status)
       returning id`,
      [fixture.ticketId, fixture.siteId, handler.employeeId, status],
    );

  const pendingAttachmentPath = `tickets/${fixture.ticketId}/${randomUUID()}.jpg`;
  const pendingAttachmentId = await one(
    `insert into public.ticket_attachments
       (ticket_id, uploaded_by_employee_id, file_path, file_type, file_size_bytes, tag,
        upload_status)
     values ($1, $2, $3, 'image/jpeg', 1024, 'general', 'pending')
     returning id`,
    [fixture.ticketId, handler.employeeId, pendingAttachmentPath],
  );
  // confirm now reads the object back to check its declared MIME type.
  setupApi.storage.objects.set(
    `${TICKET_ATTACHMENTS_BUCKET}/${pendingAttachmentPath}`,
    JPEG_MAGIC_BYTES,
  );

  const chargeUnpaidId = await one(
    `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount,
                                 plan_snapshot, billing_period_start, billing_period_end)
     values ($1, 'plan_monthly', $2, 500, 90, '{"monthly_price": "500.00"}'::jsonb,
             '2026-02-01', '2026-02-28')
     returning id`,
    [fixture.siteId, fixture.sitePlanId],
  );

  // Its own charge, not the one the credit-notes fixture below credits: a
  // real full-settlement payment must match the customer's open balance
  // exactly, and chargeUnpaidId no longer does once that credit lands.
  const chargeForPaymentId = await one(
    `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount,
                                 plan_snapshot, billing_period_start, billing_period_end)
     values ($1, 'plan_monthly', $2, 500, 90, '{"monthly_price": "500.00"}'::jsonb,
             '2026-03-01', '2026-03-28')
     returning id`,
    [fixture.siteId, fixture.sitePlanId],
  );

  const quoteNonStandardId = await one(
    `insert into public.quotes (site_id, source, description, is_standard, created_by_employee_id)
     values ($1, 'customer_requested', 'עבודה חריגה', false, $2) returning id`,
    [fixture.siteId, base.employees.office_staff.employeeId],
  );

  const surchargeApplicationId = await one(
    `insert into public.surcharge_applications
       (site_id, surcharge_id, ticket_id, name, amount, requested_by_employee_id)
     values ($1, $2, $3, 'תוספת בדיקה', 50, $4) returning id`,
    [fixture.siteId, surchargeId, fixture.ticketId, handler.employeeId],
  );

  const cancellableTicketId = await createTicket(pool, fixture.siteId, {
    status: 'open',
    createdByCustomerUserId: fixture.siteEmployee.customerUserId,
    title: `Cancellable ${fixture.label}`,
  });

  return {
    label: fixture.label,
    cancellableTicketId,
    customerId: fixture.customerId,
    siteId: fixture.siteId,
    site2Id,
    visitId: fixture.visitId,
    ticketId: fixture.ticketId,
    uploadedAttachmentId: fixture.ticketAttachmentId,
    pendingAttachmentId,
    sosOpenId: fixture.sosRequestId,
    sosClaimedId,
    sosArrivedId,
    sosResolvedId,
    overagePendingCustomerId: await overage('pending_customer_approval'),
    overagePendingManualId: await overage('pending_manual_approval'),
    overageApprovedId: await overage('approved'),
    quoteStandardId: fixture.quoteId,
    quoteNonStandardId,
    chargeUnpaidId,
    chargeForPaymentId,
    chargePaidId: fixture.chargeId,
    surchargeApplicationId,
    maintenancePlanRowId: fixture.maintenancePlanRowId,
    siteEmployeeUserId: fixture.siteEmployee.customerUserId,
    accountOwnerUserId: fixture.accountOwner.customerUserId,
  };
}

/** Tenant A seen through its second branch: the records a site employee of the first may not reach. */
async function secondBranchOf(
  base: PermissionWorld,
  a: TenantView,
  fixture: TenantFixture,
): Promise<TenantView> {
  const owner = base.employees.owner_admin.employeeId;
  const plan = await createSitePlan(pool, a.site2Id, owner);
  const visitId = await createVisit(pool, a.site2Id, plan);
  await assignVisit(pool, visitId, base.employees.technician.employeeId);
  const ticketId = await createTicket(pool, a.site2Id, {
    visitId,
    status: 'assigned_to_visit',
    createdByCustomerUserId: fixture.accountOwner.customerUserId,
    title: 'Ticket A2',
  });
  const uploaded = await one(
    `insert into public.ticket_attachments
       (ticket_id, uploaded_by_employee_id, file_path, file_type, file_size_bytes, tag,
        upload_status, uploaded_at)
     values ($1, $2, $3, 'image/jpeg', 1024, 'after', 'uploaded', now()) returning id`,
    [ticketId, base.employees.technician.employeeId, `tickets/${ticketId}/${randomUUID()}.jpg`],
  );
  const pendingPath = `tickets/${ticketId}/${randomUUID()}.jpg`;
  const pending = await one(
    `insert into public.ticket_attachments
       (ticket_id, uploaded_by_employee_id, file_path, file_type, file_size_bytes, tag,
        upload_status)
     values ($1, $2, $3, 'image/jpeg', 1024, 'general', 'pending') returning id`,
    [ticketId, base.employees.technician.employeeId, pendingPath],
  );
  // confirm now reads the object back to check its declared MIME type.
  setupApi.storage.objects.set(`${TICKET_ATTACHMENTS_BUCKET}/${pendingPath}`, JPEG_MAGIC_BYTES);
  const sos = await one(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, arrival_target_at, created_by_customer_user_id)
     values ($1, $2, now() + interval '3 hours', $3) returning id`,
    [a.site2Id, base.employees.technician.employeeId, fixture.accountOwner.customerUserId],
  );
  const maintenancePlanRowId = await one(
    `insert into public.site_maintenance_plan_rows
       (site_id, equipment_label, quantity, frequency_months, anchor_date,
        created_by_employee_id)
     values ($1, 'Fridges A2', 4, 3, '2026-01-01', $2) returning id`,
    [a.site2Id, owner],
  );
  return {
    ...a,
    label: 'A2',
    siteId: a.site2Id,
    visitId,
    ticketId,
    uploadedAttachmentId: uploaded,
    pendingAttachmentId: pending,
    sosOpenId: sos,
    cancellableTicketId: ticketId,
    maintenancePlanRowId,
  };
}

async function buildWorld(): Promise<World> {
  const base = await buildPermissionWorld(pool);
  const owner = base.employees.owner_admin;
  const recoveryCode = generateRecoveryCodes(1)[0]!;

  const surchargeId = await one(
    `insert into public.maintenance_surcharges (name, amount) values ('תוספת לילה', 150) returning id`,
  );
  const A = await viewOf(base, base.tenantA, base.employees.technician, surchargeId);
  const B = await viewOf(base, base.tenantB, base.employees.senior_technician, surchargeId);
  const A2 = await secondBranchOf(base, A, base.tenantA);

  const disabledCustomer = await createCustomerUser(
    pool,
    base.tenantA.customerId,
    'site_employee',
    {
      siteIds: [base.tenantA.siteId],
      fullName: 'Disabled site employee A',
    },
  );
  await pool.query(`update public.customer_users set status = 'disabled' where id = $1`, [
    disabledCustomer.customerUserId,
  ]);

  const actorsOf = (fixture: TenantFixture): Record<Role, Actor> => ({
    owner_admin: base.employees.owner_admin,
    senior_technician: base.employees.senior_technician,
    office_staff: base.employees.office_staff,
    technician: base.employees.technician,
    primary_account_owner: fixture.accountOwner,
    site_employee: fixture.siteEmployee,
  });
  const actors = { A: actorsOf(base.tenantA), B: actorsOf(base.tenantB) };

  // One unread notification and one registered handset for every person.
  const everybody: Actor[] = [
    ...Object.values(actors.A),
    actors.B.primary_account_owner,
    actors.B.site_employee,
  ];
  const eventId = await one(
    `insert into public.business_events (event_type, related_entity_type, related_entity_id, site_id)
     values ('route_matrix_probe', 'sites', $1, $1) returning id`,
    [base.tenantA.siteId],
  );
  const notificationFor = new Map<string, string>();
  const deviceTokenFor = new Map<string, string>();
  for (const person of everybody) {
    notificationFor.set(
      person.authUserId,
      await one(
        `insert into public.notification_deliveries
           (business_event_id, recipient_type, recipient_employee_id, recipient_customer_user_id,
            channel, title, body)
         values ($1, $2::public.notification_recipient_type, $3, $4, 'in_app', 'בדיקה', 'בדיקה')
         returning id`,
        [
          eventId,
          person.employeeId === undefined ? 'customer_user' : 'employee',
          person.employeeId ?? null,
          person.customerUserId ?? null,
        ],
      ),
    );
    const token = `route-matrix-token-${person.authUserId}`;
    expectData(
      await setupApi.post('/device-tokens', { token, platform: 'ios' }, { as: person.authUserId }),
    );
    deviceTokenFor.set(person.authUserId, token);
  }

  const planTemplateId = await createPlanTemplate(pool, { name: 'Route matrix template' });
  const tierId = await one(
    `insert into public.maintenance_rate_tiers (code, name) values ('RM', 'תעריף בדיקה') returning id`,
  );
  const catalogItemId = await one(
    `insert into public.maintenance_catalog_items (tier_id, name) values ($1, 'פריט בדיקה') returning id`,
    [tierId],
  );
  const sosReasonId = await one(
    `insert into public.sos_trigger_reasons (name) values ('עילת בדיקה') returning id`,
  );
  const ordinaryCategoryId = await one(
    `insert into public.expense_categories (name) values ('דלק — מטריצה') returning id`,
  );
  const officeExpenseId = await one(
    `insert into public.expenses
       (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind)
     values ($1, '2026-09-10', 80, $2, 'fixed', 'overhead') returning id`,
    [ordinaryCategoryId, base.employees.office_staff.employeeId],
  );

  const leadId = await createLead(pool, owner.employeeId, { businessName: 'ליד פתוח' });
  const wonLeadId = await createLead(pool, owner.employeeId, {
    businessName: 'ליד שנסגר',
    stage: 'won',
  });

  expectData(
    await setupApi.post(
      '/lead-imports',
      {
        external_source: 'airtable',
        leads_csv: 'external_id,business_name,source,stage\nrecRM1,עסק מיובא,phone,new',
      },
      { as: owner.authUserId },
    ),
  );
  const leadImportRunId = await one(
    `select id from public.lead_import_runs order by created_at desc limit 1`,
  );

  // Three expense imports, one in each state a transition starts from.
  const bytes = new TextEncoder().encode(
    'category,date,amount,description\nדלק — מטריצה,2026-09-01,100.00,בדיקה',
  );
  const startImport = async () =>
    expectData<{ batch_id: string; upload_path: string }>(
      await setupApi.post(
        '/expenses/import',
        { file_name: 'expenses.csv', declared_mime_type: 'text/csv', file_size_bytes: 512 },
        { as: owner.authUserId },
      ),
    );
  const uploaded = await startImport();
  const validated = await startImport();
  const previewed = await startImport();
  for (const batch of [uploaded, validated, previewed]) {
    setupApi.storage.objects.set(`expense-imports/${batch.upload_path}`, bytes);
  }
  for (const batch of [validated, previewed]) {
    expectData(
      await setupApi.post(`/expenses/import/${batch.batch_id}/parse`, {}, { as: owner.authUserId }),
    );
  }
  expectData(
    await setupApi.post(
      `/expenses/import/${previewed.batch_id}/preview`,
      {},
      { as: owner.authUserId },
    ),
  );

  expectData(
    await setupApi.post(
      '/offline-reconciliation',
      {
        original_auth_user_id: base.unassignedTechnician.authUserId,
        items: [
          {
            kind: 'change',
            client_change_id: randomUUID(),
            entity: 'ticket',
            entity_id: base.tenantA.ticketId,
            payload: { status: 'done' },
          },
        ],
      },
      { as: base.employees.technician.authUserId },
    ),
  );
  const reconciliationItemId = await one(
    `select id from public.offline_reconciliation_items order by created_at desc limit 1`,
  );

  const tenantIds = (view: TenantView): string[] => [
    view.customerId,
    view.siteId,
    view.site2Id,
    view.visitId,
    view.ticketId,
    view.uploadedAttachmentId,
    view.pendingAttachmentId,
    view.sosOpenId,
    view.sosClaimedId,
    view.sosArrivedId,
    view.sosResolvedId,
    view.overagePendingCustomerId,
    view.overagePendingManualId,
    view.overageApprovedId,
    view.quoteStandardId,
    view.quoteNonStandardId,
    view.chargeUnpaidId,
    view.chargeForPaymentId,
    view.chargePaidId,
    view.surchargeApplicationId,
    view.siteEmployeeUserId,
    view.accountOwnerUserId,
  ];

  return {
    base,
    A,
    B,
    A2,
    actors,
    disabledCustomer,
    notificationFor,
    deviceTokenFor,
    planTemplateId,
    tierId,
    catalogItemId,
    surchargeId,
    sosReasonId,
    checklistTemplateId: base.tenantA.checklistTemplateId,
    ordinaryCategoryId,
    officeExpenseId,
    leadId,
    wonLeadId,
    leadImportRunId,
    leadImportRows: 1,
    batchUploadedId: uploaded.batch_id,
    batchValidatedId: validated.batch_id,
    batchPreviewedId: previewed.batch_id,
    batchPreviewedRows: 1,
    batchUploadedPath: uploaded.upload_path,
    reconciliationItemId,
    targetEmployeeId: base.unassignedTechnician.employeeId,
    mfaFactorId: randomUUID(),
    recoveryCode,
    recoveryCodeHash: await hashRecoveryCode(normalizeRecoveryCode(recoveryCode)!),
    foreignToA: tenantIds(B),
    foreignToSiteEmployeeA: [
      ...tenantIds(B),
      A2.siteId,
      A2.visitId,
      A2.ticketId,
      A2.uploadedAttachmentId,
      A2.pendingAttachmentId,
      A2.sosOpenId,
    ],
  };
}

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  setupApi = createTestApi(pool);
  world = await buildWorld();
  isolatedApi = await createIsolatedApi(pool);
  // The bytes the parse step reads, where the isolated router's storage looks.
  for (const [key, value] of setupApi.storage.objects) isolatedApi.storage.objects.set(key, value);
}, 240_000);

afterAll(async () => {
  const report = process.env['ROUTE_MATRIX_REPORT'];
  if (report !== undefined && report !== '') {
    writeFileSync(report, JSON.stringify(outcomes, null, 1));
  }
  isolatedApi?.release();
  await pool.end();
});

// ---------------------------------------------------------------------------
// Probing.
// ---------------------------------------------------------------------------

function methodOf(route: string): 'GET' | 'POST' | 'PATCH' | 'DELETE' {
  return route.split(' ')[0] as 'GET' | 'POST' | 'PATCH' | 'DELETE';
}

function codeOf(call: ApiCall): string {
  const body = call.body as { error?: { code?: string } } | undefined;
  return body?.error?.code ?? 'NO_ERROR';
}

/**
 * The bearer a caller presents for this route: the bare auth user id (a
 * session at aal1), or — on a route that manages the second factor — a token
 * at aal2 (tests/helpers/mfa.ts), unless the probe asks for aal1 on purpose.
 */
function bearerFor(routeCase: RouteCase, as: string | null, aal: 'case' | 'aal1'): string | null {
  if (as === null) return null;
  return routeCase.aal2 === true && aal === 'case' ? accessTokenFor(as, 'aal2') : as;
}

/** Sends one request in a rolled-back transaction, with the tables fingerprinted around it. */
async function probe(
  routeCase: RouteCase,
  built: Built,
  as: string | null,
  aal: 'case' | 'aal1' = 'case',
): Promise<{ call: ApiCall; changed: string[] }> {
  return isolatedApi.isolated(async () => {
    await routeCase.prepare?.(isolatedApi.client, world);
    const before = await isolatedApi.fingerprint();
    const call = await isolatedApi.call({
      method: methodOf(routeCase.route),
      path: built.path,
      body: built.body,
      as: bearerFor(routeCase, as, aal),
    });
    const after = await isolatedApi.fingerprint();
    return { call, changed: changedTables(before, after) };
  });
}

/** Sends one request in a rolled-back transaction, without fingerprinting. */
async function send(routeCase: RouteCase, built: Built, as: string | null): Promise<ApiCall> {
  return isolatedApi.isolated(async () => {
    await routeCase.prepare?.(isolatedApi.client, world);
    return isolatedApi.call({
      method: methodOf(routeCase.route),
      path: built.path,
      body: built.body,
      as: bearerFor(routeCase, as, 'case'),
    });
  });
}

function isRefusal(call: ApiCall): boolean {
  return [401, 403, 404].includes(call.status) && REFUSAL_CODES.has(codeOf(call));
}

function record(outcome: Omit<Outcome, 'pass'>, pass: boolean): string | null {
  outcomes.push({ ...outcome, pass });
  return pass
    ? null
    : `${outcome.route} — ${outcome.caller} → ${outcome.target}: expected ${outcome.expected}, got ${String(outcome.status)} ${outcome.code}${
        outcome.changed.length > 0 ? ` (changed: ${outcome.changed.join(', ')})` : ''
      }`;
}

async function expectRefused(
  routeCase: RouteCase,
  built: Built,
  as: string | null,
  caller: string,
  target: string,
): Promise<string | null> {
  const { call, changed } = await probe(routeCase, built, as);
  return record(
    {
      route: routeCase.route,
      caller,
      target,
      expected: 'refused',
      status: call.status,
      code: codeOf(call),
      changed,
    },
    isRefusal(call) && changed.length === 0,
  );
}

function leaks(call: ApiCall, foreign: readonly string[]): string[] {
  const text = JSON.stringify(call.body);
  return foreign.filter((id) => text.includes(id));
}

async function expectAllowed(
  routeCase: RouteCase,
  built: Built,
  role: Role,
  as: string,
  foreign: readonly string[] | null,
): Promise<string | null> {
  const call = await send(routeCase, built, as);
  const ok =
    (call.status >= 200 && call.status < 300) || (routeCase.accept ?? []).includes(codeOf(call));
  const leaked = foreign === null ? [] : leaks(call, foreign);
  return record(
    {
      route: routeCase.route,
      caller: role,
      target: 'A',
      expected: 'allowed',
      status: call.status,
      code: codeOf(call),
      changed: leaked.map((id) => `leaked ${id}`),
    },
    ok && leaked.length === 0,
  );
}

function targetFor(role: Role, tenant: 'A' | 'B'): Actor {
  return world.actors[tenant][role];
}

describe('the route list', () => {
  it('has a case for every route the router serves, and none for a route it does not', () => {
    const served = allRoutes.map((route) => `${route.method} ${route.pattern}`).sort();
    const cased = CASES.map((routeCase) => routeCase.route).sort();
    expect(cased.filter((route) => !served.includes(route))).toEqual([]);
    expect(served.filter((route) => !cased.includes(route))).toEqual([]);
    expect(new Set(cased).size).toBe(cased.length);
  });

  it('traces every case to PERMISSION_MATRIX.md, or says why it cannot', () => {
    const problems: string[] = [];
    for (const routeCase of CASES) {
      if (routeCase.guards.length === 0) {
        if (routeCase.untraceable === undefined) {
          problems.push(`${routeCase.route}: no matrix row and no stated reason`);
        }
        continue;
      }
      for (const role of ROLES) {
        const side = isEmployeeRole(role) ? 'employee' : 'customer';
        const scopes = routeCase.guards
          .filter((guard) => guard.side === side)
          .map((guard) =>
            isEmployeeRole(role)
              ? employeePermissionScope(role, guard.resource, guard.action)
              : customerPermissionScope(role, guard.resource, guard.action),
          );
        const granted = scopes.some((scope) => scope !== 'none');
        const everyAll = scopes.length > 0 && scopes.every((scope) => scope === 'all');
        if (routeCase.allow.includes(role) && !granted) {
          problems.push(`${routeCase.route}: ${role} is let through but holds none of its rows`);
        }
        if (!routeCase.allow.includes(role) && everyAll && routeCase.narrower === undefined) {
          problems.push(
            `${routeCase.route}: ${role} holds every row in full but is refused, unexplained`,
          );
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('the fingerprint itself', () => {
  it('sees a write a permitted request makes, so an unchanged one means nothing was written', async () => {
    const created = CASES.find((routeCase) => routeCase.route === 'POST /tickets')!;
    const owner = targetFor('owner_admin', 'A');
    const { call, changed } = await probe(
      created,
      created.build({ w: world, t: world.A, role: 'owner_admin', me: owner }),
      owner.authUserId,
    );
    expect(call.status).toBe(201);
    expect(changed).toContain('tickets');
    expect(changed).toContain('audit_log');
  });
});

describe('every route, every role, sent through the API', () => {
  for (const routeCase of CASES) {
    it(routeCase.route, async () => {
      const failures: string[] = [];
      const note = (failure: string | null) => {
        if (failure !== null) failures.push(failure);
      };

      for (const role of ROLES) {
        const me = targetFor(role, 'A');
        const built = routeCase.build({ w: world, t: world.A, role, me });
        if (routeCase.allow.includes(role)) {
          const foreign = isEmployeeRole(role)
            ? null
            : role === 'site_employee'
              ? world.foreignToSiteEmployeeA
              : world.foreignToA;
          note(await expectAllowed(routeCase, built, role, me.authUserId, foreign));
        } else {
          note(await expectRefused(routeCase, built, me.authUserId, role, 'A'));
        }
      }

      // Nobody signed in, and two people whose accounts were switched off.
      const shape = routeCase.build({
        w: world,
        t: world.A,
        role: 'owner_admin',
        me: targetFor('owner_admin', 'A'),
      });
      note(await expectRefused(routeCase, shape, null, 'anonymous', 'A'));
      note(
        await expectRefused(
          routeCase,
          shape,
          world.base.disabledOwnerAdmin.authUserId,
          'disabled owner_admin',
          'A',
        ),
      );
      note(
        await expectRefused(
          routeCase,
          shape,
          world.disabledCustomer.authUserId,
          'disabled site_employee',
          'A',
        ),
      );

      // Management managing its second factor from a session that has not passed it.
      if (routeCase.aal2 === true) {
        const { call, changed } = await probe(
          routeCase,
          shape,
          targetFor('owner_admin', 'A').authUserId,
          'aal1',
        );
        note(
          record(
            {
              route: routeCase.route,
              caller: 'owner_admin at aal1',
              target: 'A',
              expected: 'refused',
              status: call.status,
              code: codeOf(call),
              changed,
            },
            ['MFA_REQUIRED', 'MFA_ENROLLMENT_REQUIRED'].includes(codeOf(call)) &&
              changed.length === 0,
          ),
        );
      }

      // Across the tenant boundary, both ways, and across branches of one customer.
      if (routeCase.cross !== undefined) {
        for (const role of CUSTOMER_USER_ROLES) {
          if (!routeCase.allow.includes(role)) continue;
          const probes: { from: 'A' | 'B'; target: TenantView }[] = [
            { from: 'A', target: world.B },
            { from: 'B', target: world.A },
          ];
          if (role === 'site_employee') probes.push({ from: 'A', target: world.A2 });
          for (const { from, target } of probes) {
            const me = targetFor(role, from);
            const built = routeCase.build({ w: world, t: target, role, me });
            const caller = `${role} (${from})`;
            // A request that names the customer rather than a branch (GET
            // /customers/:id) is the same request from either branch: it must
            // answer, with nothing of the branch out of reach in it.
            const namesNoBranch =
              target === world.A2 &&
              JSON.stringify(built) ===
                JSON.stringify(routeCase.build({ w: world, t: world.A, role, me }));
            if (routeCase.cross === 'refused' && !namesNoBranch) {
              note(await expectRefused(routeCase, built, me.authUserId, caller, target.label));
            } else {
              const call = await send(routeCase, built, me.authUserId);
              const foreign =
                from === 'A'
                  ? role === 'site_employee'
                    ? world.foreignToSiteEmployeeA
                    : world.foreignToA
                  : [world.A.customerId, world.A.siteId, world.A.site2Id, world.A.ticketId];
              const leaked = leaks(call, foreign);
              note(
                record(
                  {
                    route: routeCase.route,
                    caller,
                    target: target.label,
                    expected: 'no leak',
                    status: call.status,
                    code: codeOf(call),
                    changed: leaked.map((id) => `leaked ${id}`),
                  },
                  (isRefusal(call) || (call.status >= 200 && call.status < 300)) &&
                    leaked.length === 0,
                ),
              );
            }
          }
        }
      }

      if (routeCase.technicianOwn === true && routeCase.allow.includes('technician')) {
        const me = targetFor('technician', 'A');
        const built = routeCase.build({ w: world, t: world.B, role: 'technician', me });
        note(await expectRefused(routeCase, built, me.authUserId, 'technician', 'B (not theirs)'));
      }

      expect(failures).toEqual([]);
    });
  }
});
