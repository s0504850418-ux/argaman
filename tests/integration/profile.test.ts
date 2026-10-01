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
 * The caller's own profile (fix run 2026-10-01, finding 13): name and
 * telephone, for every role on both sides, and NOBODY else's — the route
 * carries no id, so the only record it can touch is the caller's own. The
 * audit trail says who changed what; the sign-in email is not editable
 * here; the password "change" is the existing reset link, sent to the
 * caller's own address.
 */

let pool: Pool;
let api: TestApi;

let technician: { employeeId: string; authUserId: string };
let colleague: { employeeId: string; authUserId: string };
let customerId: string;
let customerUser: { customerUserId: string; authUserId: string };

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  technician = await createEmployee(pool, 'technician', { fullName: 'אבי לפני' });
  colleague = await createEmployee(pool, 'senior_technician', { fullName: 'דנה שלא השתנתה' });
  customerId = await createCustomer(pool, 'מאפיית הפרופיל');
  customerUser = await createCustomerUser(pool, customerId, 'primary_account_owner', {
    fullName: 'רות לפני',
  });
});

describe('PATCH /profile', () => {
  it("updates the technician's own name and phone, audits it, and touches nobody else", async () => {
    const result = expectData<{ full_name: string; phone: string | null }>(
      await api.patch(
        '/profile',
        { full_name: 'אבי אחרי', phone: '050-7777777' },
        { as: technician.authUserId },
      ),
    );
    expect(result).toEqual({ full_name: 'אבי אחרי', phone: '050-7777777' });

    const rows = await pool.query<{ id: string; full_name: string; phone: string | null }>(
      `select id, full_name, phone from public.employees order by full_name`,
    );
    const mine = rows.rows.find((row) => row.id === technician.employeeId);
    const theirs = rows.rows.find((row) => row.id === colleague.employeeId);
    expect(mine).toMatchObject({ full_name: 'אבי אחרי', phone: '050-7777777' });
    // The colleague's row is exactly as it was: there is no way to aim the
    // route at another person.
    expect(theirs).toMatchObject({ full_name: 'דנה שלא השתנתה' });

    const audit = await pool.query<{ action: string; entity_id: string }>(
      `select action, entity_id from public.audit_log where action = 'employee.updated'`,
    );
    expect(audit.rows).toEqual([{ action: 'employee.updated', entity_id: technician.employeeId }]);
  });

  it('updates a customer user the same way, under its own audit action', async () => {
    const result = expectData<{ full_name: string; phone: string | null }>(
      await api.patch('/profile', { full_name: 'רות אחרי' }, { as: customerUser.authUserId }),
    );
    expect(result.full_name).toBe('רות אחרי');

    const row = await pool.query<{ full_name: string }>(
      `select full_name from public.customer_users where id = $1`,
      [customerUser.customerUserId],
    );
    expect(row.rows[0]?.full_name).toBe('רות אחרי');

    const audit = await pool.query<{ action: string; entity_id: string }>(
      `select action, entity_id from public.audit_log where action = 'customer_user.updated'`,
    );
    expect(audit.rows).toEqual([
      { action: 'customer_user.updated', entity_id: customerUser.customerUserId },
    ]);
  });

  it('refuses an empty body, and never lets self-edit reach the office routes', async () => {
    expect(errorCode(await api.patch('/profile', {}, { as: technician.authUserId }))).toBe(
      'VALIDATION_FAILED',
    );
    // The office's employee-edit route stays closed to a technician: the
    // self door opens no other.
    const call = await api.patch(
      `/employees/${colleague.employeeId}`,
      { full_name: 'ניסיון השתלטות' },
      { as: technician.authUserId },
    );
    expect([401, 403]).toContain(call.status);
  });
});

describe('POST /profile/password-reset', () => {
  it("sends the reset link to the caller's own address and to no other", async () => {
    const before = api.identity.resets.length;
    const result = expectData<{ sent: boolean }>(
      await api.post('/profile/password-reset', {}, { as: technician.authUserId }),
    );
    expect(result.sent).toBe(true);
    const sent = api.identity.resets.slice(before);
    expect(sent).toHaveLength(1);

    const { rows } = await pool.query<{ email: string }>(
      `select u.email from public.employees e join auth.users u on u.id = e.auth_user_id
        where e.id = $1`,
      [technician.employeeId],
    );
    expect(sent[0]?.email).toBe(rows[0]?.email);
  });
});
