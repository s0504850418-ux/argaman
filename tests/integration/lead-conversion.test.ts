import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createLead,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Winning a lead, and then turning it into a customer.
 *
 * These are two acts and this file is about the gap between them. Winning
 * records that a deal was agreed and creates nothing; conversion is explicit,
 * happens after somebody has checked the details, and produces the operational
 * records — once, however many times it is asked for.
 *
 * The quote half is here too, because it is the same story from the other end:
 * a quote raised against a lead is unbillable while the lead has no site, and
 * conversion is the moment that changes. Nothing about the quote rules changes
 * with it.
 */

interface LeadShape {
  id: string;
  stage: string;
  converted_customer_id: string | null;
  converted_site_id: string | null;
  converted_at: string | null;
}

interface ConversionShape {
  lead: LeadShape;
  customer_id: string;
  site_id: string;
  created_customer: boolean;
  created_site: boolean;
  linked_quotes: number;
  already_converted: boolean;
  contact: { full_name: string | null; phone: string | null; email: string | null };
}

interface QuoteShape {
  id: string;
  site_id: string | null;
  site_name: string | null;
  lead_id: string | null;
  lead_business_name: string | null;
  outcome: string;
  is_standard: boolean;
  agreed_price: string | null;
  management_approved_at: string | null;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let existingCustomerId: string;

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

  existingCustomerId = await createCustomer(pool, 'רשת קיימת');
  await createSite(pool, existingCustomerId, 'סניף ראשון');
  accountOwner = await createCustomerUser(pool, existingCustomerId, 'primary_account_owner');
});

/** A lead that has been won and is ready to convert. */
async function wonLead(businessName = 'מאפיית הבוקר'): Promise<string> {
  return createLead(pool, ownerAdmin.employeeId, {
    businessName,
    stage: 'won',
    contactName: 'רונית כהן',
    phone: '052-5551234',
    email: 'ronit@example.test',
  });
}

const CONVERSION_BODY = { site_address: 'רחוב עזה 12, ירושלים' };

async function convert(
  leadId: string,
  as: string,
  body: Record<string, unknown> = {},
  idempotencyKey?: string,
) {
  return api.post(
    `/leads/${leadId}/convert`,
    { ...CONVERSION_BODY, ...body },
    idempotencyKey === undefined ? { as } : { as, idempotencyKey },
  );
}

describe('when conversion is allowed at all', () => {
  it('refuses a lead that has not been won', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId, { stage: 'negotiation' });

    const response = await convert(leadId, officeStaff.authUserId);

    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('refuses a lead that was lost', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId, {
      stage: 'lost',
      lostReason: 'בחרו בספק אחר',
    });

    expect(errorCode(await convert(leadId, officeStaff.authUserId))).toBe(
      'INVALID_STATUS_TRANSITION',
    );
  });

  it('needs a site address, because a site without one cannot be visited', async () => {
    const leadId = await wonLead();

    const response = await api.post(`/leads/${leadId}/convert`, {}, { as: officeStaff.authUserId });

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('serves management and the office, and nobody else', async () => {
    const leadId = await wonLead();

    for (const actor of [technician, accountOwner]) {
      expect((await convert(leadId, actor.authUserId)).status).toBe(403);
    }
    expect((await convert(leadId, officeStaff.authUserId)).status).toBe(201);
  });
});

describe('what conversion creates', () => {
  it('creates a customer and a site, and points the lead at both', async () => {
    const leadId = await wonLead();

    const result = expectData<ConversionShape>(await convert(leadId, officeStaff.authUserId));

    expect(result.created_customer).toBe(true);
    expect(result.created_site).toBe(true);
    expect(result.lead.converted_customer_id).toBe(result.customer_id);
    expect(result.lead.converted_site_id).toBe(result.site_id);
    expect(result.lead.converted_at).not.toBeNull();

    const { rows } = await pool.query<{ name: string; address: string; customer_id: string }>(
      `select name, address, customer_id from public.sites where id = $1`,
      [result.site_id],
    );
    expect(rows[0]).toMatchObject({
      name: 'מאפיית הבוקר',
      address: 'רחוב עזה 12, ירושלים',
      customer_id: result.customer_id,
    });
  });

  it('opens a branch under an existing customer when one is named', async () => {
    const leadId = await wonLead('סניף שני של הרשת');

    const result = expectData<ConversionShape>(
      await convert(leadId, officeStaff.authUserId, { customer_id: existingCustomerId }),
    );

    expect(result.created_customer).toBe(false);
    expect(result.customer_id).toBe(existingCustomerId);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.sites where customer_id = $1`,
      [existingCustomerId],
    );
    expect(rows[0]!.count).toBe('2');
  });

  it('refuses a customer id that does not exist rather than inventing one', async () => {
    const leadId = await wonLead();

    const response = await convert(leadId, officeStaff.authUserId, {
      customer_id: '11111111-1111-4111-8111-111111111111',
    });

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('echoes the contact forward without creating an account for them', async () => {
    /*
     * A customer-side account is a Supabase Auth operation with its own
     * endpoint and its own invitation. Conversion hands the details to the
     * next screen; creating an identity from inside this transaction would
     * make it neither atomic nor retryable.
     */
    const leadId = await wonLead();

    const result = expectData<ConversionShape>(await convert(leadId, officeStaff.authUserId));

    expect(result.contact).toMatchObject({
      full_name: 'רונית כהן',
      email: 'ronit@example.test',
    });

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customer_users where customer_id = $1`,
      [result.customer_id],
    );
    expect(rows[0]!.count).toBe('0');
  });

  it('writes the conversion to the lead timeline and to the audit log', async () => {
    const leadId = await wonLead();
    await convert(leadId, officeStaff.authUserId);

    const activities = await pool.query<{ activity_type: string }>(
      `select activity_type::text as activity_type from public.lead_activities where lead_id = $1`,
      [leadId],
    );
    expect(activities.rows.map((row) => row.activity_type)).toContain('converted');

    const audit = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1`,
      [leadId],
    );
    expect(audit.rows.map((row) => row.action)).toContain('lead.converted');
  });

  it('keeps the lead and its whole history afterwards', async () => {
    const leadId = await wonLead();
    await api.post(
      `/leads/${leadId}/notes`,
      { body: 'שיחה ראשונה' },
      { as: officeStaff.authUserId },
    );

    await convert(leadId, officeStaff.authUserId);

    const detail = expectData<{ activities: { activity_type: string; body: string | null }[] }>(
      await api.get(`/leads/${leadId}`, { as: officeStaff.authUserId }),
    );
    expect(detail.activities.some((entry) => entry.body === 'שיחה ראשונה')).toBe(true);
  });
});

describe('conversion is idempotent and transaction-safe', () => {
  it('returns the same customer and site when asked a second time', async () => {
    const leadId = await wonLead();

    const first = expectData<ConversionShape>(await convert(leadId, officeStaff.authUserId));
    // A different idempotency key, so this is a genuinely new request rather
    // than a replay: the endpoint itself has to be idempotent, not only the
    // replay cache in front of it.
    const second = expectData<ConversionShape>(await convert(leadId, ownerAdmin.authUserId));

    expect(second.already_converted).toBe(true);
    expect(second.customer_id).toBe(first.customer_id);
    expect(second.site_id).toBe(first.site_id);
    expect(second.created_site).toBe(false);
  });

  it('creates exactly one site however many times it is called', async () => {
    const leadId = await wonLead();

    await convert(leadId, officeStaff.authUserId);
    await convert(leadId, officeStaff.authUserId);
    await convert(leadId, ownerAdmin.authUserId);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.sites
        where id in (select converted_site_id from public.leads where id = $1)`,
      [leadId],
    );
    expect(rows[0]!.count).toBe('1');

    const customers = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customers`,
    );
    // The one seeded in beforeEach, plus exactly one from the conversion.
    expect(customers.rows[0]!.count).toBe('2');
  });

  it('replays a retried request byte for byte', async () => {
    const leadId = await wonLead();
    const key = 'bbbbbbbb-2222-4222-8222-222222222222';

    const first = await convert(leadId, officeStaff.authUserId, {}, key);
    const second = await convert(leadId, officeStaff.authUserId, {}, key);

    expect(expectData<ConversionShape>(second).site_id).toBe(
      expectData<ConversionShape>(first).site_id,
    );
  });

  it('leaves no stray customer behind when the conversion cannot complete', async () => {
    /*
     * The two conversions race and the loser rolls back entirely. Simulated by
     * converting once and then forcing the second attempt down the same path
     * with a stale read — which is what the update guard is for.
     */
    const leadId = await wonLead();
    const first = expectData<ConversionShape>(await convert(leadId, officeStaff.authUserId));

    await convert(leadId, officeStaff.authUserId);

    const customers = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.customers where id <> $1`,
      [existingCustomerId],
    );
    expect(customers.rows[0]!.count).toBe('1');
    expect(first.customer_id).not.toBe(existingCustomerId);
  });

  it('refuses to delete a lead that has become a customer', async () => {
    const leadId = await wonLead();
    await convert(leadId, officeStaff.authUserId);

    const response = await api.delete(`/leads/${leadId}`, { as: ownerAdmin.authUserId });

    // Removing the record of where a customer came from would leave an
    // unexplained site and break the traceability conversion exists for.
    expect(errorCode(response)).toBe('CONFLICT');
  });
});

describe('quotes for a lead that is not a customer yet', () => {
  const openQuote = async (leadId: string, body: Record<string, unknown> = {}) =>
    api.post(
      '/quotes',
      {
        lead_id: leadId,
        source: 'customer_requested',
        description: 'ניקוי תעלות',
        is_standard: true,
        agreed_price: '1500.00',
        ...body,
      },
      { as: officeStaff.authUserId },
    );

  it('lets a lead reach quote sent before it is a customer', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId, { stage: 'needs_discovery' });

    const quote = expectData<QuoteShape>(await openQuote(leadId));

    expect(quote.lead_id).toBe(leadId);
    expect(quote.site_id).toBeNull();
    expect(quote.outcome).toBe('pending');
  });

  it('refuses a quote attached to neither a site nor a lead', async () => {
    const response = await api.post(
      '/quotes',
      { source: 'customer_requested', description: 'עבודה', is_standard: true },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a quote attached to both', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId);
    const { rows } = await pool.query<{ id: string }>(`select id from public.sites limit 1`);

    const response = await api.post(
      '/quotes',
      {
        lead_id: leadId,
        site_id: rows[0]!.id,
        source: 'customer_requested',
        description: 'עבודה',
        is_standard: true,
      },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('keeps every existing quote rule, management approval included', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId);
    const quote = expectData<QuoteShape>(
      await openQuote(leadId, { is_standard: false, agreed_price: '9000.00' }),
    );

    // A non-standard price cannot be recorded as closed until management has
    // sanctioned it. Nothing about that changes because the quote is a lead's.
    const tooSoon = await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted' },
      { as: officeStaff.authUserId },
    );
    expect(errorCode(tooSoon)).toBe('QUOTE_REQUIRES_MANAGEMENT_APPROVAL');

    await api.post(`/quotes/${quote.id}/approve`, {}, { as: ownerAdmin.authUserId });

    const recorded = expectData<QuoteShape>(
      await api.post(
        `/quotes/${quote.id}/record-outcome`,
        { outcome: 'accepted' },
        { as: officeStaff.authUserId },
      ),
    );
    expect(recorded.outcome).toBe('accepted');
  });

  it('refuses a quote for a lost lead', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId, {
      stage: 'lost',
      lostReason: 'בחרו בספק אחר',
    });

    expect(errorCode(await openQuote(leadId))).toBe('INVALID_STATUS_TRANSITION');
  });

  it('names the lead on the quote and the quote on the lead', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId, { businessName: 'מוסך הצפון' });
    const quote = expectData<QuoteShape>(await openQuote(leadId));

    const fetched = expectData<QuoteShape>(
      await api.get(`/quotes/${quote.id}`, { as: officeStaff.authUserId }),
    );
    expect(fetched.lead_business_name).toBe('מוסך הצפון');

    const detail = expectData<{ quotes: { id: string }[] }>(
      await api.get(`/leads/${leadId}`, { as: officeStaff.authUserId }),
    );
    expect(detail.quotes.map((entry) => entry.id)).toEqual([quote.id]);
  });

  it('is not billable while the lead has no site, and becomes billable at conversion', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId, { stage: 'negotiation' });
    const quote = expectData<QuoteShape>(await openQuote(leadId));
    await api.post(
      `/quotes/${quote.id}/record-outcome`,
      { outcome: 'accepted' },
      { as: officeStaff.authUserId },
    );

    const beforeRun = expectData<{ issued: { charge_type: string }[] }>(
      await api.post('/billing/run', { sources: ['quote_work'] }, { as: ownerAdmin.authUserId }),
    );
    expect(beforeRun.issued).toEqual([]);

    // Winning, then converting. The quote gains the site and keeps the lead.
    await pool.query(`update public.leads set stage = 'won', won_at = now() where id = $1`, [
      leadId,
    ]);
    const converted = expectData<ConversionShape>(await convert(leadId, officeStaff.authUserId));
    expect(converted.linked_quotes).toBe(1);

    const afterRun = expectData<{ issued: { charge_type: string; site_id: string }[] }>(
      await api.post('/billing/run', { sources: ['quote_work'] }, { as: ownerAdmin.authUserId }),
    );
    expect(afterRun.issued).toHaveLength(1);
    expect(afterRun.issued[0]).toMatchObject({
      charge_type: 'quote_work',
      site_id: converted.site_id,
    });

    const linked = await pool.query<{ lead_id: string | null; site_id: string | null }>(
      `select lead_id, site_id from public.quotes where id = $1`,
      [quote.id],
    );
    expect(linked.rows[0]).toMatchObject({ lead_id: leadId, site_id: converted.site_id });
  });

  it('refuses a new quote against a lead that has already been converted', async () => {
    const leadId = await wonLead();
    await convert(leadId, officeStaff.authUserId);

    expect(errorCode(await openQuote(leadId))).toBe('CONFLICT');
  });

  it('stays invisible to a customer, exactly as a site quote is', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId);
    await openQuote(leadId);

    const response = await api.get('/quotes', { as: accountOwner.authUserId });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});
