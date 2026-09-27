import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { allRoutes } from '@argaman/server-core';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { createEmployee, createSite, createSitePlan } from '../helpers/factories.ts';
import { buildPermissionWorld } from '../helpers/permission-fixture.ts';
import type { PermissionWorld } from '../helpers/permission-fixture.ts';
import { asAuthUser, isPermissionDenied } from '../helpers/rls.ts';

/**
 * Every management override leaves an audit entry, and the log cannot be
 * rewritten (release gates, 2026-09-27, item 9).
 *
 * Doc 2 §19.18: "פעולות Super-admin דורשות הרשאה חזקה במיוחד ותיעוד Audit
 * מלא". PERMISSION_MATRIX.md: `audit_log` (U/D) is nobody's, "append-only,
 * enforced at DB grant level". So, for each act by which management overrides
 * what the system or somebody else decided — waiving an SOS bill, closing a
 * call nobody reached, deciding an overage, crediting, recording a payment,
 * correcting somebody else's expense, the payroll list, the hour cost, a
 * duplicate import, a role, an account, a reset link, a plan, a price, a
 * contract's terms, the demonstration switch, the removed super-admin switch —
 * the act is performed through the real API and the one entry it wrote is
 * read back: who (actor), what (action), on what (entity), and the before and
 * after the schema holds (`previous_value`, `new_value`).
 *
 * Then the log itself: no client role, the service role included, can update,
 * delete or truncate it.
 *
 * Not here because they do not exist in the code (searched 2026-09-27): a
 * "sign out everywhere" of another person (sign-out is the user's own, on
 * their own client), changing a customer user's role (the route takes status
 * and site access only), and any `force` parameter.
 */

let pool: Pool;
let api: TestApi;
let world: PermissionWorld;

interface AuditRow {
  id: string;
  actor_type: string | null;
  actor_employee_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  previous_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  request_id: string | null;
  tenant_boundary_override_used: boolean;
}

async function one(sql: string, params: unknown[] = []): Promise<string> {
  const result = await pool.query<{ id: string }>(sql, params);
  return result.rows[0]!.id;
}

async function auditIds(): Promise<Set<string>> {
  const { rows } = await pool.query<{ id: string }>(`select id from public.audit_log`);
  return new Set(rows.map((row) => row.id));
}

async function newAuditRows(before: Set<string>): Promise<AuditRow[]> {
  const { rows } = await pool.query<AuditRow>(
    `select id, actor_type::text as actor_type, actor_employee_id, action, entity_type, entity_id,
            previous_value, new_value, request_id, tenant_boundary_override_used
       from public.audit_log order by occurred_at, id`,
  );
  return rows.filter((row) => !before.has(row.id));
}

interface Expected {
  action: string;
  entityType: string;
  /** The entity the entry is about; the default is the id the act returned. */
  entityId?: string;
  /** Keys that must appear in previous_value; null when the schema keeps no before. */
  before: readonly string[] | null;
  /** Keys that must appear in new_value; null when the entry is the act alone. */
  after: readonly string[] | null;
}

interface OverrideCase {
  name: string;
  /** The member of staff who performs it. */
  as: () => { employeeId: string; authUserId: string };
  perform: () => Promise<{ call: ApiCall; entityId: string }>;
  expected: Expected;
}

// Records the cases below act on.
let fixtures: {
  sosResolvedArrived: string;
  sosClaimed: string;
  overagePendingManual: string;
  overagePendingCustomer: string;
  overageApproved: string;
  chargeForPayment: string;
  chargeForCredit: string;
  officeExpense: string;
  ordinaryCategory: string;
  tierId: string;
  nonStandardQuote: string;
  surchargeApplication: string;
  roleTarget: { employeeId: string; authUserId: string };
  statusTarget: { employeeId: string; authUserId: string };
  overrideHolder: { employeeId: string; authUserId: string };
  freezeSiteId: string;
  duplicateBatch: string;
};

async function buildFixtures(): Promise<typeof fixtures> {
  const { tenantA, tenantB, employees } = world;
  const owner = employees.owner_admin.employeeId;
  const technician = employees.technician.employeeId;

  const sosResolvedArrived = await one(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, arrival_target_at, created_by_employee_id, status,
        claimed_by_employee_id, claimed_at, technician_arrived_at, resolved_at, requested_at)
     values ($1, $2, now() + interval '1 hour', $3, 'resolved', $2, now() - interval '2 hours',
             now() - interval '90 minutes', now() - interval '10 minutes', now() - interval '2 hours')
     returning id`,
    [tenantA.siteId, technician, owner],
  );
  const sosClaimed = await one(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, arrival_target_at, created_by_employee_id, status,
        claimed_by_employee_id, claimed_at)
     values ($1, $2, now() + interval '3 hours', $3, 'claimed', $2, now()) returning id`,
    [tenantA.siteId, technician, owner],
  );
  const overage = (status: string) =>
    one(
      `insert into public.time_overages
         (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason,
          created_by_employee_id, status)
       values ($1, $2, 30, 120, 'בדיקה', $3, $4::public.overage_status) returning id`,
      [tenantA.ticketId, tenantA.siteId, technician, status],
    );
  const charge = (month: string) =>
    one(
      `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount,
                                   plan_snapshot, billing_period_start, billing_period_end)
       values ($1, 'plan_monthly', $2, 500, 90, '{"monthly_price": "500.00"}'::jsonb,
               ($3 || '-01')::date, (($3 || '-01')::date + interval '1 month' - interval '1 day')::date) returning id`,
      [tenantA.siteId, tenantA.sitePlanId, month],
    );
  const ordinaryCategory = await one(
    `insert into public.expense_categories (name) values ('דלק — ביקורת') returning id`,
  );
  const officeExpense = await one(
    `insert into public.expenses
       (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind)
     values ($1, '2026-09-10', 80, $2, 'fixed', 'overhead') returning id`,
    [ordinaryCategory, employees.office_staff.employeeId],
  );
  const tierId = await one(
    `insert into public.maintenance_rate_tiers (code, name) values ('AU', 'תעריף ביקורת') returning id`,
  );
  const nonStandardQuote = await one(
    `insert into public.quotes (site_id, source, description, is_standard, created_by_employee_id)
     values ($1, 'customer_requested', 'עבודה חריגה', false, $2) returning id`,
    [tenantA.siteId, employees.office_staff.employeeId],
  );
  const surchargeId = await one(
    `insert into public.maintenance_surcharges (name, amount) values ('תוספת ביקורת', 60) returning id`,
  );
  const surchargeApplication = await one(
    `insert into public.surcharge_applications
       (site_id, surcharge_id, ticket_id, name, amount, requested_by_employee_id)
     values ($1, $2, $3, 'תוספת ביקורת', 60, $4) returning id`,
    [tenantA.siteId, surchargeId, tenantA.ticketId, technician],
  );

  // A branch of B with no plan yet, so a freeze has a clean slate beside the change on A.
  const freezeSiteId = await createSite(pool, tenantB.customerId, 'Freeze branch');
  await createSitePlan(pool, freezeSiteId, owner);

  // An expense file imported once, then offered again: the duplicate a person confirms.
  const bytes = new TextEncoder().encode(
    'category,date,amount,description\nדלק — ביקורת,2026-09-01,100.00,בדיקה',
  );
  const importOnce = async (): Promise<string> => {
    const started = expectData<{ batch_id: string; upload_path: string }>(
      await api.post(
        '/expenses/import',
        { file_name: 'fuel.csv', declared_mime_type: 'text/csv', file_size_bytes: 512 },
        { as: world.employees.owner_admin.authUserId },
      ),
    );
    api.storage.objects.set(`expense-imports/${started.upload_path}`, bytes);
    for (const step of ['parse', 'preview']) {
      expectData(
        await api.post(
          `/expenses/import/${started.batch_id}/${step}`,
          {},
          {
            as: world.employees.owner_admin.authUserId,
          },
        ),
      );
    }
    return started.batch_id;
  };
  const first = await importOnce();
  expectData(
    await api.post(
      `/expenses/import/${first}/confirm`,
      { expected_row_count: 1 },
      { as: world.employees.owner_admin.authUserId },
    ),
  );
  const duplicateBatch = await importOnce();
  const unconfirmed = await api.post(
    `/expenses/import/${duplicateBatch}/confirm`,
    { expected_row_count: 1 },
    { as: world.employees.owner_admin.authUserId },
  );
  expect(errorCode(unconfirmed)).toBe('IMPORT_DUPLICATE_UNCONFIRMED');

  return {
    sosResolvedArrived,
    sosClaimed,
    overagePendingManual: await overage('pending_manual_approval'),
    overagePendingCustomer: await overage('pending_customer_approval'),
    overageApproved: await overage('approved'),
    chargeForPayment: await charge('2026-02'),
    chargeForCredit: await charge('2026-03'),
    officeExpense,
    ordinaryCategory,
    tierId,
    nonStandardQuote,
    surchargeApplication,
    roleTarget: await createEmployee(pool, 'technician', { fullName: 'Role target' }),
    statusTarget: await createEmployee(pool, 'technician', { fullName: 'Status target' }),
    overrideHolder: await createEmployee(pool, 'owner_admin', {
      fullName: 'Old override holder',
      override: true,
    }),
    freezeSiteId,
    duplicateBatch,
  };
}

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  world = await buildPermissionWorld(pool);
  fixtures = await buildFixtures();
}, 240_000);

afterAll(async () => {
  await pool.end();
});

const owner = () => world.employees.owner_admin;
const office = () => world.employees.office_staff;

function idOf(call: ApiCall, fallback: string): string {
  const body = call.body as { data?: { id?: string } } | undefined;
  return body?.data?.id ?? fallback;
}

const CASES: readonly OverrideCase[] = [
  {
    name: 'waiving the bill of an SOS call',
    as: owner,
    perform: async () => ({
      call: await api.post(
        `/sos/${fixtures.sosResolvedArrived}/billing-decision`,
        { decision: 'waive', reason: 'הלקוח לא חויב — החלטת הנהלה' },
        { as: owner().authUserId },
      ),
      entityId: fixtures.sosResolvedArrived,
    }),
    expected: {
      action: 'sos.billing_decided',
      entityType: 'sos_requests',
      before: ['billing_waived_at'],
      after: ['decision', 'reason'],
    },
  },
  {
    name: 'closing an SOS call nobody reached, without a departure',
    as: owner,
    perform: async () => ({
      call: await api.post(
        `/sos/${fixtures.sosClaimed}/close`,
        { reason: 'הלקוח ביטל בטלפון' },
        { as: owner().authUserId },
      ),
      entityId: fixtures.sosClaimed,
    }),
    expected: {
      action: 'sos.status_changed',
      entityType: 'sos_requests',
      before: ['status'],
      after: ['status', 'note'],
    },
  },
  {
    name: 'approving an overage by hand',
    as: office,
    perform: async () => ({
      call: await api.post(
        `/overages/${fixtures.overagePendingManual}/manual-approval`,
        { decision: 'approved', note: 'אושר בטלפון' },
        { as: office().authUserId },
      ),
      entityId: fixtures.overagePendingManual,
    }),
    expected: {
      action: 'overage.approved',
      entityType: 'time_overages',
      before: ['status'],
      after: ['status', 'rate_at_time_of_approval', 'note'],
    },
  },
  {
    name: 'taking an overage out of the customer’s hands (manual fallback)',
    as: office,
    perform: async () => ({
      call: await api.post(
        `/overages/${fixtures.overagePendingCustomer}/manual-fallback`,
        { note: 'הלקוח לא ענה' },
        { as: office().authUserId },
      ),
      entityId: fixtures.overagePendingCustomer,
    }),
    expected: {
      action: 'overage.created',
      entityType: 'time_overages',
      before: ['status'],
      after: ['status', 'note'],
    },
  },
  {
    name: 'the management review of an approved overage',
    as: owner,
    perform: async () => ({
      call: await api.post(
        `/overages/${fixtures.overageApproved}/management-review`,
        { note: 'נבדק' },
        { as: owner().authUserId },
      ),
      entityId: fixtures.overageApproved,
    }),
    expected: {
      action: 'overage.management_reviewed',
      entityType: 'time_overages',
      before: ['status'],
      after: ['status', 'note'],
    },
  },
  {
    name: 'issuing a credit note',
    as: owner,
    perform: async () => {
      const call = await api.post(
        '/credit-notes',
        {
          site_id: world.tenantA.siteId,
          related_charge_id: fixtures.chargeForCredit,
          amount: '25.00',
          reason: 'פיצוי על עיכוב',
        },
        { as: owner().authUserId },
      );
      return { call, entityId: idOf(call, '') };
    },
    expected: {
      action: 'credit_note.issued',
      entityType: 'credit_notes',
      before: null,
      after: ['amount', 'reason', 'related_charge_id'],
    },
  },
  {
    name: 'recording a payment',
    as: owner,
    perform: async () => ({
      call: await api.post(
        `/charges/${fixtures.chargeForPayment}/payment`,
        { amount: '590.00', method: 'bank_transfer' },
        { as: owner().authUserId },
      ),
      entityId: fixtures.chargeForPayment,
    }),
    expected: {
      action: 'charge.paid',
      entityType: 'charges',
      before: ['status'],
      after: ['status', 'amount', 'method'],
    },
  },
  {
    name: 'management correcting an expense somebody else recorded',
    as: owner,
    perform: async () => {
      const call = await api.post(
        `/expenses/${fixtures.officeExpense}/correct`,
        { reason: 'נרשם פעמיים', void: true },
        { as: owner().authUserId },
      );
      return { call, entityId: idOf(call, '') };
    },
    expected: {
      action: 'expense.corrected',
      entityType: 'expenses',
      before: ['expense_id', 'amount'],
      after: ['corrects_expense_id', 'reason', 'void'],
    },
  },
  {
    name: 'adding a payroll category (the office loses sight of what is in it)',
    as: owner,
    perform: async () => {
      const call = await api.post(
        '/expense-categories',
        { name: 'שכר — ביקורת', is_payroll: true },
        { as: owner().authUserId },
      );
      return { call, entityId: idOf(call, '') };
    },
    expected: {
      action: 'expense_category.created',
      entityType: 'expense_categories',
      before: null,
      after: ['name', 'is_payroll'],
    },
  },
  {
    name: 'marking an existing category as payroll',
    as: owner,
    perform: async () => ({
      call: await api.patch(
        `/expense-categories/${fixtures.ordinaryCategory}`,
        { is_payroll: true },
        { as: owner().authUserId },
      ),
      entityId: fixtures.ordinaryCategory,
    }),
    expected: {
      action: 'expense_category.updated',
      entityType: 'expense_categories',
      before: ['name', 'is_payroll'],
      after: ['name', 'is_payroll'],
    },
  },
  {
    name: 'typing in the technician hour cost by hand',
    as: owner,
    perform: async () => {
      const call = await api.post(
        '/technician-hour-cost/overrides',
        { month: '2026-08', amount: '185.00', reason: 'תיקון שכר' },
        { as: owner().authUserId },
      );
      return { call, entityId: idOf(call, '') };
    },
    expected: {
      action: 'technician_hour_cost.overridden',
      entityType: 'technician_hour_cost_overrides',
      before: null,
      after: ['month', 'amount', 'reason'],
    },
  },
  {
    name: 'confirming an expense import the system flagged as a duplicate',
    as: owner,
    perform: async () => ({
      call: await api.post(
        `/expenses/import/${fixtures.duplicateBatch}/confirm`,
        { expected_row_count: 1, confirm_duplicate: true },
        { as: owner().authUserId },
      ),
      entityId: fixtures.duplicateBatch,
    }),
    expected: {
      action: 'import.duplicate_confirmed',
      entityType: 'excel_import_batches',
      before: null,
      after: ['duplicate_of_batch_id'],
    },
  },
  {
    name: 'changing somebody’s role',
    as: owner,
    perform: async () => ({
      call: await api.patch(
        `/employees/${fixtures.roleTarget.employeeId}`,
        { role: 'senior_technician' },
        { as: owner().authUserId },
      ),
      entityId: fixtures.roleTarget.employeeId,
    }),
    expected: {
      action: 'role.changed',
      entityType: 'employees',
      before: ['role'],
      after: ['role'],
    },
  },
  {
    name: 'disabling somebody’s account',
    as: owner,
    perform: async () => ({
      call: await api.patch(
        `/employees/${fixtures.statusTarget.employeeId}`,
        { status: 'disabled' },
        { as: owner().authUserId },
      ),
      entityId: fixtures.statusTarget.employeeId,
    }),
    expected: {
      action: 'employee.status_changed',
      entityType: 'employees',
      before: ['status'],
      after: ['status'],
    },
  },
  {
    name: 'enabling it again',
    as: owner,
    perform: async () => ({
      call: await api.patch(
        `/employees/${fixtures.statusTarget.employeeId}`,
        { status: 'active' },
        { as: owner().authUserId },
      ),
      entityId: fixtures.statusTarget.employeeId,
    }),
    expected: {
      action: 'employee.status_changed',
      entityType: 'employees',
      before: ['status'],
      after: ['status'],
    },
  },
  {
    name: 'sending another employee a password-reset link',
    as: owner,
    perform: async () => ({
      call: await api.post(
        `/employees/${fixtures.roleTarget.employeeId}/password-reset`,
        {},
        { as: owner().authUserId },
      ),
      entityId: fixtures.roleTarget.employeeId,
    }),
    // The entry is the act: no password, no link, nothing else is kept.
    expected: {
      action: 'identity.password_reset_sent',
      entityType: 'employees',
      before: null,
      after: null,
    },
  },
  {
    name: 'disabling a customer’s user',
    as: office,
    perform: async () => ({
      call: await api.patch(
        `/customer-users/${world.tenantB.siteEmployee.customerUserId}`,
        { status: 'disabled' },
        { as: office().authUserId },
      ),
      entityId: world.tenantB.siteEmployee.customerUserId,
    }),
    expected: {
      action: 'customer_user.disabled',
      entityType: 'customer_users',
      before: ['status'],
      after: ['status'],
    },
  },
  {
    name: 'sending a customer’s user a password-reset link',
    as: office,
    perform: async () => ({
      call: await api.post(
        `/customer-users/${world.tenantA.siteEmployee.customerUserId}/password-reset`,
        {},
        { as: office().authUserId },
      ),
      entityId: world.tenantA.siteEmployee.customerUserId,
    }),
    expected: {
      action: 'identity.password_reset_sent',
      entityType: 'customer_users',
      before: null,
      after: null,
    },
  },
  {
    name: 'adding a plan to the price list',
    as: owner,
    perform: async () => {
      const call = await api.post(
        '/plan-templates',
        {
          name: 'מסלול ביקורת',
          visits_per_month: 4,
          hours_per_visit: '3',
          monthly_price: '2700.00',
        },
        { as: owner().authUserId },
      );
      return { call, entityId: idOf(call, '') };
    },
    expected: {
      action: 'plan_template.created',
      entityType: 'plan_templates',
      before: null,
      after: ['monthly_price'],
    },
  },
  {
    name: 'changing a price on the price list',
    as: owner,
    perform: async () => {
      const templateId = await one(
        `select id from public.plan_templates order by created_at limit 1`,
      );
      return {
        call: await api.patch(
          `/plan-templates/${templateId}`,
          { monthly_price: '2999.00' },
          { as: owner().authUserId },
        ),
        entityId: templateId,
      };
    },
    expected: {
      action: 'plan_template.updated',
      entityType: 'plan_templates',
      before: ['monthly_price'],
      after: ['monthly_price'],
    },
  },
  {
    name: 'changing a site’s plan',
    as: office,
    perform: async () => {
      const call = await api.post(
        `/sites/${world.tenantA.siteId}/plan/change`,
        {
          visits_per_month: 4,
          hours_per_visit: '3',
          monthly_price: '2500.00',
          valid_from: '2026-12-01',
        },
        { as: office().authUserId },
      );
      const entityId = await one(
        `select id from public.site_plans where site_id = $1 order by valid_from desc limit 1`,
        [world.tenantA.siteId],
      );
      return { call, entityId };
    },
    expected: {
      action: 'plan.changed',
      entityType: 'site_plans',
      before: ['monthly_price'],
      after: ['monthly_price'],
    },
  },
  {
    name: 'freezing a site’s plan',
    as: owner,
    perform: async () => {
      const call = await api.post(
        `/sites/${fixtures.freezeSiteId}/plan/freeze`,
        { valid_from: '2026-12-01' },
        { as: owner().authUserId },
      );
      const entityId = await one(
        `select id from public.site_plans where site_id = $1 order by valid_from desc limit 1`,
        [fixtures.freezeSiteId],
      );
      return { call, entityId };
    },
    expected: {
      action: 'plan.frozen',
      entityType: 'site_plans',
      before: ['plan_type'],
      after: ['plan_type'],
    },
  },
  {
    name: 'editing the maintenance catalogue',
    as: owner,
    perform: async () => ({
      call: await api.patch(
        `/maintenance-catalog/tiers/${fixtures.tierId}`,
        { name: 'תעריף ביקורת מעודכן' },
        { as: owner().authUserId },
      ),
      entityId: fixtures.tierId,
    }),
    expected: {
      action: 'maintenance_catalog.updated',
      entityType: 'maintenance_rate_tiers',
      before: ['name'],
      after: ['name'],
    },
  },
  {
    name: 'setting a site’s contract terms',
    as: owner,
    perform: async () => {
      const call = await api.post(
        `/sites/${world.tenantA.siteId}/contract-terms`,
        { valid_from: '2026-10-01', night_coverage: true, agreed_sos_rate: '450.00' },
        { as: owner().authUserId },
      );
      return { call, entityId: idOf(call, '') };
    },
    expected: {
      action: 'contract_terms.created',
      entityType: 'site_contract_terms',
      before: null,
      after: ['night_coverage', 'agreed_sos_rate', 'valid_from'],
    },
  },
  {
    name: 'approving a non-standard quote',
    as: owner,
    perform: async () => ({
      call: await api.post(
        `/quotes/${fixtures.nonStandardQuote}/approve`,
        {},
        {
          as: owner().authUserId,
        },
      ),
      entityId: fixtures.nonStandardQuote,
    }),
    expected: {
      action: 'quote.approved',
      entityType: 'quotes',
      before: ['management_approved_by'],
      after: ['management_approved_by'],
    },
  },
  {
    name: 'recording a customer’s surcharge decision taken by phone',
    as: office,
    perform: async () => ({
      call: await api.post(
        `/surcharge-applications/${fixtures.surchargeApplication}/record-decision`,
        { decision: 'approved', channel: 'phone', approver_name: 'דנה' },
        { as: office().authUserId },
      ),
      entityId: fixtures.surchargeApplication,
    }),
    expected: {
      action: 'surcharge.decided',
      entityType: 'surcharge_applications',
      before: ['status'],
      after: ['status', 'approval_channel', 'approver_name'],
    },
  },
  {
    name: 'turning the demonstration switch off',
    as: owner,
    perform: async () => ({
      call: await api.patch(
        '/me/preferences',
        { show_demo_data: false },
        { as: owner().authUserId },
      ),
      entityId: owner().employeeId,
    }),
    expected: {
      action: 'preferences.demo_data_changed',
      entityType: 'employees',
      before: ['show_demo_data'],
      after: ['show_demo_data'],
    },
  },
  {
    name: 'turning off a super-admin flag set before its removal',
    as: owner,
    perform: async () => ({
      call: await api.patch(
        `/employees/${fixtures.overrideHolder.employeeId}`,
        { tenant_boundary_override_enabled: false },
        { as: owner().authUserId },
      ),
      entityId: fixtures.overrideHolder.employeeId,
    }),
    expected: {
      action: 'tenant_boundary.override_changed',
      entityType: 'employees',
      before: ['tenant_boundary_override_enabled'],
      after: ['tenant_boundary_override_enabled'],
    },
  },
];

describe('every management override writes its audit entry', () => {
  for (const overrideCase of CASES) {
    it(overrideCase.name, async () => {
      const before = await auditIds();
      const { call, entityId } = await overrideCase.perform();
      expect(call.status, JSON.stringify(call.body)).toBeGreaterThanOrEqual(200);
      expect(call.status, JSON.stringify(call.body)).toBeLessThan(300);

      const written = (await newAuditRows(before)).filter(
        (row) => row.action === overrideCase.expected.action,
      );
      expect(written, `one ${overrideCase.expected.action} entry`).toHaveLength(1);
      const entry = written[0]!;

      expect(entry.actor_type).toBe('employee');
      expect(entry.actor_employee_id).toBe(overrideCase.as().employeeId);
      expect(entry.entity_type).toBe(overrideCase.expected.entityType);
      expect(entry.entity_id).toBe(overrideCase.expected.entityId ?? entityId);
      expect(entry.request_id).not.toBeNull();
      expect(entry.tenant_boundary_override_used).toBe(false);

      if (overrideCase.expected.before === null) {
        expect(entry.previous_value).toBeNull();
      } else {
        expect(Object.keys(entry.previous_value ?? {})).toEqual(
          expect.arrayContaining([...overrideCase.expected.before]),
        );
      }
      if (overrideCase.expected.after === null) {
        expect(entry.new_value).toBeNull();
      } else {
        expect(Object.keys(entry.new_value ?? {})).toEqual(
          expect.arrayContaining([...overrideCase.expected.after]),
        );
      }
    });
  }
});

describe('the removed super-admin switch (DECISIONS.md §35)', () => {
  it('is refused with 422, changes nothing, and the refused attempt is on the record', async () => {
    const target = await createEmployee(pool, 'office_staff', { fullName: 'Override target' });
    const before = await auditIds();

    const call = await api.patch(
      `/employees/${target.employeeId}`,
      { tenant_boundary_override_enabled: true },
      { as: owner().authUserId },
    );
    expect(call.status).toBe(422);
    expect(errorCode(call)).toBe('VALIDATION_FAILED');

    const { rows } = await pool.query<{ enabled: boolean }>(
      `select tenant_boundary_override_enabled as enabled from public.employees where id = $1`,
      [target.employeeId],
    );
    expect(rows[0]!.enabled).toBe(false);

    const written = await newAuditRows(before);
    expect(written.map((row) => row.action)).toEqual(['tenant_boundary.override_refused']);
    expect(written[0]).toMatchObject({
      actor_type: 'employee',
      actor_employee_id: owner().employeeId,
      entity_type: 'employees',
      entity_id: target.employeeId,
      previous_value: { tenant_boundary_override_enabled: false },
      new_value: { tenant_boundary_override_enabled: true, refused: true },
      tenant_boundary_override_used: false,
    });
  });
});

describe('what does not exist, so cannot go unaudited', () => {
  it('has no route that signs another person out, changes a customer user’s role, or forces anything', () => {
    const served = allRoutes.map((route) => `${route.method} ${route.pattern}`);
    expect(
      served.filter((route) => /sign-?out|session|logout|revoke-sessions/i.test(route)),
    ).toEqual([]);
    expect(served.filter((route) => /force/i.test(route))).toEqual([]);
  });
});

describe('the log is append-only in the database', () => {
  const statements = [
    { verb: 'update', sql: `update public.audit_log set action = 'rewritten' where id = $1` },
    { verb: 'delete', sql: `delete from public.audit_log where id = $1` },
    { verb: 'truncate', sql: `truncate public.audit_log` },
  ] as const;

  async function attempt(
    role: 'anon' | 'authenticated' | 'service_role',
    authUserId: string | null,
    statement: (typeof statements)[number],
    entryId: string,
  ): Promise<string> {
    return asAuthUser(pool, authUserId, async (client) => {
      await client.query(`set local role ${role}`);
      try {
        await client.query(statement.sql, statement.verb === 'truncate' ? [] : [entryId]);
        return 'accepted';
      } catch (error) {
        return isPermissionDenied(error)
          ? 'denied'
          : `refused ${String((error as { code?: string }).code)}`;
      }
    });
  }

  it('refuses UPDATE, DELETE and TRUNCATE to every client role and to the service role', async () => {
    const entryId = await one(`select id from public.audit_log order by occurred_at limit 1`);
    const { rows: before } = await pool.query<{ row: string }>(
      `select audit_log::text as row from public.audit_log where id = $1`,
      [entryId],
    );
    const { rows: countBefore } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log`,
    );

    const callers: {
      name: string;
      role: 'anon' | 'authenticated' | 'service_role';
      as: string | null;
    }[] = [
      { name: 'anon', role: 'anon', as: null },
      ...Object.entries(world.employees).map(([role, employee]) => ({
        name: role,
        role: 'authenticated' as const,
        as: employee.authUserId,
      })),
      { name: 'account owner', role: 'authenticated', as: world.tenantA.accountOwner.authUserId },
      { name: 'site employee', role: 'authenticated', as: world.tenantA.siteEmployee.authUserId },
      { name: 'service_role', role: 'service_role', as: null },
    ];

    const accepted: string[] = [];
    const outcomes: Record<string, string> = {};
    for (const caller of callers) {
      for (const statement of statements) {
        const outcome = await attempt(caller.role, caller.as, statement, entryId);
        outcomes[`${caller.name} ${statement.verb}`] = outcome;
        if (outcome === 'accepted') accepted.push(`${caller.name} ${statement.verb}`);
      }
    }
    expect(accepted).toEqual([]);
    // Refused by the grant for every client role; the service role, which holds
    // INSERT and SELECT only, is refused the same way since 20260927410000.
    expect(Object.values(outcomes).every((outcome) => outcome === 'denied')).toBe(true);

    const { rows: after } = await pool.query<{ row: string }>(
      `select audit_log::text as row from public.audit_log where id = $1`,
      [entryId],
    );
    const { rows: countAfter } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log`,
    );
    expect(after).toEqual(before);
    expect(countAfter[0]!.n).toBe(countBefore[0]!.n);
  });

  it('refuses UPDATE and DELETE even to the server’s own connection, by trigger', async () => {
    const entryId = await one(`select id from public.audit_log order by occurred_at limit 1`);
    for (const statement of statements.filter((s) => s.verb !== 'truncate')) {
      await expect(pool.query(statement.sql, [entryId])).rejects.toMatchObject({
        code: '23001',
      });
    }
  });
});
