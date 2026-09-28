import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * DECISIONS.md sections 32 (as amended), 37, 38 and 39 — the owner's
 * instruction of 2026-09-27, parts A and B.
 *
 *   * the technician signs their departure, separately from closing, and the
 *     call is billed from arrival to departure;
 *   * a call closed with no departure is not billed on its own: it waits for
 *     management, who record the departure that is billed or waive it;
 *   * a call whose earlier charge was fully credited (call 1 on Staging) is
 *     billed again by a charge that names the one it replaces;
 *   * a site's contract terms are management's alone, versioned, and never
 *     open Friday;
 *   * the commitment starts at the one function, and the customer sees it
 *     before sending.
 *
 * Times: Thursday 10 September 2026 is summer time in Jerusalem (UTC+3).
 */

interface Sos {
  id: string;
  status: string;
  requested_at: string;
  commitment_starts_at: string;
  arrival_target_at: string;
  technician_arrived_at: string | null;
  technician_departed_at: string | null;
  departure_source: string | null;
  billing_status: string;
  billing_waive_reason: string | null;
  charge_id: string | null;
  version: number;
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let sitePlanId: string;

// Thursday 09:00 in Jerusalem: inside the default window.
const MORNING = new Date('2026-09-10T06:00:00.000Z');
const hours = (base: Date, count: number) => new Date(base.getTime() + count * 3_600_000);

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
  office = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'קפה');
  siteId = await createSite(pool, customerId, 'סניף מרכז');
  sitePlanId = await createSitePlan(pool, siteId, owner.employeeId, { sosHourlyRate: '250.00' });
  const visitId = await createVisit(pool, siteId, sitePlanId, { scheduledDate: '2026-09-09' });
  await assignVisit(pool, visitId, technician.employeeId);
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

async function openCall(now = MORNING): Promise<Sos> {
  return expectData<Sos>(
    await api.post(
      '/sos',
      { site_id: siteId, description: 'הפסקת קירור' },
      { as: accountOwner.authUserId, now },
    ),
  );
}

// A test call is opened by staff, never by the customer (notification-sink.test.ts).
async function openTestCall(now = MORNING): Promise<Sos & { test_mode: boolean }> {
  return expectData<Sos & { test_mode: boolean }>(
    await api.post(
      '/sos',
      { site_id: siteId, description: 'תרגיל', test_mode: true },
      { as: office.authUserId, now },
    ),
  );
}

async function claimAndArrive(sosId: string, at: Date): Promise<void> {
  expectData(await api.post(`/sos/${sosId}/claim`, {}, { as: technician.authUserId, now: at }));
  expectData(await api.post(`/sos/${sosId}/arrived`, {}, { as: technician.authUserId, now: at }));
}

async function close(sosId: string, at: Date): Promise<Sos> {
  return expectData<Sos>(
    await api.patch(
      `/sos/${sosId}/status`,
      { status: 'resolved', note: 'טופל' },
      { as: technician.authUserId, now: at },
    ),
  );
}

async function chargesOf(sosId: string) {
  const { rows } = await pool.query<{
    id: string;
    amount: string;
    vat_amount: string;
    replaces_charge_id: string | null;
    description: string;
  }>(
    `select id, amount::text as amount, vat_amount::text as vat_amount, replaces_charge_id, description
       from public.charges where charge_type = 'sos' and source_id = $1 order by created_at`,
    [sosId],
  );
  return rows;
}

async function runBilling(): Promise<{ problems: { source_id: string; reason: string }[] }> {
  return expectData(
    await api.post(
      '/billing/run',
      { period_start: '2026-09-01' },
      { as: owner.authUserId, now: hours(MORNING, 30) },
    ),
  );
}

describe('the departure signature', () => {
  it('is signed separately from closing, and the call is billed to it', async () => {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));

    const departed = expectData<Sos>(
      await api.post(
        `/sos/${call.id}/departed`,
        {},
        { as: technician.authUserId, now: hours(MORNING, 2.5) },
      ),
    );
    expect(departed.technician_departed_at).toBe(hours(MORNING, 2.5).toISOString());
    expect(departed.departure_source).toBe('technician');

    // Closed seventeen hours later: the closing is administrative.
    const closed = await close(call.id, hours(MORNING, 19.5));
    expect(closed.billing_status).toBe('billable');

    await runBilling();
    const charges = await chargesOf(call.id);
    // Rate 250, an hour and a half: 375.
    expect(charges.map((charge) => charge.amount)).toEqual(['375.00']);
    expect(charges[0]!.description).toContain('90 דקות מהגעה ליציאה');
  });

  it('happens once: a second signature does not move it', async () => {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));
    await api.post(
      `/sos/${call.id}/departed`,
      {},
      { as: technician.authUserId, now: hours(MORNING, 2) },
    );
    const again = expectData<Sos>(
      await api.post(
        `/sos/${call.id}/departed`,
        {},
        { as: technician.authUserId, now: hours(MORNING, 5) },
      ),
    );
    expect(again.technician_departed_at).toBe(hours(MORNING, 2).toISOString());
  });

  it('needs an arrival first, and is refused once the call is closed', async () => {
    const call = await openCall();
    expectData(
      await api.post(`/sos/${call.id}/claim`, {}, { as: technician.authUserId, now: MORNING }),
    );
    const early = await api.post(
      `/sos/${call.id}/departed`,
      {},
      { as: technician.authUserId, now: MORNING },
    );
    expect(errorCode(early)).toBe('VALIDATION_FAILED');

    expectData(
      await api.post(
        `/sos/${call.id}/arrived`,
        {},
        { as: technician.authUserId, now: hours(MORNING, 1) },
      ),
    );
    await close(call.id, hours(MORNING, 2));
    const late = await api.post(
      `/sos/${call.id}/departed`,
      {},
      { as: technician.authUserId, now: hours(MORNING, 9) },
    );
    expect(errorCode(late)).toBe('INVALID_STATUS_TRANSITION');
  });

  it("is not the customer's to sign", async () => {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));
    const refused = await api.post(
      `/sos/${call.id}/departed`,
      {},
      { as: accountOwner.authUserId, now: hours(MORNING, 2) },
    );
    expect(refused.status).toBe(403);
  });

  it('never bills a test call, even to a signed departure (owner decision, 2026-09-28)', async () => {
    const call = await openTestCall();
    await claimAndArrive(call.id, hours(MORNING, 1));
    expectData(
      await api.post(
        `/sos/${call.id}/departed`,
        {},
        { as: technician.authUserId, now: hours(MORNING, 2.5) },
      ),
    );
    await close(call.id, hours(MORNING, 19.5));

    const run = await runBilling();
    expect(await chargesOf(call.id)).toEqual([]);
    expect(run.problems.find((problem) => problem.source_id === call.id)).toBeUndefined();
  });
});

describe('a call closed without a departure', () => {
  async function forgottenCall(): Promise<Sos> {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));
    // Forgot to sign out; closed 17.7 hours later.
    return close(call.id, hours(MORNING, 18.7));
  }

  it('creates no charge and waits in the management queue with its times', async () => {
    const closed = await forgottenCall();
    expect(closed.billing_status).toBe('awaiting_management_decision');

    const run = await runBilling();
    expect(await chargesOf(closed.id)).toEqual([]);
    expect(run.problems.find((problem) => problem.source_id === closed.id)?.reason).toContain(
      'ממתינה להחלטת הנהלה',
    );

    const queue = expectData<{ items: Sos[] }>(
      await api.get('/sos?awaiting_billing_decision=true', {
        as: owner.authUserId,
        now: hours(MORNING, 20),
      }),
    );
    expect(queue.items.map((item) => item.id)).toEqual([closed.id]);

    const summary = expectData<{ sos_open: { awaiting_billing_decision: number } }>(
      await api.get('/business-summary', { as: owner.authUserId, now: hours(MORNING, 20) }),
    );
    expect(summary.sos_open.awaiting_billing_decision).toBe(1);
  });

  it('is billed to the departure management records, and only by management', async () => {
    const closed = await forgottenCall();

    const byOffice = await api.post(
      `/sos/${closed.id}/billing-decision`,
      {
        decision: 'bill',
        departed_at: hours(MORNING, 3).toISOString(),
        reason: 'לפי דיווח הטכנאי',
      },
      { as: office.authUserId, now: hours(MORNING, 20) },
    );
    expect(byOffice.status).toBe(403);

    const outOfRange = await api.post(
      `/sos/${closed.id}/billing-decision`,
      // Before the arrival: outside the window between arrival and closing.
      { decision: 'bill', departed_at: hours(MORNING, 0.5).toISOString(), reason: 'טעות' },
      { as: owner.authUserId, now: hours(MORNING, 20) },
    );
    expect(errorCode(outOfRange)).toBe('VALIDATION_FAILED');

    const decided = expectData<Sos & { issued_charge: { amount: string } | null }>(
      await api.post(
        `/sos/${closed.id}/billing-decision`,
        {
          decision: 'bill',
          departed_at: hours(MORNING, 3).toISOString(),
          reason: 'לפי דיווח הטכנאי',
        },
        { as: owner.authUserId, now: hours(MORNING, 20) },
      ),
    );
    // Two hours at 250: 500.
    expect(decided.issued_charge?.amount).toBe('500.00');
    expect(decided.departure_source).toBe('management');
    expect(decided.billing_status).toBe('charged');

    const twice = await api.post(
      `/sos/${closed.id}/billing-decision`,
      { decision: 'waive', reason: 'שוב' },
      { as: owner.authUserId, now: hours(MORNING, 21) },
    );
    expect(errorCode(twice)).toBe('INVALID_STATUS_TRANSITION');
  });

  it("cannot be billed by management's decision either, when it is a test call", async () => {
    const testCall = await openTestCall();
    await claimAndArrive(testCall.id, hours(MORNING, 1));
    const closed = await close(testCall.id, hours(MORNING, 18.7));

    const decided = expectData<Sos & { issued_charge: { amount: string } | null }>(
      await api.post(
        `/sos/${closed.id}/billing-decision`,
        {
          decision: 'bill',
          departed_at: hours(MORNING, 3).toISOString(),
          reason: 'לפי דיווח הטכנאי',
        },
        { as: owner.authUserId, now: hours(MORNING, 20) },
      ),
    );
    expect(decided.issued_charge).toBeNull();
    expect(await chargesOf(closed.id)).toEqual([]);
  });

  it('may be waived, with a reason, and is then never billed', async () => {
    const closed = await forgottenCall();
    const waived = expectData<Sos>(
      await api.post(
        `/sos/${closed.id}/billing-decision`,
        { decision: 'waive', reason: 'קריאת בדיקה' },
        { as: owner.authUserId, now: hours(MORNING, 20) },
      ),
    );
    expect(waived.billing_status).toBe('waived');
    expect(waived.billing_waive_reason).toBe('קריאת בדיקה');

    const run = await runBilling();
    expect(await chargesOf(closed.id)).toEqual([]);
    expect(run.problems.map((problem) => problem.source_id)).not.toContain(closed.id);

    // The customer sees the call, not management's reason.
    const seen = expectData<Sos>(
      await api.get(`/sos/${closed.id}`, { as: accountOwner.authUserId, now: hours(MORNING, 20) }),
    );
    expect(seen.billing_waive_reason).toBeNull();
  });
});

describe('call 1: a wrong charge fully credited, then decided again', () => {
  it('bills a replacement that names the old charge; the charge and its credit stay', async () => {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));
    await close(call.id, hours(MORNING, 18.7));

    // The charge made under the old clock (arrival to closing), and the credit
    // that offset it in full — as on Staging.
    const { rows: wrong } = await pool.query<{ id: string }>(
      `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description)
       values ($1, 'sos', $2, 5267.49, 948.15, '{}'::jsonb, 'חיוב שגוי') returning id`,
      [siteId, call.id],
    );
    await pool.query(
      `insert into public.credit_notes (site_id, related_charge_id, amount, reason, issued_by_employee_id)
       values ($1, $2, 6215.64, 'ביטול חיוב בדיקה', $3)`,
      [siteId, wrong[0]!.id, owner.employeeId],
    );

    const queue = expectData<{ items: Sos[] }>(
      await api.get('/sos?awaiting_billing_decision=true', {
        as: owner.authUserId,
        now: hours(MORNING, 20),
      }),
    );
    expect(queue.items.map((item) => item.id)).toEqual([call.id]);

    const decided = expectData<{ issued_charge: { amount: string; replaces_charge_id: string } }>(
      await api.post(
        `/sos/${call.id}/billing-decision`,
        {
          decision: 'bill',
          departed_at: hours(MORNING, 3).toISOString(),
          reason: 'שעתיים לפי הטכנאי',
        },
        { as: owner.authUserId, now: hours(MORNING, 20) },
      ),
    );
    expect(decided.issued_charge).toMatchObject({
      amount: '500.00',
      replaces_charge_id: wrong[0]!.id,
    });

    const charges = await chargesOf(call.id);
    expect(charges.map((charge) => [charge.amount, charge.replaces_charge_id])).toEqual([
      ['5267.49', null],
      ['500.00', wrong[0]!.id],
    ]);
    const { rows: credits } = await pool.query(
      `select amount::text as amount from public.credit_notes where related_charge_id = $1`,
      [wrong[0]!.id],
    );
    expect(credits).toEqual([{ amount: '6215.64' }]);
  });

  it('refuses a new charge while the old one is not fully credited', async () => {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));
    await close(call.id, hours(MORNING, 18.7));
    const { rows: wrong } = await pool.query<{ id: string }>(
      `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description)
       values ($1, 'sos', $2, 5267.49, 948.15, '{}'::jsonb, 'חיוב שגוי') returning id`,
      [siteId, call.id],
    );
    await pool.query(
      `insert into public.credit_notes (site_id, related_charge_id, amount, reason, issued_by_employee_id)
       values ($1, $2, 1000.00, 'זיכוי חלקי', $3)`,
      [siteId, wrong[0]!.id, owner.employeeId],
    );

    const refused = await api.post(
      `/sos/${call.id}/billing-decision`,
      { decision: 'bill', departed_at: hours(MORNING, 3).toISOString(), reason: 'ניסיון' },
      { as: owner.authUserId, now: hours(MORNING, 20) },
    );
    expect(errorCode(refused)).toBe('INVALID_STATUS_TRANSITION');
    expect((await chargesOf(call.id)).length).toBe(1);
  });
});

describe("a site's contract terms", () => {
  const terms = (overrides: Record<string, unknown> = {}) => ({
    service_schedule: null,
    night_coverage: false,
    agreed_sos_rate: '500.00',
    valid_from: '2026-09-01',
    ...overrides,
  });

  it('are management only: the office and the customer are refused', async () => {
    const byOffice = await api.post(`/sites/${siteId}/contract-terms`, terms(), {
      as: office.authUserId,
      now: MORNING,
    });
    expect(byOffice.status).toBe(403);
    const readByOffice = await api.get(`/sites/${siteId}/contract-terms`, {
      as: office.authUserId,
      now: MORNING,
    });
    expect(readByOffice.status).toBe(403);
    const byCustomer = await api.get(`/sites/${siteId}/contract-terms`, {
      as: accountOwner.authUserId,
      now: MORNING,
    });
    expect(byCustomer.status).toBe(403);
  });

  it('are versioned: a new version closes the one in force, and an old one is never edited', async () => {
    const first = expectData<{ id: string }>(
      await api.post(`/sites/${siteId}/contract-terms`, terms(), {
        as: owner.authUserId,
        now: MORNING,
      }),
    );
    expectData(
      await api.post(
        `/sites/${siteId}/contract-terms`,
        terms({ agreed_sos_rate: '600.00', valid_from: '2026-10-01', change_reason: 'חידוש' }),
        { as: owner.authUserId, now: MORNING },
      ),
    );
    const listed = expectData<{ versions: { id: string; valid_to: string | null }[] }>(
      await api.get(`/sites/${siteId}/contract-terms`, { as: owner.authUserId, now: MORNING }),
    );
    expect(listed.versions.map((version) => version.valid_to)).toEqual([null, '2026-10-01']);

    await expect(
      pool.query(`update public.site_contract_terms set agreed_sos_rate = 1 where id = $1`, [
        first.id,
      ]),
    ).rejects.toThrow(/never edited in place/);

    const backdated = await api.post(
      `/sites/${siteId}/contract-terms`,
      terms({ valid_from: '2026-09-15' }),
      { as: owner.authUserId, now: MORNING },
    );
    expect(errorCode(backdated)).toBe('VALIDATION_FAILED');
  });

  it('never open Friday, and an agreed rate of zero is refused — empty means the price list', async () => {
    const friday = [null, null, null, null, null, { open: '07:00', close: '21:00' }, null];
    const withFriday = await api.post(
      `/sites/${siteId}/contract-terms`,
      terms({ service_schedule: friday }),
      { as: owner.authUserId, now: MORNING },
    );
    expect(errorCode(withFriday)).toBe('VALIDATION_FAILED');
    await expect(
      pool.query(
        `insert into public.site_contract_terms (site_id, service_schedule, valid_from, created_by_employee_id)
         values ($1, $2::jsonb, '2026-09-01', $3)`,
        [siteId, JSON.stringify(friday), owner.employeeId],
      ),
    ).rejects.toThrow(/site_contract_terms_schedule_valid/);

    const zero = await api.post(
      `/sites/${siteId}/contract-terms`,
      terms({ agreed_sos_rate: '0' }),
      {
        as: owner.authUserId,
        now: MORNING,
      },
    );
    expect(errorCode(zero)).toBe('VALIDATION_FAILED');
  });
});

describe('the commitment, from the one function', () => {
  const preview = (as: string, now: Date) =>
    api.get(`/sos/arrival-commitment?site_id=${siteId}`, { as, now });

  it('starts at once inside the window, and the customer sees it before sending', async () => {
    const seen = expectData<{
      commitment_starts_at: string;
      arrival_target_at: string;
      opened_inside_window: boolean;
    }>(await preview(accountOwner.authUserId, MORNING));
    expect(seen).toMatchObject({
      commitment_starts_at: MORNING.toISOString(),
      arrival_target_at: hours(MORNING, 3).toISOString(),
      opened_inside_window: true,
    });

    const call = await openCall(MORNING);
    expect(call.commitment_starts_at).toBe(seen.commitment_starts_at);
    expect(call.arrival_target_at).toBe(seen.arrival_target_at);
  });

  it('starts a Thursday-night call on Sunday 07:00, and the call is never refused', async () => {
    // Thursday 23:00 in Jerusalem.
    const night = new Date('2026-09-10T20:00:00.000Z');
    const sunday = new Date('2026-09-13T04:00:00.000Z');
    const seen = expectData<{ commitment_starts_at: string; opened_inside_window: boolean }>(
      await preview(accountOwner.authUserId, night),
    );
    expect(seen).toMatchObject({
      commitment_starts_at: sunday.toISOString(),
      opened_inside_window: false,
    });

    const call = await openCall(night);
    expect(call.status).toBe('open');
    expect(call.commitment_starts_at).toBe(sunday.toISOString());
    expect(call.arrival_target_at).toBe(hours(sunday, 3).toISOString());
  });

  it('treats a night call at a site with night coverage as an ordinary call, at its contract rate', async () => {
    expectData(
      await api.post(
        `/sites/${siteId}/contract-terms`,
        {
          service_schedule: null,
          night_coverage: true,
          agreed_sos_rate: '500.00',
          valid_from: '2026-09-01',
        },
        { as: owner.authUserId, now: MORNING },
      ),
    );
    // Wednesday 23:00 in Jerusalem.
    const night = new Date('2026-09-09T20:00:00.000Z');
    const call = await openCall(night);
    expect(call.commitment_starts_at).toBe(night.toISOString());
    expect(call.arrival_target_at).toBe(hours(night, 3).toISOString());

    await claimAndArrive(call.id, hours(night, 1));
    await api.post(
      `/sos/${call.id}/departed`,
      {},
      { as: technician.authUserId, now: hours(night, 3) },
    );
    await close(call.id, hours(night, 3));
    await runBilling();
    // Two hours at the agreed 500 — not the plan's 250.
    expect((await chargesOf(call.id)).map((charge) => charge.amount)).toEqual(['1000.00']);
  });
});

describe("the owner's list: a call still open six hours after its commitment started", () => {
  it('appears the same day, while it is open', async () => {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));

    const fiveHours = expectData<{ sos_open: { long_open: { id: string }[] } }>(
      await api.get('/business-summary', { as: owner.authUserId, now: hours(MORNING, 5) }),
    );
    expect(fiveHours.sos_open.long_open).toEqual([]);

    const sixHours = expectData<{ sos_open: { long_open: { id: string }[] } }>(
      await api.get('/business-summary', { as: owner.authUserId, now: hours(MORNING, 6) }),
    );
    expect(sixHours.sos_open.long_open.map((row) => row.id)).toEqual([call.id]);
  });
});
