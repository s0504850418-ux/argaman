import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Changing what a member of staff may do.
 *
 * The `employees` (C/U — role changes) row, which management holds alone. Three
 * things move here and each is a check on somebody: a role, an account, and the
 * super-admin tenant-boundary override, which can now only be turned off
 * (DECISIONS.md section 35). So the cases are mostly about who may move them,
 * and about the log that has to show it afterwards.
 */

interface EmployeeRecord {
  id: string;
  full_name: string;
  role: string;
  status: string;
  tenant_boundary_override_enabled: boolean;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let secondAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

async function auditFor(employeeId: string): Promise<string[]> {
  const { rows } = await pool.query<{ action: string }>(
    `select action from public.audit_log where entity_id = $1 order by occurred_at`,
    [employeeId],
  );
  return rows.map((row) => row.action);
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  secondAdmin = await createEmployee(pool, 'owner_admin', { fullName: 'מנהלת שנייה' });
  officeStaff = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('a role change', () => {
  it('promotes a technician and writes it to the log', async () => {
    const response = await api.patch(
      `/employees/${technician.employeeId}`,
      { role: 'senior_technician' },
      { as: ownerAdmin.authUserId },
    );

    expect(expectData<EmployeeRecord>(response).role).toBe('senior_technician');
    expect(await auditFor(technician.employeeId)).toEqual(['role.changed']);
  });

  it('belongs to management, not to the office or a senior technician', async () => {
    for (const as of [officeStaff.authUserId, senior.authUserId, technician.authUserId]) {
      const response = await api.patch(
        `/employees/${technician.employeeId}`,
        { role: 'owner_admin' },
        { as },
      );
      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('is closed to a customer', async () => {
    const response = await api.patch(
      `/employees/${technician.employeeId}`,
      { role: 'owner_admin' },
      { as: accountOwner.authUserId },
    );

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('cannot be made on yourself', async () => {
    const response = await api.patch(
      `/employees/${ownerAdmin.employeeId}`,
      { role: 'technician' },
      { as: ownerAdmin.authUserId },
    );

    // A check somebody can apply to themselves is not a check.
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('writes nothing when the role is already what was asked for', async () => {
    await api.patch(
      `/employees/${technician.employeeId}`,
      { role: 'technician' },
      { as: ownerAdmin.authUserId },
    );

    expect(await auditFor(technician.employeeId)).toEqual([]);
  });
});

describe('disabling an account', () => {
  it('takes the person out of the staff list without deleting them', async () => {
    await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );

    const list = expectData<{ items: EmployeeRecord[] }>(
      await api.get('/employees', { as: officeStaff.authUserId }),
    ).items;
    expect(list.map((employee) => employee.id)).not.toContain(technician.employeeId);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.employees where id = $1`,
      [technician.employeeId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });

  it('is recorded as its own kind of change', async () => {
    await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );

    expect(await auditFor(technician.employeeId)).toEqual(['employee.status_changed']);
  });

  it('locks the identity at the provider as well, and unlocks it on re-enabling', async () => {
    api.identity.disables.length = 0;

    await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );
    await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'active' },
      { as: ownerAdmin.authUserId },
    );

    // The row is the primary control; this is the backstop that stops a
    // still-valid token being presented anywhere the database is not asked.
    expect(api.identity.disables).toEqual([
      { authUserId: technician.authUserId, disabled: true },
      { authUserId: technician.authUserId, disabled: false },
    ]);
  });

  it('keeps the disablement when the provider is down', async () => {
    api.identity.disableFailure = new Error('provider unavailable');

    const response = await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );

    // A provider outage must not undo a disablement that has happened. The
    // failure is logged with the request id for an operator to repeat by hand.
    expect(response.status).toBe(200);
    const { rows } = await pool.query<{ status: string }>(
      `select status::text as status from public.employees where id = $1`,
      [technician.employeeId],
    );
    expect(rows[0]!.status).toBe('disabled');
    expect(api.logs.some((entry) => entry['at'] === 'identity.set_user_disabled')).toBe(true);
  });
});

describe('the tenant-boundary override', () => {
  it('is off to begin with', async () => {
    const response = await api.patch(
      `/employees/${secondAdmin.employeeId}`,
      { status: 'active' },
      { as: ownerAdmin.authUserId },
    );

    expect(expectData<EmployeeRecord>(response).tenant_boundary_override_enabled).toBe(false);
  });

  // Removed on the owner's decision (DECISIONS.md section 35): only management
  // could carry it, and management already sees the whole tenant.
  it('can no longer be turned on, for anybody', async () => {
    for (const employee of [secondAdmin, officeStaff]) {
      const response = await api.patch(
        `/employees/${employee.employeeId}`,
        { tenant_boundary_override_enabled: true },
        { as: ownerAdmin.authUserId },
      );
      expect(errorCode(response)).toBe('VALIDATION_FAILED');
    }

    const { rows } = await pool.query<{ enabled: number }>(
      `select count(*)::int as enabled from public.employees where tenant_boundary_override_enabled`,
    );
    expect(rows[0]!.enabled).toBe(0);
    // Refused, and the refused attempt is on the record (release gates,
    // 2026-09-27, item 9; Doc 2 §19.18 "תיעוד Audit מלא").
    expect(await auditFor(secondAdmin.employeeId)).toEqual(['tenant_boundary.override_refused']);
    expect(await auditFor(officeStaff.employeeId)).toEqual(['tenant_boundary.override_refused']);
  });

  it('turns off a flag set before the removal, and says so in the log', async () => {
    const holder = await createEmployee(pool, 'owner_admin', { override: true });

    const response = await api.patch(
      `/employees/${holder.employeeId}`,
      { tenant_boundary_override_enabled: false },
      { as: ownerAdmin.authUserId },
    );

    expect(expectData<EmployeeRecord>(response).tenant_boundary_override_enabled).toBe(false);
    expect(await auditFor(holder.employeeId)).toEqual(['tenant_boundary.override_changed']);
  });

  it('goes off with a demotion rather than failing it', async () => {
    const holder = await createEmployee(pool, 'owner_admin', { override: true });

    const response = await api.patch(
      `/employees/${holder.employeeId}`,
      { role: 'office_staff' },
      { as: ownerAdmin.authUserId },
    );

    const employee = expectData<EmployeeRecord>(response);
    expect(employee.role).toBe('office_staff');
    expect(employee.tenant_boundary_override_enabled).toBe(false);
    expect(await auditFor(holder.employeeId)).toEqual([
      'role.changed',
      'tenant_boundary.override_changed',
    ]);
  });

  it('never marks a log entry, even for somebody still holding an old flag', async () => {
    const holder = await createEmployee(pool, 'owner_admin', { override: true });

    await api.patch(
      `/employees/${technician.employeeId}`,
      { role: 'senior_technician' },
      { as: holder.authUserId },
    );

    const { rows } = await pool.query<{ marked: number }>(
      `select count(*)::int as marked from public.audit_log where tenant_boundary_override_used`,
    );
    expect(rows[0]!.marked).toBe(0);
  });
});

describe('the shape of a request', () => {
  it('refuses one that changes nothing', async () => {
    const response = await api.patch(
      `/employees/${technician.employeeId}`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a role the system does not have', async () => {
    const response = await api.patch(
      `/employees/${technician.employeeId}`,
      { role: 'manager' },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses an employee that does not exist', async () => {
    const response = await api.patch(
      `/employees/${randomUUID()}`,
      { role: 'technician' },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });
});
