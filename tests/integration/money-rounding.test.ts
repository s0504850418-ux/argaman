import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { formatForDisplay } from '@argaman/business-rules';

import { formatMoney as webFormatMoney } from '../../apps/admin-web/src/lib/format.ts';
import { formatMoney as phoneFormatMoney } from '../../packages/mobile-core/src/format.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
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
 * Rounding and VAT on every billing path, through the real API and database.
 *
 * The rule is stated in `tests/unit/money-rounding.test.ts`. Here each path
 * issues a real charge from an awkward figure, and the same agorot are read
 * back four ways — what the billing run answered, what the database stored,
 * what the charge endpoint serves, and what the web and the phone print — and
 * Postgres's own rounding is asked to agree with the stored VAT.
 *
 *   path        net        VAT (18%, exact → rounded)     total
 *   plan        1,000.25   180.045   → 180.05             1,180.30
 *   overage         0.75     0.135   →   0.14                 0.89
 *   quote           2.75     0.495   →   0.50                 3.25
 *   surcharge   1,234.58   222.2244  → 222.22             1,456.80
 *   SOS, plan   500.00 (333.33 + 90 min: 166.665 → 166.67)   590.00
 *   SOS, terms  499.93 (250, 1:59:59: 249.9305 → 249.93)    589.92
 *   sum         3,238.26   582.90                          3,821.16
 *
 * VAT on the sum of the nets would be 582.89. The ledger is per charge, so
 * the balance is 3,821.16 — the sum of what each invoice says.
 */

interface Charge {
  id: string;
  charge_type: string;
  amount: string;
  vat_amount: string;
  total: string;
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let siteId: string;
let planId: string;

const MARCH = new Date('2026-03-10T08:00:00.000Z');

const EXPECTED: Record<string, { amount: string; vat: string; total: string; shown: string }> = {
  plan_monthly: { amount: '1000.25', vat: '180.05', total: '1180.30', shown: '₪1,180.30' },
  overage: { amount: '0.75', vat: '0.14', total: '0.89', shown: '₪0.89' },
  quote_work: { amount: '2.75', vat: '0.50', total: '3.25', shown: '₪3.25' },
  surcharge: { amount: '1234.58', vat: '222.22', total: '1456.80', shown: '₪1,456.80' },
  'sos:plan': { amount: '500.00', vat: '90.00', total: '590.00', shown: '₪590.00' },
  'sos:terms': { amount: '499.93', vat: '89.99', total: '589.92', shown: '₪589.92' },
};

let sosByRate: Record<string, string>;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

async function resolvedCall(seconds: number, termsId: string | null): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, claimed_by_employee_id, arrival_target_at,
        created_by_employee_id, status, claimed_at, technician_arrived_at,
        technician_departed_at, departure_source, departure_recorded_by_employee_id,
        resolved_at, contract_terms_id)
     values ($1, $2, $2, now() + interval '3 hours', $3, 'resolved', now(),
             now() - interval '10 hours' - ($4 || ' seconds')::interval,
             now() - interval '10 hours', 'technician', $2, now(), $5)
     returning id`,
    [siteId, technician.employeeId, owner.employeeId, String(seconds), termsId],
  );
  return rows[0]!.id;
}

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  planId = await createSitePlan(pool, siteId, owner.employeeId, {
    validFrom: '2026-01-01',
    monthlyPrice: '1000.25',
    sosHourlyRate: '333.33',
  });

  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-02' });
  await assignVisit(pool, visitId, technician.employeeId);
  const ticketId = await createTicket(pool, siteId, {
    visitId,
    createdByEmployeeId: office.employeeId,
  });

  await pool.query(
    `insert into public.time_overages
       (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason, status,
        tolerance_applied, created_by_employee_id, management_reviewed_by_employee_id,
        management_reviewed_at)
     values ($1, $2, 45, 0.75, 'פירוק', 'management_reviewed', false, $3, $4, now())`,
    [ticketId, siteId, technician.employeeId, owner.employeeId],
  );
  await pool.query(
    `insert into public.quotes
       (site_id, source, description, is_standard, outcome, agreed_price,
        closed_by_employee_id, closed_at, created_by_employee_id)
     values ($1, 'technician_identified', 'אטם', true, 'accepted', 2.75, $2, now(), $2)`,
    [siteId, owner.employeeId],
  );
  const catalog = await pool.query<{ id: string }>(
    `insert into public.maintenance_surcharges (name, amount) values ('תוספת בדיקה', 1234.58)
     returning id`,
  );
  await pool.query(
    `insert into public.surcharge_applications
       (site_id, surcharge_id, ticket_id, name, amount, status, requested_by_employee_id,
        decided_at, approval_channel, recorded_by_employee_id, approver_name)
     values ($1, $2, $3, 'תוספת בדיקה', 1234.58, 'approved', $4, now(), 'phone', $4, 'מנהל')`,
    [siteId, catalog.rows[0]!.id, ticketId, office.employeeId],
  );

  const terms = await pool.query<{ id: string }>(
    `insert into public.site_contract_terms (site_id, agreed_sos_rate, valid_from, created_by_employee_id)
     values ($1, 250.00, '2026-01-01', $2) returning id`,
    [siteId, owner.employeeId],
  );
  sosByRate = {
    'sos:plan': await resolvedCall(90 * 60, null),
    'sos:terms': await resolvedCall(2 * 3600 - 1, terms.rows[0]!.id),
  };
});

function keyOf(charge: { charge_type: string; source_id: string }): string {
  if (charge.charge_type !== 'sos') return charge.charge_type;
  return charge.source_id === sosByRate['sos:plan'] ? 'sos:plan' : 'sos:terms';
}

async function runBilling() {
  return expectData<{
    issued: {
      charge_id: string;
      charge_type: string;
      source_id: string;
      amount: string;
      vat_amount: string;
    }[];
    problems: unknown[];
  }>(
    await api.post(
      '/billing/run',
      { period_start: '2026-03-01' },
      { as: owner.authUserId, now: MARCH },
    ),
  );
}

describe('every billing path, read back four ways', () => {
  it('stores, serves and prints the same agorot the rule gives, and Postgres rounds the VAT alike', async () => {
    const run = await runBilling();
    expect(run.problems).toEqual([]);
    expect(run.issued).toHaveLength(6);

    for (const issued of run.issued) {
      const key = keyOf(issued);
      const expected = EXPECTED[key]!;

      // 1. What the run answered.
      expect([issued.amount, issued.vat_amount], key).toEqual([expected.amount, expected.vat]);

      // 2. What the database stored, and Postgres's own half-away-from-zero
      //    rounding of 18% of it.
      const { rows } = await pool.query<{
        amount: string;
        vat_amount: string;
        pg_vat: string;
        pg_total: string;
      }>(
        `select amount::text as amount, vat_amount::text as vat_amount,
                round(amount * 0.18, 2)::text as pg_vat,
                (amount + vat_amount)::text as pg_total
           from public.charges where id = $1`,
        [issued.charge_id],
      );
      expect(rows[0], key).toEqual({
        amount: expected.amount,
        vat_amount: expected.vat,
        pg_vat: expected.vat,
        pg_total: expected.total,
      });

      // 3. What the charge endpoint serves, the staff's and the account owner's.
      const served = expectData<Charge>(
        await api.get(`/sites/${siteId}/charges/${issued.charge_id}`, { as: owner.authUserId }),
      );
      expect([served.amount, served.vat_amount, served.total], key).toEqual([
        expected.amount,
        expected.vat,
        expected.total,
      ]);

      // 4. What the web, the phone and an API message print.
      expect(webFormatMoney(served.total), key).toBe(expected.shown);
      expect(phoneFormatMoney(served.total), key).toBe(expected.shown);
      expect(formatForDisplay(served.total), key).toBe(expected.shown);
    }
  });

  it("adds the site's balance from each charge as issued: 3,821.16, not VAT on the sum", async () => {
    await runBilling();

    const list = expectData<{ items: Charge[]; outstanding_balance: string }>(
      await api.get(`/sites/${siteId}/charges`, { as: owner.authUserId }),
    );
    expect(list.outstanding_balance).toBe('3821.16');
    expect(webFormatMoney(list.outstanding_balance)).toBe('₪3,821.16');

    const dashboard = expectData<{
      charges: { net_total: string; vat_total: string };
      receivables: { outstanding_balance: string };
    }>(await api.get('/financial-dashboard', { as: owner.authUserId }));
    expect(dashboard.charges).toMatchObject({ net_total: '3238.26', vat_total: '582.90' });
    expect(dashboard.receivables.outstanding_balance).toBe('3821.16');

    // Postgres agrees with the ledger's own sums.
    const { rows } = await pool.query<{ net: string; vat: string; gross: string }>(
      `select sum(amount)::text as net, sum(vat_amount)::text as vat,
              sum(amount + vat_amount)::text as gross from public.charges`,
    );
    expect(rows[0]).toEqual({ net: '3238.26', vat: '582.90', gross: '3821.16' });
  });

  it('asks a payment for the total to the agora, and caps a credit at the total with VAT', async () => {
    const run = await runBilling();
    const sos = run.issued.find((charge) => keyOf(charge) === 'sos:terms')!;
    const plan = run.issued.find((charge) => charge.charge_type === 'plan_monthly')!;

    const pay = (chargeId: string, amount: string) =>
      api.post(
        `/charges/${chargeId}/payment`,
        { amount, method: 'העברה בנקאית' },
        { as: owner.authUserId, idempotencyKey: randomUUID() },
      );
    expect(errorCode(await pay(sos.charge_id, '589.91'))).toBe('PARTIAL_PAYMENT_NOT_SUPPORTED');
    expect(errorCode(await pay(sos.charge_id, '589.93'))).toBe('PARTIAL_PAYMENT_NOT_SUPPORTED');
    // Three decimals are refused at the door, never truncated to match.
    expect(errorCode(await pay(sos.charge_id, '589.920'))).toBe('VALIDATION_FAILED');
    expect((await pay(sos.charge_id, '589.92')).status).toBe(201);

    const credit = (amount: string) =>
      api.post(
        '/credit-notes',
        { site_id: siteId, related_charge_id: plan.charge_id, amount, reason: 'בדיקת תקרה' },
        { as: owner.authUserId, idempotencyKey: randomUUID() },
      );
    const refused = await credit('1180.31');
    expect(errorCode(refused)).toBe('CREDIT_EXCEEDS_CHARGE');
    const error = (refused.body as { error: { message: string; details?: unknown } }).error;
    // The message prints the figures as the screens do, with no bidi marks
    // (the right-to-left mark Intl.NumberFormat put around the old figure).
    expect(error.message).toContain('₪1,180.30');
    expect(error.message).not.toContain('‏');
    expect((await credit('1180.30')).status).toBe(201);
  });
});
