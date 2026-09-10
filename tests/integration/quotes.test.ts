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
  createSite,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Quotes.
 *
 * Every case here turns on the same two sentences of STATE_MACHINES.md §5:
 * the deal is closed outside the system and merely recorded, and a
 * non-standard price needs management approval *before* it can be recorded as
 * closed. So there is nothing here about sending a quote, nothing about a
 * customer accepting one, and a great deal about who may write which figure.
 *
 * The permission cases are the API half of PERMISSION_MATRIX.md's four quote
 * rows. The matrix-driven unit suite already proves the table is enforced;
 * these prove the endpoints ask it the right question — in particular that
 * recording an outcome asks under the row the quote was opened with, and that
 * office_staff, who may write a non-standard price, may not sanction it.
 */

interface QuoteRecord {
  id: string;
  site_id: string;
  site_name: string;
  source: string;
  description: string;
  is_standard: boolean;
  management_approved_by: string | null;
  management_approved_at: string | null;
  closed_outside_system: boolean;
  closed_by_employee_id: string | null;
  closed_at: string | null;
  outcome: string;
  agreed_price: string | null;
  created_by_employee_id: string;
  created_at: string;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };
let rivalOwner: { customerUserId: string; authUserId: string };

let siteId: string;
let rivalSiteId: string;

async function openQuote(
  as: string,
  overrides: Record<string, unknown> = {},
): Promise<QuoteRecord> {
  const response = await api.post(
    '/quotes',
    {
      site_id: siteId,
      source: 'technician_identified',
      description: 'החלפת מנוע למקרר התצוגה',
      is_standard: true,
      ...overrides,
    },
    { as },
  );
  return expectData<QuoteRecord>(response);
}

/** A non-standard quote, approved by management, ready to be closed. */
async function approvedNonStandardQuote(): Promise<QuoteRecord> {
  const quote = await openQuote(officeStaff.authUserId, { is_standard: false });
  const response = await api.post(
    `/quotes/${quote.id}/approve`,
    { note: 'מחיר מיוחד ללקוח ותיק' },
    { as: ownerAdmin.authUserId },
  );
  return expectData<QuoteRecord>(response);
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
  officeStaff = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });

  const rivalCustomerId = await createCustomer(pool, 'Deli');
  rivalSiteId = await createSite(pool, rivalCustomerId, 'Deli branch');
  rivalOwner = await createCustomerUser(pool, rivalCustomerId, 'primary_account_owner');
});

describe('opening one', () => {
  it('starts pending, with nobody having closed anything', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    expect(quote.outcome).toBe('pending');
    expect(quote.closed_by_employee_id).toBeNull();
    expect(quote.closed_at).toBeNull();
    expect(quote.created_by_employee_id).toBe(officeStaff.employeeId);
    // The deal happens on the telephone; the system only ever records it.
    expect(quote.closed_outside_system).toBe(true);
  });

  it('records a non-standard one without an approval on it', async () => {
    const quote = await openQuote(officeStaff.authUserId, { is_standard: false });

    // Writing the price and sanctioning it are two acts, and this is the
    // first one only.
    expect(quote.is_standard).toBe(false);
    expect(quote.management_approved_by).toBeNull();
  });

  it('keeps the price when one is known already', async () => {
    const quote = await openQuote(ownerAdmin.authUserId, { agreed_price: '1450.00' });

    expect(quote.agreed_price).toBe('1450.00');
  });

  it('writes the creation to the audit log', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const { rows } = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1`,
      [quote.id],
    );
    expect(rows.map((row) => row.action)).toEqual(['quote.created']);
  });

  it('refuses a technician, who may not quote at all', async () => {
    const response = await api.post(
      '/quotes',
      { site_id: siteId, source: 'technician_identified', description: 'החלפת מנוע' },
      { as: technician.authUserId },
    );

    // A technician identifies work needing a quote; the office writes it.
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuses a senior technician too', async () => {
    const response = await api.post(
      '/quotes',
      { site_id: siteId, source: 'technician_identified', description: 'החלפת מנוע' },
      { as: senior.authUserId },
    );

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuses the customer, who has no quote row at all', async () => {
    for (const as of [accountOwner.authUserId, siteEmployee.authUserId]) {
      const response = await api.post(
        '/quotes',
        { site_id: siteId, source: 'customer_requested', description: 'החלפת מנוע' },
        { as },
      );

      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('refuses a site that does not exist', async () => {
    const response = await api.post(
      '/quotes',
      { site_id: randomUUID(), source: 'customer_requested', description: 'החלפת מנוע' },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });

  it('refuses a blank description', async () => {
    const response = await api.post(
      '/quotes',
      { site_id: siteId, source: 'customer_requested', description: '   ' },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a negative price', async () => {
    const response = await api.post(
      '/quotes',
      {
        site_id: siteId,
        source: 'customer_requested',
        description: 'החלפת מנוע',
        agreed_price: '-10.00',
      },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('needs an idempotency key', async () => {
    const response = await api.post(
      '/quotes',
      { site_id: siteId, source: 'customer_requested', description: 'החלפת מנוע' },
      { as: officeStaff.authUserId, idempotencyKey: null },
    );

    expect(errorCode(response)).toBe('MISSING_IDEMPOTENCY_KEY');
  });

  it('replays a retried request instead of opening a second quote', async () => {
    const key = randomUUID();
    const body = {
      site_id: siteId,
      source: 'customer_requested',
      description: 'החלפת מנוע',
    };

    const first = await api.post('/quotes', body, {
      as: officeStaff.authUserId,
      idempotencyKey: key,
    });
    const second = await api.post('/quotes', body, {
      as: officeStaff.authUserId,
      idempotencyKey: key,
    });

    expect(expectData<QuoteRecord>(second).id).toBe(expectData<QuoteRecord>(first).id);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.quotes where site_id = $1`,
      [siteId],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });
});

describe('management approval', () => {
  it('is management alone, not the office that wrote the price', async () => {
    const quote = await openQuote(officeStaff.authUserId, { is_standard: false });

    const response = await api.post(
      `/quotes/${quote.id}/approve`,
      {},
      {
        as: officeStaff.authUserId,
      },
    );

    // The whole reason the matrix splits create from approve.
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('records who approved it and when', async () => {
    const approved = await approvedNonStandardQuote();

    expect(approved.management_approved_by).toBe(ownerAdmin.employeeId);
    expect(approved.management_approved_at).not.toBeNull();
    // Approving a price is not closing a deal.
    expect(approved.outcome).toBe('pending');
  });

  it('writes the approval to the audit log', async () => {
    const approved = await approvedNonStandardQuote();

    const { rows } = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1 order by occurred_at`,
      [approved.id],
    );
    expect(rows.map((row) => row.action)).toEqual(['quote.created', 'quote.approved']);
  });

  it('refuses a standard quote, which has nothing to sanction', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const response = await api.post(
      `/quotes/${quote.id}/approve`,
      {},
      {
        as: ownerAdmin.authUserId,
      },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a quote whose outcome is already recorded', async () => {
    const approved = await approvedNonStandardQuote();
    await api.post(
      `/quotes/${approved.id}/record-outcome`,
      { outcome: 'declined' },
      { as: ownerAdmin.authUserId },
    );

    const response = await api.post(
      `/quotes/${approved.id}/approve`,
      {},
      {
        as: ownerAdmin.authUserId,
      },
    );

    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('keeps the first approver when the request is retried', async () => {
    const quote = await openQuote(officeStaff.authUserId, { is_standard: false });
    const key = randomUUID();

    await api.post(
      `/quotes/${quote.id}/approve`,
      {},
      {
        as: ownerAdmin.authUserId,
        idempotencyKey: key,
      },
    );
    const replay = await api.post(
      `/quotes/${quote.id}/approve`,
      {},
      {
        as: ownerAdmin.authUserId,
        idempotencyKey: key,
      },
    );

    expect(expectData<QuoteRecord>(replay).management_approved_by).toBe(ownerAdmin.employeeId);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.audit_log
        where entity_id = $1 and action = 'quote.approved'`,
      [quote.id],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });

  it('refuses a quote that does not exist', async () => {
    const response = await api.post(
      `/quotes/${randomUUID()}/approve`,
      {},
      {
        as: ownerAdmin.authUserId,
      },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });
});

describe('recording the outcome', () => {
  it('accepts a standard quote at the price agreed on the telephone', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted', agreed_price: '980.00' },
      { as: officeStaff.authUserId },
    );

    const recorded = expectData<QuoteRecord>(response);
    expect(recorded.outcome).toBe('accepted');
    expect(recorded.agreed_price).toBe('980.00');
    expect(recorded.closed_by_employee_id).toBe(officeStaff.employeeId);
    expect(recorded.closed_at).not.toBeNull();
  });

  it('declines without needing a price', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'declined', note: 'הלקוח בחר לדחות' },
      { as: officeStaff.authUserId },
    );

    const recorded = expectData<QuoteRecord>(response);
    expect(recorded.outcome).toBe('declined');
    expect(recorded.agreed_price).toBeNull();
  });

  it('refuses to accept a quote with no figure on it', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted' },
      { as: officeStaff.authUserId },
    );

    // An accepted quote with no price is one the billing run could never turn
    // into a charge.
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('keeps the price recorded at creation when the closing call carries none', async () => {
    const quote = await openQuote(officeStaff.authUserId, { agreed_price: '1450.00' });

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted' },
      { as: officeStaff.authUserId },
    );

    expect(expectData<QuoteRecord>(response).agreed_price).toBe('1450.00');
  });

  it('refuses a non-standard price nobody senior approved', async () => {
    const quote = await openQuote(officeStaff.authUserId, { is_standard: false });

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted', agreed_price: '2400.00' },
      { as: officeStaff.authUserId },
    );

    // §5 says the approval precedes the deal rather than ratifying it.
    expect(errorCode(response)).toBe('QUOTE_REQUIRES_MANAGEMENT_APPROVAL');
  });

  it('allows the same quote once management has approved it', async () => {
    const approved = await approvedNonStandardQuote();

    const response = await api.post(
      `/quotes/${approved.id}/record-outcome`,
      { outcome: 'accepted', agreed_price: '2400.00' },
      { as: officeStaff.authUserId },
    );

    expect(expectData<QuoteRecord>(response).outcome).toBe('accepted');
  });

  it('refuses to record a second outcome over the first', async () => {
    const quote = await openQuote(officeStaff.authUserId);
    await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'declined' },
      { as: officeStaff.authUserId },
    );

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted', agreed_price: '980.00' },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('refuses an outcome the machine does not have', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'pending' },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a technician, who never records what the office agreed', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted', agreed_price: '980.00' },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuses the customer, who closed the deal but does not record it', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const response = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted', agreed_price: '980.00' },
      { as: accountOwner.authUserId },
    );

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('writes the outcome to the audit log and raises the business event', async () => {
    const quote = await openQuote(officeStaff.authUserId);
    await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted', agreed_price: '980.00' },
      { as: officeStaff.authUserId },
    );

    const audit = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1 order by occurred_at`,
      [quote.id],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['quote.created', 'quote.recorded']);

    const events = await pool.query<{ event_type: string; site_id: string }>(
      `select event_type, site_id from public.business_events where related_entity_id = $1`,
      [quote.id],
    );
    expect(events.rows).toEqual([{ event_type: 'quote_recorded', site_id: siteId }]);
  });

  it('records one outcome when the request is retried', async () => {
    const quote = await openQuote(officeStaff.authUserId);
    const key = randomUUID();
    const body = { outcome: 'accepted', agreed_price: '980.00' };

    const first = await api.post(`/quotes/${quote.id}/record-outcome`, body, {
      as: officeStaff.authUserId,
      idempotencyKey: key,
    });
    const second = await api.post(`/quotes/${quote.id}/record-outcome`, body, {
      as: officeStaff.authUserId,
      idempotencyKey: key,
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.business_events
        where related_entity_id = $1`,
      [quote.id],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });
});

describe('reading them', () => {
  it('lists the site each quote belongs to', async () => {
    await openQuote(officeStaff.authUserId);

    const response = await api.get('/quotes', { as: officeStaff.authUserId });
    const { items } = expectData<{ items: QuoteRecord[] }>(response);

    expect(items).toHaveLength(1);
    expect(items[0]!.site_name).toBe('Bakery branch');
  });

  it('narrows to one site', async () => {
    await openQuote(officeStaff.authUserId);
    await openQuote(officeStaff.authUserId, { site_id: rivalSiteId });

    const response = await api.get(`/quotes?site_id=${siteId}`, { as: ownerAdmin.authUserId });
    const { items } = expectData<{ items: QuoteRecord[] }>(response);

    expect(items.map((item) => item.site_id)).toEqual([siteId]);
  });

  it('narrows to the ones still open', async () => {
    const closed = await openQuote(officeStaff.authUserId);
    await api.post(
      `/quotes/${closed.id}/record-outcome`,
      { outcome: 'declined' },
      { as: officeStaff.authUserId },
    );
    const open = await openQuote(officeStaff.authUserId, { description: 'עוד עבודה' });

    const response = await api.get('/quotes?pending_only=true', { as: officeStaff.authUserId });
    const { items } = expectData<{ items: QuoteRecord[] }>(response);

    expect(items.map((item) => item.id)).toEqual([open.id]);
  });

  it('narrows to an outcome', async () => {
    const accepted = await openQuote(officeStaff.authUserId);
    await api.post(
      `/quotes/${accepted.id}/record-outcome`,
      { outcome: 'accepted', agreed_price: '980.00' },
      { as: officeStaff.authUserId },
    );
    await openQuote(officeStaff.authUserId, { description: 'עוד עבודה' });

    const response = await api.get('/quotes?outcome=accepted', { as: ownerAdmin.authUserId });
    const { items } = expectData<{ items: QuoteRecord[] }>(response);

    expect(items.map((item) => item.id)).toEqual([accepted.id]);
  });

  it('returns one by id', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    const response = await api.get(`/quotes/${quote.id}`, { as: ownerAdmin.authUserId });

    expect(expectData<QuoteRecord>(response).id).toBe(quote.id);
  });

  it('says not found for one that does not exist', async () => {
    const response = await api.get(`/quotes/${randomUUID()}`, { as: ownerAdmin.authUserId });

    expect(errorCode(response)).toBe('NOT_FOUND');
  });

  it('is closed to technicians', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    for (const as of [technician.authUserId, senior.authUserId]) {
      expect(errorCode(await api.get('/quotes', { as }))).toBe('ROLE_NOT_PERMITTED');
      expect(errorCode(await api.get(`/quotes/${quote.id}`, { as }))).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('is closed to customers, including the one the quote is for', async () => {
    const quote = await openQuote(officeStaff.authUserId);

    for (const as of [accountOwner.authUserId, siteEmployee.authUserId, rivalOwner.authUserId]) {
      expect(errorCode(await api.get('/quotes', { as }))).toBe('ROLE_NOT_PERMITTED');
      expect(errorCode(await api.get(`/quotes/${quote.id}`, { as }))).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('is closed to an unauthenticated caller', async () => {
    const response = await api.get('/quotes', { as: null });

    expect(response.status).toBe(401);
  });
});
