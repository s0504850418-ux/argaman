import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Where the reason for cancelling a visit is kept (F-02, 2026-09-24).
 *
 * It used to be accepted by the API and thrown away, while the screen said
 * it "is recorded for this screen only". It is now saved on the visit
 * (`visits.cancelled_reason`) and in the audit entry, returned to staff on the
 * visit, and not returned to the customer.
 */

let pool: Pool;
let api: TestApi;
let office: { employeeId: string; authUserId: string };
let owner: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let visitId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');
  const customerId = await createCustomer(pool, 'Bakery');
  const siteId = await createSite(pool, customerId, 'Branch');
  const planId = await createSitePlan(pool, siteId, owner.employeeId);
  const future = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: future });
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('cancelling a visit', () => {
  it('saves the reason on the visit and in the audit log', async () => {
    expectData(
      await api.post(
        `/visits/${visitId}/cancel`,
        { reason: 'הלקוח סגור לשיפוצים' },
        { as: office.authUserId },
      ),
    );

    const { rows } = await pool.query<{ reason: string | null; at: Date | null }>(
      `select cancelled_reason as reason, cancelled_at as at from public.visits where id = $1`,
      [visitId],
    );
    expect(rows[0]).toMatchObject({ reason: 'הלקוח סגור לשיפוצים' });
    expect(rows[0]!.at).not.toBeNull();

    const audit = await pool.query<{ reason: string | null }>(
      `select new_value->>'reason' as reason from public.audit_log
        where entity_id = $1 and action = 'visit.cancelled'`,
      [visitId],
    );
    expect(audit.rows[0]!.reason).toBe('הלקוח סגור לשיפוצים');
  });

  it('shows the reason to staff on the visit, and not to the customer', async () => {
    await api.post(`/visits/${visitId}/cancel`, { reason: 'כפילות' }, { as: office.authUserId });

    const staff = expectData<{ cancelled_reason?: string | null }>(
      await api.get(`/visits/${visitId}`, { as: owner.authUserId }),
    );
    expect(staff.cancelled_reason).toBe('כפילות');

    const customer = expectData<Record<string, unknown>>(
      await api.get(`/visits/${visitId}`, { as: accountOwner.authUserId }),
    );
    expect(customer).not.toHaveProperty('cancelled_reason');
    expect(customer['status']).toBe('cancelled');
  });

  it('keeps an empty reason as nothing rather than inventing one', async () => {
    await api.post(`/visits/${visitId}/cancel`, {}, { as: office.authUserId });
    const { rows } = await pool.query<{ reason: string | null }>(
      `select cancelled_reason as reason from public.visits where id = $1`,
      [visitId],
    );
    expect(rows[0]!.reason).toBeNull();
  });
});
