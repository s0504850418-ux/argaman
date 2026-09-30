import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  addAfterPhoto,
  assignVisit,
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Closure evidence: a photo OR a note (owner decision 2026-09-30, round 2c
 * part ד.7).
 *
 * STATE_MACHINES.md section 1 as amended: closing a ticket as done requires
 * an "after" attachment record or a non-empty closing note. Both layers are
 * held here — the route (shared evaluator) and the database backstop, whose
 * trigger accepts the note only through the same transaction's
 * ticket_status_history row.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };

let siteId: string;
let visitId: string;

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
  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId, { status: 'in_progress' });
  await assignVisit(pool, visitId, technician.employeeId);
});

async function workedTicket(): Promise<string> {
  const ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'in_progress',
    createdByEmployeeId: officeStaff.employeeId,
    title: 'תיקון מדחס',
  });
  return ticketId;
}

async function close(ticketId: string, body: Record<string, unknown> = {}) {
  return api.patch(
    `/tickets/${ticketId}/status`,
    { status: 'done', ...body },
    { as: technician.authUserId },
  );
}

describe('at the route', () => {
  it('closes on a photo alone, as it always has', async () => {
    const ticketId = await workedTicket();
    await addAfterPhoto(pool, ticketId, technician.employeeId);

    const response = await close(ticketId);

    expect(response.status).toBe(200);
    expect(expectData<{ status: string }>(response).status).toBe('done');
  });

  it('closes on a note alone, and the note lands in the status history', async () => {
    const ticketId = await workedTicket();

    const response = await close(ticketId, { note: 'הוחלף קבל והמדחס חזר לעבודה' });

    expect(response.status).toBe(200);
    expect(expectData<{ status: string }>(response).status).toBe('done');

    const history = await pool.query<{ note: string | null }>(
      `select note from public.ticket_status_history
        where ticket_id = $1 and to_status = 'done'`,
      [ticketId],
    );
    expect(history.rows).toEqual([{ note: 'הוחלף קבל והמדחס חזר לעבודה' }]);
  });

  it('closes on a note alone from management as well — the web path (round 2d item 1.4)', async () => {
    // The web's closure actor: `tickets` (U status) is management's and the
    // field roles' — the office holds no status change at all.
    const ticketId = await workedTicket();

    const response = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'done', note: 'טופל בתיאום עם הסניף; אין תמונה' },
      { as: ownerAdmin.authUserId },
    );

    expect(response.status).toBe(200);
    expect(expectData<{ status: string }>(response).status).toBe('done');
  });

  it('refuses a close with neither, naming the evidence rule', async () => {
    const ticketId = await workedTicket();

    const response = await close(ticketId);

    expect(response.status).toBe(422);
    expect(errorCode(response)).toBe('TICKET_PHOTO_REQUIRED');
    const status = await pool.query<{ status: string }>(
      `select status::text as status from public.tickets where id = $1`,
      [ticketId],
    );
    expect(status.rows[0]!.status).toBe('in_progress');
  });

  it('does not count a whitespace note as evidence', async () => {
    const ticketId = await workedTicket();

    const response = await close(ticketId, { note: '   ' });

    expect(errorCode(response)).toBe('TICKET_PHOTO_REQUIRED');
  });
});

describe('at the database, bypassing the route', () => {
  async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const outcome = await work(client);
      await client.query('commit');
      return outcome;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  it('raises on a raw update to done with no evidence at all', async () => {
    const ticketId = await workedTicket();

    await expect(
      pool.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]),
    ).rejects.toThrow(/photo attachment or a non-empty closing note/);
  });

  it('accepts the note through the same transaction history row, as the route writes it', async () => {
    const ticketId = await workedTicket();

    await inTransaction(async (client) => {
      await client.query(
        `insert into public.ticket_status_history
           (ticket_id, from_status, to_status, changed_by_type, changed_by_employee_id, note)
         values ($1, 'in_progress', 'done', 'employee', $2, 'סוכם עם הלקוח, אין צורך בתמונה')`,
        [ticketId, technician.employeeId],
      );
      await client.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]);
    });

    const status = await pool.query<{ status: string }>(
      `select status::text as status from public.tickets where id = $1`,
      [ticketId],
    );
    expect(status.rows[0]!.status).toBe('done');
  });

  it('refuses a note from an earlier transaction: the evidence must accompany this closure', async () => {
    const ticketId = await workedTicket();
    // A history row with a done-note, committed on its own — a failed earlier
    // attempt, or a fabricated one. It excuses nothing later.
    await pool.query(
      `insert into public.ticket_status_history
         (ticket_id, from_status, to_status, changed_by_type, changed_by_employee_id, note)
       values ($1, 'in_progress', 'done', 'employee', $2, 'הערה מעסקה קודמת')`,
      [ticketId, technician.employeeId],
    );

    await expect(
      pool.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]),
    ).rejects.toThrow(/photo attachment or a non-empty closing note/);
  });

  it('still accepts the photo with no note, offline-style: the attachment record, not the upload', async () => {
    const ticketId = await workedTicket();
    await addAfterPhoto(pool, ticketId, technician.employeeId, 'pending');

    await pool.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]);

    const status = await pool.query<{ status: string }>(
      `select status::text as status from public.tickets where id = $1`,
      [ticketId],
    );
    expect(status.rows[0]!.status).toBe('done');
  });
});
