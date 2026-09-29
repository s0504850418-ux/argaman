import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import type { OwnerAttention, VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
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
 * "טופל" on a customer's change request (owner instruction, round 2b item 8,
 * 2026-09-29): `POST /visits/:id/change-request/resolve`.
 *
 * The customer's answers are frozen append-only, so the office's mark is its
 * own append-only fact (`visit_change_request_resolutions`), compared by time:
 * a request is resolved when a resolution is newer than the latest
 * request_change answer, and a newer answer stands open again. The cases below
 * hold the whole promise: who may mark (owner and office, nobody else), what
 * may be marked (only an open change request), where a resolved request stops
 * appearing (the owner's attention, the office's filter and board), what the
 * portal shows the customer, and that a retried click records one mark.
 *
 * Every call carries one fixed clock (`now`), so no case depends on the hour
 * the suite happens to run at.
 */

let pool: Pool;
let api: TestApi;

let NOW: Date;
let today: IsoDate;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

let siteId: string;
let planId: string;

const day = (offset: number): IsoDate => addDaysToIsoDate(today, offset);

interface ErrorBody {
  success: false;
  error: { code: string; message: string };
}

function errorOf(call: ApiCall): { code: string; message: string } {
  return (call.body as ErrorBody).error;
}

interface ResolutionRecord {
  id: string;
  visit_id: string;
  resolved_at: string;
  resolved_by_name: string;
  note: string | null;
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
  NOW = new Date();
  today = businessDate(NOW);

  owner = await createEmployee(pool, 'owner_admin', { fullName: 'הבעלים' });
  office = await createEmployee(pool, 'office_staff', { fullName: 'רות מהמשרד' });
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery north');
  planId = await createSitePlan(pool, siteId, owner.employeeId);
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner', {
    fullName: 'דנה בעלת החשבון',
  });
});

async function visitWithChangeRequest(): Promise<string> {
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: day(20) });
  const call = await api.post(
    `/portal/visits/${visitId}/respond`,
    { action: 'request_change', requested_date: day(27), note: 'סגורים לשיפוץ' },
    { as: accountOwner.authUserId, now: NOW },
  );
  expect(call.status).toBe(201);
  return visitId;
}

function resolve(visitId: string, body: unknown, as: string, idempotencyKey?: string) {
  return api.post(`/visits/${visitId}/change-request/resolve`, body, {
    as,
    now: NOW,
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  });
}

async function changeRequestedIds(as: string): Promise<string[]> {
  return expectData<{ items: VisitSummary[] }>(
    await api.get('/visits?change_requested=true', { as, now: NOW }),
  ).items.map((visit) => visit.id);
}

describe('marking a change request handled', () => {
  it('records who, when and the note, and audits it', async () => {
    const visitId = await visitWithChangeRequest();

    const call = await resolve(visitId, { note: 'תואם טלפונית מועד חדש' }, office.authUserId);
    expect(call.status).toBe(201);
    const record = expectData<ResolutionRecord>(call);
    expect(record).toMatchObject({
      visit_id: visitId,
      resolved_by_name: 'רות מהמשרד',
      note: 'תואם טלפונית מועד חדש',
    });
    expect(typeof record.id).toBe('string');
    expect(typeof record.resolved_at).toBe('string');

    const audit = await pool.query<{ entity_id: string }>(
      `select entity_id from public.audit_log where action = 'visit.change_request_resolved'`,
    );
    expect(audit.rows).toEqual([{ entity_id: visitId }]);
  });

  it('takes the visit off the change-requested filter, the board data and the owner attention', async () => {
    const waiting = await visitWithChangeRequest();
    const handled = await visitWithChangeRequest();

    await resolve(handled, {}, office.authUserId);

    // GET /visits?change_requested=true is the office board's and the
    // change-requests screen's one source: the handled visit leaves both.
    expect(await changeRequestedIds(office.authUserId)).toEqual([waiting]);

    const summary = expectData<{ attention: OwnerAttention }>(
      await api.get('/business-summary', { as: owner.authUserId, now: NOW }),
    );
    expect(summary.attention.visit_change_requests?.count).toBe(1);
    expect(summary.attention.visit_change_requests?.items.map((item) => item.id)).toEqual([
      waiting,
    ]);
  });

  it('shows the customer, and the staff, that the office handled the request', async () => {
    const visitId = await visitWithChangeRequest();
    await resolve(visitId, { note: 'נדחה בשבוע בתיאום' }, owner.authUserId);

    const customerRead = expectData<VisitSummary>(
      await api.get(`/visits/${visitId}`, { as: accountOwner.authUserId, now: NOW }),
    );
    expect(customerRead.customer_response).toMatchObject({
      action: 'request_change',
      resolution: {
        resolved_by_name: 'הבעלים',
        note: 'נדחה בשבוע בתיאום',
      },
    });

    const staffRead = expectData<VisitSummary>(
      await api.get(`/visits/${visitId}`, { as: office.authUserId, now: NOW }),
    );
    expect(staffRead.customer_response?.resolution?.resolved_by_name).toBe('הבעלים');
  });

  it('replays a retried mark instead of recording it twice', async () => {
    const visitId = await visitWithChangeRequest();
    const key = randomUUID();
    const body = { note: 'טופל' };

    const first = await resolve(visitId, body, office.authUserId, key);
    const second = await resolve(visitId, body, office.authUserId, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(expectData<ResolutionRecord>(second).id).toBe(expectData<ResolutionRecord>(first).id);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.visit_change_request_resolutions
        where visit_id = $1`,
      [visitId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });

  it('refuses when there is nothing open to resolve, in the office words', async () => {
    // Never asked at all.
    const unasked = await createVisit(pool, siteId, planId, { scheduledDate: day(20) });
    const nothing = await resolve(unasked, {}, office.authUserId);
    expect(nothing.status).toBe(409);
    expect(errorOf(nothing)).toEqual({
      code: 'INVALID_STATUS_TRANSITION',
      message: 'אין בביקור הזה בקשה פתוחה לשינוי מועד.',
    });

    // Confirmed since: the latest answer is not a change request.
    const confirmed = await visitWithChangeRequest();
    await api.post(
      `/portal/visits/${confirmed}/respond`,
      { action: 'confirm' },
      { as: accountOwner.authUserId, now: NOW },
    );
    expect((await resolve(confirmed, {}, office.authUserId)).status).toBe(409);

    // Already handled: marking twice is a refusal, not a second row.
    const handled = await visitWithChangeRequest();
    expect((await resolve(handled, {}, office.authUserId)).status).toBe(201);
    expect((await resolve(handled, {}, office.authUserId)).status).toBe(409);

    // A visit that does not exist is not confirmed to exist.
    const missing = await resolve(randomUUID(), {}, office.authUserId);
    expect(missing.status).toBe(404);
  });

  it('is the office and management alone: technician and customer are refused', async () => {
    const visitId = await visitWithChangeRequest();

    const fromTechnician = await resolve(visitId, {}, technician.authUserId);
    expect(fromTechnician.status).toBe(403);
    expect(errorOf(fromTechnician).code).toBe('ROLE_NOT_PERMITTED');

    const fromCustomer = await resolve(visitId, {}, accountOwner.authUserId);
    expect(fromCustomer.status).toBe(403);
    expect(errorOf(fromCustomer).code).toBe('ROLE_NOT_PERMITTED');

    const { rows } = await pool.query(
      `select 1 from public.visit_change_request_resolutions where visit_id = $1`,
      [visitId],
    );
    expect(rows).toHaveLength(0);
  });

  it('surfaces the visit again when a fresh request arrives after a resolution', async () => {
    const visitId = await visitWithChangeRequest();
    await resolve(visitId, {}, office.authUserId);
    expect(await changeRequestedIds(office.authUserId)).toEqual([]);

    // The customer asks again. The old mark answered the old request; the
    // new one is newer than it, so the visit is back on the lists, with no
    // stale resolution shown against the fresh answer.
    const again = await api.post(
      `/portal/visits/${visitId}/respond`,
      { action: 'request_change', note: 'שוב לא מסתדר' },
      { as: accountOwner.authUserId, now: NOW },
    );
    expect(again.status).toBe(201);

    expect(await changeRequestedIds(office.authUserId)).toEqual([visitId]);

    const read = expectData<VisitSummary>(
      await api.get(`/visits/${visitId}`, { as: office.authUserId, now: NOW }),
    );
    expect(read.customer_response?.note).toBe('שוב לא מסתדר');
    expect(read.customer_response?.resolution).toBeNull();

    const summary = expectData<{ attention: OwnerAttention }>(
      await api.get('/business-summary', { as: owner.authUserId, now: NOW }),
    );
    expect(summary.attention.visit_change_requests?.count).toBe(1);
  });
});
