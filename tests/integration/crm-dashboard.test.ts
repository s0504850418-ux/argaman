import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { LEAD_STAGES } from '@argaman/shared-types';

import { createPool } from '../helpers/database.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createLead,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The CRM dashboard: direct aggregates and nothing else.
 *
 * Every number here is a count of rows that exist, and every one is
 * reproducible by opening the list with the matching filter — which is what
 * the last case in this file actually checks. There is no forecast, no score
 * and no projected revenue, and their absence is the point: a forecast is a
 * claim about the future dressed as a measurement, and nobody has decided how
 * this business would make one.
 */

interface DashboardShape {
  business_date: string;
  new_leads_last_30_days: number;
  open_leads: number;
  unassigned: number;
  won: number;
  lost: number;
  converted: number;
  follow_ups_due_today: number;
  follow_ups_overdue: number;
  open_without_follow_up: number;
  by_stage: { stage: string; count: number }[];
}

const NOW = new Date('2026-09-15T11:00:00.000Z');

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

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

  const customerId = await createCustomer(pool, 'לקוח');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

const dashboard = async (as: string): Promise<DashboardShape> =>
  expectData<DashboardShape>(await api.get('/crm/dashboard', { as, now: NOW }));

describe('what it counts', () => {
  it('starts at zero without inventing a stage', async () => {
    const result = await dashboard(officeStaff.authUserId);

    expect(result.open_leads).toBe(0);
    // Every stage appears, including the empty ones. A pipeline with a stage
    // missing reads as though nothing ever passes through it.
    expect(result.by_stage.map((entry) => entry.stage)).toEqual([...LEAD_STAGES]);
    expect(result.by_stage.every((entry) => entry.count === 0)).toBe(true);
  });

  it('counts each stage separately', async () => {
    await createLead(pool, ownerAdmin.employeeId, { stage: 'new' });
    await createLead(pool, ownerAdmin.employeeId, { stage: 'new' });
    await createLead(pool, ownerAdmin.employeeId, { stage: 'negotiation' });
    await createLead(pool, ownerAdmin.employeeId, { stage: 'won' });
    await createLead(pool, ownerAdmin.employeeId, { stage: 'lost', lostReason: 'מחיר' });

    const result = await dashboard(officeStaff.authUserId);
    const byStage = new Map(result.by_stage.map((entry) => [entry.stage, entry.count]));

    expect(byStage.get('new')).toBe(2);
    expect(byStage.get('negotiation')).toBe(1);
    expect(result.won).toBe(1);
    expect(result.lost).toBe(1);
    expect(result.open_leads).toBe(3);
  });

  it('counts the unassigned pool, because it is the one that needs a person', async () => {
    await createLead(pool, ownerAdmin.employeeId, { assignedEmployeeId: officeStaff.employeeId });
    await createLead(pool, ownerAdmin.employeeId);
    await createLead(pool, ownerAdmin.employeeId);

    expect((await dashboard(officeStaff.authUserId)).unassigned).toBe(2);
  });

  it('separates today from overdue, by business date', async () => {
    await createLead(pool, ownerAdmin.employeeId, {
      nextFollowUpAt: '2026-09-15T06:00:00.000Z',
    });
    await createLead(pool, ownerAdmin.employeeId, {
      nextFollowUpAt: '2026-09-14T06:00:00.000Z',
    });
    await createLead(pool, ownerAdmin.employeeId, {
      nextFollowUpAt: '2026-09-20T06:00:00.000Z',
    });

    const result = await dashboard(officeStaff.authUserId);

    expect(result.follow_ups_due_today).toBe(1);
    expect(result.follow_ups_overdue).toBe(1);
  });

  it('leaves a closed lead out of the attention counts', async () => {
    await createLead(pool, ownerAdmin.employeeId, {
      stage: 'lost',
      lostReason: 'לא ענו',
      nextFollowUpAt: '2026-09-01T06:00:00.000Z',
    });

    const result = await dashboard(officeStaff.authUserId);

    expect(result.follow_ups_overdue).toBe(0);
    expect(result.open_leads).toBe(0);
  });

  it('counts an open lead nobody has scheduled anything for', async () => {
    await createLead(pool, ownerAdmin.employeeId);

    // The quietly forgotten ones. Neither today nor overdue, which is exactly
    // why they need a number of their own.
    expect((await dashboard(officeStaff.authUserId)).open_without_follow_up).toBe(1);
  });

  it('counts conversions, which is not the same number as won', async () => {
    await createLead(pool, ownerAdmin.employeeId, { stage: 'won' });
    const converted = await createLead(pool, ownerAdmin.employeeId, { stage: 'won' });
    // The wizard's full payload: since round 2b the conversion carries the
    // site's first plan (DECISIONS.md §5 amended).
    await api.post(
      `/leads/${converted}/convert`,
      {
        site_address: 'רחוב עזה 12',
        plan: {
          visits_per_month: 4,
          hours_per_visit: '2',
          monthly_price: '2400.00',
          valid_from: '2026-09-20',
          pattern: {
            frequency: 'weekly',
            day_of_week: 0,
            start_time_local: '08:00',
            duration_minutes: 120,
            anchor_date: '2026-09-20',
          },
        },
      },
      { as: officeStaff.authUserId, now: NOW },
    );

    const result = await dashboard(officeStaff.authUserId);

    expect(result.won).toBe(2);
    expect(result.converted).toBe(1);
  });

  it('leaves a deleted lead out of every count', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId);
    await api.delete(`/leads/${leadId}`, { as: ownerAdmin.authUserId });

    expect((await dashboard(ownerAdmin.authUserId)).open_leads).toBe(0);
  });

  it('counts unassigned leads the same way the list it links to does', async () => {
    /*
     * The regression. The dashboard counts unassigned leads that are still
     * open; the card linked to a list that did not carry the same restriction,
     * so a tile reading three sat above a table of fifteen, and neither number
     * could be reconciled with the other.
     */
    await createLead(pool, ownerAdmin.employeeId, { stage: 'lost', lostReason: 'לא ענו' });
    await createLead(pool, ownerAdmin.employeeId, { stage: 'won' });
    await createLead(pool, ownerAdmin.employeeId);
    await createLead(pool, ownerAdmin.employeeId);

    const counted = (await dashboard(officeStaff.authUserId)).unassigned;
    const listed = expectData<{ items: unknown[] }>(
      await api.get('/leads?unassigned=1&open_only=1', {
        as: officeStaff.authUserId,
        now: NOW,
      }),
    );

    expect(counted).toBe(2);
    expect(listed.items).toHaveLength(counted);
  });

  it('would disagree without the open_only half, which is why the link carries it', async () => {
    await createLead(pool, ownerAdmin.employeeId, { stage: 'lost', lostReason: 'לא ענו' });
    await createLead(pool, ownerAdmin.employeeId);

    const counted = (await dashboard(officeStaff.authUserId)).unassigned;
    const withoutOpenOnly = expectData<{ items: unknown[] }>(
      await api.get('/leads?unassigned=1', { as: officeStaff.authUserId, now: NOW }),
    );

    // Stated rather than hidden: the API filter is honest on its own, and the
    // pairing is the caller's job — which is why leadsHref applies it and a
    // unit test guards that it always will.
    expect(counted).toBe(1);
    expect(withoutOpenOnly.items).toHaveLength(2);
  });

  it('agrees with the list it claims to summarise', async () => {
    await createLead(pool, ownerAdmin.employeeId, { nextFollowUpAt: '2026-09-14T06:00:00.000Z' });
    await createLead(pool, ownerAdmin.employeeId, { nextFollowUpAt: '2026-09-14T07:00:00.000Z' });

    const counted = (await dashboard(officeStaff.authUserId)).follow_ups_overdue;
    const listed = expectData<{ items: unknown[] }>(
      await api.get('/leads?follow_up=overdue', { as: officeStaff.authUserId, now: NOW }),
    );

    // A lead the list calls overdue and the dashboard does not count is worse
    // than either answer alone, so the two share their rule.
    expect(counted).toBe(listed.items.length);
  });
});

describe('who may read it', () => {
  it('serves the roles that hold the CRM row', async () => {
    for (const actor of [ownerAdmin, officeStaff]) {
      expect((await api.get('/crm/dashboard', { as: actor.authUserId })).status).toBe(200);
    }
  });

  it('is closed to a technician and to a customer', async () => {
    for (const actor of [technician, accountOwner]) {
      expect(errorCode(await api.get('/crm/dashboard', { as: actor.authUserId }))).toBe(
        'ROLE_NOT_PERMITTED',
      );
    }
  });
});
