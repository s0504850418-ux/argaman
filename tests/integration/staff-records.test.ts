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
  createTicket,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Internal notes and the audit trail.
 *
 * Two matrix rows that had no endpoint. The cases that matter most are the
 * ones that try to reach a note from the customer side: ERD.md §12 says a note
 * is never exposed to the customer portal, and that has to be true at the API
 * layer on its own, not only because a policy would also have refused.
 */

interface NoteRecord {
  id: string;
  site_id: string;
  body: string;
  created_by_employee_id: string;
  created_by_name: string;
  created_at: string;
}

interface AuditRecord {
  id: string;
  actor_type: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  site_id: string | null;
  request_id: string | null;
  tenant_boundary_override_used: boolean;
  occurred_at: string;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };

let siteId: string;
let otherSiteId: string;

async function addNote(as: string, text = 'הלקוח מבקש להתקשר לפני הגעה'): Promise<NoteRecord> {
  return expectData<NoteRecord>(
    await api.post(`/sites/${siteId}/internal-notes`, { body: text }, { as }),
  );
}

async function notes(as: string, site = siteId): Promise<NoteRecord[]> {
  return expectData<{ items: NoteRecord[] }>(await api.get(`/sites/${site}/internal-notes`, { as }))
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
  officeStaff = await createEmployee(pool, 'office_staff', { fullName: 'רותי מהמשרד' });
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  otherSiteId = await createSite(pool, customerId, 'Second branch');

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });
});

describe('internal notes', () => {
  it('records who wrote one and when', async () => {
    const note = await addNote(officeStaff.authUserId);

    expect(note.created_by_employee_id).toBe(officeStaff.employeeId);
    expect(note.created_by_name).toBe('רותי מהמשרד');
    expect(note.body).toBe('הלקוח מבקש להתקשר לפני הגעה');
  });

  it('lists a site notes newest first', async () => {
    await addNote(officeStaff.authUserId, 'ראשונה');
    await addNote(ownerAdmin.authUserId, 'שנייה');

    expect((await notes(senior.authUserId)).map((note) => note.body)).toEqual(['שנייה', 'ראשונה']);
  });

  it('keeps one site notes off another site', async () => {
    await addNote(officeStaff.authUserId);

    expect(await notes(officeStaff.authUserId, otherSiteId)).toEqual([]);
  });

  it('is invisible to the customer whose site it is about', async () => {
    await addNote(officeStaff.authUserId, 'הלקוח קשה');

    for (const as of [accountOwner.authUserId, siteEmployee.authUserId]) {
      expect(errorCode(await api.get(`/sites/${siteId}/internal-notes`, { as }))).toBe(
        'ROLE_NOT_PERMITTED',
      );
      expect(
        errorCode(await api.post(`/sites/${siteId}/internal-notes`, { body: 'הערה שלי' }, { as })),
      ).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('is closed to a technician', async () => {
    await addNote(officeStaff.authUserId);

    expect(
      errorCode(await api.get(`/sites/${siteId}/internal-notes`, { as: technician.authUserId })),
    ).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuses a blank note', async () => {
    const response = await api.post(
      `/sites/${siteId}/internal-notes`,
      { body: '   ' },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('refuses a site that does not exist', async () => {
    const response = await api.post(
      `/sites/${randomUUID()}/internal-notes`,
      { body: 'הערה' },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });

  it('writes one note when the request is retried', async () => {
    const key = randomUUID();
    const body = { body: 'הערה כפולה' };

    await api.post(`/sites/${siteId}/internal-notes`, body, {
      as: officeStaff.authUserId,
      idempotencyKey: key,
    });
    await api.post(`/sites/${siteId}/internal-notes`, body, {
      as: officeStaff.authUserId,
      idempotencyKey: key,
    });

    expect(await notes(officeStaff.authUserId)).toHaveLength(1);
  });
});

describe('the audit trail', () => {
  it('shows what a business operation wrote, with the actor named', async () => {
    const ticket = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: siteId, title: 'המקרר לא מקרר', description: 'טמפרטורה גבוהה' },
        { as: accountOwner.authUserId },
      ),
    );

    const entries = expectData<{ items: AuditRecord[] }>(
      await api.get(`/audit-log?entity_id=${ticket.id}`, { as: ownerAdmin.authUserId }),
    ).items;

    expect(entries.map((entry) => entry.action)).toEqual(['ticket.created']);
    expect(entries[0]).toMatchObject({
      actor_type: 'customer_user',
      entity_type: 'tickets',
      site_id: siteId,
      tenant_boundary_override_used: false,
    });
    expect(entries[0]!.actor_name).not.toBeNull();
    // The correlation id Doc 2 §19.12 asks for, tying an entry to its request.
    expect(entries[0]!.request_id).not.toBeNull();
  });

  it('narrows by entity type, action and site', async () => {
    await createTicket(pool, siteId, { createdByEmployeeId: officeStaff.employeeId });
    await api.post(
      '/tickets',
      { site_id: siteId, title: 'תקלה', description: null },
      { as: officeStaff.authUserId },
    );

    const byType = expectData<{ items: AuditRecord[] }>(
      await api.get('/audit-log?entity_type=tickets', { as: ownerAdmin.authUserId }),
    ).items;
    expect(byType.length).toBeGreaterThan(0);

    const byAction = expectData<{ items: AuditRecord[] }>(
      await api.get('/audit-log?action=ticket.created', { as: ownerAdmin.authUserId }),
    ).items;
    expect(byAction.every((entry) => entry.action === 'ticket.created')).toBe(true);

    const otherSite = expectData<{ items: AuditRecord[] }>(
      await api.get(`/audit-log?site_id=${otherSiteId}`, { as: ownerAdmin.authUserId }),
    ).items;
    expect(otherSite).toEqual([]);
  });

  it('narrows to a window of days, inclusive of the closing one', async () => {
    await pool.query(
      `insert into public.audit_log (actor_type, actor_employee_id, action, entity_type, occurred_at)
       values ('employee', $1, 'plan.changed', 'site_plans', '2026-02-10T09:00:00Z'),
              ('employee', $1, 'plan.frozen', 'site_plans', '2026-03-05T20:00:00Z'),
              ('employee', $1, 'plan.changed', 'site_plans', '2026-03-05T22:30:00Z')`,
      [ownerAdmin.employeeId],
    );

    const window = expectData<{ items: AuditRecord[] }>(
      await api.get('/audit-log?from=2026-03-01&to=2026-03-05', { as: ownerAdmin.authUserId }),
    ).items;

    // Ten at night in Jerusalem on the fifth is inside the window; half past
    // midnight on the sixth, local, is outside it — even though both are the
    // fifth in UTC. A day means a day where the business is.
    expect(window.map((entry) => entry.action)).toEqual(['plan.frozen']);
  });

  it('finds every use of the super-admin override', async () => {
    await pool.query(
      `insert into public.audit_log
         (actor_type, actor_employee_id, action, entity_type, tenant_boundary_override_used)
       values ('employee', $1, 'site.read', 'sites', true),
              ('employee', $1, 'site.read', 'sites', false)`,
      [ownerAdmin.employeeId],
    );

    const flagged = expectData<{ items: AuditRecord[] }>(
      await api.get('/audit-log?override_used=true', { as: ownerAdmin.authUserId }),
    ).items;

    // Doc 2 §19.18 requires every use to be logged; the filter is what makes
    // the log answer the question it was written for.
    expect(flagged).toHaveLength(1);
    expect(flagged[0]!.tenant_boundary_override_used).toBe(true);
  });

  it('searches the whole journal on the server: names, Hebrew words and ids (round 2d item 1.3)', async () => {
    const yael = await createEmployee(pool, 'office_staff', { fullName: 'יעל כהן' });
    const entityId = randomUUID();
    await pool.query(
      `insert into public.audit_log (actor_type, actor_employee_id, action, entity_type, entity_id, occurred_at)
       values ('employee', $1, 'plan.changed', 'site_plans', $2, '2026-03-01T09:00:00Z'),
              ('employee', $3, 'expense.recorded', 'expenses', null, '2026-03-02T09:00:00Z')`,
      [yael.employeeId, entityId, ownerAdmin.employeeId],
    );

    // The actor's name.
    const byName = expectData<{ items: AuditRecord[] }>(
      await api.get(`/audit-log?q=${encodeURIComponent('יעל')}`, { as: ownerAdmin.authUserId }),
    ).items;
    expect(byName.map((entry) => entry.action)).toEqual(['plan.changed']);

    // The Hebrew word a person actually types: the rows hold `plan.changed`,
    // and the shared label table is what names it "שינוי מסלול".
    const byWord = expectData<{ items: AuditRecord[] }>(
      await api.get(`/audit-log?q=${encodeURIComponent('מסלול')}`, { as: ownerAdmin.authUserId }),
    ).items;
    expect(byWord.map((entry) => entry.action)).toEqual(['plan.changed']);

    // A pasted record id finds its entries.
    const byId = expectData<{ items: AuditRecord[] }>(
      await api.get(`/audit-log?q=${entityId}`, { as: ownerAdmin.authUserId }),
    ).items;
    expect(byId.map((entry) => entry.action)).toEqual(['plan.changed']);

    // A word naming nothing answers with nothing, from the whole journal.
    const nothing = expectData<{ items: AuditRecord[] }>(
      await api.get(`/audit-log?q=${encodeURIComponent('גנרטור')}`, { as: ownerAdmin.authUserId }),
    ).items;
    expect(nothing).toEqual([]);
  });

  it('pages newest first', async () => {
    await pool.query(
      `insert into public.audit_log (actor_type, actor_employee_id, action, entity_type, occurred_at)
       values ('employee', $1, 'plan.changed', 'site_plans', '2026-01-01T09:00:00Z'),
              ('employee', $1, 'plan.frozen', 'site_plans', '2026-02-01T09:00:00Z')`,
      [ownerAdmin.employeeId],
    );

    const first = await api.get('/audit-log?limit=1', { as: ownerAdmin.authUserId });
    const items = expectData<{ items: AuditRecord[] }>(first).items;
    expect(items.map((entry) => entry.action)).toEqual(['plan.frozen']);

    const cursor = (first.body as { meta: { next_cursor: string } }).meta.next_cursor;
    const second = expectData<{ items: AuditRecord[] }>(
      await api.get(`/audit-log?limit=1&cursor=${cursor}`, { as: ownerAdmin.authUserId }),
    ).items;
    expect(second.map((entry) => entry.action)).toEqual(['plan.changed']);
  });

  it('belongs to management alone', async () => {
    for (const as of [
      officeStaff.authUserId,
      senior.authUserId,
      technician.authUserId,
      accountOwner.authUserId,
    ]) {
      expect(errorCode(await api.get('/audit-log', { as }))).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('refuses an unauthenticated caller', async () => {
    expect((await api.get('/audit-log', { as: null })).status).toBe(401);
  });
});
