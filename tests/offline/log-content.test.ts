import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, expectData } from '../helpers/api.ts';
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
import { createOfflineHarness } from '../helpers/offline.ts';

/**
 * Doc 2 §19.3 and OFFLINE_SYNC_SPEC.md §2: what a technician queues is kept in
 * the encrypted database and nowhere else.
 *
 * The engine's one other outlet is its log — the app writes every entry to
 * the device console, which is plain text, and §5 requires conflicts to be
 * logged. So the log may say *that* a change was refused, merged or held back,
 * and *which* change it was, and never *what* the technician wrote: not a
 * note, not a reason, not a checklist remark. Every event the engine logs is
 * provoked here, against the real server, with words that must not reappear.
 */

let pool: Pool;
let api: TestApi;

const NOW = new Date('2026-09-10T06:00:00.000Z');

/** Written by the technician; must stay in the encrypted store. */
const SECRETS = ['הלקוח ביקש לא לדפוק בדלת', 'קוד השער 4521', 'דליפת גז ליד המקרר'];

let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let partner: { employeeId: string; authUserId: string };
let visitId: string;
let siteId: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  const ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');
  partner = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
  await assignVisit(pool, visitId, technician.employeeId);
  await assignVisit(pool, visitId, partner.employeeId, 'assisting');
});

describe('the sync log', () => {
  it('names the change and the outcome, and never carries what the technician wrote', async () => {
    const harness = createOfflineHarness(api, { as: technician.authUserId, now: NOW });
    const conflicted = await createTicket(pool, siteId, {
      visitId,
      status: 'assigned_to_visit',
      createdByEmployeeId: officeStaff.employeeId,
    });
    const refused = await createTicket(pool, siteId, {
      visitId,
      status: 'assigned_to_visit',
      createdByEmployeeId: officeStaff.employeeId,
    });
    const template = expectData<{ id: string }>(
      await api.post(
        '/checklist-templates',
        {
          name: 'בדיקה',
          items: [
            { key: 'gas', label: 'גז' },
            { key: 'drain', label: 'ניקוז' },
          ],
        },
        { as: officeStaff.authUserId },
      ),
    ).id;
    expectData(
      await api.post(
        `/visits/${visitId}/checklists`,
        { template_id: template, results: { drain: { result: 'pass' } } },
        { as: technician.authUserId },
      ),
    );

    harness.setOnline(false);
    // A conflict: the office cancels while the technician's note is queued.
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: conflicted,
      operation: {
        kind: 'ticket_status',
        status: 'in_progress',
        incomplete_reason: null,
        note: SECRETS[0]!,
      },
      localBaseVersion: 1,
      clientChangeId: randomUUID(),
    });
    // A refusal: an illegal transition, with a reason typed in.
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: refused,
      operation: {
        kind: 'ticket_status',
        status: 'incomplete',
        incomplete_reason: SECRETS[1]!,
        note: null,
      },
      localBaseVersion: 1,
      clientChangeId: randomUUID(),
    });
    // A merge: a checklist remark, while the partner writes another item.
    await harness.engine.queueChange({
      entity: 'checklist',
      entityId: `${visitId}/${template}`,
      operation: {
        kind: 'checklist_results',
        templateId: template,
        results: { gas: { result: 'fail', note: SECRETS[2]! } },
        completed: false,
        baseResults: { gas: null },
      },
      localBaseVersion: 1,
      clientChangeId: randomUUID(),
    });
    expectData(
      await api.patch(
        `/tickets/${conflicted}/status`,
        { status: 'cancelled' },
        { as: officeStaff.authUserId },
      ),
    );
    expectData(
      await api.post(
        `/visits/${visitId}/checklists`,
        { template_id: template, results: { drain: { result: 'fail' } }, expected_version: 1 },
        { as: partner.authUserId },
      ),
    );

    harness.setOnline(true);
    await harness.engine.drain();

    // And a session revoked with the notes still queued.
    await harness.engine.queueChange({
      entity: 'visit',
      entityId: visitId,
      operation: { kind: 'visit_status', status: 'in_progress' },
      localBaseVersion: 1,
      clientChangeId: randomUUID(),
    });
    harness.setActor(null);
    await harness.engine.drain();

    const events = harness.logs.map((entry) => entry['event']);
    expect(events).toEqual(
      expect.arrayContaining([
        'sync.conflict',
        'sync.rejected',
        'sync.merged',
        'sync.session_revoked',
      ]),
    );

    const written = JSON.stringify(harness.logs);
    for (const secret of SECRETS) expect(written).not.toContain(secret);
    // Only identifiers, codes and version numbers.
    const allowed = new Set([
      'event',
      'client_change_id',
      'code',
      'entity',
      'entity_id',
      'local_base_version',
      'server_version',
    ]);
    for (const entry of harness.logs) {
      for (const key of Object.keys(entry)) expect(allowed, key).toContain(key);
    }
  });
});
