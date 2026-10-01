import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Display mode — "הצגה כ…" (finding 20, owner approval 2026-10-01).
 *
 * The owner's one account walks the system as another user. The credential
 * never changes — it is the owner's own verified session — and every
 * request carrying the display header is re-checked against the DISPLAYED
 * user's permissions, so what a technician may not do is refused in display
 * mode too. A forged header from anyone else is refused outright; entering,
 * leaving and every audited act inside carry the owner's name, marked in
 * his approved words. Production is read-only in the mode, except a
 * demonstration customer's user; device registration is blocked everywhere.
 */

interface Me {
  actor_type: string;
  id: string;
  role: string;
  full_name: string;
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

const asTechnician = `employee:` as const;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי מוצג' });
  office = await createEmployee(pool, 'office_staff');
  const customerId = await createCustomer(pool, 'Bakery');
  await createSite(pool, customerId, 'Bakery branch');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('the server answers as the displayed user', () => {
  it('start names the header; /me under it is the technician; permissions are the technician’s', async () => {
    const grant = expectData<{
      header: string;
      value: string;
      displayed_user: { full_name: string };
    }>(
      await api.post(
        '/impersonation/start',
        { user_type: 'employee', user_id: technician.employeeId },
        { as: owner.authUserId },
      ),
    );
    expect(grant.header).toBe('X-Display-As');
    expect(grant.value).toBe(`${asTechnician}${technician.employeeId}`);

    const me = expectData<Me>(
      await api.get('/me', { as: owner.authUserId, displayAs: grant.value }),
    );
    expect(me).toMatchObject({
      actor_type: 'employee',
      id: technician.employeeId,
      role: 'technician',
    });

    // The displayed technician is refused what a technician is refused —
    // the owner's own salaries screen included.
    expect(
      errorCode(await api.get('/salaries', { as: owner.authUserId, displayAs: grant.value })),
    ).toBe('ROLE_NOT_PERMITTED');
    // And without the header the same caller is the owner again.
    expect((await api.get('/salaries', { as: owner.authUserId })).status).toBe(200);
  });

  it('displays a customer user as well, portal-side identity included', async () => {
    const me = expectData<Me>(
      await api.get('/me', {
        as: owner.authUserId,
        displayAs: `customer_user:${accountOwner.customerUserId}`,
      }),
    );
    expect(me.actor_type).toBe('customer_user');
  });
});

describe('a forged header', () => {
  it('is refused for every caller who is not the owner, in words', async () => {
    const header = `employee:${office.employeeId}`;
    for (const who of [technician.authUserId, office.authUserId, accountOwner.authUserId]) {
      const refused = await api.get('/me', { as: who, displayAs: header });
      expect(errorCode(refused)).toBe('FORBIDDEN');
    }
    // Entering through the endpoint is refused by the matrix row too.
    expect(
      errorCode(
        await api.post(
          '/impersonation/start',
          { user_type: 'employee', user_id: technician.employeeId },
          { as: office.authUserId },
        ),
      ),
    ).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuses a malformed header and an inactive target', async () => {
    expect(errorCode(await api.get('/me', { as: owner.authUserId, displayAs: 'nonsense' }))).toBe(
      'VALIDATION_FAILED',
    );
    await pool.query(`update public.employees set status = 'disabled' where id = $1`, [
      technician.employeeId,
    ]);
    expect(
      errorCode(
        await api.get('/me', {
          as: owner.authUserId,
          displayAs: `employee:${technician.employeeId}`,
        }),
      ),
    ).toBe('NOT_FOUND');
  });
});

describe('the audit trail carries the owner, never the mask alone', () => {
  it('enter, an act inside, and exit are all written with the owner as the actor', async () => {
    const value = `employee:${technician.employeeId}`;
    await api.post(
      '/impersonation/start',
      { user_type: 'employee', user_id: technician.employeeId },
      { as: owner.authUserId },
    );

    // An audited act inside the mode: the displayed technician edits their
    // own profile (own_profile is the technician's right, so it passes).
    await api.patch(
      '/profile',
      { full_name: 'טכנאי ששמו שונה' },
      { as: owner.authUserId, displayAs: value },
    );

    await api.post(
      '/impersonation/stop',
      { user_type: 'employee', user_id: technician.employeeId },
      { as: owner.authUserId, displayAs: value },
    );

    const rows = await pool.query<{
      action: string;
      actor_employee_id: string | null;
      new_value: Record<string, unknown> | null;
    }>(
      `select action, actor_employee_id, new_value from public.audit_log
        where action in ('impersonation.started', 'impersonation.ended', 'employee.updated')
        order by created_at`,
    );
    expect(rows.rows.map((row) => row.action)).toEqual([
      'impersonation.started',
      'employee.updated',
      'impersonation.ended',
    ]);
    for (const row of rows.rows) {
      expect(row.actor_employee_id, row.action).toBe(owner.employeeId);
    }
    const acted = rows.rows[1]!;
    expect(String(acted.new_value?.['display_mode'])).toContain('בוצע על ידי הבעלים במצב הצגה כ-');
  });
});

describe('the boundaries', () => {
  it('device registration is blocked in display mode, in words', async () => {
    const refused = await api.post(
      '/device-tokens',
      { platform: 'android', token: 'x' },
      { as: owner.authUserId, displayAs: `employee:${technician.employeeId}` },
    );
    expect(errorCode(refused)).toBe('FORBIDDEN');
    expect(JSON.stringify(refused.body)).toContain('אינה זמינה במצב הצגה');
  });

  it('production is read-only in the mode — except a demonstration customer’s user', async () => {
    const production = createTestApi(pool, { environment: 'production' });

    const value = `employee:${technician.employeeId}`;
    // Reading is open; writing is refused in words.
    expect((await production.get('/me', { as: owner.authUserId, displayAs: value })).status).toBe(
      200,
    );
    const refused = await production.patch(
      '/profile',
      { full_name: 'ניסיון כתיבה' },
      { as: owner.authUserId, displayAs: value },
    );
    expect(errorCode(refused)).toBe('FORBIDDEN');
    expect(JSON.stringify(refused.body)).toContain('לקריאה בלבד');

    // The owner himself, header off, still writes.
    expect(
      (await production.patch('/profile', { full_name: 'הבעלים עצמו' }, { as: owner.authUserId }))
        .status,
    ).toBe(200);

    // A demonstration customer's user is the sanctioned exception.
    const demoCustomerId = await createCustomer(pool, 'Demo bakery');
    await pool.query(`update public.customers set is_demo = true where id = $1`, [demoCustomerId]);
    const demoUser = await createCustomerUser(pool, demoCustomerId, 'primary_account_owner');
    const allowed = await production.patch(
      '/profile',
      { full_name: 'משתמש הדגמה' },
      { as: owner.authUserId, displayAs: `customer_user:${demoUser.customerUserId}` },
    );
    expect(allowed.status).toBe(200);
  });
});
