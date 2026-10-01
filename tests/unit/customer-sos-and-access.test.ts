import { describe, expect, it } from 'vitest';

import type { CustomerUserSummary, SosSummary } from '@argaman/api-client';

import {
  accessChanged,
  destinationFor,
  missedArrivalTarget,
  reachesEverySite,
  sosTimeline,
  toggleSite,
} from '@argaman/client-core';

function sos(overrides: Partial<SosSummary> = {}): SosSummary {
  return {
    id: 'sos-1',
    site_id: 'site-1',
    site_name: 'סניף מרכז',
    assigned_employee_id: 'employee-1',
    claimed_by_employee_id: null,
    escalated_to_employee_id: null,
    status: 'open',
    description: 'המקרר הפסיק לקרר',
    requested_at: '2026-03-10T06:00:00.000Z',
    arrival_target_at: '2026-03-10T09:00:00.000Z',
    claimed_at: null,
    en_route_at: null,
    technician_arrived_at: null,
    escalated_at: null,
    resolved_at: null,
    compensation_due: false,
    version: 1,
    ...overrides,
  };
}

/**
 * What a customer is shown about an emergency, and what they are not.
 *
 * The escalation journal is Argaman's internal record and no customer-side
 * policy grants it, so the timeline is built from the request's own timestamps
 * instead. These cases hold that line: the steps below are the ones the person
 * waiting asked about, and none of them names an employee.
 */
describe('the state of an emergency call', () => {
  it('lists every step, including the ones that have not happened yet', () => {
    const steps = sosTimeline(sos());

    // A list that grows one line at a time gives no sense of what is still
    // coming, which is the whole question somebody watching it has.
    expect(steps.map((step) => step.key)).toEqual([
      'requested',
      'claimed',
      'en_route',
      'arrived',
      // The treatment stage (finding 4, fix run 2026-10-01): "הקריאה טופלה"
      // reads from the documented treatment, between arrival and departure.
      'treated',
      // The departure is its own step: it is what the call is billed to (DECISIONS.md §39).
      'departed',
      'resolved',
    ]);
    expect(steps.filter((step) => step.at !== null)).toHaveLength(1);
  });

  it('fills the steps in as they happen', () => {
    const steps = sosTimeline(
      sos({
        status: 'en_route',
        claimed_at: '2026-03-10T06:20:00.000Z',
        en_route_at: '2026-03-10T06:35:00.000Z',
      }),
    );

    const reached = steps.filter((step) => step.at !== null).map((step) => step.key);
    expect(reached).toEqual(['requested', 'claimed', 'en_route']);
  });

  it('mentions an escalation only once it has happened', () => {
    expect(sosTimeline(sos()).some((step) => step.key === 'escalated')).toBe(false);

    const escalated = sosTimeline(
      sos({ status: 'escalated', escalated_at: '2026-03-10T07:00:00.000Z' }),
    );
    expect(escalated.some((step) => step.key === 'escalated')).toBe(true);
  });

  it('never names the technician or repeats the internal journal', () => {
    const steps = sosTimeline(
      sos({ claimed_by_employee_id: 'employee-9', escalated_to_employee_id: 'employee-2' }),
    );

    const text = JSON.stringify(steps);
    expect(text).not.toContain('employee-9');
    expect(text).not.toContain('employee-2');
  });

  it('reports a missed arrival from the server flag rather than from a device clock', () => {
    // The flag is set by the shared rule against the recorded arrival. A phone
    // whose clock is wrong must not be able to claim a commitment was missed.
    expect(missedArrivalTarget(sos())).toBe(false);
    expect(missedArrivalTarget(sos({ compensation_due: true }))).toBe(true);
  });
});

describe('where a notification leads', () => {
  it('opens the record the event was about', () => {
    expect(destinationFor({ related_entity_type: 'tickets', related_entity_id: 'ticket-1' })).toBe(
      '/portal/tickets/ticket-1',
    );
    expect(
      destinationFor({ related_entity_type: 'sos_requests', related_entity_id: 'sos-1' }),
    ).toBe('/portal/sos/sos-1');
    expect(
      destinationFor({ related_entity_type: 'time_overages', related_entity_id: 'overage-1' }),
    ).toBe('/portal/approvals/overage-1');
  });

  it('opens nothing for an entity this app has no screen for', () => {
    // A charge cannot be reached from its id alone — its route is scoped by the
    // site that owns it — and a visit has no page of its own here.
    expect(destinationFor({ related_entity_type: 'charges', related_entity_id: 'charge-1' })).toBe(
      null,
    );
    expect(destinationFor({ related_entity_type: 'visits', related_entity_id: 'visit-1' })).toBe(
      null,
    );
  });

  it('does not turn an unknown entity type into a route', () => {
    expect(
      destinationFor({ related_entity_type: 'constructor', related_entity_id: 'x' }),
    ).toBeNull();
    expect(destinationFor({ related_entity_type: 'audit_log', related_entity_id: 'x' })).toBeNull();
  });
});

function user(overrides: Partial<CustomerUserSummary> = {}): CustomerUserSummary {
  return {
    id: 'customer-user-1',
    customer_id: 'customer-1',
    customer_name: 'מאפייה',
    role: 'site_employee',
    full_name: 'עובד',
    phone: null,
    email: null,
    status: 'active',
    site_ids: ['site-1', 'site-2'],
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('which branches a colleague can see', () => {
  it('knows an account owner reaches every site without any rows', () => {
    expect(reachesEverySite(user({ role: 'primary_account_owner', site_ids: [] }))).toBe(true);
    expect(reachesEverySite(user())).toBe(false);
  });

  it('adds and removes one site at a time', () => {
    expect(toggleSite(['site-1'], 'site-2')).toEqual(['site-1', 'site-2']);
    expect(toggleSite(['site-1', 'site-2'], 'site-1')).toEqual(['site-2']);
  });

  it('does not duplicate a site that is already chosen', () => {
    expect(toggleSite(['site-1'], 'site-1')).toEqual([]);
  });

  it('treats a reordered set as unchanged', () => {
    // The server returns the list sorted by site name and stores it as a set.
    // Re-sending it in another order would write an audit entry describing a
    // permission change that did not happen.
    expect(accessChanged(['site-1', 'site-2'], ['site-2', 'site-1'])).toBe(false);
  });

  it('sees an addition, a removal and a swap as changes', () => {
    expect(accessChanged(['site-1'], ['site-1', 'site-2'])).toBe(true);
    expect(accessChanged(['site-1', 'site-2'], ['site-1'])).toBe(true);
    expect(accessChanged(['site-1'], ['site-2'])).toBe(true);
  });

  it('sees removing every site as a change, since it is one', () => {
    expect(accessChanged(['site-1'], [])).toBe(true);
  });
});
