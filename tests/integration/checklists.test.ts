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
 * Preventive maintenance checklists.
 *
 * ERD.md §9 puts these in MVP scope and describes them in two lines. What the
 * documents do not say is as load-bearing here as what they do: no rule makes a
 * checklist mandatory, none blocks a visit for an unfinished one, and none
 * forbids skipping an item. So these cases check that a partial checklist is
 * accepted, that a visit closes without one, and that the only refusals are the
 * ones somebody actually wrote down.
 */

interface Template {
  id: string;
  name: string;
  items: { key: string; label: string }[];
  is_active: boolean;
}

interface Instance {
  id: string;
  visit_id: string;
  template_id: string;
  template_name: string;
  items: { key: string; label: string }[];
  results: Record<
    string,
    {
      result: string;
      note?: string | null;
      /** The mark's signature (round 2c part ד.8); absent on old rows. */
      marked_by_employee_id?: string | null;
      marked_by_name?: string | null;
      marked_at?: string | null;
    }
  >;
  completed_at: string | null;
  completed_by_employee_id: string | null;
  version: number;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let otherTechnician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

let siteId: string;
let visitId: string;
let templateId: string;

const ITEMS = [
  { key: 'filters', label: 'ניקוי מסננים' },
  { key: 'gas', label: 'בדיקת לחץ גז' },
  { key: 'drain', label: 'ניקוז' },
];

async function record(
  as: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: unknown }> {
  return api.post(`/visits/${visitId}/checklists`, { template_id: templateId, ...body }, { as });
}

async function checklists(as: string): Promise<Instance[]> {
  return expectData<{ items: Instance[] }>(await api.get(`/visits/${visitId}/checklists`, { as }))
    .items;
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
  otherTechnician = await createEmployee(pool, 'technician', { fullName: 'טכנאי אחר' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId);
  await assignVisit(pool, visitId, technician.employeeId);

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');

  templateId = expectData<Template>(
    await api.post(
      '/checklist-templates',
      { name: 'תחזוקת מקרר', items: ITEMS },
      { as: officeStaff.authUserId },
    ),
  ).id;
});

describe('templates', () => {
  it('are written by the office and read by everybody who fills one in', async () => {
    const items = expectData<{ items: Template[] }>(
      await api.get('/checklist-templates', { as: technician.authUserId }),
    ).items;

    // A technician cannot fill in a list they may not read.
    expect(items.map((template) => template.name)).toEqual(['תחזוקת מקרר']);
    expect(items[0]!.items).toEqual(ITEMS);
  });

  it('refuse a technician or a senior technician writing one', async () => {
    for (const as of [technician.authUserId, senior.authUserId]) {
      const response = await api.post(
        '/checklist-templates',
        { name: 'רשימה שלי', items: ITEMS },
        { as },
      );
      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('are invisible to a customer', async () => {
    const response = await api.get('/checklist-templates', { as: accountOwner.authUserId });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuse a second template with the same name', async () => {
    const response = await api.post(
      '/checklist-templates',
      { name: 'תחזוקת מקרר', items: ITEMS },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('CONFLICT');
  });

  it('refuse two items sharing a key', async () => {
    const response = await api.post(
      '/checklist-templates',
      {
        name: 'רשימה כפולה',
        items: [
          { key: 'gas', label: 'לחץ גז' },
          { key: 'gas', label: 'דליפת גז' },
        ],
      },
      { as: officeStaff.authUserId },
    );

    // Two items on one key would silently overwrite one another's outcome.
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuse an empty list', async () => {
    const response = await api.post(
      '/checklist-templates',
      { name: 'ריקה', items: [] },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('are retired rather than deleted', async () => {
    const response = await api.patch(
      `/checklist-templates/${templateId}`,
      { is_active: false },
      { as: ownerAdmin.authUserId },
    );

    expect(expectData<Template>(response).is_active).toBe(false);

    // Still listed, because a visit that used it still refers to it.
    const items = expectData<{ items: Template[] }>(
      await api.get('/checklist-templates', { as: officeStaff.authUserId }),
    ).items;
    expect(items).toHaveLength(1);
  });

  it('can be renamed, but not onto a name in use', async () => {
    await api.post(
      '/checklist-templates',
      { name: 'תחזוקת תנור', items: ITEMS },
      { as: officeStaff.authUserId },
    );

    const renamed = await api.patch(
      `/checklist-templates/${templateId}`,
      { name: 'תחזוקת מקררים' },
      { as: officeStaff.authUserId },
    );
    expect(expectData<Template>(renamed).name).toBe('תחזוקת מקררים');

    const clash = await api.patch(
      `/checklist-templates/${templateId}`,
      { name: 'תחזוקת תנור' },
      { as: officeStaff.authUserId },
    );
    expect(errorCode(clash)).toBe('CONFLICT');
  });
});

describe('filling one in', () => {
  it('records what the technician on the visit checked', async () => {
    const response = await record(technician.authUserId, {
      results: { filters: { result: 'pass' }, gas: { result: 'fail', note: 'לחץ נמוך' } },
    });

    expect(response.status).toBe(201);
    const instance = expectData<Instance>(response);
    expect(instance.template_name).toBe('תחזוקת מקרר');
    // Result and note as written; since round 2c every entry also carries its
    // signature (marked_by/marked_at), asserted in its own describe below.
    expect(instance.results['gas']).toMatchObject({ result: 'fail', note: 'לחץ נמוך' });
    expect(instance.completed_at).toBeNull();
    expect(instance.version).toBe(1);
  });

  it('accepts a partial checklist, because nothing says one must be finished', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });

    const [instance] = await checklists(technician.authUserId);
    expect(Object.keys(instance!.results)).toEqual(['filters']);
  });

  it('takes not_applicable for equipment the template did not anticipate', async () => {
    const response = await record(technician.authUserId, {
      results: { drain: { result: 'not_applicable', note: 'אין ניקוז ביחידה זו' } },
    });

    expect(response.status).toBe(201);
  });

  it('merges later entries instead of replacing the earlier ones', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });
    await record(technician.authUserId, { results: { gas: { result: 'pass' } } });

    const [instance] = await checklists(technician.authUserId);
    // A technician who marked two items and lost the connection has not
    // un-marked the rest.
    expect(Object.keys(instance!.results).sort()).toEqual(['filters', 'gas']);
    expect(instance!.version).toBe(2);
  });

  it('keeps one instance per checklist per visit', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });
    await record(technician.authUserId, { results: { gas: { result: 'pass' } } });

    expect(await checklists(technician.authUserId)).toHaveLength(1);
  });

  it('records who finished it and when', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });
    const response = await record(technician.authUserId, {
      results: { gas: { result: 'pass' } },
      completed: true,
    });

    const instance = expectData<Instance>(response);
    expect(instance.completed_at).not.toBeNull();
    expect(instance.completed_by_employee_id).toBe(technician.employeeId);
  });

  it('refuses an outcome for an item the template does not have', async () => {
    const response = await record(technician.authUserId, {
      results: { compressor: { result: 'pass' } },
    });

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a result the enum does not have', async () => {
    const response = await record(technician.authUserId, {
      results: { filters: { result: 'maybe' } },
    });

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a template that does not exist', async () => {
    const response = await api.post(
      `/visits/${visitId}/checklists`,
      { template_id: randomUUID(), results: {} },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });

  it('refuses to start a retired template, and lets an open one be finished', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });
    await api.patch(
      `/checklist-templates/${templateId}`,
      { is_active: false },
      { as: ownerAdmin.authUserId },
    );

    // The one already open stays writable — the technician is mid-visit.
    const carryOn = await record(technician.authUserId, { results: { gas: { result: 'pass' } } });
    expect(carryOn.status).toBe(200);

    const fresh = expectData<Template>(
      await api.post(
        '/checklist-templates',
        { name: 'תחזוקת תנור', items: ITEMS },
        { as: officeStaff.authUserId },
      ),
    );
    await api.patch(
      `/checklist-templates/${fresh.id}`,
      { is_active: false },
      { as: ownerAdmin.authUserId },
    );

    const started = await api.post(
      `/visits/${visitId}/checklists`,
      { template_id: fresh.id, results: {} },
      { as: technician.authUserId },
    );
    expect(errorCode(started)).toBe('VALIDATION_FAILED');
  });
});

describe('who marked an item, and when (round 2c part ד.8)', () => {
  const SERVER_NOW = new Date('2026-09-30T10:00:00.000Z');

  async function recordAt(body: Record<string, unknown>, now: Date = SERVER_NOW) {
    return api.post(
      `/visits/${visitId}/checklists`,
      { template_id: templateId, ...body },
      { as: technician.authUserId, now },
    );
  }

  it('signs every item written in the call with the marker and the server time', async () => {
    const response = await recordAt({
      results: { filters: { result: 'pass' }, gas: { result: 'fail', note: 'לחץ נמוך' } },
    });

    const instance = expectData<Instance>(response);
    for (const key of ['filters', 'gas']) {
      expect(instance.results[key]).toMatchObject({
        marked_by_employee_id: technician.employeeId,
        marked_by_name: 'technician fixture',
        marked_at: SERVER_NOW.toISOString(),
      });
    }
  });

  it('uses the device timestamp when it is plausible', async () => {
    const device = new Date(SERVER_NOW.getTime() - 40 * 60_000).toISOString();

    const instance = expectData<Instance>(
      await recordAt({ results: { filters: { result: 'pass' } }, client_timestamp: device }),
    );

    // The mark was made on the phone forty minutes ago — offline, say — and
    // that is the honest time of the mark.
    expect(instance.results['filters']!.marked_at).toBe(device);
  });

  it('falls back to the server clock when the device timestamp is implausible', async () => {
    const farFuture = new Date(SERVER_NOW.getTime() + 60 * 60_000).toISOString();
    const tooOld = new Date(SERVER_NOW.getTime() - 45 * 24 * 3_600_000).toISOString();

    const future = expectData<Instance>(
      await recordAt({ results: { filters: { result: 'pass' } }, client_timestamp: farFuture }),
    );
    expect(future.results['filters']!.marked_at).toBe(SERVER_NOW.toISOString());

    const stale = expectData<Instance>(
      await recordAt({ results: { gas: { result: 'pass' } }, client_timestamp: tooOld }),
    );
    expect(stale.results['gas']!.marked_at).toBe(SERVER_NOW.toISOString());
  });

  it('signs only the items this call wrote, and leaves an old-style entry as it was', async () => {
    await recordAt({ results: { filters: { result: 'pass' } } });
    // A row written before the signature existed: exactly result and note.
    await pool.query(
      `update public.visit_checklist_instances
          set results = results || '{"drain": {"result": "fail", "note": "ישן"}}'::jsonb
        where visit_id = $1`,
      [visitId],
    );

    const later = expectData<Instance>(await recordAt({ results: { gas: { result: 'pass' } } }));

    // The item written now is signed; the old-style entry reads back
    // untouched, with no invented signature.
    expect(later.results['gas']!.marked_at).toBe(SERVER_NOW.toISOString());
    expect(later.results['drain']).toEqual({ result: 'fail', note: 'ישן' });
    expect(later.results['filters']!.marked_by_employee_id).toBe(technician.employeeId);
  });
});

describe('a template edited while a visit is open', () => {
  // Found on the simulated work day, 2026-09-24: the finished visit showed an
  // item the office added afterwards, unanswered.
  async function editTemplate(items: { key: string; label: string }[]) {
    await api.patch(
      `/checklist-templates/${templateId}`,
      { items },
      { as: officeStaff.authUserId },
    );
  }

  it('keeps the items the visit was opened with', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });
    await editTemplate([...ITEMS, { key: 'extra', label: 'סעיף שנוסף אחר כך' }]);

    const [instance] = await checklists(technician.authUserId);
    expect(instance!.items).toEqual(ITEMS);
  });

  it('keeps an answered item that the template has since dropped', async () => {
    await record(technician.authUserId, { results: { drain: { result: 'fail' } } });
    await editTemplate(ITEMS.filter((item) => item.key !== 'drain'));

    const [instance] = await checklists(technician.authUserId);
    expect(instance!.items.map((item) => item.key)).toContain('drain');
    // A write for it, queued offline before the edit, still lands.
    const late = await record(technician.authUserId, {
      results: { drain: { result: 'pass', note: 'תוקן' } },
      completed: true,
    });
    expect(late.status).toBe(200);
  });

  it('refuses an item added to the template after the visit opened it', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });
    await editTemplate([...ITEMS, { key: 'extra', label: 'סעיף שנוסף אחר כך' }]);

    const response = await record(technician.authUserId, {
      results: { extra: { result: 'pass' } },
    });
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('gives the next visit the edited template', async () => {
    await editTemplate([...ITEMS, { key: 'extra', label: 'סעיף שנוסף אחר כך' }]);
    await record(technician.authUserId, { results: { extra: { result: 'pass' } } });

    const [instance] = await checklists(technician.authUserId);
    expect(instance!.items.map((item) => item.key)).toContain('extra');
  });
});

describe('who may fill one in', () => {
  it('refuses a technician who is not on the visit', async () => {
    const response = await record(otherTechnician.authUserId, {
      results: { filters: { result: 'pass' } },
    });

    // The role may fill in a checklist; this visit is not theirs, which is
    // the distinction the authorization layer draws between the two codes.
    expect(errorCode(response)).toBe('FORBIDDEN');
  });

  it('refuses the office, who were not there', async () => {
    const response = await record(officeStaff.authUserId, {
      results: { filters: { result: 'pass' } },
    });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuses the customer whose site it is', async () => {
    const response = await record(accountOwner.authUserId, {
      results: { filters: { result: 'pass' } },
    });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('lets the office read what was checked', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });

    expect(await checklists(officeStaff.authUserId)).toHaveLength(1);
  });

  it('keeps a filled checklist away from the customer', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });

    const response = await api.get(`/visits/${visitId}/checklists`, {
      as: accountOwner.authUserId,
    });

    // The RLS policy grants select to employees alone; the API layer says the
    // same thing on its own.
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});

describe('filled in with no signal', () => {
  it('refuses a write made against a version that has moved', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });
    await record(technician.authUserId, { results: { gas: { result: 'pass' } } });

    const stale = await record(technician.authUserId, {
      results: { drain: { result: 'pass' } },
      expected_version: 1,
    });

    expect(errorCode(stale)).toBe('VERSION_CONFLICT');
    const error = (stale.body as { error: { current?: Instance } }).error;
    // The server's own state travels with the refusal, so a device that has
    // been offline learns what it lost to without a second round trip.
    expect(error.current?.version).toBe(2);
  });

  it('accepts a write made against the version the device holds', async () => {
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });

    const response = await record(technician.authUserId, {
      results: { gas: { result: 'pass' } },
      expected_version: 1,
    });

    expect(response.status).toBe(200);
  });

  it('records one checklist when the queue replays a change', async () => {
    const key = randomUUID();
    const body = { template_id: templateId, results: { filters: { result: 'pass' } } };

    await api.post(`/visits/${visitId}/checklists`, body, {
      as: technician.authUserId,
      idempotencyKey: key,
    });
    await api.post(`/visits/${visitId}/checklists`, body, {
      as: technician.authUserId,
      idempotencyKey: key,
    });

    const [instance] = await checklists(technician.authUserId);
    expect(instance!.version).toBe(1);
  });
});

describe('what a checklist never does', () => {
  it('does not stop a visit from being completed', async () => {
    await api.patch(
      `/visits/${visitId}/status`,
      { status: 'in_progress' },
      { as: technician.authUserId },
    );
    await record(technician.authUserId, { results: { filters: { result: 'pass' } } });

    const response = await api.patch(
      `/visits/${visitId}/status`,
      { status: 'completed' },
      { as: technician.authUserId },
    );

    // No document makes a checklist a gate. Inventing one would stop a
    // technician from closing work they have genuinely finished.
    expect(response.status).toBe(200);
  });
});
