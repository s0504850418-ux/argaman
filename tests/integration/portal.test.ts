import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import type { OwnerAttention, PortalDocument, VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate, businessLocalToInstant } from '@argaman/business-rules';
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
 * The customer portal's two endpoints (owner instruction, round 2a item 8,
 * 2026-09-29):
 *
 *   * `POST /portal/visits/:id/respond` — "אישור" or "שינוי מועד" on an
 *     upcoming visit; a change only seven days ahead or more, refused with
 *     the owner's own sentence; one answer per idempotency key; staff and
 *     other customers refused; a change request on the office's list, on the
 *     owner's "needs attention", and in their inbox.
 *   * `GET /portal/documents` — completed visits, and for the account owner
 *     charges and payments, newest first, paged without loss; nothing of
 *     another customer, and nothing of a branch a site employee cannot reach.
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
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };
let rivalOwner: { customerUserId: string; authUserId: string };

let siteA1: string;
let siteA2: string;
let siteB: string;
let planA1: string;
let planA2: string;
let planB: string;

const day = (offset: number): IsoDate => addDaysToIsoDate(today, offset);

interface ErrorBody {
  success: false;
  error: { code: string; message: string };
}

function errorOf(call: ApiCall): { code: string; message: string } {
  return (call.body as ErrorBody).error;
}

/** A visit the office cancelled: the table requires the instant it was cancelled. */
async function cancelledVisit(siteId: string, planId: string, date: IsoDate): Promise<string> {
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: date });
  await pool.query(
    `update public.visits set status = 'cancelled', cancelled_at = now(), cancelled_reason = 'בדיקה'
      where id = $1`,
    [visitId],
  );
  return visitId;
}

async function responsesOf(visitId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `select count(*)::text as count from public.visit_customer_responses where visit_id = $1`,
    [visitId],
  );
  return Number(rows[0]!.count);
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

  owner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');

  const customerA = await createCustomer(pool, 'Bakery');
  siteA1 = await createSite(pool, customerA, 'Bakery north');
  siteA2 = await createSite(pool, customerA, 'Bakery south');
  planA1 = await createSitePlan(pool, siteA1, owner.employeeId);
  planA2 = await createSitePlan(pool, siteA2, owner.employeeId);
  accountOwner = await createCustomerUser(pool, customerA, 'primary_account_owner', {
    fullName: 'דנה בעלת החשבון',
  });
  siteEmployee = await createCustomerUser(pool, customerA, 'site_employee', {
    siteIds: [siteA1],
    fullName: 'יוסי מהסניף',
  });

  const customerB = await createCustomer(pool, 'Deli');
  siteB = await createSite(pool, customerB, 'Deli branch');
  planB = await createSitePlan(pool, siteB, owner.employeeId);
  rivalOwner = await createCustomerUser(pool, customerB, 'primary_account_owner');
});

function respond(visitId: string, body: unknown, as: string, idempotencyKey?: string) {
  return api.post(`/portal/visits/${visitId}/respond`, body, {
    as,
    now: NOW,
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  });
}

// ---------------------------------------------------------------------------
// POST /portal/visits/:id/respond
// ---------------------------------------------------------------------------

describe('answering the next visit', () => {
  it('records a confirmation, audits it, and tells nobody', async () => {
    const visitId = await createVisit(pool, siteA1, planA1, { scheduledDate: day(20) });

    const answer = expectData<Record<string, unknown>>(
      await respond(visitId, { action: 'confirm' }, accountOwner.authUserId),
    );
    expect(answer).toMatchObject({
      visit_id: visitId,
      action: 'confirm',
      requested_date: null,
      note: null,
      responded_by_name: 'דנה בעלת החשבון',
    });
    expect(typeof answer['id']).toBe('string');
    expect(typeof answer['responded_at']).toBe('string');

    const audit = await pool.query<{ action: string; entity_id: string }>(
      `select action, entity_id from public.audit_log where action = 'visit.customer_responded'`,
    );
    expect(audit.rows).toEqual([{ action: 'visit.customer_responded', entity_id: visitId }]);

    const events = await pool.query(
      `select 1 from public.business_events where event_type = 'visit_change_requested'`,
    );
    expect(events.rows).toHaveLength(0);
  });

  it('accepts a change request a week or more ahead, and puts it in the office inbox', async () => {
    const visitId = await createVisit(pool, siteA1, planA1, { scheduledDate: day(20) });

    const call = await respond(
      visitId,
      { action: 'request_change', requested_date: day(25), note: 'סגורים לשיפוץ' },
      siteEmployee.authUserId,
    );
    expect(call.status).toBe(201);
    expect(expectData(call)).toMatchObject({
      action: 'request_change',
      requested_date: day(25),
      note: 'סגורים לשיפוץ',
      responded_by_name: 'יוסי מהסניף',
    });

    // The owner and the office, in-app; not the customer, not a technician.
    const deliveries = await pool.query<{ recipient_employee_id: string; title: string }>(
      `select d.recipient_employee_id, d.title
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where e.event_type = 'visit_change_requested'`,
    );
    expect(deliveries.rows.map((row) => row.recipient_employee_id).sort()).toEqual(
      [owner.employeeId, office.employeeId].sort(),
    );
    expect(deliveries.rows.every((row) => row.title === 'בקשה לשינוי מועד ביקור')).toBe(true);
  });

  it('draws the seven-day line exactly: seven days ahead is open, six is closed', async () => {
    const seven = await createVisit(pool, siteA1, planA1, { scheduledDate: day(7) });
    const six = await createVisit(pool, siteA1, planA1, { scheduledDate: day(6) });

    expect(
      (await respond(seven, { action: 'request_change' }, accountOwner.authUserId)).status,
    ).toBe(201);

    const refused = await respond(six, { action: 'request_change' }, accountOwner.authUserId);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toEqual({
      code: 'VISIT_CHANGE_WINDOW_CLOSED',
      message: 'לא ניתן לשנות ביקור בפחות משבוע — פנו למשרד',
    });
    expect(await responsesOf(six)).toBe(0);

    // Inside the week the visit may still be confirmed.
    expect((await respond(six, { action: 'confirm' }, accountOwner.authUserId)).status).toBe(201);
  });

  it('refuses a visit that is past, cancelled or done', async () => {
    const past = await createVisit(pool, siteA1, planA1, { scheduledDate: day(-2) });
    const cancelled = await cancelledVisit(siteA1, planA1, day(20));
    const completed = await createVisit(pool, siteA1, planA1, {
      scheduledDate: day(-1),
      status: 'completed',
    });

    for (const visitId of [past, cancelled, completed]) {
      const call = await respond(visitId, { action: 'confirm' }, accountOwner.authUserId);
      expect(call.status, visitId).toBe(409);
      expect(errorOf(call).code).toBe('INVALID_STATUS_TRANSITION');
      expect(await responsesOf(visitId)).toBe(0);
    }

    // Today's visit has not happened yet: it still takes an answer.
    const todays = await createVisit(pool, siteA1, planA1, { scheduledDate: today });
    expect((await respond(todays, { action: 'confirm' }, accountOwner.authUserId)).status).toBe(
      201,
    );
  });

  it('takes a requested date only in the future, and only with a change request', async () => {
    const visitId = await createVisit(pool, siteA1, planA1, { scheduledDate: day(20) });

    const pastDate = await respond(
      visitId,
      { action: 'request_change', requested_date: today },
      accountOwner.authUserId,
    );
    expect(pastDate.status).toBe(422);
    expect(errorOf(pastDate).code).toBe('VALIDATION_FAILED');

    const onConfirm = await respond(
      visitId,
      { action: 'confirm', requested_date: day(25) },
      accountOwner.authUserId,
    );
    expect(errorOf(onConfirm).code).toBe('VALIDATION_FAILED');

    const tooLong = await respond(
      visitId,
      { action: 'request_change', note: 'א'.repeat(1001) },
      accountOwner.authUserId,
    );
    expect(errorOf(tooLong).code).toBe('VALIDATION_FAILED');

    expect(await responsesOf(visitId)).toBe(0);
  });

  it('replays a retried answer instead of recording it twice', async () => {
    const visitId = await createVisit(pool, siteA1, planA1, { scheduledDate: day(20) });
    const key = randomUUID();
    const body = { action: 'request_change', requested_date: day(30) };

    const first = await respond(visitId, body, accountOwner.authUserId, key);
    const second = await respond(visitId, body, accountOwner.authUserId, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(expectData<{ id: string }>(second).id).toBe(expectData<{ id: string }>(first).id);
    expect(await responsesOf(visitId)).toBe(1);

    const events = await pool.query(
      `select 1 from public.business_events where event_type = 'visit_change_requested'`,
    );
    expect(events.rows).toHaveLength(1);
  });

  it('refuses staff, another customer, and a branch the site employee cannot reach', async () => {
    const visitA1 = await createVisit(pool, siteA1, planA1, { scheduledDate: day(20) });
    const visitA2 = await createVisit(pool, siteA2, planA2, { scheduledDate: day(20) });
    const visitB = await createVisit(pool, siteB, planB, { scheduledDate: day(20) });

    const staff = await respond(visitA1, { action: 'confirm' }, office.authUserId);
    expect(staff.status).toBe(403);
    expect(errorOf(staff).code).toBe('ROLE_NOT_PERMITTED');

    const management = await respond(visitA1, { action: 'confirm' }, owner.authUserId);
    expect(errorOf(management).code).toBe('ROLE_NOT_PERMITTED');

    const rival = await respond(visitA1, { action: 'confirm' }, rivalOwner.authUserId);
    expect(rival.status).toBe(403);
    expect(errorOf(rival).code).toBe('CROSS_TENANT_ACCESS_DENIED');

    const otherWay = await respond(visitB, { action: 'confirm' }, accountOwner.authUserId);
    expect(errorOf(otherWay).code).toBe('CROSS_TENANT_ACCESS_DENIED');

    const branch = await respond(visitA2, { action: 'confirm' }, siteEmployee.authUserId);
    expect(errorOf(branch).code).toBe('CROSS_TENANT_ACCESS_DENIED');

    for (const visitId of [visitA1, visitA2, visitB]) expect(await responsesOf(visitId)).toBe(0);
  });
});

describe('a change request in front of the office', () => {
  it('rides on every visit read as the latest answer', async () => {
    const visitId = await createVisit(pool, siteA1, planA1, { scheduledDate: day(20) });
    await respond(visitId, { action: 'confirm' }, accountOwner.authUserId);
    await respond(
      visitId,
      { action: 'request_change', note: 'עדיף שבוע אחרי' },
      siteEmployee.authUserId,
    );

    const detail = expectData<VisitSummary>(
      await api.get(`/visits/${visitId}`, { as: office.authUserId, now: NOW }),
    );
    expect(detail.customer_response).toMatchObject({
      action: 'request_change',
      note: 'עדיף שבוע אחרי',
      responded_by_name: 'יוסי מהסניף',
    });

    const list = expectData<{ items: VisitSummary[] }>(
      await api.get(`/visits?site_id=${siteA1}`, { as: accountOwner.authUserId, now: NOW }),
    );
    expect(list.items.find((visit) => visit.id === visitId)?.customer_response?.action).toBe(
      'request_change',
    );
  });

  it('lists the future visits whose latest answer asks to move them, and no others', async () => {
    const asked = await createVisit(pool, siteA1, planA1, { scheduledDate: day(20) });
    const confirmedAfter = await createVisit(pool, siteA1, planA1, { scheduledDate: day(21) });
    const confirmedOnly = await createVisit(pool, siteB, planB, { scheduledDate: day(22) });
    const unanswered = await createVisit(pool, siteA2, planA2, { scheduledDate: day(23) });

    await respond(asked, { action: 'request_change' }, accountOwner.authUserId);
    await respond(confirmedAfter, { action: 'request_change' }, accountOwner.authUserId);
    await respond(confirmedAfter, { action: 'confirm' }, accountOwner.authUserId);
    await respond(confirmedOnly, { action: 'confirm' }, rivalOwner.authUserId);

    const ids = async (query: string) =>
      expectData<{ items: VisitSummary[] }>(
        await api.get(`/visits?${query}`, { as: office.authUserId, now: NOW }),
      ).items.map((visit) => visit.id);

    expect(await ids('change_requested=true')).toEqual([asked]);
    // "false" is not "true": the filter stays off.
    expect(await ids(`change_requested=false&from=${day(20)}&to=${day(23)}`)).toEqual([
      asked,
      confirmedAfter,
      confirmedOnly,
      unanswered,
    ]);

    // Once the office cancels the visit, the request is settled.
    await api.post(`/visits/${asked}/cancel`, { reason: 'הועבר' }, { as: office.authUserId });
    expect(await ids('change_requested=true')).toEqual([]);
  });

  it("puts the request on the owner's needs-attention list", async () => {
    const visitId = await createVisit(pool, siteA1, planA1, { scheduledDate: day(20) });
    await respond(
      visitId,
      { action: 'request_change', requested_date: day(27), note: 'חג' },
      accountOwner.authUserId,
    );

    const summary = expectData<{ attention: OwnerAttention }>(
      await api.get('/business-summary', { as: owner.authUserId, now: NOW }),
    );
    expect(summary.attention.visit_change_requests).toMatchObject({
      count: 1,
      items: [
        {
          id: visitId,
          site_id: siteA1,
          site_name: 'Bakery north',
          scheduled_date: day(20),
          requested_date: day(27),
          note: 'חג',
          responded_by_name: 'דנה בעלת החשבון',
        },
      ],
    });

    await respond(visitId, { action: 'confirm' }, accountOwner.authUserId);
    const after = expectData<{ attention: OwnerAttention }>(
      await api.get('/business-summary', { as: owner.authUserId, now: NOW }),
    );
    expect(after.attention.visit_change_requests).toEqual({ count: 0, items: [] });
  });
});

// ---------------------------------------------------------------------------
// GET /portal/documents
// ---------------------------------------------------------------------------

describe('the documents list', () => {
  /** An instant at noon, Jerusalem, `offset` days from today. */
  const noon = (offset: number) => businessLocalToInstant(day(offset), 12, 0, 0).toISOString();

  async function charge(
    siteId: string,
    planId: string,
    input: { createdDay: number; period: string; paidDay?: number },
  ): Promise<{ chargeId: string; paymentId: string | null }> {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.charges
         (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description, status,
          paid_at, billing_period_start, billing_period_end, created_at)
       values ($1, 'plan_monthly', $2, 2400.00, 432.00, '{}'::jsonb, 'מנוי חודשי', $3, $4,
               $5::date, ($5::date + interval '1 month' - interval '1 day')::date, $6)
       returning id`,
      [
        siteId,
        planId,
        input.paidDay === undefined ? 'unpaid' : 'paid',
        input.paidDay === undefined ? null : noon(input.paidDay),
        input.period,
        noon(input.createdDay),
      ],
    );
    const chargeId = rows[0]!.id;
    if (input.paidDay === undefined) return { chargeId, paymentId: null };
    const payment = await pool.query<{ id: string }>(
      `insert into public.payments (charge_id, amount, method, recorded_by_employee_id, paid_at)
       values ($1, 2832.00, 'bank_transfer', $2, $3) returning id`,
      [chargeId, owner.employeeId, noon(input.paidDay)],
    );
    return { chargeId, paymentId: payment.rows[0]!.id };
  }

  async function documents(as: string, query = ''): Promise<PortalDocument[]> {
    return expectData<{ items: PortalDocument[] }>(
      await api.get(`/portal/documents${query}`, { as, now: NOW }),
    ).items;
  }

  let visitOld: string;
  let visitRecent: string;
  let visitBranch: string;
  let visitRival: string;
  let unpaid: string;
  let paid: { chargeId: string; paymentId: string | null };

  beforeEach(async () => {
    visitOld = await createVisit(pool, siteA1, planA1, {
      scheduledDate: day(-10),
      status: 'completed',
    });
    visitRecent = await createVisit(pool, siteA1, planA1, {
      scheduledDate: day(-3),
      status: 'completed',
    });
    visitBranch = await createVisit(pool, siteA2, planA2, {
      scheduledDate: day(-4),
      status: 'completed',
    });
    visitRival = await createVisit(pool, siteB, planB, {
      scheduledDate: day(-3),
      status: 'completed',
    });
    // Not documents: a visit that has not happened, and one cancelled.
    await createVisit(pool, siteA1, planA1, { scheduledDate: day(5) });
    await cancelledVisit(siteA1, planA1, day(-6));

    unpaid = (await charge(siteA1, planA1, { createdDay: -3, period: '2026-01-01' })).chargeId;
    paid = await charge(siteA1, planA1, { createdDay: -20, period: '2025-12-01', paidDay: -2 });
    await charge(siteB, planB, { createdDay: -3, period: '2026-01-01', paidDay: -1 });
  });

  it('gives the account owner visit reports, charges and payments, newest first', async () => {
    const items = await documents(accountOwner.authUserId);

    expect(items.map((item) => [item.kind, item.id, item.date])).toEqual([
      ['payment', paid.paymentId, day(-2)],
      // One day, two kinds: the order is fixed, a visit report before a charge.
      ['visit_report', visitRecent, day(-3)],
      ['charge', unpaid, day(-3)],
      ['visit_report', visitBranch, day(-4)],
      ['visit_report', visitOld, day(-10)],
      ['charge', paid.chargeId, day(-20)],
    ]);

    const payment = items[0]!;
    expect(payment).toMatchObject({
      site_id: siteA1,
      site_name: 'Bakery north',
      amount: '2832.00',
      charge_id: paid.chargeId,
      title: 'תשלום שהתקבל — מנוי חודשי',
    });
    // A charge's figure is its total with VAT, as the finance screens show it.
    expect(items[2]).toMatchObject({ amount: '2832.00', title: 'חיוב — מנוי חודשי' });
    expect(items[1]).toMatchObject({ title: 'דוח ביקור — Bakery north' });
    expect(items[1]).not.toHaveProperty('amount');
  });

  it('walks every page without losing or repeating a document', async () => {
    const all = await documents(accountOwner.authUserId);
    const walked: PortalDocument[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const call = await api.get(
        `/portal/documents?limit=2${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
        { as: accountOwner.authUserId, now: NOW },
      );
      const body = call.body as {
        data: { items: PortalDocument[] };
        meta: { next_cursor: string | null };
      };
      walked.push(...body.data.items);
      cursor = body.meta.next_cursor;
      pages += 1;
    } while (cursor !== null && pages < 10);

    expect(walked.map((item) => `${item.kind}:${item.id}`)).toEqual(
      all.map((item) => `${item.kind}:${item.id}`),
    );
    expect(pages).toBe(4);
  });

  it('gives a site employee the visit reports of their own branch only', async () => {
    const items = await documents(siteEmployee.authUserId);
    expect(items.map((item) => [item.kind, item.id])).toEqual([
      ['visit_report', visitRecent],
      ['visit_report', visitOld],
    ]);

    const branch = await api.get(`/portal/documents?site_id=${siteA2}`, {
      as: siteEmployee.authUserId,
      now: NOW,
    });
    expect(errorOf(branch).code).toBe('CROSS_TENANT_ACCESS_DENIED');
  });

  it('narrows to one site when asked', async () => {
    const items = await documents(accountOwner.authUserId, `?site_id=${siteA2}`);
    expect(items.map((item) => item.id)).toEqual([visitBranch]);
  });

  it("never shows one customer another's documents", async () => {
    const rival = await documents(rivalOwner.authUserId);
    expect(rival.map((item) => item.kind).sort()).toEqual(['charge', 'payment', 'visit_report']);
    expect(rival.every((item) => item.site_id === siteB)).toBe(true);
    expect(rival.map((item) => item.id)).toContain(visitRival);

    const mine = JSON.stringify(await documents(accountOwner.authUserId));
    expect(mine).not.toContain(visitRival);
    expect(mine).not.toContain(siteB);

    const across = await api.get(`/portal/documents?site_id=${siteA1}`, {
      as: rivalOwner.authUserId,
      now: NOW,
    });
    expect(errorOf(across).code).toBe('CROSS_TENANT_ACCESS_DENIED');
  });

  it('is refused to staff', async () => {
    for (const actor of [owner, office]) {
      const call = await api.get('/portal/documents', { as: actor.authUserId, now: NOW });
      expect(call.status).toBe(403);
      expect(errorOf(call).code).toBe('ROLE_NOT_PERMITTED');
    }
  });
});
