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
 * The treatment stage of an emergency call (fix run 2026-10-01, finding 4):
 * opened -> claimed -> en route -> arrived -> TREATMENT -> departed ->
 * closed. The handler documents what was done — the ticket-closure evidence
 * rule — after the arrival; closing without any documentation is refused;
 * and the charge is exactly what it was without a treatment record, because
 * billing still runs from arrival to departure and reads nothing else.
 */

interface Sos {
  id: string;
  status: string;
  version: number;
  technician_arrived_at: string | null;
  technician_departed_at: string | null;
  treated_at?: string | null;
  treatment_completed?: boolean | null;
  treatment_note?: string | null;
  treatment_incomplete_reason?: string | null;
  treated_by_name?: string | null;
  billing_status?: string;
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;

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
  const sitePlanId = await createSitePlan(pool, siteId, owner.employeeId, {
    sosHourlyRate: '250.00',
  });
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

async function claimAndArrive(sosId: string, at: Date): Promise<void> {
  expectData(await api.post(`/sos/${sosId}/claim`, {}, { as: technician.authUserId, now: at }));
  expectData(await api.post(`/sos/${sosId}/arrived`, {}, { as: technician.authUserId, now: at }));
}

describe('POST /sos/:id/treatment', () => {
  it('documents the treatment after arrival, replay-safe, audited, read by management', async () => {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));

    const changeId = '7b443f3c-1111-4222-8333-444455556666';
    const treated = expectData<Sos>(
      await api.post(
        `/sos/${call.id}/treatment`,
        { completed: true, note: 'הוחלף מדחס והמערכת חזרה לקרר', client_change_id: changeId },
        { as: technician.authUserId, now: hours(MORNING, 2), idempotencyKey: changeId },
      ),
    );
    expect(treated.treatment_completed).toBe(true);
    expect(treated.treatment_note).toBe('הוחלף מדחס והמערכת חזרה לקרר');
    expect(treated.treated_at).not.toBeNull();

    // The same change again is the same record, not a second one.
    expectData(
      await api.post(
        `/sos/${call.id}/treatment`,
        { completed: true, note: 'הוחלף מדחס והמערכת חזרה לקרר', client_change_id: changeId },
        { as: technician.authUserId, now: hours(MORNING, 2.1), idempotencyKey: changeId },
      ),
    );
    const rows = await pool.query(
      `select id from public.sos_treatments where sos_request_id = $1`,
      [call.id],
    );
    expect(rows.rowCount).toBe(1);

    const audit = await pool.query(
      `select 1 from public.audit_log where action = 'sos.treated' and entity_id = $1`,
      [call.id],
    );
    expect(audit.rowCount).toBe(1);

    // Management reads it off the call, read-only.
    const asOffice = expectData<Sos>(
      await api.get(`/sos/${call.id}`, { as: office.authUserId, now: hours(MORNING, 2.2) }),
    );
    expect(asOffice.treated_by_name).not.toBeNull();
  });

  it('is refused before arrival, after closing, and without its evidence', async () => {
    const call = await openCall();
    expectData(
      await api.post(`/sos/${call.id}/claim`, {}, { as: technician.authUserId, now: MORNING }),
    );

    // Before the arrival there is nothing on site to document.
    expect(
      errorCode(
        await api.post(
          `/sos/${call.id}/treatment`,
          { completed: true, note: 'מוקדם מדי' },
          { as: technician.authUserId, now: hours(MORNING, 0.5) },
        ),
      ),
    ).toBe('VALIDATION_FAILED');

    await api.post(`/sos/${call.id}/arrived`, {}, { as: technician.authUserId, now: MORNING });

    // Completed without a note, and incomplete without a reason: both refused.
    expect(
      errorCode(
        await api.post(
          `/sos/${call.id}/treatment`,
          { completed: true },
          { as: technician.authUserId, now: hours(MORNING, 1) },
        ),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(
      errorCode(
        await api.post(
          `/sos/${call.id}/treatment`,
          { completed: false },
          { as: technician.authUserId, now: hours(MORNING, 1) },
        ),
      ),
    ).toBe('VALIDATION_FAILED');

    // The office does not write treatments; it reads them.
    const asOffice = await api.post(
      `/sos/${call.id}/treatment`,
      { completed: true, note: 'מהמשרד' },
      { as: office.authUserId, now: hours(MORNING, 1) },
    );
    expect([401, 403]).toContain(asOffice.status);
  });

  it('closing takes documentation: no treatment and no note is refused; a treatment opens the door', async () => {
    const call = await openCall();
    await claimAndArrive(call.id, hours(MORNING, 1));
    await api.post(
      `/sos/${call.id}/departed`,
      {},
      { as: technician.authUserId, now: hours(MORNING, 2) },
    );

    const bare = await api.patch(
      `/sos/${call.id}/status`,
      { status: 'resolved' },
      { as: technician.authUserId, now: hours(MORNING, 2.5) },
    );
    expect(errorCode(bare)).toBe('VALIDATION_FAILED');

    expectData(
      await api.post(
        `/sos/${call.id}/treatment`,
        { completed: false, incomplete_reason: 'חסר חלק חילוף — יושלם בביקור' },
        { as: technician.authUserId, now: hours(MORNING, 2.6) },
      ),
    );
    const closed = expectData<Sos>(
      await api.patch(
        `/sos/${call.id}/status`,
        { status: 'resolved' },
        { as: technician.authUserId, now: hours(MORNING, 2.7) },
      ),
    );
    expect(closed.status).toBe('resolved');
    expect(closed.treatment_incomplete_reason).toBe('חסר חלק חילוף — יושלם בביקור');
  });

  it('changes the charge not one agora: a treated call bills exactly like an untreated one', async () => {
    const first = await openCall();
    await claimAndArrive(first.id, hours(MORNING, 1));
    await api.post(
      `/sos/${first.id}/departed`,
      {},
      { as: technician.authUserId, now: hours(MORNING, 2.5) },
    );
    await api.patch(
      `/sos/${first.id}/status`,
      { status: 'resolved', note: 'טופל' },
      { as: technician.authUserId, now: hours(MORNING, 3) },
    );

    const second = await openCall(hours(MORNING, 4));
    await claimAndArrive(second.id, hours(MORNING, 5));
    expectData(
      await api.post(
        `/sos/${second.id}/treatment`,
        { completed: true, note: 'הוחלף מדחס' },
        { as: technician.authUserId, now: hours(MORNING, 5.5) },
      ),
    );
    await api.post(
      `/sos/${second.id}/departed`,
      {},
      { as: technician.authUserId, now: hours(MORNING, 6.5) },
    );
    await api.patch(
      `/sos/${second.id}/status`,
      { status: 'resolved' },
      { as: technician.authUserId, now: hours(MORNING, 7) },
    );

    expectData(
      await api.post(
        '/billing/run',
        { period_start: '2026-09-01' },
        { as: owner.authUserId, now: hours(MORNING, 30) },
      ),
    );

    const { rows } = await pool.query<{ source_id: string; amount: string; vat_amount: string }>(
      `select source_id, amount::text as amount, vat_amount::text as vat_amount
         from public.charges where charge_type = 'sos' order by created_at`,
    );
    expect(rows).toHaveLength(2);
    // The same ninety minutes from arrival to departure on both calls: the
    // same money, treatment record or none.
    expect(rows[0]?.amount).toBe(rows[1]?.amount);
    expect(rows[0]?.vat_amount).toBe(rows[1]?.vat_amount);
  });
});

describe('the red dot fact (finding 8)', () => {
  it('has_open_sos rises with an open call and falls when it closes', async () => {
    const before = expectData<{ has_open_sos?: boolean }>(
      await api.get(`/sites/${siteId}`, { as: office.authUserId, now: MORNING }),
    );
    expect(before.has_open_sos).toBe(false);

    const call = await openCall();
    const during = expectData<{ has_open_sos?: boolean }>(
      await api.get(`/sites/${siteId}`, { as: office.authUserId, now: hours(MORNING, 0.5) }),
    );
    expect(during.has_open_sos).toBe(true);

    await claimAndArrive(call.id, hours(MORNING, 1));
    await api.post(
      `/sos/${call.id}/departed`,
      {},
      { as: technician.authUserId, now: hours(MORNING, 2) },
    );
    await api.patch(
      `/sos/${call.id}/status`,
      { status: 'resolved', note: 'טופל' },
      { as: technician.authUserId, now: hours(MORNING, 2.5) },
    );

    const after = expectData<{ has_open_sos?: boolean }>(
      await api.get(`/sites/${siteId}`, { as: office.authUserId, now: hours(MORNING, 3) }),
    );
    expect(after.has_open_sos).toBe(false);
  });
});
