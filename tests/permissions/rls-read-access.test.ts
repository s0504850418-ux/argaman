import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { EMPLOYEE_ROLES } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import { createPool } from '../helpers/database.ts';
import { buildPermissionWorld } from '../helpers/permission-fixture.ts';
import type { PermissionWorld, TenantFixture } from '../helpers/permission-fixture.ts';
import { asAuthUser, visibleIds } from '../helpers/rls.ts';

/**
 * The data-layer half of PERMISSION_MATRIX.md, proven against real RLS
 * policies running in real PostgreSQL.
 *
 * Every case is generated from a table rather than hand-written, so the
 * document and the enforcement cannot drift apart: adding a resource to the
 * matrix without adding a policy leaves a failing test behind.
 *
 * Three assertions per role and resource:
 *   * positive — a role with access sees the row it should;
 *   * negative — a role without access sees nothing;
 *   * cross-tenant — nobody ever sees the other tenant's row, whatever their
 *     role. That is the one failure the checklist singles out as
 *     unacceptable, so it is asserted for every resource, not only the
 *     obvious ones.
 */
let pool: Pool;
let world: PermissionWorld;

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  world = await buildPermissionWorld(pool);
}, 120_000);

afterAll(async () => {
  await pool.end();
});

type Visibility = 'all' | 'own' | 'none';

interface ResourceCase {
  /** Table the row lives in. */
  table: string;
  /** Picks the probe row out of a tenant. */
  rowId: (tenant: TenantFixture) => string;
  /** What each employee role should see, per the matrix. */
  employees: Record<EmployeeRole, Visibility>;
  /** What each customer role should see. */
  accountOwner: Visibility;
  siteEmployee: Visibility;
  note?: string;
}

const ALL: Record<EmployeeRole, Visibility> = {
  owner_admin: 'all',
  senior_technician: 'all',
  office_staff: 'all',
  technician: 'all',
};
const STAFF_NOT_TECHNICIAN: Record<EmployeeRole, Visibility> = {
  owner_admin: 'all',
  senior_technician: 'all',
  office_staff: 'all',
  technician: 'none',
};
const TECHNICIAN_OWN_SCOPE: Record<EmployeeRole, Visibility> = {
  owner_admin: 'all',
  senior_technician: 'all',
  office_staff: 'all',
  technician: 'own',
};
const OFFICE_AND_OWNER: Record<EmployeeRole, Visibility> = {
  owner_admin: 'all',
  senior_technician: 'none',
  office_staff: 'all',
  technician: 'none',
};
const OWNER_ADMIN_ONLY: Record<EmployeeRole, Visibility> = {
  owner_admin: 'all',
  senior_technician: 'none',
  office_staff: 'none',
  technician: 'none',
};

const RESOURCE_CASES: readonly ResourceCase[] = [
  {
    table: 'sites',
    rowId: (tenant) => tenant.siteId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'own',
    siteEmployee: 'own',
    note: 'technician sees only sites with a visit assigned to them',
  },
  {
    table: 'customers',
    rowId: (tenant) => tenant.customerId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'own',
    siteEmployee: 'own',
  },
  {
    table: 'visits',
    rowId: (tenant) => tenant.visitId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'own',
    siteEmployee: 'own',
  },
  {
    table: 'tickets',
    rowId: (tenant) => tenant.ticketId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'own',
    siteEmployee: 'own',
  },
  {
    table: 'ticket_attachments',
    rowId: (tenant) => tenant.ticketAttachmentId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'own',
    siteEmployee: 'own',
  },
  {
    table: 'ticket_status_history',
    rowId: (tenant) => tenant.ticketStatusHistoryId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'none',
    siteEmployee: 'none',
  },
  {
    table: 'sos_requests',
    rowId: (tenant) => tenant.sosRequestId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'own',
    siteEmployee: 'own',
  },
  {
    table: 'sos_escalation_log',
    rowId: (tenant) => tenant.sosEscalationLogId,
    employees: STAFF_NOT_TECHNICIAN,
    accountOwner: 'none',
    siteEmployee: 'none',
  },
  {
    // The treatment stage (finding 4, 2026-10-01): staff read through the
    // site, the technician through the sites of their assignments; the
    // customer reads the fact off the call's API answer, never this table.
    table: 'sos_treatments',
    rowId: (tenant) => tenant.sosTreatmentId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'none',
    siteEmployee: 'none',
  },
  {
    table: 'site_plans',
    rowId: (tenant) => tenant.sitePlanId,
    employees: OFFICE_AND_OWNER,
    accountOwner: 'own',
    siteEmployee: 'none',
  },
  {
    table: 'quotes',
    rowId: (tenant) => tenant.quoteId,
    employees: OFFICE_AND_OWNER,
    accountOwner: 'none',
    siteEmployee: 'none',
  },
  {
    table: 'overage_approvals',
    rowId: (tenant) => tenant.overageApprovalId,
    employees: OFFICE_AND_OWNER,
    accountOwner: 'own',
    siteEmployee: 'none',
  },
  {
    table: 'charges',
    rowId: (tenant) => tenant.chargeId,
    employees: OWNER_ADMIN_ONLY,
    accountOwner: 'own',
    siteEmployee: 'none',
  },
  {
    table: 'payments',
    rowId: (tenant) => tenant.paymentId,
    employees: OWNER_ADMIN_ONLY,
    accountOwner: 'own',
    siteEmployee: 'none',
  },
  {
    table: 'credit_notes',
    rowId: (tenant) => tenant.creditNoteId,
    employees: OWNER_ADMIN_ONLY,
    accountOwner: 'none',
    siteEmployee: 'none',
    note: 'credits reach the customer through the balance, not as a resource they read',
  },
  {
    table: 'internal_notes',
    rowId: (tenant) => tenant.internalNoteId,
    employees: STAFF_NOT_TECHNICIAN,
    accountOwner: 'none',
    siteEmployee: 'none',
    note: 'hard rule — never visible to any customer role',
  },
  {
    table: 'maintenance_checklist_templates',
    rowId: (tenant) => tenant.checklistTemplateId,
    employees: ALL,
    accountOwner: 'none',
    siteEmployee: 'none',
    note: 'templates are not tenant-scoped; a technician must read the one they fill in',
  },
  {
    table: 'visit_checklist_instances',
    rowId: (tenant) => tenant.checklistInstanceId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'none',
    siteEmployee: 'none',
  },
  {
    table: 'assets',
    rowId: (tenant) => tenant.assetId,
    employees: TECHNICIAN_OWN_SCOPE,
    accountOwner: 'none',
    siteEmployee: 'none',
  },
];

describe('RLS read access, generated from the permission matrix', () => {
  for (const resourceCase of RESOURCE_CASES) {
    describe(resourceCase.table, () => {
      for (const role of EMPLOYEE_ROLES) {
        const visibility = resourceCase.employees[role];

        it(`${role} sees ${visibility}`, async () => {
          const idA = resourceCase.rowId(world.tenantA);
          const idB = resourceCase.rowId(world.tenantB);
          const seen = await visibleIds(
            pool,
            world.employees[role].authUserId,
            resourceCase.table,
            [idA, idB],
          );

          switch (visibility) {
            case 'all':
              expect(seen.sort()).toEqual([idA, idB].sort());
              break;
            case 'own':
              // The technician is assigned in tenant A only.
              expect(seen).toEqual([idA]);
              break;
            case 'none':
              expect(seen).toEqual([]);
              break;
          }
        });
      }

      it('an account owner sees only their own tenant', async () => {
        const idA = resourceCase.rowId(world.tenantA);
        const idB = resourceCase.rowId(world.tenantB);
        const seen = await visibleIds(
          pool,
          world.tenantA.accountOwner.authUserId,
          resourceCase.table,
          [idA, idB],
        );
        expect(seen).toEqual(expectedForCustomer(resourceCase.accountOwner, idA));
      });

      it('a site employee sees only what their role allows, in their own tenant', async () => {
        const idA = resourceCase.rowId(world.tenantA);
        const idB = resourceCase.rowId(world.tenantB);
        const seen = await visibleIds(
          pool,
          world.tenantA.siteEmployee.authUserId,
          resourceCase.table,
          [idA, idB],
        );
        expect(seen).toEqual(expectedForCustomer(resourceCase.siteEmployee, idA));
      });

      it('never leaks the other tenant to a customer user', async () => {
        const idB = resourceCase.rowId(world.tenantB);
        for (const user of [world.tenantA.accountOwner, world.tenantA.siteEmployee]) {
          const seen = await visibleIds(pool, user.authUserId, resourceCase.table, [idB]);
          expect(seen).toEqual([]);
        }
      });

      it('shows nothing to an unauthenticated caller', async () => {
        const idA = resourceCase.rowId(world.tenantA);
        const seen = await visibleIds(pool, null, resourceCase.table, [idA]);
        expect(seen).toEqual([]);
      });
    });
  }
});

function expectedForCustomer(visibility: Visibility, ownId: string): string[] {
  return visibility === 'none' ? [] : [ownId];
}

/*
 * Payroll at the data layer (owner instruction 2026-09-27, part D.3;
 * DECISIONS.md §41). The office reads expenses since that day — every row but
 * payroll. "האכיפה במסד, לא רק בממשק": a signed-in office employee querying
 * the tables directly, the way PostgREST would let them, sees neither a
 * salary row nor the payroll category itself.
 */
describe('payroll, read straight from the tables', () => {
  let payrollCategoryId: string;
  let ordinaryCategoryId: string;
  let salaryId: string;
  let fuelId: string;

  beforeAll(async () => {
    const owner = world.employees.owner_admin.employeeId;
    const insertCategory = async (name: string, isPayroll: boolean) =>
      (
        await pool.query<{ id: string }>(
          `insert into public.expense_categories (name, default_cost_class, default_fixed_kind, is_payroll)
           values ($1, 'fixed', 'field_crew', $2) returning id`,
          [name, isPayroll],
        )
      ).rows[0]!.id;
    payrollCategoryId = await insertCategory('שכר — בדיקת הרשאות', true);
    ordinaryCategoryId = await insertCategory('דלק — בדיקת הרשאות', false);

    const insertExpense = async (categoryId: string, amount: string) =>
      (
        await pool.query<{ id: string }>(
          `insert into public.expenses
             (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind)
           values ($1, '2026-09-10', $2, $3, 'fixed', 'field_crew') returning id`,
          [categoryId, amount, owner],
        )
      ).rows[0]!.id;
    salaryId = await insertExpense(payrollCategoryId, '12500.00');
    fuelId = await insertExpense(ordinaryCategoryId, '200.00');
  });

  const expected: Record<EmployeeRole, 'both' | 'ordinary' | 'none'> = {
    owner_admin: 'both',
    office_staff: 'ordinary',
    senior_technician: 'none',
    technician: 'none',
  };

  for (const role of EMPLOYEE_ROLES) {
    it(`${role} sees ${expected[role]} of the expenses and their categories`, async () => {
      const authUserId = world.employees[role].authUserId;
      const expenses = await visibleIds(pool, authUserId, 'expenses', [salaryId, fuelId]);
      const categories = await visibleIds(pool, authUserId, 'expense_categories', [
        payrollCategoryId,
        ordinaryCategoryId,
      ]);

      switch (expected[role]) {
        case 'both':
          expect(expenses).toEqual([salaryId, fuelId].sort());
          expect(categories).toEqual([payrollCategoryId, ordinaryCategoryId].sort());
          break;
        case 'ordinary':
          expect(expenses).toEqual([fuelId]);
          expect(categories).toEqual([ordinaryCategoryId]);
          break;
        case 'none':
          expect(expenses).toEqual([]);
          expect(categories).toEqual([]);
          break;
      }
    });
  }

  it('gives the office no aggregate that includes payroll either', async () => {
    // A sum over the table is a summary; under RLS it can only ever add up
    // the rows the office may read.
    const total = await asAuthUser(
      pool,
      world.employees.office_staff.authUserId,
      async (client) => {
        const { rows } = await client.query<{ total: string | null }>(
          `select sum(amount)::text as total from public.expenses where id = any($1::uuid[])`,
          [[salaryId, fuelId]],
        );
        return rows[0]?.total ?? null;
      },
    );
    expect(total).toBe('200.00');
  });

  it('shows payroll to no customer role and to nobody signed out', async () => {
    for (const authUserId of [
      world.tenantA.accountOwner.authUserId,
      world.tenantA.siteEmployee.authUserId,
      null,
    ]) {
      expect(await visibleIds(pool, authUserId, 'expenses', [salaryId, fuelId])).toEqual([]);
    }
  });
});

describe('scope edges', () => {
  it('shows a technician with no assignments nothing at all', async () => {
    for (const table of ['sites', 'visits', 'tickets'] as const) {
      const seen = await visibleIds(pool, world.unassignedTechnician.authUserId, table, [
        world.tenantA.siteId,
        world.tenantA.visitId,
        world.tenantA.ticketId,
      ]);
      expect(seen, `${table} leaked to an unassigned technician`).toEqual([]);
    }
  });

  it('rejects a disabled employee even though their session is still valid', async () => {
    // The account is disabled, not deleted, and the JWT would still verify.
    // Rejection has to come from the server on this request, not from a future
    // failed login.
    const seen = await visibleIds(pool, world.disabledOwnerAdmin.authUserId, 'charges', [
      world.tenantA.chargeId,
      world.tenantB.chargeId,
    ]);
    expect(seen).toEqual([]);
  });

  it('shows an account owner the overage they are asked to approve, and no colleague', async () => {
    /*
     * Not in the generated table above, because the staff half of this policy
     * does not fit its shape: an overage is visible to the technician who
     * raised it, and the two tenants' overages were raised by different
     * employees. The customer half is the part the customer app depends on, so
     * it is asserted directly.
     *
     * Approving a spend and reading what is being spent are one authority.
     * Withholding the record while granting the decision would put the account
     * owner in front of a figure they cannot see.
     */
    const ownerSees = await visibleIds(
      pool,
      world.tenantA.accountOwner.authUserId,
      'time_overages',
      [world.tenantA.overageId, world.tenantB.overageId],
    );
    expect(ownerSees).toEqual([world.tenantA.overageId]);

    const employeeSees = await visibleIds(
      pool,
      world.tenantA.siteEmployee.authUserId,
      'time_overages',
      [world.tenantA.overageId],
    );
    expect(employeeSees).toEqual([]);
  });

  it('shows an account owner every site under their customer without an access row', async () => {
    const extraSiteResult = await pool.query<{ id: string }>(
      `insert into public.sites (customer_id, name, address)
       values ($1, 'Second branch', 'Somewhere') returning id`,
      [world.tenantA.customerId],
    );
    const extraSiteId = extraSiteResult.rows[0]!.id;

    const ownerSees = await visibleIds(pool, world.tenantA.accountOwner.authUserId, 'sites', [
      extraSiteId,
    ]);
    expect(ownerSees).toEqual([extraSiteId]);

    // The site_employee has no access row for the new branch, so it stays
    // invisible to them.
    const employeeSees = await visibleIds(pool, world.tenantA.siteEmployee.authUserId, 'sites', [
      extraSiteId,
    ]);
    expect(employeeSees).toEqual([]);

    await pool.query(`delete from public.sites where id = $1`, [extraSiteId]);
  });
});

/*
 * Employee salaries at the data layer (owner approval 2026-10-01, finding
 * 19). The screen is the owner's alone, and so are the tables: any other
 * signed-in role querying them directly, the way PostgREST would let them,
 * sees no record and no benefit line — their own included.
 */
describe('employee salaries, read straight from the tables', () => {
  let recordId: string;
  let benefitId: string;

  beforeAll(async () => {
    const owner = world.employees.owner_admin.employeeId;
    const technician = world.employees.technician.employeeId;
    recordId = (
      await pool.query<{ id: string }>(
        `insert into public.employee_salaries
           (employee_id, monthly_salary, car_provided, effective_from, created_by_employee_id)
         values ($1, 9500, false, '2026-10-01', $2) returning id`,
        [technician, owner],
      )
    ).rows[0]!.id;
    benefitId = (
      await pool.query<{ id: string }>(
        `insert into public.employee_salary_benefits (salary_id, description, amount)
         values ($1, 'טלפון', 150) returning id`,
        [recordId],
      )
    ).rows[0]!.id;
  });

  for (const role of EMPLOYEE_ROLES) {
    it(`${role} ${role === 'owner_admin' ? 'sees the record' : 'sees nothing, their own included'}`, async () => {
      const authUserId = world.employees[role].authUserId;
      const records = await visibleIds(pool, authUserId, 'employee_salaries', [recordId]);
      const benefits = await visibleIds(pool, authUserId, 'employee_salary_benefits', [benefitId]);
      if (role === 'owner_admin') {
        expect(records).toEqual([recordId]);
        expect(benefits).toEqual([benefitId]);
      } else {
        expect(records).toEqual([]);
        expect(benefits).toEqual([]);
      }
    });
  }

  it('the customer roles see nothing either', async () => {
    for (const person of [world.tenantA.accountOwner, world.tenantA.siteEmployee]) {
      expect(await visibleIds(pool, person.authUserId, 'employee_salaries', [recordId])).toEqual(
        [],
      );
    }
  });
});
