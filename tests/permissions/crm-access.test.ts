import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { EMPLOYEE_ROLES } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createLead,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';
import { canReadAny, visibleIds } from '../helpers/rls.ts';

/**
 * The data-layer half of the CRM permission rows, against real RLS.
 *
 * CRM does not fit the tenant-shaped table the main permission suite is
 * generated from, and that is the point rather than an inconvenience: **a lead
 * has no site and no tenant**, because it is not yet anybody's customer. So
 * its policy names two employee roles and offers no branch a customer could
 * ever satisfy, and these cases prove exactly that.
 *
 * The device registry is here too, for the opposite reason: it has no read
 * policy at all, so the strongest statement about it is that nobody can read
 * it directly — not a technician, not management, not the owner of the row.
 */

let pool: Pool;

let employees: Record<EmployeeRole, { employeeId: string; authUserId: string }>;
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };
let leadId: string;
let activityId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  const built: Partial<Record<EmployeeRole, { employeeId: string; authUserId: string }>> = {};
  for (const role of EMPLOYEE_ROLES) built[role] = await createEmployee(pool, role);
  employees = built as Record<EmployeeRole, { employeeId: string; authUserId: string }>;

  const customerId = await createCustomer(pool, 'לקוח קיים');
  const siteId = await createSite(pool, customerId, 'סניף');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });

  leadId = await createLead(pool, employees.owner_admin.employeeId, {
    businessName: 'מוסך הצפון',
  });

  const { rows } = await pool.query<{ id: string }>(
    `insert into public.lead_activities (lead_id, activity_type, actor_employee_id, body)
     values ($1, 'note_added', $2, 'שיחה ראשונה')
     returning id`,
    [leadId, employees.owner_admin.employeeId],
  );
  activityId = rows[0]!.id;
});

describe('leads', () => {
  it('are visible to management and the office', async () => {
    for (const role of ['owner_admin', 'office_staff'] as const) {
      expect(await visibleIds(pool, employees[role].authUserId, 'leads', [leadId])).toEqual([
        leadId,
      ]);
    }
  });

  it('are invisible to a senior technician and to a technician', async () => {
    for (const role of ['senior_technician', 'technician'] as const) {
      expect(await visibleIds(pool, employees[role].authUserId, 'leads', [leadId])).toEqual([]);
    }
  });

  it('are invisible to both customer roles, under any circumstance', async () => {
    // Not "invisible because of site scope" — there is no site. The policy
    // names two employee roles, so there is no branch a customer could satisfy.
    for (const customer of [accountOwner, siteEmployee]) {
      expect(await visibleIds(pool, customer.authUserId, 'leads', [leadId])).toEqual([]);
    }
  });

  it('are invisible to an unauthenticated caller', async () => {
    expect(await visibleIds(pool, null, 'leads', [leadId])).toEqual([]);
  });

  it('are invisible to a disabled account, on its very next query', async () => {
    const disabled = await createEmployee(pool, 'owner_admin', { status: 'disabled' });

    expect(await visibleIds(pool, disabled.authUserId, 'leads', [leadId])).toEqual([]);
  });
});

describe('the lead timeline', () => {
  it('follows the lead exactly', async () => {
    for (const role of ['owner_admin', 'office_staff'] as const) {
      expect(
        await visibleIds(pool, employees[role].authUserId, 'lead_activities', [activityId]),
      ).toEqual([activityId]);
    }
    for (const role of ['senior_technician', 'technician'] as const) {
      expect(
        await visibleIds(pool, employees[role].authUserId, 'lead_activities', [activityId]),
      ).toEqual([]);
    }
  });

  it('is invisible to every customer role', async () => {
    for (const customer of [accountOwner, siteEmployee]) {
      expect(await visibleIds(pool, customer.authUserId, 'lead_activities', [activityId])).toEqual(
        [],
      );
    }
  });
});

describe('the device registry', () => {
  beforeEach(async () => {
    await pool.query(
      `insert into public.device_tokens (owner_type, owner_employee_id, platform, token)
       values ('employee', $1, 'android', 'registry-probe-token')`,
      [employees.technician.employeeId],
    );
  });

  it('is unreadable by anybody at all, which is the strongest statement available', async () => {
    for (const role of EMPLOYEE_ROLES) {
      expect(await canReadAny(pool, employees[role].authUserId, 'device_tokens')).toBe(false);
    }
    for (const customer of [accountOwner, siteEmployee]) {
      expect(await canReadAny(pool, customer.authUserId, 'device_tokens')).toBe(false);
    }
    expect(await canReadAny(pool, null, 'device_tokens')).toBe(false);
  });
});

describe('writes, which no client may make', () => {
  it('refuses a lead insert from a signed-in client', async () => {
    // There is deliberately no INSERT, UPDATE or DELETE policy for
    // `authenticated` on any table in this schema. Every write goes through
    // the service layer, which checks the matrix, records the audit entry and
    // validates the transition — none of which a direct table write could do.
    const { asAuthUser } = await import('../helpers/rls.ts');

    await asAuthUser(pool, employees.owner_admin.authUserId, async (client) => {
      await expect(
        client.query(
          `insert into public.leads (business_name, created_by_employee_id) values ($1, $2)`,
          ['ניסיון', employees.owner_admin.employeeId],
        ),
      ).rejects.toThrow();
    });
  });

  it('refuses a stage change from a signed-in client', async () => {
    const { asAuthUser } = await import('../helpers/rls.ts');

    await asAuthUser(pool, employees.owner_admin.authUserId, async (client) => {
      const result = await client
        .query(`update public.leads set stage = 'won' where id = $1`, [leadId])
        .catch(() => null);
      // Either refused outright by the missing grant, or silently matching no
      // rows because no policy allows the update. Both are closed.
      expect(result === null || result.rowCount === 0).toBe(true);
    });
  });
});
