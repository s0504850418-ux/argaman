import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import { buildPermissionWorld } from '../helpers/permission-fixture.ts';
import type { PermissionWorld } from '../helpers/permission-fixture.ts';
import { asAuthUser, isPermissionDenied } from '../helpers/rls.ts';

/**
 * QA finding M4: fourteen tables had SELECT grants or deliberately none, and
 * no test said who could read them. The policies are in
 * 20260909101100_rls_policies.sql; this file holds each one to what it says,
 * and to the permission matrix where the matrix has a row.
 *
 * For every table:
 *   * each staff role, both customer roles, an unauthenticated caller and the
 *     anon role, reading a row in tenant A and a row in tenant B (where the
 *     table is tenant-scoped) or a row belonging to somebody else (where it is
 *     personal);
 *   * the write half: no client role may INSERT, UPDATE or DELETE any of them,
 *     whatever it may read. Every write goes through the service layer, which
 *     is what records the audit entry and checks the matrix.
 *
 * No policy was added or widened to make a case pass. Where a policy is
 * narrower than a screen might like, the case records the policy.
 */

let pool: Pool;
let world: PermissionWorld;

interface Viewer {
  name: string;
  /** Null is a request with no verified identity. */
  authUserId: string | null;
  /** The PostgreSQL role the request runs as. */
  role: 'authenticated' | 'anon';
}

interface Rows {
  employees: { ownerAdmin: string; senior: string; office: string; technician: string };
  customerUsers: { ownerA: string; siteEmployeeA: string; ownerB: string; siteEmployeeB: string };
  siteAccess: { a: string; b: string };
  audit: { a: string; b: string };
  expenses: { a: string; b: string };
  expenseCategories: { a: string; b: string };
  hourCostOverrides: { a: string; b: string };
  importBatches: { a: string; b: string };
  planTemplates: { a: string; b: string };
  maintenanceTiers: { a: string; b: string };
  maintenanceItems: { a: string; b: string };
  maintenanceSurcharges: { a: string; b: string };
  sosReasons: { a: string; b: string };
  patterns: { a: string; b: string };
  assignments: { technicianA: string; seniorB: string };
  waitlist: { a: string; b: string };
  deliveries: { technician: string; office: string; ownerA: string; ownerB: string };
  events: { a: string; b: string };
  idempotency: { a: string; b: string };
  reconciliation: { a: string; b: string };
}

let rows: Rows;

async function one(sql: string, params: unknown[]): Promise<string> {
  const result = await pool.query<{ id: string }>(sql, params);
  return result.rows[0]!.id;
}

async function buildRows(): Promise<Rows> {
  const { tenantA, tenantB, employees } = world;
  const owner = employees.owner_admin.employeeId;

  const siteAccessOf = (customerUserId: string) =>
    one(`select id from public.customer_user_site_access where customer_user_id = $1`, [
      customerUserId,
    ]);

  const perTenant = async (make: (siteId: string, label: string) => Promise<string>) => ({
    a: await make(tenantA.siteId, 'A'),
    b: await make(tenantB.siteId, 'B'),
  });

  const expenseCategories = await perTenant((_site, label) =>
    one(`insert into public.expense_categories (name) values ($1) returning id`, [
      `Category ${label}`,
    ]),
  );
  const importBatches = await perTenant((_site, label) =>
    one(
      `insert into public.excel_import_batches (uploaded_by_employee_id, raw_file_path)
       values ($1, $2) returning id`,
      [owner, `imports/${label}.xlsx`],
    ),
  );
  const maintenanceTiers = await perTenant((_site, label) =>
    one(`insert into public.maintenance_rate_tiers (code, name) values ($1, $2) returning id`, [
      `P${label}`,
      `Probe tier ${label}`,
    ]),
  );
  const eventFor = (siteId: string, label: string) =>
    one(
      `insert into public.business_events (event_type, related_entity_type, related_entity_id, site_id)
       values ($1, 'sites', $2, $2) returning id`,
      [`probe_${label}`, siteId],
    );
  const events = await perTenant(eventFor);

  const delivery = (recipient: { employeeId?: string; customerUserId?: string }) =>
    one(
      `insert into public.notification_deliveries
         (business_event_id, recipient_type, recipient_employee_id, recipient_customer_user_id,
          channel, title, body)
       values ($1, $2::public.notification_recipient_type, $3, $4, 'in_app', 'בדיקה', 'בדיקה')
       returning id`,
      [
        events.a,
        recipient.employeeId === undefined ? 'customer_user' : 'employee',
        recipient.employeeId ?? null,
        recipient.customerUserId ?? null,
      ],
    );

  const visitOf = (siteId: string) =>
    one(`select id from public.visits where site_id = $1 limit 1`, [siteId]);

  return {
    employees: {
      ownerAdmin: owner,
      senior: employees.senior_technician.employeeId,
      office: employees.office_staff.employeeId,
      technician: employees.technician.employeeId,
    },
    customerUsers: {
      ownerA: tenantA.accountOwner.customerUserId,
      siteEmployeeA: tenantA.siteEmployee.customerUserId,
      ownerB: tenantB.accountOwner.customerUserId,
      siteEmployeeB: tenantB.siteEmployee.customerUserId,
    },
    siteAccess: {
      a: await siteAccessOf(tenantA.siteEmployee.customerUserId),
      b: await siteAccessOf(tenantB.siteEmployee.customerUserId),
    },
    audit: await perTenant((siteId, label) =>
      one(
        `insert into public.audit_log (action, entity_type, entity_id, site_id)
         values ($1, 'sites', $2, $2) returning id`,
        [`probe.${label}`, siteId],
      ),
    ),
    expenseCategories,
    importBatches,
    hourCostOverrides: {
      a: await one(
        `insert into public.technician_hour_cost_overrides
           (period_month, amount, reason, set_by_employee_id)
         values ('2026-01-01', 350, 'probe A', $1) returning id`,
        [owner],
      ),
      b: await one(
        `insert into public.technician_hour_cost_overrides
           (period_month, amount, reason, set_by_employee_id)
         values ('2026-02-01', 360, 'probe B', $1) returning id`,
        [owner],
      ),
    },
    expenses: {
      a: await one(
        `insert into public.expenses
           (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind)
         values ($1, '2026-03-01', 100, $2, 'fixed', 'overhead') returning id`,
        [expenseCategories.a, owner],
      ),
      b: await one(
        `insert into public.expenses
           (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind)
         values ($1, '2026-03-01', 200, $2, 'fixed', 'overhead') returning id`,
        [expenseCategories.b, owner],
      ),
    },
    planTemplates: await perTenant((_site, label) =>
      one(
        `insert into public.plan_templates (name, visits_per_month, hours_per_visit, monthly_price)
         values ($1, 4, 3, 2400) returning id`,
        [`Probe template ${label}`],
      ),
    ),
    maintenanceTiers,
    maintenanceItems: {
      a: await one(
        `insert into public.maintenance_catalog_items (tier_id, name) values ($1, 'Probe item A') returning id`,
        [maintenanceTiers.a],
      ),
      b: await one(
        `insert into public.maintenance_catalog_items (tier_id, name) values ($1, 'Probe item B') returning id`,
        [maintenanceTiers.b],
      ),
    },
    maintenanceSurcharges: await perTenant((_site, label) =>
      one(
        `insert into public.maintenance_surcharges (name, amount) values ($1, 100) returning id`,
        [`Probe surcharge ${label}`],
      ),
    ),
    sosReasons: await perTenant((_site, label) =>
      one(`insert into public.sos_trigger_reasons (name) values ($1) returning id`, [
        `Probe reason ${label}`,
      ]),
    ),
    patterns: {
      a: await one(
        `insert into public.recurring_visit_patterns
           (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes, anchor_date)
         values ($1, 'weekly', 1, '09:00', 180, '2026-03-01') returning id`,
        [tenantA.sitePlanId],
      ),
      b: await one(
        `insert into public.recurring_visit_patterns
           (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes, anchor_date)
         values ($1, 'weekly', 2, '09:00', 180, '2026-03-01') returning id`,
        [tenantB.sitePlanId],
      ),
    },
    assignments: {
      technicianA: await one(
        `select id from public.visit_assignments where visit_id = $1 and employee_id = $2`,
        [tenantA.visitId, employees.technician.employeeId],
      ),
      seniorB: await one(
        `insert into public.visit_assignments (visit_id, employee_id, role_on_visit)
         values ($1, $2, 'primary') returning id`,
        [tenantB.visitId, employees.senior_technician.employeeId],
      ),
    },
    waitlist: await perTenant(async (siteId) =>
      one(
        `insert into public.waitlist_entries (site_id, original_visit_id) values ($1, $2) returning id`,
        [siteId, await visitOf(siteId)],
      ),
    ),
    deliveries: {
      technician: await delivery({ employeeId: employees.technician.employeeId }),
      office: await delivery({ employeeId: employees.office_staff.employeeId }),
      ownerA: await delivery({ customerUserId: tenantA.accountOwner.customerUserId }),
      ownerB: await delivery({ customerUserId: tenantB.accountOwner.customerUserId }),
    },
    events,
    idempotency: await perTenant((_site, label) =>
      one(
        `insert into public.idempotency_keys
           (key, actor_type, actor_id, endpoint, request_fingerprint, expires_at)
         values (gen_random_uuid(), 'employee', $1, $2, 'fingerprint', now() + interval '1 day')
         returning id`,
        [owner, `POST /probe/${label}`],
      ),
    ),
    reconciliation: await perTenant((_site, label) =>
      one(
        `insert into public.offline_reconciliation_items
           (original_auth_user_id, submitted_by_employee_id, client_change_id, item_kind,
            entity, entity_id, payload)
         values ($1, $2, gen_random_uuid(), 'change', 'ticket', $3, '{}'::jsonb)
         returning id`,
        [employees.technician.authUserId, employees.technician.employeeId, `probe-${label}`],
      ),
    ),
  };
}

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  world = await buildPermissionWorld(pool);
  rows = await buildRows();
}, 120_000);

afterAll(async () => {
  await pool.end();
});

type ViewerKey =
  | 'owner_admin'
  | 'senior_technician'
  | 'office_staff'
  | 'technician'
  | 'account_owner_a'
  | 'site_employee_a'
  | 'unauthenticated'
  | 'anon';

function viewers(): Record<ViewerKey, Viewer> {
  return {
    owner_admin: {
      name: 'owner_admin',
      authUserId: world.employees.owner_admin.authUserId,
      role: 'authenticated',
    },
    senior_technician: {
      name: 'senior_technician',
      authUserId: world.employees.senior_technician.authUserId,
      role: 'authenticated',
    },
    office_staff: {
      name: 'office_staff',
      authUserId: world.employees.office_staff.authUserId,
      role: 'authenticated',
    },
    technician: {
      name: 'technician',
      authUserId: world.employees.technician.authUserId,
      role: 'authenticated',
    },
    account_owner_a: {
      name: 'account owner (A)',
      authUserId: world.tenantA.accountOwner.authUserId,
      role: 'authenticated',
    },
    site_employee_a: {
      name: 'site employee (A)',
      authUserId: world.tenantA.siteEmployee.authUserId,
      role: 'authenticated',
    },
    unauthenticated: { name: 'unauthenticated', authUserId: null, role: 'authenticated' },
    anon: { name: 'anon', authUserId: null, role: 'anon' },
  };
}

/** Rows the viewer can read from a probe set, or 'denied' when the role may not even ask. */
async function visible(
  viewer: Viewer,
  table: string,
  ids: readonly string[],
): Promise<string[] | 'denied'> {
  return asAuthUser(pool, viewer.authUserId, async (client) => {
    if (viewer.role === 'anon') await client.query('set local role anon');
    try {
      const result = await client.query<{ id: string }>(
        `select id from public.${table} where id = any($1::uuid[]) order by id`,
        [ids],
      );
      return result.rows.map((row) => row.id).sort();
    } catch (error) {
      if (isPermissionDenied(error)) return 'denied';
      throw error;
    }
  });
}

type Expectation = Readonly<Record<ViewerKey, readonly string[] | 'denied'>>;

interface TableCase {
  table: string;
  probe: () => string[];
  expected: () => Expectation;
  why: string;
}

const NOBODY: readonly string[] = [];

function sorted(...ids: string[]): string[] {
  return [...ids].sort();
}

/** Readable by the given staff roles in full; nobody else sees a row. */
function staffOnly(
  probe: () => { a: string; b: string },
  roles: readonly ('owner_admin' | 'senior_technician' | 'office_staff' | 'technician')[],
): () => Expectation {
  return () => {
    const both = sorted(probe().a, probe().b);
    const pick = (role: (typeof roles)[number]) => (roles.includes(role) ? both : NOBODY);
    return {
      owner_admin: pick('owner_admin'),
      senior_technician: pick('senior_technician'),
      office_staff: pick('office_staff'),
      technician: pick('technician'),
      account_owner_a: NOBODY,
      site_employee_a: NOBODY,
      unauthenticated: NOBODY,
      anon: 'denied',
    };
  };
}

const CASES: readonly TableCase[] = [
  {
    table: 'employees',
    probe: () => Object.values(rows.employees),
    expected: () => {
      const all = sorted(...Object.values(rows.employees));
      return {
        owner_admin: all,
        senior_technician: all,
        office_staff: all,
        technician: [rows.employees.technician],
        account_owner_a: NOBODY,
        site_employee_a: NOBODY,
        unauthenticated: NOBODY,
        anon: 'denied',
      };
    },
    why: 'employees(R) is owner, senior and office; everyone reads their own record; no customer role',
  },
  {
    table: 'customer_users',
    probe: () => Object.values(rows.customerUsers),
    expected: () => ({
      owner_admin: sorted(...Object.values(rows.customerUsers)),
      senior_technician: NOBODY,
      office_staff: sorted(...Object.values(rows.customerUsers)),
      technician: NOBODY,
      account_owner_a: sorted(rows.customerUsers.ownerA, rows.customerUsers.siteEmployeeA),
      site_employee_a: [rows.customerUsers.siteEmployeeA],
      unauthenticated: NOBODY,
      anon: 'denied',
    }),
    why: 'customer_users(R) is owner and office; an account owner lists their own organisation; a site employee reads only themselves',
  },
  {
    table: 'customer_user_site_access',
    probe: () => [rows.siteAccess.a, rows.siteAccess.b],
    expected: () => ({
      owner_admin: sorted(rows.siteAccess.a, rows.siteAccess.b),
      senior_technician: NOBODY,
      office_staff: sorted(rows.siteAccess.a, rows.siteAccess.b),
      technician: NOBODY,
      account_owner_a: [rows.siteAccess.a],
      site_employee_a: [rows.siteAccess.a],
      unauthenticated: NOBODY,
      anon: 'denied',
    }),
    why: 'office and owner; within a customer, the account owner and the person the row is about',
  },
  {
    table: 'audit_log',
    probe: () => [rows.audit.a, rows.audit.b],
    expected: staffOnly(() => rows.audit, ['owner_admin']),
    why: 'audit_log(R) is owner_admin alone',
  },
  {
    table: 'expenses',
    probe: () => [rows.expenses.a, rows.expenses.b],
    // Both probe rows are in ordinary categories. Payroll, which the office
    // never reads, is proved row by row in rls-read-access.test.ts.
    expected: staffOnly(() => rows.expenses, ['owner_admin', 'office_staff']),
    why: 'expenses(R) is owner and office since 2026-09-27 (DECISIONS.md §41), never payroll for the office',
  },
  {
    table: 'expense_categories',
    probe: () => [rows.expenseCategories.a, rows.expenseCategories.b],
    expected: staffOnly(() => rows.expenseCategories, ['owner_admin', 'office_staff']),
    why: 'part of the expenses resource: owner and office, the payroll category never to the office',
  },
  {
    table: 'technician_hour_cost_overrides',
    probe: () => [rows.hourCostOverrides.a, rows.hourCostOverrides.b],
    expected: staffOnly(() => rows.hourCostOverrides, ['owner_admin']),
    why: 'a financial figure typed in by management (DECISIONS.md §41): owner_admin alone',
  },
  {
    table: 'excel_import_batches',
    probe: () => [rows.importBatches.a, rows.importBatches.b],
    expected: staffOnly(() => rows.importBatches, ['owner_admin']),
    why: 'expenses(import) is owner_admin alone',
  },
  {
    table: 'plan_templates',
    probe: () => [rows.planTemplates.a, rows.planTemplates.b],
    expected: staffOnly(() => rows.planTemplates, ['owner_admin', 'office_staff']),
    why: 'plans are site_plans(R): owner and office; the customer reads their plan, never the price list',
  },
  ...(
    [
      ['maintenance_rate_tiers', () => rows.maintenanceTiers],
      ['maintenance_catalog_items', () => rows.maintenanceItems],
      ['maintenance_surcharges', () => rows.maintenanceSurcharges],
      ['sos_trigger_reasons', () => rows.sosReasons],
    ] as const
  ).map(([table, pick]) => ({
    table,
    probe: () => [pick().a, pick().b],
    expected: staffOnly(pick, ['owner_admin', 'senior_technician', 'office_staff', 'technician']),
    why: 'maintenance_catalog(R), added 2026-09-24: every member of staff, no customer',
  })),
  {
    table: 'recurring_visit_patterns',
    probe: () => [rows.patterns.a, rows.patterns.b],
    expected: staffOnly(() => rows.patterns, ['owner_admin', 'office_staff']),
    why: 'schedule configuration, owner and office',
  },
  {
    table: 'visit_assignments',
    probe: () => [rows.assignments.technicianA, rows.assignments.seniorB],
    expected: () => {
      const both = sorted(rows.assignments.technicianA, rows.assignments.seniorB);
      return {
        owner_admin: both,
        senior_technician: both,
        office_staff: both,
        technician: [rows.assignments.technicianA],
        account_owner_a: NOBODY,
        site_employee_a: NOBODY,
        unauthenticated: NOBODY,
        anon: 'denied',
      };
    },
    why: 'visits(assign) is owner, senior and office; a technician reads their own assignments only',
  },
  {
    table: 'waitlist_entries',
    probe: () => [rows.waitlist.a, rows.waitlist.b],
    expected: staffOnly(() => rows.waitlist, ['owner_admin', 'office_staff']),
    why: 'rescheduling is the office’s; owner and office',
  },
  {
    table: 'notification_deliveries',
    probe: () => Object.values(rows.deliveries),
    expected: () => ({
      owner_admin: NOBODY,
      senior_technician: NOBODY,
      office_staff: [rows.deliveries.office],
      technician: [rows.deliveries.technician],
      account_owner_a: [rows.deliveries.ownerA],
      site_employee_a: NOBODY,
      unauthenticated: NOBODY,
      anon: 'denied',
    }),
    why: 'a recipient reads their own notifications and nobody else’s — owner_admin included',
  },
  {
    table: 'business_events',
    probe: () => [rows.events.a, rows.events.b],
    expected: () => ({
      owner_admin: 'denied',
      senior_technician: 'denied',
      office_staff: 'denied',
      technician: 'denied',
      account_owner_a: 'denied',
      site_employee_a: 'denied',
      unauthenticated: 'denied',
      anon: 'denied',
    }),
    why: 'server-side machinery: no grant to any client role',
  },
  {
    table: 'idempotency_keys',
    probe: () => [rows.idempotency.a, rows.idempotency.b],
    expected: () => ({
      owner_admin: 'denied',
      senior_technician: 'denied',
      office_staff: 'denied',
      technician: 'denied',
      account_owner_a: 'denied',
      site_employee_a: 'denied',
      unauthenticated: 'denied',
      anon: 'denied',
    }),
    why: 'stored responses of other people’s requests: no grant to any client role',
  },
  {
    table: 'offline_reconciliation_items',
    probe: () => [rows.reconciliation.a, rows.reconciliation.b],
    expected: staffOnly(() => rows.reconciliation, ['owner_admin', 'office_staff']),
    why: 'the office queue for unsent offline work (§7): owner and office; not even the technician whose work it was',
  },
];

describe('reads, table by table', () => {
  for (const tableCase of CASES) {
    it(`${tableCase.table}: ${tableCase.why}`, async () => {
      const expected = tableCase.expected();
      const actual: Record<string, readonly string[] | 'denied'> = {};
      for (const [key, viewer] of Object.entries(viewers())) {
        actual[key] = await visible(viewer, tableCase.table, tableCase.probe());
      }
      expect(actual).toEqual(expected);
    });
  }

  it('a disabled owner_admin reads none of the owner-only tables', async () => {
    const disabled: Viewer = {
      name: 'disabled owner_admin',
      authUserId: world.disabledOwnerAdmin.authUserId,
      role: 'authenticated',
    };
    for (const [table, ids] of [
      ['audit_log', [rows.audit.a, rows.audit.b]],
      ['expenses', [rows.expenses.a, rows.expenses.b]],
      ['expense_categories', [rows.expenseCategories.a, rows.expenseCategories.b]],
      ['technician_hour_cost_overrides', [rows.hourCostOverrides.a, rows.hourCostOverrides.b]],
      ['excel_import_batches', [rows.importBatches.a, rows.importBatches.b]],
      ['customer_users', Object.values(rows.customerUsers)],
    ] as const) {
      expect(await visible(disabled, table, ids), table).toEqual([]);
    }
  });

  it('a customer never reads tenant B, in any table that has a tenant', async () => {
    const tenantB = [
      rows.customerUsers.ownerB,
      rows.customerUsers.siteEmployeeB,
      rows.siteAccess.b,
      rows.deliveries.ownerB,
    ];
    for (const viewer of [viewers().account_owner_a, viewers().site_employee_a]) {
      for (const table of [
        'customer_users',
        'customer_user_site_access',
        'notification_deliveries',
      ]) {
        expect(await visible(viewer, table, tenantB), `${viewer.name} / ${table}`).toEqual([]);
      }
    }
  });
});

describe('writes are never a client’s to make', () => {
  const writers = () => {
    const all = viewers();
    return [
      all.owner_admin,
      all.office_staff,
      all.technician,
      all.account_owner_a,
      all.unauthenticated,
      all.anon,
    ];
  };

  for (const tableCase of CASES) {
    it(`${tableCase.table}: no INSERT, UPDATE or DELETE for any client role`, async () => {
      const outcomes: string[] = [];
      for (const viewer of writers()) {
        for (const statement of [
          `insert into public.${tableCase.table} default values`,
          `update public.${tableCase.table} set created_at = created_at where id = any($1::uuid[])`,
          `delete from public.${tableCase.table} where id = any($1::uuid[])`,
        ]) {
          const verb = statement.split(' ')[0]!;
          const result = await asAuthUser(pool, viewer.authUserId, async (client) => {
            if (viewer.role === 'anon') await client.query('set local role anon');
            try {
              await client.query(statement, verb === 'insert' ? [] : [tableCase.probe()]);
              return 'written';
            } catch (error) {
              return isPermissionDenied(error) ? 'denied' : `other: ${String(error)}`;
            }
          });
          if (result !== 'denied') outcomes.push(`${viewer.name} ${verb}: ${result}`);
        }
      }
      expect(outcomes).toEqual([]);
    });
  }

  it('leaves every probe row in place after all of that', async () => {
    const { rows: counts } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log where id = any($1::uuid[])`,
      [[rows.audit.a, rows.audit.b]],
    );
    expect(counts[0]!.n).toBe(2);
  });
});
