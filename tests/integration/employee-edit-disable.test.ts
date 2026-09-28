import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The employee card: "עריכה" and "השבתת עובד" (owner instruction, round 2a
 * item 4, 2026-09-29).
 *
 * `PATCH /employees/:id` corrects the name, the telephone and the service
 * area — on one's own record too, unlike role and status — and a disablement
 * returns the person's future scheduled visits to "ממתין לשיבוץ" without
 * cancelling them or touching the past. Re-enabling gives a regular
 * technician back the unassigned future visits of their sites. The session
 * side of a disablement is covered by session-revocation.test.ts; the older
 * role and status cases by employee-management.test.ts.
 */

interface EmployeeRecord {
  id: string;
  full_name: string;
  role: string;
  status: string;
  phone: string | null;
  territory: string | null;
  visits_unassigned?: number;
  visits_assigned?: number;
}

/** Tuesday 10 March 2026, 10:00 in Jerusalem: "today" is 2026-03-10. */
const NOW = new Date('2026-03-10T08:00:00.000Z');

let pool: Pool;
let api: TestApi;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technicianA: { employeeId: string; authUserId: string };
let technicianB: { employeeId: string; authUserId: string };
let siteId: string;
let otherSiteId: string;
let planId: string;
let otherPlanId: string;

async function auditFor(entityId: string): Promise<{ action: string; new_value: unknown }[]> {
  const { rows } = await pool.query<{ action: string; new_value: unknown }>(
    `select action, new_value from public.audit_log where entity_id = $1 order by occurred_at, id`,
    [entityId],
  );
  return rows;
}

async function liveAssignees(visitId: string): Promise<string[]> {
  const { rows } = await pool.query<{ employee_id: string }>(
    `select employee_id from public.visit_assignments
      where visit_id = $1 and deleted_at is null order by employee_id`,
    [visitId],
  );
  return rows.map((row) => row.employee_id);
}

async function visitStatus(visitId: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>(
    `select status::text as status from public.visits where id = $1`,
    [visitId],
  );
  return rows[0]!.status;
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
  owner = await createEmployee(pool, 'owner_admin', { fullName: 'בעלים' });
  office = await createEmployee(pool, 'office_staff', { fullName: 'משרד' });
  technicianA = await createEmployee(pool, 'technician', { fullName: 'טכנאי א' });
  technicianB = await createEmployee(pool, 'technician', { fullName: 'טכנאי ב' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Main');
  otherSiteId = await createSite(pool, customerId, 'Second');
  planId = await createSitePlan(pool, siteId, owner.employeeId);
  otherPlanId = await createSitePlan(pool, otherSiteId, owner.employeeId);
});

describe('editing an employee’s details', () => {
  it('corrects the name, telephone and service area, and records before and after', async () => {
    const response = await api.patch(
      `/employees/${technicianA.employeeId}`,
      { full_name: 'טכנאי א׳ מתוקן', phone: '050-1234567', territory: '  jerusalem ' },
      { as: owner.authUserId },
    );

    const employee = expectData<EmployeeRecord>(response);
    // The service area is stored in the spelling the sites already use.
    expect(employee).toMatchObject({
      full_name: 'טכנאי א׳ מתוקן',
      phone: '050-1234567',
      territory: 'Jerusalem',
      role: 'technician',
      status: 'active',
    });
    expect(await auditFor(technicianA.employeeId)).toEqual([
      {
        action: 'employee.updated',
        new_value: { full_name: 'טכנאי א׳ מתוקן', phone: '050-1234567', territory: 'Jerusalem' },
      },
    ]);
  });

  it('clears the telephone and the service area on null, and leaves the rest', async () => {
    await pool.query(
      `update public.employees set phone = '02-5555555', territory = 'Jerusalem' where id = $1`,
      [technicianA.employeeId],
    );

    const employee = expectData<EmployeeRecord>(
      await api.patch(
        `/employees/${technicianA.employeeId}`,
        { phone: null, territory: null },
        { as: owner.authUserId },
      ),
    );

    expect(employee).toMatchObject({ full_name: 'טכנאי א', phone: null, territory: null });
  });

  it('may be done on one’s own record, where a role or status change may not', async () => {
    const own = await api.patch(
      `/employees/${owner.employeeId}`,
      { full_name: 'הבעלים', phone: '050-7654321' },
      { as: owner.authUserId },
    );
    expect(expectData<EmployeeRecord>(own)).toMatchObject({
      full_name: 'הבעלים',
      phone: '050-7654321',
    });

    for (const body of [
      { role: 'technician' },
      { status: 'disabled', status_reason: 'בדיקה' },
      { phone: '050-0000000', role: 'office_staff' },
    ]) {
      const refused = await api.patch(`/employees/${owner.employeeId}`, body, {
        as: owner.authUserId,
      });
      expect(errorCode(refused)).toBe('ROLE_NOT_PERMITTED');
    }

    const { rows } = await pool.query<{ role: string; phone: string }>(
      `select role::text as role, phone from public.employees where id = $1`,
      [owner.employeeId],
    );
    expect(rows[0]).toEqual({ role: 'owner_admin', phone: '050-7654321' });
  });

  it('belongs to management: the office is refused, even on its own record', async () => {
    for (const target of [technicianA.employeeId, office.employeeId]) {
      const response = await api.patch(
        `/employees/${target}`,
        { phone: '050-0000000' },
        { as: office.authUserId },
      );
      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('refuses an empty name', async () => {
    const response = await api.patch(
      `/employees/${technicianA.employeeId}`,
      { full_name: '   ' },
      { as: owner.authUserId },
    );
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('writes nothing when the details are already what was sent', async () => {
    await api.patch(
      `/employees/${technicianA.employeeId}`,
      { full_name: 'טכנאי א' },
      { as: owner.authUserId },
    );
    expect(await auditFor(technicianA.employeeId)).toEqual([]);
  });
});

describe('disabling an employee', () => {
  it('returns only their future scheduled visits to waiting, without cancelling them', async () => {
    const pastDone = await createVisit(pool, siteId, planId, {
      scheduledDate: '2026-03-05',
      status: 'completed',
    });
    const pastScheduled = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-08' });
    const todayScheduled = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-10' });
    const todayInProgress = await createVisit(pool, otherSiteId, otherPlanId, {
      scheduledDate: '2026-03-10',
      status: 'in_progress',
    });
    const future = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-20' });
    const shared = await createVisit(pool, otherSiteId, otherPlanId, {
      scheduledDate: '2026-03-27',
    });
    const someoneElses = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-25' });

    for (const visit of [pastDone, pastScheduled, todayScheduled, todayInProgress, future]) {
      await assignVisit(pool, visit, technicianA.employeeId);
    }
    await assignVisit(pool, shared, technicianA.employeeId);
    await assignVisit(pool, shared, technicianB.employeeId, 'assisting');
    await assignVisit(pool, someoneElses, technicianB.employeeId);

    const response = await api.patch(
      `/employees/${technicianA.employeeId}`,
      { status: 'disabled', status_reason: 'סיים לעבוד' },
      { as: owner.authUserId, now: NOW },
    );
    const employee = expectData<EmployeeRecord>(response);
    expect(employee.status).toBe('disabled');
    expect(employee.visits_unassigned).toBe(3);

    // Today's and later scheduled visits: withdrawn, still scheduled.
    for (const visit of [todayScheduled, future]) {
      expect(await liveAssignees(visit)).toEqual([]);
      expect(await visitStatus(visit)).toBe('scheduled');
    }
    // A shared visit keeps its other technician.
    expect(await liveAssignees(shared)).toEqual([technicianB.employeeId]);
    // The past, work in progress, and another technician's visit: untouched.
    expect(await liveAssignees(pastDone)).toEqual([technicianA.employeeId]);
    expect(await liveAssignees(pastScheduled)).toEqual([technicianA.employeeId]);
    expect(await liveAssignees(todayInProgress)).toEqual([technicianA.employeeId]);
    expect(await liveAssignees(someoneElses)).toEqual([technicianB.employeeId]);

    // Nothing was deleted: the withdrawn assignments are soft-deleted rows.
    const { rows } = await pool.query<{ count: number }>(
      `select count(*)::int as count from public.visit_assignments where employee_id = $1`,
      [technicianA.employeeId],
    );
    expect(rows[0]!.count).toBe(6);

    for (const visit of [todayScheduled, future, shared]) {
      expect(await auditFor(visit)).toEqual([
        {
          action: 'visit.unassigned',
          new_value: { reason: 'העובד הושבת — הביקור חזר לממתין לשיבוץ: סיים לעבוד' },
        },
      ]);
    }
    expect(await auditFor(technicianA.employeeId)).toEqual([
      {
        action: 'employee.status_changed',
        new_value: { status: 'disabled', reason: 'סיים לעבוד' },
      },
    ]);
  });

  it('is still accepted without a reason, from an older client', async () => {
    const future = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-20' });
    await assignVisit(pool, future, technicianA.employeeId);

    const employee = expectData<EmployeeRecord>(
      await api.patch(
        `/employees/${technicianA.employeeId}`,
        { status: 'disabled' },
        { as: owner.authUserId, now: NOW },
      ),
    );

    expect(employee.visits_unassigned).toBe(1);
    expect(await auditFor(future)).toEqual([
      {
        action: 'visit.unassigned',
        new_value: { reason: 'העובד הושבת — הביקור חזר לממתין לשיבוץ' },
      },
    ]);
  });
});

describe('re-enabling an employee', () => {
  it('gives a regular technician back the unassigned future visits of their sites', async () => {
    await pool.query(`update public.sites set default_technician_id = $2 where id = $1`, [
      siteId,
      technicianA.employeeId,
    ]);
    const regular = await createVisit(pool, siteId, planId, { scheduledDate: '2026-03-17' });
    const takenMeanwhile = await createVisit(pool, siteId, planId, {
      scheduledDate: '2026-03-24',
    });
    const elsewhere = await createVisit(pool, otherSiteId, otherPlanId, {
      scheduledDate: '2026-03-18',
    });
    for (const visit of [regular, takenMeanwhile, elsewhere]) {
      await assignVisit(pool, visit, technicianA.employeeId);
    }

    await api.patch(
      `/employees/${technicianA.employeeId}`,
      { status: 'disabled', status_reason: 'חופשה ארוכה' },
      { as: owner.authUserId, now: NOW },
    );
    // While they were away the office gave one visit to somebody else.
    await assignVisit(pool, takenMeanwhile, technicianB.employeeId);

    const employee = expectData<EmployeeRecord>(
      await api.patch(
        `/employees/${technicianA.employeeId}`,
        { status: 'active', status_reason: 'חזר מחופשה' },
        { as: owner.authUserId, now: NOW },
      ),
    );

    expect(employee.status).toBe('active');
    expect(employee.visits_assigned).toBe(1);
    expect(await liveAssignees(regular)).toEqual([technicianA.employeeId]);
    expect(await liveAssignees(takenMeanwhile)).toEqual([technicianB.employeeId]);
    // Not their regular site: it stays waiting for the office.
    expect(await liveAssignees(elsewhere)).toEqual([]);
  });
});

describe('GET /employees', () => {
  it('lists the disabled under status=disabled, and only the active by default', async () => {
    await api.patch(
      `/employees/${technicianA.employeeId}`,
      { status: 'disabled', status_reason: 'עזב' },
      { as: owner.authUserId, now: NOW },
    );

    const disabled = expectData<{ items: EmployeeRecord[] }>(
      await api.get('/employees?status=disabled', { as: office.authUserId }),
    ).items;
    expect(disabled.map((row) => [row.id, row.status])).toEqual([
      [technicianA.employeeId, 'disabled'],
    ]);

    const active = expectData<{ items: EmployeeRecord[] }>(
      await api.get('/employees', { as: office.authUserId }),
    ).items;
    expect(active.map((row) => row.id)).not.toContain(technicianA.employeeId);
    expect(new Set(active.map((row) => row.status))).toEqual(new Set(['active']));
  });

  it('refuses a status the system does not have', async () => {
    const response = await api.get('/employees?status=deleted', { as: owner.authUserId });
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });
});
