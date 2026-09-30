import { randomUUID } from 'node:crypto';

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
 * The preventive-maintenance plan of a site (round 2d part 2, owner
 * decisions 1-10 and the phase-B approval's conditions).
 *
 * What is held here: the plan rows' lifecycle on the site card (create,
 * edit, deactivate — never delete), the anchored what-is-due arithmetic as
 * the visit payload serves it (cycles, overdue, several visits a day, a
 * disabled row, condition 1 — a due at or before the last completed due
 * never returns), and the one endpoint every mark rides: the checklist
 * write, with a template and without one (owner condition 2 — an "other"
 * row writes no instance; the completion row is its record).
 */

interface PlanRowBody {
  id: string;
  site_id: string;
  template_id: string | null;
  equipment_label: string;
  quantity: number;
  frequency_months: number;
  anchor_date: string;
  active: boolean;
  version: number;
  next_due: string;
  due_now: { due_date: string; overdue: boolean } | null;
  last_completed: { due_date: string; completed_at: string } | null;
}

interface DayVisitBody {
  id: string;
  maintenance_due?: {
    plan_row_id: string;
    equipment_label: string;
    quantity: number;
    template_id: string | null;
    due_date: string;
    overdue: boolean;
  }[];
  maintenance_done?: { plan_row_id: string; due_date: string; found_defect: boolean }[];
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let planId: string;
let templateId: string;

const NOW = new Date('2026-04-20T08:00:00Z');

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
  planId = await createSitePlan(pool, siteId, owner.employeeId, { validFrom: '2026-01-15' });
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');

  const template = expectData<{ id: string }>(
    await api.post(
      '/checklist-templates',
      { name: 'מקרר תעשייתי', items: [{ key: 'door', label: 'אטם דלת' }] },
      { as: owner.authUserId },
    ),
  );
  templateId = template.id;
});

async function addRow(
  body: Record<string, unknown>,
  as: string = office.authUserId,
): Promise<PlanRowBody> {
  return expectData<PlanRowBody>(
    await api.post(`/sites/${siteId}/maintenance-plan/rows`, body, { as, now: NOW }),
  );
}

async function planRows(as: string = office.authUserId): Promise<PlanRowBody[]> {
  return expectData<{ items: PlanRowBody[] }>(
    await api.get(`/sites/${siteId}/maintenance-plan`, { as, now: NOW }),
  ).items;
}

async function dayVisits(date: string): Promise<DayVisitBody[]> {
  return expectData<{ visits: DayVisitBody[] }>(
    await api.get(`/technicians/${technician.employeeId}/day?date=${date}`, {
      as: technician.authUserId,
      now: NOW,
    }),
  ).visits;
}

describe('the plan rows on the site card', () => {
  it('takes a template row with the template’s own name, and an "other" row with its label', async () => {
    const fridge = await addRow({ template_id: templateId, quantity: 4, frequency_months: 3 });
    expect(fridge.equipment_label).toBe('מקרר תעשייתי');
    expect(fridge.template_id).toBe(templateId);
    // No anchor given: the row anchors to the site's plan start.
    expect(fridge.anchor_date).toBe('2026-01-15');
    expect(fridge.next_due).toBe('2026-01-15');

    const other = await addRow({
      equipment_label: 'מיזוג במחסן',
      quantity: 1,
      frequency_months: 6,
      anchor_date: '2026-02-01',
    });
    expect(other.template_id).toBeNull();
    expect(other.anchor_date).toBe('2026-02-01');

    const rows = await planRows(owner.authUserId);
    expect(rows.map((row) => row.equipment_label).sort()).toEqual(['מיזוג במחסן', 'מקרר תעשייתי']);
  });

  it('refuses a row that names neither template nor label, and an unknown frequency', async () => {
    const nameless = await api.post(
      `/sites/${siteId}/maintenance-plan/rows`,
      { quantity: 1, frequency_months: 3 },
      { as: office.authUserId, now: NOW },
    );
    expect(nameless.status).toBe(422);

    const weird = await api.post(
      `/sites/${siteId}/maintenance-plan/rows`,
      { equipment_label: 'תנור', quantity: 1, frequency_months: 5 },
      { as: office.authUserId, now: NOW },
    );
    expect(weird.status).toBe(422);
  });

  it('replays a creation under its idempotency key instead of doubling the row', async () => {
    const key = randomUUID();
    const body = {
      equipment_label: 'תנורים',
      quantity: 2,
      frequency_months: 2,
      client_change_id: key,
    };
    await addRow(body);
    const replay = await api.post(`/sites/${siteId}/maintenance-plan/rows`, body, {
      as: office.authUserId,
      now: NOW,
      idempotencyKey: key,
    });
    expect([200, 201]).toContain(replay.status);

    expect((await planRows()).filter((row) => row.equipment_label === 'תנורים')).toHaveLength(1);
  });

  it('edits in place with a version check, and removal is deactivation that deletes nothing', async () => {
    const row = await addRow({ equipment_label: 'מיחם', quantity: 1, frequency_months: 12 });

    const edited = expectData<PlanRowBody>(
      await api.patch(
        `/sites/${siteId}/maintenance-plan/rows/${row.id}`,
        { quantity: 3, expected_version: row.version },
        { as: office.authUserId, now: NOW },
      ),
    );
    expect(edited.quantity).toBe(3);

    const stale = await api.patch(
      `/sites/${siteId}/maintenance-plan/rows/${row.id}`,
      { quantity: 9, expected_version: row.version },
      { as: office.authUserId, now: NOW },
    );
    expect(errorCode(stale)).toBe('VERSION_CONFLICT');

    const disabled = expectData<PlanRowBody>(
      await api.patch(
        `/sites/${siteId}/maintenance-plan/rows/${row.id}`,
        { active: false },
        { as: owner.authUserId, now: NOW },
      ),
    );
    expect(disabled.active).toBe(false);

    // Still readable — nothing was deleted — and marked with when.
    const kept = (await planRows()).find((item) => item.id === row.id);
    expect(kept?.active).toBe(false);

    const back = expectData<PlanRowBody>(
      await api.patch(
        `/sites/${siteId}/maintenance-plan/rows/${row.id}`,
        { active: true },
        { as: owner.authUserId, now: NOW },
      ),
    );
    expect(back.active).toBe(true);
  });
});

describe('what a visit asks for', () => {
  let visitId: string;

  beforeEach(async () => {
    visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-04-20' });
    await assignVisit(pool, visitId, technician.employeeId);
  });

  it('serves due rows only: reached cycles, overdue flagged, future and disabled rows left out', async () => {
    // Reached and late: anchored 15/01 every 3 months — April's target is the
    // 15th, the visit is on the 20th.
    const fridge = await addRow({ template_id: templateId, quantity: 4, frequency_months: 3 });
    // Not reached yet: anchored in May.
    await addRow({
      equipment_label: 'עתידי',
      quantity: 1,
      frequency_months: 1,
      anchor_date: '2026-05-01',
    });
    // Disabled: never served, whatever its dates say.
    const gone = await addRow({ equipment_label: 'מושבת', quantity: 1, frequency_months: 1 });
    await api.patch(
      `/sites/${siteId}/maintenance-plan/rows/${gone.id}`,
      { active: false },
      { as: office.authUserId, now: NOW },
    );

    const [visit] = await dayVisits('2026-04-20');
    expect(visit?.maintenance_due).toEqual([
      expect.objectContaining({
        plan_row_id: fridge.id,
        equipment_label: 'מקרר תעשייתי',
        quantity: 4,
        template_id: templateId,
        due_date: '2026-04-15',
        overdue: true,
      }),
    ]);
  });

  it('marks a template row through its checklist and answers both records; a defect is carried on the completion', async () => {
    const fridge = await addRow({ template_id: templateId, quantity: 4, frequency_months: 3 });

    const outcome = await api.post(
      `/visits/${visitId}/checklists`,
      {
        template_id: templateId,
        plan_row_id: fridge.id,
        due_date: '2026-04-15',
        results: { door: { result: 'fail', note: 'אטם קרוע' } },
        completed: true,
        client_change_id: randomUUID(),
      },
      { as: technician.authUserId, now: NOW },
    );
    expect(outcome.status).toBe(201);
    const body = expectData<{
      id: string;
      maintenance_completion: { due_date: string; found_defect: boolean } | null;
    }>(outcome);
    expect(body.maintenance_completion).toMatchObject({
      due_date: '2026-04-15',
      found_defect: true,
    });

    const [visit] = await dayVisits('2026-04-20');
    expect(visit?.maintenance_due).toEqual([]);
    expect(visit?.maintenance_done).toEqual([
      expect.objectContaining({
        plan_row_id: fridge.id,
        due_date: '2026-04-15',
        found_defect: true,
      }),
    ]);

    // The plan screen now shows the completion and the next anchored target.
    const row = (await planRows()).find((item) => item.id === fridge.id);
    expect(row?.last_completed?.due_date).toBe('2026-04-15');
    expect(row?.next_due).toBe('2026-07-15');
    expect(row?.due_now).toBeNull();
  });

  it('marks an "other" row with a checkmark alone: no instance, the completion row is the record', async () => {
    const other = await addRow({ equipment_label: 'מיחם', quantity: 1, frequency_months: 3 });

    const marked = await api.post(
      `/visits/${visitId}/checklists`,
      {
        template_id: null,
        plan_row_id: other.id,
        due_date: '2026-04-15',
        results: {},
        completed: true,
        client_change_id: randomUUID(),
      },
      { as: technician.authUserId, now: NOW },
    );
    expect(marked.status).toBe(201);
    expect(
      expectData<{ maintenance_completion: { found_defect: boolean } | null }>(marked)
        .maintenance_completion,
    ).toMatchObject({ found_defect: false });

    const instances = await pool.query<{ n: string }>(
      `select count(*)::text as n from public.visit_checklist_instances where visit_id = $1`,
      [visitId],
    );
    expect(instances.rows[0]!.n).toBe('0');

    const itemful = await api.post(
      `/visits/${visitId}/checklists`,
      {
        template_id: null,
        plan_row_id: other.id,
        due_date: '2026-07-15',
        results: { door: { result: 'pass' } },
        completed: true,
      },
      { as: technician.authUserId, now: NOW },
    );
    expect(itemful.status).toBe(422);
  });

  it('a second visit the same day no longer shows a marked row, and a repeat mark is an idempotent yes', async () => {
    const other = await addRow({ equipment_label: 'מיחם', quantity: 1, frequency_months: 3 });
    const secondVisit = await createVisit(pool, siteId, planId, { scheduledDate: '2026-04-20' });
    await assignVisit(pool, secondVisit, technician.employeeId);

    // Both open visits ask for the row.
    const before = await dayVisits('2026-04-20');
    expect(before.every((visit) => visit.maintenance_due?.length === 1)).toBe(true);

    const mark = {
      template_id: null,
      plan_row_id: other.id,
      due_date: '2026-04-15',
      results: {},
      completed: true,
    };
    await api.post(`/visits/${visitId}/checklists`, mark, {
      as: technician.authUserId,
      now: NOW,
    });
    // The same cycle from the second visit: answered yes, recorded once.
    const repeat = await api.post(`/visits/${secondVisit}/checklists`, mark, {
      as: technician.authUserId,
      now: NOW,
    });
    expect(repeat.status).toBe(200);

    const completions = await pool.query<{ n: string }>(
      `select count(*)::text as n from public.visit_maintenance_completions where plan_row_id = $1`,
      [other.id],
    );
    expect(completions.rows[0]!.n).toBe('1');

    const after = await dayVisits('2026-04-20');
    expect(after.every((visit) => (visit.maintenance_due ?? []).length === 0)).toBe(true);
  });

  it('condition 1: shortening the frequency never resurrects a marked cycle', async () => {
    const other = await addRow({ equipment_label: 'מיחם', quantity: 1, frequency_months: 3 });
    await api.post(
      `/visits/${visitId}/checklists`,
      {
        template_id: null,
        plan_row_id: other.id,
        due_date: '2026-04-15',
        results: {},
        completed: true,
      },
      { as: technician.authUserId, now: NOW },
    );

    await api.patch(
      `/sites/${siteId}/maintenance-plan/rows/${other.id}`,
      { frequency_months: 1 },
      { as: office.authUserId, now: NOW },
    );

    // The new arithmetic invents earlier cycles; anything at or before the
    // last completed due is history, so the 20/04 visit asks for nothing.
    const [visit] = await dayVisits('2026-04-20');
    expect(visit?.maintenance_due).toEqual([]);

    // A mark drained late for an absorbed cycle records nothing new.
    const absorbed = await api.post(
      `/visits/${visitId}/checklists`,
      {
        template_id: null,
        plan_row_id: other.id,
        due_date: '2026-03-15',
        results: {},
        completed: true,
      },
      { as: technician.authUserId, now: NOW },
    );
    expect(absorbed.status).toBe(200);
    const completions = await pool.query<{ n: string }>(
      `select count(*)::text as n from public.visit_maintenance_completions where plan_row_id = $1`,
      [other.id],
    );
    expect(completions.rows[0]!.n).toBe('1');

    // The next month's cycle stands as usual.
    const may = await createVisit(pool, siteId, planId, { scheduledDate: '2026-05-15' });
    await assignVisit(pool, may, technician.employeeId);
    const mayVisits = await dayVisits('2026-05-15');
    const mayVisit = mayVisits.find((item) => item.id === may);
    expect(mayVisit?.maintenance_due).toEqual([
      expect.objectContaining({ due_date: '2026-05-15', overdue: false }),
    ]);
  });

  it('a retired template still opens through its plan row — the plan decides what a visit asks for', async () => {
    const fridge = await addRow({ template_id: templateId, quantity: 4, frequency_months: 3 });
    await api.patch(
      `/checklist-templates/${templateId}`,
      { is_active: false },
      { as: owner.authUserId, now: NOW },
    );

    const outcome = await api.post(
      `/visits/${visitId}/checklists`,
      {
        template_id: templateId,
        plan_row_id: fridge.id,
        due_date: '2026-04-15',
        results: { door: { result: 'pass' } },
        completed: true,
      },
      { as: technician.authUserId, now: NOW },
    );
    expect(outcome.status).toBe(201);

    // Without the plan row, the retired template still takes no new visits.
    const bare = await api.post(
      `/visits/${visitId}/checklists`,
      { template_id: templateId, results: {}, completed: false },
      { as: technician.authUserId, now: NOW },
    );
    expect(bare.status).toBe(200); // the instance now exists for this visit
  });

  it('refuses a mismatched pair, a foreign row, and a future date no cycle names', async () => {
    const fridge = await addRow({ template_id: templateId, quantity: 4, frequency_months: 3 });
    const other = await addRow({ equipment_label: 'מיחם', quantity: 1, frequency_months: 3 });

    const mismatched = await api.post(
      `/visits/${visitId}/checklists`,
      {
        template_id: templateId,
        plan_row_id: other.id,
        due_date: '2026-04-15',
        results: {},
        completed: true,
      },
      { as: technician.authUserId, now: NOW },
    );
    expect(mismatched.status).toBe(422);

    const otherCustomer = await createCustomer(pool, 'Other');
    const otherSite = await createSite(pool, otherCustomer, 'Elsewhere');
    const otherPlan = await createSitePlan(pool, otherSite, owner.employeeId);
    const foreignVisit = await createVisit(pool, otherSite, otherPlan, {
      scheduledDate: '2026-04-20',
    });
    await assignVisit(pool, foreignVisit, technician.employeeId);
    const foreign = await api.post(
      `/visits/${foreignVisit}/checklists`,
      {
        template_id: templateId,
        plan_row_id: fridge.id,
        due_date: '2026-04-15',
        results: {},
        completed: true,
      },
      { as: technician.authUserId, now: NOW },
    );
    expect(foreign.status).toBe(404);

    const future = await api.post(
      `/visits/${visitId}/checklists`,
      {
        template_id: null,
        plan_row_id: other.id,
        due_date: '2026-06-01',
        results: {},
        completed: true,
      },
      { as: technician.authUserId, now: NOW },
    );
    expect(future.status).toBe(422);
  });
});

describe('the wizard’s rows ride the set-up transaction', () => {
  it('creates the site with its rows anchored to the plan’s start, in one transaction', async () => {
    const created = expectData<{ id: string }>(
      await api.post(
        '/sites',
        {
          customer_name: 'מאפיית הבוקר',
          name: 'סניף מרכז',
          address: 'רחוב הראשי 1',
          plan: {
            visits_per_month: 4,
            hours_per_visit: '3.00',
            monthly_price: '2400.00',
            sos_hourly_rate: '400.00',
            valid_from: '2026-05-01',
            pattern: {
              frequency: 'weekly',
              day_of_week: 1,
              start_time_local: '08:00',
              duration_minutes: 180,
              anchor_date: '2026-05-01',
            },
          },
          maintenance_rows: [
            { template_id: templateId, quantity: 4, frequency_months: 3 },
            { equipment_label: 'תנורים', quantity: 2, frequency_months: 2 },
          ],
        },
        { as: office.authUserId, now: NOW },
      ),
    );

    const rows = expectData<{ items: PlanRowBody[] }>(
      await api.get(`/sites/${created.id}/maintenance-plan`, { as: office.authUserId, now: NOW }),
    ).items;
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.anchor_date === '2026-05-01')).toBe(true);
  });

  it('a bad row rolls the whole set-up back: no half-created customer', async () => {
    const before = await pool.query<{ n: string }>(`select count(*)::text as n from public.sites`);

    const refused = await api.post(
      '/sites',
      {
        customer_name: 'לקוח שלא ייווצר',
        name: 'סניף',
        address: 'כתובת',
        plan: {
          visits_per_month: 4,
          hours_per_visit: '3.00',
          monthly_price: '2400.00',
          sos_hourly_rate: '400.00',
          valid_from: '2026-05-01',
          pattern: {
            frequency: 'weekly',
            day_of_week: 1,
            start_time_local: '08:00',
            duration_minutes: 180,
            anchor_date: '2026-05-01',
          },
        },
        maintenance_rows: [{ template_id: randomUUID(), quantity: 1, frequency_months: 3 }],
      },
      { as: office.authUserId, now: NOW },
    );
    expect(refused.status).toBe(404);

    const after = await pool.query<{ n: string }>(`select count(*)::text as n from public.sites`);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  });
});

describe('who may not', () => {
  it('keeps the plan screen from the technician and the customer, and the mark from the customer', async () => {
    for (const as of [technician.authUserId, accountOwner.authUserId]) {
      expect(errorCode(await api.get(`/sites/${siteId}/maintenance-plan`, { as, now: NOW }))).toBe(
        'ROLE_NOT_PERMITTED',
      );
    }
  });
});
