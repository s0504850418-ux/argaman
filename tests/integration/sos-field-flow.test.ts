import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  ApiClientError,
  claimSos,
  createSos,
  escalateSos,
  getSos,
  listSos,
  markSosArrived,
  markSosDeparted,
  recordSosTreatment,
  runBilling,
  updateSosStatus,
} from '@argaman/api-client';
import type { ApiClient, CurrentActor, SosSummary } from '@argaman/api-client';
import { sosFieldActions, sosFieldQueues } from '@argaman/client-core';
import type { SosFieldAction } from '@argaman/client-core';
import type { EmployeeRole } from '@argaman/shared-types';

import { createTestApi } from '../helpers/api.ts';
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
 * QA finding M3: an emergency could be raised from the phone but not worked
 * from it. A technician had no SOS screen at all.
 *
 * The mobile screens offer each action through `sosFieldActions` and sort the
 * list with `sosFieldQueues`. Here those decisions are held against the real
 * API: everything offered is accepted, everything the server accepts for a
 * state change is offered, and the whole flow — claim, on the way, arrival,
 * resolution, escalation to a senior, an unassigned call — runs through the
 * typed client the screens use, ending in the charge the billing run issues.
 */

let pool: Pool;
let api: TestApi;

interface Person {
  employeeId: string;
  authUserId: string;
  role: EmployeeRole;
}

let ownerAdmin: Person;
let officeStaff: Person;
let senior: Person;
let technician: Person;
let colleague: Person;

let siteId: string;
let unvisitedSiteId: string;

async function person(role: EmployeeRole, fullName?: string): Promise<Person> {
  const created = await createEmployee(pool, role, fullName === undefined ? {} : { fullName });
  return { ...created, role };
}

function actorOf(who: Person): CurrentActor {
  return {
    actor_type: 'employee',
    id: who.employeeId,
    full_name: who.role,
    role: who.role,
    all_sites: true,
    site_ids: [],
    customer_id: null,
    customer_name: null,
  };
}

function as(who: Person): ApiClient {
  return api.client(who.authUserId);
}

type SosState =
  | 'open'
  | 'open_unassigned'
  | 'claimed'
  | 'en_route'
  | 'on_site'
  | 'escalated'
  | 'claimed_by_senior'
  | 'resolved';

/** A call at a given point in its life, written directly so each attempt starts clean. */
async function sosIn(state: SosState): Promise<string> {
  const t = technician.employeeId;
  const s = senior.employeeId;
  const shapes: Record<
    SosState,
    {
      assigned: string | null;
      claimed: string | null;
      escalatedTo: string | null;
      status: string;
      stamps: string[];
    }
  > = {
    open: { assigned: t, claimed: null, escalatedTo: null, status: 'open', stamps: [] },
    open_unassigned: {
      assigned: null,
      claimed: null,
      escalatedTo: null,
      status: 'open',
      stamps: [],
    },
    claimed: {
      assigned: t,
      claimed: t,
      escalatedTo: null,
      status: 'claimed',
      stamps: ['claimed_at'],
    },
    en_route: {
      assigned: t,
      claimed: t,
      escalatedTo: null,
      status: 'en_route',
      stamps: ['claimed_at', 'en_route_at'],
    },
    // Arrived and not yet signed out: where the departure signature belongs.
    on_site: {
      assigned: t,
      claimed: t,
      escalatedTo: null,
      status: 'en_route',
      stamps: ['claimed_at', 'en_route_at', 'technician_arrived_at'],
    },
    escalated: {
      assigned: t,
      claimed: t,
      escalatedTo: null,
      status: 'escalated',
      stamps: ['claimed_at', 'escalated_at'],
    },
    claimed_by_senior: {
      assigned: t,
      claimed: s,
      escalatedTo: s,
      status: 'claimed',
      stamps: ['claimed_at', 'escalated_at'],
    },
    resolved: {
      assigned: t,
      claimed: t,
      escalatedTo: null,
      status: 'resolved',
      stamps: ['claimed_at', 'technician_arrived_at', 'resolved_at'],
    },
  };
  const row = shapes[state];

  const stamp = (column: string) => (row.stamps.includes(column) ? 'now()' : 'null');
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, claimed_by_employee_id, escalated_to_employee_id, status,
        description, arrival_target_at, created_by_employee_id,
        claimed_at, en_route_at, escalated_at, technician_arrived_at, resolved_at)
     values ($1, $2, $3, $4, $5::public.sos_status, 'המקרר לא מקרר',
             now() + interval '3 hours', $6,
             ${stamp('claimed_at')}, ${stamp('en_route_at')}, ${stamp('escalated_at')},
             ${stamp('technician_arrived_at')}, ${stamp('resolved_at')})
     returning id`,
    [siteId, row.assigned, row.claimed, row.escalatedTo, row.status, officeStaff.employeeId],
  );
  return rows[0]!.id;
}

/** Performs one field action through the client, as the screen's button does. */
async function perform(who: Person, action: SosFieldAction, sosId: string): Promise<SosSummary> {
  const client = as(who);
  switch (action) {
    case 'claim':
      return claimSos(client, sosId);
    case 'en_route':
      return updateSosStatus(client, sosId, { status: 'en_route' });
    case 'arrived':
      return markSosArrived(client, sosId);
    case 'departed':
      return markSosDeparted(client, sosId);
    case 'resolve':
      return updateSosStatus(client, sosId, { status: 'resolved' });
    case 'escalate':
      return escalateSos(client, sosId, { reason: 'נדרש טכנאי בכיר' });
  }
}

async function accepted(work: Promise<unknown>): Promise<boolean> {
  return work.then(
    () => true,
    (error: unknown) => {
      if (!(error instanceof ApiClientError) || error.status < 400 || error.status >= 500) {
        throw error;
      }
      return false;
    },
  );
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

  ownerAdmin = await person('owner_admin');
  officeStaff = await person('office_staff');
  senior = await person('senior_technician');
  technician = await person('technician');
  colleague = await person('technician', 'טכנאי אחר');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  const sitePlanId = await createSitePlan(pool, siteId, ownerAdmin.employeeId, {
    sosHourlyRate: '400.00',
  });
  const visitId = await createVisit(pool, siteId, sitePlanId);
  await assignVisit(pool, visitId, technician.employeeId);

  unvisitedSiteId = await createSite(pool, customerId, 'New branch');
  await createSitePlan(pool, unvisitedSiteId, ownerAdmin.employeeId);
});

describe('what the phone offers is what the server allows', () => {
  it('for every field action, in every state, for every staff role', async () => {
    const states: SosState[] = [
      'open',
      'open_unassigned',
      'claimed',
      'en_route',
      'on_site',
      'escalated',
      'claimed_by_senior',
      'resolved',
    ];
    const actions: SosFieldAction[] = [
      'claim',
      'en_route',
      'arrived',
      'departed',
      'resolve',
      'escalate',
    ];
    const people = () => [technician, colleague, senior, officeStaff, ownerAdmin];
    const mismatches: string[] = [];

    for (const state of states) {
      for (const who of people()) {
        for (const action of actions) {
          const sosId = await sosIn(state);
          const before = await getSos(as(senior), sosId);
          const offered = sosFieldActions(before, actorOf(who))[action].offered;
          const allowed = await accepted(perform(who, action, sosId));
          const label = `${state} / ${who.role}${who === colleague ? ' (colleague)' : ''} / ${action}`;

          // Anything offered must be accepted.
          if (offered && !allowed) mismatches.push(`offered but refused: ${label}`);
          // Any state change the server accepts must be offered. Arrival and
          // departure are the deliberate difference: the server stamps them
          // for anyone routed to the call (a senior on any call), the phone
          // offers them only to the person working it.
          if (allowed && !offered && action !== 'arrived' && action !== 'departed') {
            mismatches.push(`allowed but not offered: ${label}`);
          }
        }
      }
    }

    expect(mismatches).toEqual([]);
  });
});

describe('a technician works an emergency from the phone', () => {
  it('sees it, takes it, is on the way, arrives, resolves it — and it is billed', async () => {
    const raised = await createSos(as(officeStaff), {
      site_id: siteId,
      description: 'המקרר לא מקרר',
    });
    expect(raised.assigned_employee_id).toBe(technician.employeeId);

    let list = await listSos(as(technician), { open_only: true });
    let queues = sosFieldQueues(list.items, actorOf(technician));
    expect(queues.toClaim.map((sos) => sos.id)).toEqual([raised.id]);

    const claimed = await claimSos(as(technician), raised.id);
    expect(claimed.status).toBe('claimed');
    list = await listSos(as(technician), { open_only: true });
    queues = sosFieldQueues(list.items, actorOf(technician));
    expect(queues.mine.map((sos) => sos.id)).toEqual([raised.id]);

    const gates = sosFieldActions(claimed, actorOf(technician));
    expect({
      claim: gates.claim.offered,
      en_route: gates.en_route.offered,
      arrived: gates.arrived.offered,
      resolve: gates.resolve.offered,
      escalate: gates.escalate.offered,
      // Resolve waits for the treatment to be documented (finding 4,
      // 2026-10-01): the card opens after arrival; only then closes the call.
    }).toEqual({ claim: false, en_route: true, arrived: true, resolve: false, escalate: true });

    const onTheWay = await updateSosStatus(as(technician), raised.id, {
      status: 'en_route',
      expected_version: claimed.version,
    });
    expect(onTheWay.en_route_at).not.toBeNull();

    const arrived = await markSosArrived(as(technician), raised.id);
    expect(arrived.technician_arrived_at).not.toBeNull();
    expect(sosFieldActions(arrived, actorOf(technician)).arrived.offered).toBe(false);

    // Escalation is no longer possible once on the way (claimed -> escalated only).
    expect(sosFieldActions(arrived, actorOf(technician)).escalate.offered).toBe(false);

    // The departure is its own signature, before closing (DECISIONS.md section 39).
    expect(sosFieldActions(arrived, actorOf(technician)).departed.offered).toBe(true);
    const departed = await markSosDeparted(as(technician), raised.id);
    expect(departed.technician_departed_at).not.toBeNull();
    expect(sosFieldActions(departed, actorOf(technician)).departed.offered).toBe(false);

    // The treatment is documented before the call may close (finding 4,
    // 2026-10-01): until it is, resolve stays off the screen and the server
    // refuses it alike.
    expect(sosFieldActions(departed, actorOf(technician)).resolve.offered).toBe(false);
    const treated = await recordSosTreatment(as(technician), raised.id, {
      completed: true,
      note: 'המדחס הוחלף והמקרר חזר לקרר.',
    });
    expect(treated.treated_at).not.toBeNull();
    expect(sosFieldActions(treated, actorOf(technician)).resolve.offered).toBe(true);

    const resolved = await updateSosStatus(as(technician), raised.id, {
      status: 'resolved',
      expected_version: treated.version,
    });
    expect(resolved.status).toBe('resolved');
    expect(
      Object.values(sosFieldActions(resolved, actorOf(technician))).some((g) => g.offered),
    ).toBe(false);

    // The whole flow ran in milliseconds; give the call forty-five minutes on
    // site. Inside the first hour, so the charge is the package's call-out fee
    // (DECISIONS.md section 32).
    await pool.query(
      `update public.sos_requests
          set technician_arrived_at = technician_departed_at - interval '45 minutes'
        where id = $1`,
      [raised.id],
    );
    const run = await runBilling(as(ownerAdmin), { site_id: siteId });
    expect(run.issued.filter((charge) => charge.charge_type === 'sos')).toEqual([
      expect.objectContaining({ source_id: raised.id, amount: '400.00' }),
    ]);
  });

  it('escalates to a senior, who takes it over and closes it', async () => {
    const raised = await createSos(as(officeStaff), { site_id: siteId, description: 'דליפת גז' });
    await claimSos(as(technician), raised.id);

    const escalated = await escalateSos(as(technician), raised.id, {
      reason: 'דורש הסמכה לגז',
    });
    expect(escalated.status).toBe('escalated');

    // The technician has handed it over: they can no longer take, move or
    // escalate it. The state machine still lets them close it — the problem
    // may yet be solved on site — but since finding 4 (2026-10-01) closing
    // waits for a documented treatment, so with none recorded the button is
    // off for them too, and the refusal names the missing documentation.
    const handedOver = sosFieldActions(escalated, actorOf(technician));
    expect({
      claim: handedOver.claim.offered,
      en_route: handedOver.en_route.offered,
      arrived: handedOver.arrived.offered,
      escalate: handedOver.escalate.offered,
      resolve: handedOver.resolve.offered,
    }).toEqual({ claim: false, en_route: false, arrived: false, escalate: false, resolve: false });
    expect(handedOver.resolve.reason).toContain('לתעד');
    expect(sosFieldActions(escalated, actorOf(colleague)).resolve.offered).toBe(false);

    const seniorQueues = sosFieldQueues(
      (await listSos(as(senior), { open_only: true })).items,
      actorOf(senior),
    );
    expect(seniorQueues.toClaim.map((sos) => sos.id)).toEqual([raised.id]);

    const taken = await claimSos(as(senior), raised.id);
    expect(taken).toMatchObject({ status: 'claimed', escalated_to_employee_id: senior.employeeId });
    expect(sosFieldActions(taken, actorOf(senior)).escalate.offered).toBe(false);

    await markSosArrived(as(senior), raised.id);
    // The senior documents the treatment before closing (finding 4).
    await recordSosTreatment(as(senior), raised.id, {
      completed: true,
      note: 'הדליפה אותרה ונאטמה.',
    });
    const resolved = await updateSosStatus(as(senior), raised.id, { status: 'resolved' });
    expect(resolved.status).toBe('resolved');

    const journal = await getSos(as(senior), raised.id);
    expect(journal.events.map((event) => event.event_type)).toEqual([
      'created',
      'claimed',
      'escalated_by_technician',
      'claimed',
      'resolved',
    ]);
  });

  it('refuses a colleague the call, and never shows it to them', async () => {
    const raised = await createSos(as(officeStaff), { site_id: siteId, description: 'תקלה' });

    expect((await listSos(as(colleague), { open_only: true })).items).toEqual([]);
    expect(await accepted(claimSos(as(colleague), raised.id))).toBe(false);
  });
});

describe('a call with nobody routed to it', () => {
  it('is left for the office, visible to a senior who may take it, and hidden from technicians', async () => {
    const raised = await createSos(as(officeStaff), {
      site_id: unvisitedSiteId,
      description: 'אתר חדש, אין טכנאי קבוע',
    });
    expect(raised.assigned_employee_id).toBeNull();

    expect((await listSos(as(technician), { open_only: true })).items).toEqual([]);
    expect(await accepted(claimSos(as(technician), raised.id))).toBe(false);

    const queues = sosFieldQueues(
      (await listSos(as(senior), { open_only: true })).items,
      actorOf(senior),
    );
    expect(queues.unassigned.map((sos) => sos.id)).toEqual([raised.id]);

    const taken = await claimSos(as(senior), raised.id);
    expect(taken.claimed_by_employee_id).toBe(senior.employeeId);
  });
});
