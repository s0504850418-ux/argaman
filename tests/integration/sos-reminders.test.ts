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

/**
 * Noon in Jerusalem. Reminders go out only inside the SOS service hours
 * (DECISIONS.md section 30), so a case that read the real clock would fail
 * whenever the suite ran at night.
 */
const NOW = new Date('2026-09-23T09:00:00Z');

async function requestWaitingFor(
  minutes: number,
  now: Date,
  options: { commitmentStartsAt?: Date; contractTermsId?: string } = {},
): Promise<string> {
  const id = await createSosRequest(pool, siteId, technician.employeeId);
  const requestedAt = minutesAgo(now, minutes);
  // A call opened inside the window starts its commitment when it is opened;
  // the arrival target is three hours after the start, as the route sets it
  // through sosCommitmentStart (DECISIONS.md section 38).
  const start = options.commitmentStartsAt ?? requestedAt;
  await pool.query(
    `update public.sos_requests
        set requested_at = $2::timestamptz, commitment_starts_at = $3::timestamptz,
            arrival_target_at = $3::timestamptz + interval '3 hours',
            contract_terms_id = $4
      where id = $1`,
    [id, requestedAt.toISOString(), start.toISOString(), options.contractTermsId ?? null],
  );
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
  it('reminds nobody about a demonstration call (DECISIONS.md section 42)', async () => {
    const now = NOW;
    const sosId = await requestWaitingFor(11, now);
    await pool.query(`update public.sos_requests set is_demo = true where id = $1`, [sosId]);

    const summary = await sweepSosReminders(database, { now });

    expect(summary).toMatchObject({ waiting: 0, reminders_sent: 0, recipients: 0 });
    expect(await reminderRows(sosId)).toEqual([]);
  });

  it('sends nothing for a call that is not five minutes old', async () => {
    const now = NOW;
    const sosId = await requestWaitingFor(3, now);

    const summary = await sweepSosReminders(database, { now });

    expect(summary).toMatchObject({ waiting: 1, reminders_sent: 0, recipients: 0 });
    expect(await reminderRows(sosId)).toEqual([]);
  });

  it('at minute five tells the routed technician and the seniors, not management', async () => {
    const now = NOW;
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
    const now = NOW;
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
    const now = NOW;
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

  it('stays silent for a resolved call and for one closed without service (round 2c check)', async () => {
    // The sweep's own select names only open and escalated; a terminal call —
    // resolved, or closed administratively without service (DECISIONS.md
    // section 33) — is not waiting for anybody and reminds nobody. Locked
    // here so the select can never quietly widen.
    const now = NOW;
    const resolved = await requestWaitingFor(20, now);
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', claimed_by_employee_id = $2, claimed_at = now(),
              resolved_at = now()
        where id = $1`,
      [resolved, technician.employeeId],
    );
    const closed = await requestWaitingFor(20, now);
    await pool.query(
      `update public.sos_requests
          set status = 'closed_without_service', closed_at = now(),
              closed_by_employee_id = $2, closure_reason = 'אין גישה לאתר'
        where id = $1`,
      [closed, owner.employeeId],
    );

    const summary = await sweepSosReminders(database, { now });

    expect(summary).toMatchObject({ waiting: 0, reminders_sent: 0, recipients: 0 });
    expect(await reminderRows(resolved)).toEqual([]);
    expect(await reminderRows(closed)).toEqual([]);
  });

  it('restarts the clock at an escalation, and logs the state it was waiting in', async () => {
    const now = NOW;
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
    const now = NOW;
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

/**
 * The ceiling (DECISIONS.md section 30, 2026-09-24): one call on Staging sent
 * over two hundred reminders to eight people across twenty hours, at 05:50
 * among other times.
 */
describe('the ceiling', () => {
  async function manualMark(sosId: string): Promise<string | null> {
    const { rows } = await pool.query<{ at: Date | null }>(
      `select manual_handling_required_at as at from public.sos_requests where id = $1`,
      [sosId],
    );
    return rows[0]!.at === null ? null : rows[0]!.at.toISOString();
  }

  async function handOverDeliveries(sosId: string) {
    const { rows } = await pool.query<{ recipient_employee_id: string; channel: string }>(
      `select d.recipient_employee_id, d.channel::text as channel
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where e.event_type = 'sos_manual_handling_required' and e.related_entity_id = $1
        order by d.channel`,
      [sosId],
    );
    return rows;
  }

  it("sends nothing outside the site's window; a call opened at 05:38 starts its clock at 07:00", async () => {
    const early = new Date('2026-09-23T02:50:00Z'); // 05:50 in Jerusalem (UTC+3), a Wednesday
    const seven = new Date('2026-09-23T04:00:00Z');
    // Opened at 05:38: outside the default window, so its commitment starts at 07:00.
    const sosId = await requestWaitingFor(12, early, { commitmentStartsAt: seven });

    const night = await sweepSosReminders(database, { now: early });
    expect(night).toMatchObject({
      within_service_hours: false,
      reminders_sent: 0,
      outside_window: 1,
    });

    // 07:00: the clock has only just started.
    expect(await sweepSosReminders(database, { now: seven })).toMatchObject({ reminders_sent: 0 });

    // 07:05: minute five of the commitment, not minute 87 of the call.
    const five = await sweepSosReminders(database, { now: new Date(seven.getTime() + 5 * 60_000) });
    expect(five).toMatchObject({ within_service_hours: true, reminders_sent: 1 });
    expect((await reminderRows(sosId)).map((row) => row.detail)).toEqual(['דקה 5']);

    const closing = await sweepSosReminders(database, {
      now: new Date('2026-09-23T18:00:00Z'), // 21:00 — the window has closed
    });
    expect(closing).toMatchObject({ within_service_hours: false, reminders_sent: 0 });
  });

  it('is silent on Friday at a site with the default window, even past the ceiling', async () => {
    // Opened Thursday 20:30 in Jerusalem, inside the window; nobody took it.
    const thursday = new Date('2026-09-24T17:30:00Z');
    const friday = new Date('2026-09-25T07:00:00Z'); // Friday 10:00
    const sosId = await requestWaitingFor(0, thursday);
    const summary = await sweepSosReminders(database, { now: friday });
    expect(summary).toMatchObject({ reminders_sent: 0, marked_manual: 0, outside_window: 1 });
    expect(await manualMark(sosId)).toBeNull();
  });

  it('reminds a site with night coverage at night: its commitment holds at night too', async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into public.site_contract_terms (site_id, night_coverage, valid_from, created_by_employee_id)
       values ($1, true, '2026-01-01', $2) returning id`,
      [siteId, owner.employeeId],
    );
    const night = new Date('2026-09-23T20:05:00Z'); // Wednesday 23:05 in Jerusalem
    const sosId = await requestWaitingFor(5, night, { contractTermsId: rows[0]!.id });
    const summary = await sweepSosReminders(database, { now: night });
    expect(summary).toMatchObject({ reminders_sent: 1, outside_window: 0 });
    expect((await reminderRows(sosId)).map((row) => row.detail)).toEqual(['דקה 5']);
  });

  it('three hours after the arrival target: stops, marks the call, tells management once', async () => {
    // Raised six hours ago: the target was three hours ago, the ceiling is now.
    const sosId = await requestWaitingFor(6 * 60, NOW);

    const summary = await sweepSosReminders(database, { now: NOW });

    expect(summary).toMatchObject({ reminders_sent: 0, marked_manual: 1 });
    expect(await manualMark(sosId)).toBe(NOW.toISOString());
    expect(await reminderRows(sosId)).toEqual([]);

    const journal = await pool.query<{ event_type: string; detail: string }>(
      `select event_type::text as event_type, detail from public.sos_escalation_log
        where sos_request_id = $1`,
      [sosId],
    );
    expect(journal.rows.map((row) => row.event_type)).toEqual(['manual_handling_required']);
    expect(journal.rows[0]!.detail).toContain('דורשת טיפול ידני');

    // Management only, on in-app and push — not the technicians, not the office.
    const delivered = await handOverDeliveries(sosId);
    expect(new Set(delivered.map((row) => row.recipient_employee_id))).toEqual(
      new Set([owner.employeeId]),
    );
    expect(delivered.map((row) => row.channel)).toEqual(['in_app', 'push']);
  });

  it('never reminds again, and never tells management twice', async () => {
    const sosId = await requestWaitingFor(6 * 60, NOW);
    await sweepSosReminders(database, { now: NOW });

    for (const minutes of [5, 10, 60, 600]) {
      const later = await sweepSosReminders(database, {
        now: new Date(NOW.getTime() + minutes * 60_000),
      });
      expect(later).toMatchObject({ reminders_sent: 0, marked_manual: 0 });
    }

    expect(await reminderRows(sosId)).toEqual([]);
    expect(await handOverDeliveries(sosId)).toHaveLength(2);
  });

  it('keeps reminding until the ceiling, and a call past it at night waits for the morning', async () => {
    // Two hours and fifty-five minutes past the target: still reminded.
    const before = await requestWaitingFor(5 * 60 + 55, NOW);
    expect(await sweepSosReminders(database, { now: NOW })).toMatchObject({
      reminders_sent: 1,
      marked_manual: 0,
    });
    expect(await manualMark(before)).toBeNull();

    // Past the ceiling at 23:00: nothing, not even the hand-over.
    const night = new Date('2026-09-23T20:00:00Z');
    const late = await requestWaitingFor(8 * 60, night);
    await sweepSosReminders(database, { now: night });
    expect(await manualMark(late)).toBeNull();
    expect(await handOverDeliveries(late)).toEqual([]);
  });
});
