import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { reminderSlot, sweepSosReminders } from '@argaman/server-core';
import type { Database } from '@argaman/server-core';

import { pgDatabase } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createEmployee,
  createSite,
  createSosRequest,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * SOS reminders — STATE_MACHINES.md section 3, with the schedule the owner
 * fixed on 2026-09-23 (DECISIONS.md section 25):
 *
 *   minute 5: the routed technician and every senior;
 *   minute 10 and every 5 minutes after: management as well;
 *   `claimed` stops it, `en_route` is after that and irrelevant;
 *   an escalation restarts the clock.
 *
 * Each case reads the three records a reminder must leave — the escalation
 * log row, the business event, the deliveries — and the one thing it must
 * never do, which is send the same slot twice.
 */

let pool: Pool;
let database: Database;

let owner: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let otherTechnician: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let siteId: string;

const minutesAgo = (base: Date, minutes: number) => new Date(base.getTime() - minutes * 60_000);

async function requestWaitingFor(minutes: number, now: Date): Promise<string> {
  const id = await createSosRequest(pool, siteId, technician.employeeId);
  await pool.query(`update public.sos_requests set requested_at = $2 where id = $1`, [
    id,
    minutesAgo(now, minutes).toISOString(),
  ]);
  return id;
}

async function reminderRows(sosId: string) {
  const { rows } = await pool.query<{ new_state: string; detail: string }>(
    `select new_state::text as new_state, detail from public.sos_escalation_log
      where sos_request_id = $1 and event_type = 'reminder_sent' order by occurred_at`,
    [sosId],
  );
  return rows;
}

async function recipientsOf(sosId: string, detail: string) {
  const { rows } = await pool.query<{ recipient_employee_id: string; channel: string }>(
    `select d.recipient_employee_id, d.channel::text as channel
       from public.notification_deliveries d
       join public.business_events e on e.id = d.business_event_id
      where e.event_type = 'sos_reminder_due' and e.related_entity_id = $1
        and (e.payload->>'minute') = $2
      order by d.recipient_employee_id, d.channel`,
    [sosId, detail],
  );
  return rows;
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  database = pgDatabase(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');
  otherTechnician = await createEmployee(pool, 'technician');
  office = await createEmployee(pool, 'office_staff');
  const customerId = await createCustomer(pool);
  siteId = await createSite(pool, customerId);
});

describe('the slot', () => {
  it('is null before five minutes, then the five-minute mark reached', () => {
    const since = new Date('2026-09-23T10:00:00Z');
    expect(reminderSlot(since, new Date('2026-09-23T10:04:59Z'))).toBeNull();
    expect(reminderSlot(since, new Date('2026-09-23T10:05:00Z'))).toBe(5);
    expect(reminderSlot(since, new Date('2026-09-23T10:09:59Z'))).toBe(5);
    expect(reminderSlot(since, new Date('2026-09-23T10:10:00Z'))).toBe(10);
    expect(reminderSlot(since, new Date('2026-09-23T10:37:00Z'))).toBe(35);
  });
});

describe('sweepSosReminders', () => {
  it('sends nothing for a call that is not five minutes old', async () => {
    const now = new Date();
    const sosId = await requestWaitingFor(3, now);

    const summary = await sweepSosReminders(database, { now });

    expect(summary).toMatchObject({ waiting: 1, reminders_sent: 0, recipients: 0 });
    expect(await reminderRows(sosId)).toEqual([]);
  });

  it('at minute five tells the routed technician and the seniors, not management', async () => {
    const now = new Date();
    const sosId = await requestWaitingFor(6, now);

    const summary = await sweepSosReminders(database, { now });

    expect(summary).toMatchObject({ waiting: 1, reminders_sent: 1, recipients: 2 });
    expect(await reminderRows(sosId)).toEqual([{ new_state: 'open', detail: 'דקה 5' }]);

    const recipients = await recipientsOf(sosId, '5');
    const people = new Set(recipients.map((row) => row.recipient_employee_id));
    expect(people).toEqual(new Set([technician.employeeId, senior.employeeId]));
    expect(people.has(owner.employeeId)).toBe(false);
    expect(people.has(office.employeeId)).toBe(false);
    expect(people.has(otherTechnician.employeeId)).toBe(false);
    // In-app and push, per person. WhatsApp is not repeated every five minutes.
    expect(recipients.map((row) => row.channel).sort()).toEqual([
      'in_app',
      'in_app',
      'push',
      'push',
    ]);
  });

  it('from minute ten adds management, every five minutes, and never repeats a slot', async () => {
    const now = new Date();
    const sosId = await requestWaitingFor(11, now);

    await sweepSosReminders(database, { now });
    const again = await sweepSosReminders(database, { now });

    expect(again).toMatchObject({ reminders_sent: 0, recipients: 0 });
    // A late sweep sends the slot it is in, not every slot it missed.
    expect(await reminderRows(sosId)).toEqual([{ new_state: 'open', detail: 'דקה 10' }]);

    const people = new Set(
      (await recipientsOf(sosId, '10')).map((row) => row.recipient_employee_id),
    );
    expect(people).toEqual(new Set([technician.employeeId, senior.employeeId, owner.employeeId]));

    const later = await sweepSosReminders(database, { now: new Date(now.getTime() + 5 * 60_000) });
    expect(later).toMatchObject({ reminders_sent: 1 });
    expect((await reminderRows(sosId)).map((row) => row.detail)).toEqual(['דקה 10', 'דקה 15']);
  });

  it('stops at claimed, whether or not the technician is already en route', async () => {
    const now = new Date();
    const claimed = await requestWaitingFor(20, now);
    await pool.query(
      `update public.sos_requests set status = 'claimed', claimed_by_employee_id = $2, claimed_at = now() where id = $1`,
      [claimed, technician.employeeId],
    );
    const resolved = await requestWaitingFor(20, now);
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', claimed_by_employee_id = $2, claimed_at = now(), resolved_at = now()
        where id = $1`,
      [resolved, technician.employeeId],
    );

    const summary = await sweepSosReminders(database, { now });

    expect(summary).toMatchObject({ waiting: 0, reminders_sent: 0 });
    expect(await reminderRows(claimed)).toEqual([]);
    expect(await reminderRows(resolved)).toEqual([]);
  });

  it('restarts the clock at an escalation, and logs the state it was waiting in', async () => {
    const now = new Date();
    const sosId = await requestWaitingFor(40, now);
    await pool.query(
      `update public.sos_requests
          set status = 'escalated', claimed_by_employee_id = $2, claimed_at = $3, escalated_at = $4
        where id = $1`,
      [
        sosId,
        technician.employeeId,
        minutesAgo(now, 30).toISOString(),
        minutesAgo(now, 6).toISOString(),
      ],
    );

    const summary = await sweepSosReminders(database, { now });

    expect(summary).toMatchObject({ waiting: 1, reminders_sent: 1 });
    expect(await reminderRows(sosId)).toEqual([{ new_state: 'escalated', detail: 'דקה 5' }]);
  });

  it('records the reminder as a business event separate from its deliveries', async () => {
    const now = new Date();
    const sosId = await requestWaitingFor(7, now);

    await sweepSosReminders(database, { now });

    const { rows } = await pool.query<{ payload: { minute: number; status: string } }>(
      `select payload from public.business_events
        where event_type = 'sos_reminder_due' and related_entity_id = $1`,
      [sosId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ minute: 5, status: 'open' });
  });
});
