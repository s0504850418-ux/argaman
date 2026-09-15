import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  ApiClientError,
  listOfflineReconciliation,
  resolveOfflineReconciliation,
  submitOfflineReconciliation,
} from '@argaman/api-client';
import type { OfflineReconciliationItemInput } from '@argaman/api-client';

import { createTestApi } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createAuthUser,
  createCustomer,
  createCustomerUser,
  createEmployee,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The office reconciliation queue OFFLINE_SYNC_SPEC.md §7 names (QA M5), as
 * the API enforces it: who may hand work over, who may read and resolve it,
 * that a hand-over retried is one hand-over, and that a resolution is recorded
 * once, with a note, and audited.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let disabledTechnician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

function item(
  overrides: Partial<OfflineReconciliationItemInput> = {},
): OfflineReconciliationItemInput {
  return {
    kind: 'change',
    client_change_id: randomUUID(),
    entity: 'ticket',
    entity_id: randomUUID(),
    payload: { operation: { kind: 'ticket_status', status: 'done' }, localBaseVersion: 3 },
    client_timestamp: '2026-09-10T08:00:00.000Z',
    last_error: 'החיבור למערכת פג.',
    ...overrides,
  };
}

async function refused(work: Promise<unknown>): Promise<ApiClientError> {
  const thrown = await work.then(
    () => null,
    (error: unknown) => error,
  );
  expect(thrown).toBeInstanceOf(ApiClientError);
  return thrown as ApiClientError;
}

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
  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי מקבל' });
  disabledTechnician = await createEmployee(pool, 'technician', {
    fullName: 'טכנאי מושבת',
    status: 'disabled',
  });
  accountOwner = await createCustomerUser(
    pool,
    await createCustomer(pool, 'Bakery'),
    'primary_account_owner',
  );
});

describe('handing work over', () => {
  it('is open to every staff role, and answers with counts only', async () => {
    for (const who of [technician, senior, officeStaff, ownerAdmin]) {
      const receipt = await submitOfflineReconciliation(api.client(who.authUserId), {
        original_auth_user_id: disabledTechnician.authUserId,
        items: [item()],
      });
      expect(receipt).toEqual({ received: 1, already_received: 0 });
    }
  });

  it('refuses a customer and an unauthenticated caller', async () => {
    const body = { original_auth_user_id: disabledTechnician.authUserId, items: [item()] };
    expect(
      (await refused(submitOfflineReconciliation(api.client(accountOwner.authUserId), body)))
        .status,
    ).toBe(403);
    expect((await refused(submitOfflineReconciliation(api.client(null), body))).code).toBe(
      'UNAUTHENTICATED',
    );
  });

  it('is one hand-over however often it is retried', async () => {
    const items = [item(), item({ kind: 'photo', entity: 'ticket_attachment' })];
    const client = api.client(technician.authUserId);
    const body = { original_auth_user_id: disabledTechnician.authUserId, items };

    expect(await submitOfflineReconciliation(client, body)).toEqual({
      received: 2,
      already_received: 0,
    });
    expect(await submitOfflineReconciliation(client, body)).toEqual({
      received: 0,
      already_received: 2,
    });

    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.offline_reconciliation_items`,
    );
    expect(rows[0]!.n).toBe(2);
  });

  it('names whose work it was when the identity still resolves, and keeps the id when it does not', async () => {
    const orphanAuthUser = await createAuthUser(pool);
    const client = api.client(technician.authUserId);
    await submitOfflineReconciliation(client, {
      original_auth_user_id: disabledTechnician.authUserId,
      items: [item()],
    });
    await submitOfflineReconciliation(client, {
      original_auth_user_id: orphanAuthUser,
      items: [item()],
    });

    const queue = await listOfflineReconciliation(api.client(officeStaff.authUserId));
    const byOwner = new Map(queue.items.map((entry) => [entry.original_auth_user_id, entry]));
    expect(byOwner.get(disabledTechnician.authUserId)?.original_employee_name).toBe('טכנאי מושבת');
    expect(byOwner.get(orphanAuthUser)?.original_employee_id).toBeNull();
    expect(byOwner.get(orphanAuthUser)?.submitted_by_name).toBe('טכנאי מקבל');
  });

  it('refuses a malformed hand-over before writing anything', async () => {
    const client = api.client(technician.authUserId);
    for (const body of [
      { original_auth_user_id: 'not-a-uuid', items: [item()] },
      { original_auth_user_id: disabledTechnician.authUserId, items: [] },
      {
        original_auth_user_id: disabledTechnician.authUserId,
        items: [item({ client_change_id: 'x' })],
      },
    ]) {
      expect((await refused(submitOfflineReconciliation(client, body))).code).toBe(
        'VALIDATION_FAILED',
      );
    }
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.offline_reconciliation_items`,
    );
    expect(rows[0]!.n).toBe(0);
  });
});

describe('the office queue', () => {
  async function queued(): Promise<string> {
    await submitOfflineReconciliation(api.client(technician.authUserId), {
      original_auth_user_id: disabledTechnician.authUserId,
      items: [item()],
    });
    const queue = await listOfflineReconciliation(api.client(ownerAdmin.authUserId), {
      status: 'pending',
    });
    return queue.items[0]!.id;
  }

  it('is read by the office and management, and by nobody who handed work over', async () => {
    await queued();
    for (const who of [officeStaff, ownerAdmin]) {
      expect((await listOfflineReconciliation(api.client(who.authUserId))).items).toHaveLength(1);
    }
    for (const who of [technician, senior]) {
      expect((await refused(listOfflineReconciliation(api.client(who.authUserId)))).status).toBe(
        403,
      );
    }
    expect(
      (await refused(listOfflineReconciliation(api.client(accountOwner.authUserId)))).status,
    ).toBe(403);
  });

  it('records what the office did, once, with a note, in the audit log', async () => {
    const id = await queued();

    const resolved = await resolveOfflineReconciliation(api.client(officeStaff.authUserId), id, {
      outcome: 'applied_manually',
      note: 'סטטוס עודכן ידנית בקריאה',
    });
    expect(resolved).toMatchObject({
      status: 'applied_manually',
      resolution_note: 'סטטוס עודכן ידנית בקריאה',
      resolved_by_employee_id: officeStaff.employeeId,
    });
    expect(resolved.resolved_at).not.toBeNull();

    const again = await refused(
      resolveOfflineReconciliation(api.client(ownerAdmin.authUserId), id, {
        outcome: 'dismissed',
        note: 'ניסיון שני',
      }),
    );
    expect(again.code).toBe('INVALID_STATUS_TRANSITION');

    const { rows } = await pool.query<{ action: string }>(
      `select action from public.audit_log where action like 'offline_work.%' order by occurred_at`,
    );
    expect(rows.map((row) => row.action)).toEqual([
      'offline_work.submitted',
      'offline_work.resolved',
    ]);

    expect(
      (await listOfflineReconciliation(api.client(ownerAdmin.authUserId), { status: 'pending' }))
        .items,
    ).toEqual([]);
  });

  it('requires the note, and refuses a technician resolving anything', async () => {
    const id = await queued();
    expect(
      (
        await refused(
          resolveOfflineReconciliation(api.client(officeStaff.authUserId), id, {
            outcome: 'dismissed',
            note: '   ',
          }),
        )
      ).code,
    ).toBe('VALIDATION_FAILED');
    expect(
      (
        await refused(
          resolveOfflineReconciliation(api.client(technician.authUserId), id, {
            outcome: 'dismissed',
            note: 'לא שלי',
          }),
        )
      ).status,
    ).toBe(403);
  });

  it('answers not found for an item that does not exist', async () => {
    const error = await refused(
      resolveOfflineReconciliation(api.client(officeStaff.authUserId), randomUUID(), {
        outcome: 'dismissed',
        note: 'אין כזה',
      }),
    );
    expect(error.code).toBe('NOT_FOUND');
  });
});
