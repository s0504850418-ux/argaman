import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, expectData } from '../helpers/api.ts';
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
import { createOfflineHarness } from '../helpers/offline.ts';
import type { OfflineHarness } from '../helpers/offline.ts';

/**
 * A technician's day of preventive maintenance with no signal (round 2d
 * part 2, through the same engine the app ships).
 *
 * The plan asks for two rows on the visit: one behind a checklist template
 * and one "other" row, which has no template and writes no instance — the
 * completion row is its record (owner condition 2). Both marks ride the one
 * existing queue action, `checklist_results` (owner condition 10), queued in
 * airplane mode and drained on reconnection. What is asserted afterwards is
 * the server's own truth: exactly one completion per row, the instance only
 * where a template exists, and a lost answer never doubling a completion.
 */

interface PlanRowBody {
  id: string;
  template_id: string | null;
  equipment_label: string;
}

interface DayVisitBody {
  id: string;
  maintenance_due?: { plan_row_id: string; template_id: string | null; due_date: string }[];
  maintenance_done?: { plan_row_id: string; due_date: string; found_defect: boolean }[];
}

let pool: Pool;
let api: TestApi;
let harness: OfflineHarness;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let siteId: string;
let visitId: string;
let templateId: string;
let templateRow: PlanRowBody;
let otherRow: PlanRowBody;

const NOW = new Date('2026-09-10T06:00:00.000Z');
const VISIT_DATE = '2026-09-10';

async function completions(): Promise<
  { plan_row_id: string; due_date: string; checklist_instance_id: string | null }[]
> {
  const { rows } = await pool.query<{
    plan_row_id: string;
    due_date: string;
    checklist_instance_id: string | null;
  }>(
    `select plan_row_id, due_date::text as due_date, checklist_instance_id
       from public.visit_maintenance_completions
      where visit_id = $1
      order by due_date, plan_row_id`,
    [visitId],
  );
  return rows;
}

async function instanceCount(): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `select count(*)::text as count from public.visit_checklist_instances where visit_id = $1`,
    [visitId],
  );
  return Number(rows[0]!.count);
}

async function dayVisit(): Promise<DayVisitBody> {
  const day = expectData<{ visits: DayVisitBody[] }>(
    await api.get(`/technicians/${technician.employeeId}/day?date=${VISIT_DATE}`, {
      as: technician.authUserId,
      now: NOW,
    }),
  );
  const visit = day.visits.find((entry) => entry.id === visitId);
  expect(visit).toBeDefined();
  return visit!;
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

  owner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician', { fullName: 'אבי הטכנאי' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Branch');
  await createCustomerUser(pool, customerId, 'primary_account_owner');
  const planId = await createSitePlan(pool, siteId, owner.employeeId, {
    validFrom: '2026-01-10',
  });
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: VISIT_DATE });
  await assignVisit(pool, visitId, technician.employeeId);

  templateId = expectData<{ id: string }>(
    await api.post(
      '/checklist-templates',
      { name: 'מקרר תעשייתי', items: [{ key: 'door', label: 'אטם דלת' }] },
      { as: owner.authUserId },
    ),
  ).id;

  // The plan: a template row whose cycle lands on the visit's day, and an
  // "other" row that reaches the same day on its own anchor.
  templateRow = expectData<PlanRowBody>(
    await api.post(
      `/sites/${siteId}/maintenance-plan/rows`,
      { template_id: templateId, quantity: 2, frequency_months: 6, anchor_date: '2026-03-10' },
      { as: office.authUserId, now: NOW },
    ),
  );
  otherRow = expectData<PlanRowBody>(
    await api.post(
      `/sites/${siteId}/maintenance-plan/rows`,
      {
        equipment_label: 'משאבת ניקוז',
        quantity: 1,
        frequency_months: 1,
        anchor_date: '2026-08-10',
      },
      { as: office.authUserId, now: NOW },
    ),
  );

  harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
});

/** The three writes the field screen queues for this day, in the app's order. */
async function queueTheDay(): Promise<void> {
  // The template's checklist, item by item, then its completion — which also
  // marks the plan row's cycle, on the same queued action.
  await harness.engine.queueChange({
    entity: 'checklist',
    entityId: `${visitId}/${templateId}`,
    operation: {
      kind: 'checklist_results',
      templateId,
      results: { door: { result: 'pass', note: null } },
      completed: false,
      baseResults: { door: null },
    },
    localBaseVersion: 0,
    clientChangeId: randomUUID(),
  });
  await harness.engine.queueChange({
    entity: 'checklist',
    entityId: `${visitId}/${templateId}`,
    operation: {
      kind: 'checklist_results',
      templateId,
      results: {},
      completed: true,
      baseResults: {},
      planRowId: templateRow.id,
      dueDate: VISIT_DATE,
    },
    localBaseVersion: 0,
    clientChangeId: randomUUID(),
  });
  // The "other" row: one confirming tap, no checklist, no instance.
  await harness.engine.queueChange({
    entity: 'checklist',
    entityId: `${visitId}/row:${otherRow.id}`,
    operation: {
      kind: 'checklist_results',
      templateId: null,
      results: {},
      completed: true,
      planRowId: otherRow.id,
      dueDate: VISIT_DATE,
    },
    localBaseVersion: 0,
    clientChangeId: randomUUID(),
  });
}

describe('a day of preventive maintenance with no signal', () => {
  it('queues both marks in airplane mode and lands them once on reconnection', async () => {
    // The day as the phone cached it before the signal went: both rows due.
    const before = await dayVisit();
    expect(before.maintenance_due?.map((entry) => entry.plan_row_id).sort()).toEqual(
      [templateRow.id, otherRow.id].sort(),
    );
    expect(before.maintenance_done).toEqual([]);

    harness.setOnline(false);
    await queueTheDay();
    expect((await harness.engine.drain()).applied).toBe(0);

    harness.setOnline(true);
    harness.setNow(new Date(NOW.getTime() + 60_000));
    const report = await harness.engine.drain();
    expect(report.applied).toBe(3);
    expect(report.conflicted + report.rejected).toBe(0);

    // The server's truth, exactly: one completion per row, the instance only
    // where a template exists, and nothing else.
    const recorded = await completions();
    expect(recorded).toHaveLength(2);
    const byRow = new Map(recorded.map((row) => [row.plan_row_id, row]));
    expect(byRow.get(templateRow.id)?.due_date).toBe(VISIT_DATE);
    expect(byRow.get(templateRow.id)?.checklist_instance_id).not.toBeNull();
    expect(byRow.get(otherRow.id)?.due_date).toBe(VISIT_DATE);
    expect(byRow.get(otherRow.id)?.checklist_instance_id).toBeNull();
    expect(await instanceCount()).toBe(1);

    // A second drain has nothing to say: the queue is empty, nothing repeats.
    const again = await harness.engine.drain();
    expect(again.applied + again.alreadyApplied + again.deferred).toBe(0);
    expect(await completions()).toHaveLength(2);

    // And the day now answers with the same truth: nothing due, both done.
    const after = await dayVisit();
    expect(after.maintenance_due).toEqual([]);
    expect(after.maintenance_done?.map((entry) => entry.plan_row_id).sort()).toEqual(
      [templateRow.id, otherRow.id].sort(),
    );
  });

  it('never doubles a completion when the answer is lost after the server committed', async () => {
    harness.setOnline(false);
    await queueTheDay();

    // The "other" mark's answer dies on the way back — the device cannot tell
    // this from a request that never arrived, which is the duplicate's cradle.
    harness.setOnline(true);
    harness.setFault((request) =>
      request.method === 'POST' &&
      request.path.includes('/checklists') &&
      (request.body as { plan_row_id?: string }).plan_row_id === otherRow.id
        ? 'drop_response'
        : null,
    );
    harness.setNow(new Date(NOW.getTime() + 60_000));
    await harness.engine.drain();
    expect(harness.faults).toHaveLength(1);

    // The server committed before the answer was lost: the completion exists.
    expect(await completions()).toHaveLength(2);

    // The retry, with the network honest again, lands as the same operation.
    harness.setFault(null);
    harness.setNow(new Date(NOW.getTime() + 30 * 60_000));
    const retry = await harness.engine.drain();
    expect(retry.applied + retry.alreadyApplied).toBe(1);
    expect(retry.conflicted + retry.rejected).toBe(0);

    // Still exactly one completion per row — the idempotency key answered the
    // replay, and UNIQUE(plan_row_id, due_date) stands behind it either way.
    const recorded = await completions();
    expect(recorded).toHaveLength(2);
    expect(recorded.filter((row) => row.plan_row_id === otherRow.id)).toHaveLength(1);
  });
});
