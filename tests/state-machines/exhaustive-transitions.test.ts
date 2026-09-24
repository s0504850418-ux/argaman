import { describe, expect, it } from 'vitest';

import {
  STATE_MACHINES,
  allTransitionPairs,
  allowedNextStates,
  isTerminal,
  isTransitionAllowed,
} from '@argaman/business-rules';
import type { StateMachine, StateMachineName } from '@argaman/business-rules';

/**
 * Exhaustive coverage of STATE_MACHINES.md.
 *
 * The checklist asks for more than happy-path tests: every transition the
 * document lists must succeed, and every transition it does not list must be
 * rejected. So the suite enumerates the full cross product of states for each
 * machine rather than the handful someone thought to write down. A transition
 * nobody considered still gets a test, which is the only way an accidental
 * extra edge shows up.
 *
 * The expected edges below are written out by hand, from the document, on
 * purpose. Deriving them from the same table the implementation uses would
 * make the test agree with the code by construction and prove nothing.
 */

const EXPECTED_EDGES: Record<StateMachineName, readonly (readonly [string, string])[]> = {
  // STATE_MACHINES.md section 1
  ticket: [
    ['open', 'assigned_to_visit'],
    ['open', 'cancelled'],
    ['assigned_to_visit', 'in_progress'],
    ['assigned_to_visit', 'cancelled'],
    ['in_progress', 'done'],
    ['in_progress', 'incomplete'],
    ['incomplete', 'assigned_to_visit'],
    ['incomplete', 'cancelled'],
  ],
  // section 2
  visit: [
    ['scheduled', 'in_progress'],
    ['scheduled', 'cancelled'],
    ['in_progress', 'completed'],
  ],
  // section 3
  sos_request: [
    ['open', 'claimed'],
    ['open', 'resolved'],
    ['claimed', 'en_route'],
    ['claimed', 'escalated'],
    ['claimed', 'resolved'],
    ['en_route', 'resolved'],
    ['escalated', 'claimed'],
    ['escalated', 'resolved'],
    // Closed without service, with a reason (DECISIONS.md section 33).
    ['open', 'closed_without_service'],
    ['claimed', 'closed_without_service'],
    ['en_route', 'closed_without_service'],
    ['escalated', 'closed_without_service'],
  ],
  // section 4
  time_overage: [
    ['pending_customer_approval', 'approved'],
    ['pending_customer_approval', 'rejected'],
    ['pending_customer_approval', 'pending_manual_approval'],
    ['pending_manual_approval', 'approved'],
    ['pending_manual_approval', 'rejected'],
    ['approved', 'management_reviewed'],
  ],
  // section 5
  quote: [
    ['pending', 'accepted'],
    ['pending', 'declined'],
  ],
  // section 6
  charge: [['unpaid', 'paid']],
  /*
   * Section 8 — the CRM pipeline.
   *
   * Written out in full rather than generated from the stage order, for the
   * same reason as every other machine here: deriving the expectation from the
   * same list the implementation uses would make the test agree with the code
   * by construction. Every forward pair, plus `lost` from each open stage.
   */
  lead: [
    ['new', 'contacted'],
    ['new', 'needs_discovery'],
    ['new', 'visit_meeting'],
    ['new', 'quote_sent'],
    ['new', 'negotiation'],
    ['new', 'won'],
    ['new', 'lost'],
    ['contacted', 'needs_discovery'],
    ['contacted', 'visit_meeting'],
    ['contacted', 'quote_sent'],
    ['contacted', 'negotiation'],
    ['contacted', 'won'],
    ['contacted', 'lost'],
    ['needs_discovery', 'visit_meeting'],
    ['needs_discovery', 'quote_sent'],
    ['needs_discovery', 'negotiation'],
    ['needs_discovery', 'won'],
    ['needs_discovery', 'lost'],
    ['visit_meeting', 'quote_sent'],
    ['visit_meeting', 'negotiation'],
    ['visit_meeting', 'won'],
    ['visit_meeting', 'lost'],
    ['quote_sent', 'negotiation'],
    ['quote_sent', 'won'],
    ['quote_sent', 'lost'],
    ['negotiation', 'won'],
    ['negotiation', 'lost'],
  ],
};

const EXPECTED_TERMINALS: Record<StateMachineName, readonly string[]> = {
  ticket: ['done', 'cancelled'],
  visit: ['completed', 'cancelled'],
  sos_request: ['resolved', 'closed_without_service'],
  time_overage: ['rejected', 'management_reviewed'],
  quote: ['accepted', 'declined'],
  charge: ['paid'],
  lead: ['won', 'lost'],
};

const MACHINE_NAMES = Object.keys(STATE_MACHINES) as StateMachineName[];

describe.each(MACHINE_NAMES)('%s state machine', (name) => {
  // Widened deliberately: these checks are structural, and indexing the
  // registry by a union of names otherwise gives a union of machine types that
  // shares no common state parameter.
  const machine = STATE_MACHINES[name] as StateMachine<string>;
  const expected = new Set(EXPECTED_EDGES[name].map(([from, to]) => `${from}->${to}`));

  it('allows exactly the transitions the document lists, and no others', () => {
    const actual = new Set(
      allTransitionPairs(machine)
        .filter((pair) => pair.allowed)
        .map((pair) => `${pair.from}->${pair.to}`),
    );

    const missing = [...expected].filter((edge) => !actual.has(edge));
    const extra = [...actual].filter((edge) => !expected.has(edge));

    expect(missing, `transitions in STATE_MACHINES.md but not implemented`).toEqual([]);
    expect(extra, `transitions implemented but not in STATE_MACHINES.md`).toEqual([]);
  });

  it.each(EXPECTED_EDGES[name])('accepts %s to %s', (from, to) => {
    expect(isTransitionAllowed(machine, from, to)).toBe(true);
  });

  it('rejects every pair the document does not list', () => {
    const rejected = allTransitionPairs(machine).filter(
      (pair) => !expected.has(`${pair.from}->${pair.to}`),
    );

    // The full cross product minus the allowed edges: a machine with six
    // states produces thirty-six pairs, so this is not a token check.
    expect(rejected.length).toBe(machine.states.length ** 2 - expected.size);
    for (const pair of rejected) {
      expect(
        isTransitionAllowed(machine, pair.from, pair.to),
        `${name}: ${pair.from} -> ${pair.to} must be rejected`,
      ).toBe(false);
    }
  });

  it('never allows a state to transition to itself', () => {
    for (const state of machine.states) {
      expect(isTransitionAllowed(machine, state, state)).toBe(false);
    }
  });

  it('marks exactly the documented terminal states', () => {
    const terminals = machine.states.filter((state) => isTerminal(machine, state));
    expect([...terminals].sort()).toEqual([...EXPECTED_TERMINALS[name]].sort());
  });

  it('lets nothing leave a terminal state', () => {
    for (const state of EXPECTED_TERMINALS[name]) {
      expect(allowedNextStates(machine, state)).toEqual([]);
    }
  });

  it('can reach every non-initial state from somewhere', () => {
    // A state nothing leads to is dead: either the document lists a transition
    // that was not implemented, or the state should not exist.
    for (const state of machine.states) {
      if (machine.initialStates.includes(state)) continue;
      const reachable = machine.states.some((from) => isTransitionAllowed(machine, from, state));
      expect(reachable, `${name}: nothing transitions into "${state}"`).toBe(true);
    }
  });

  it('lists initial states that actually exist in the machine', () => {
    for (const state of machine.initialStates) {
      expect(machine.states).toContain(state);
    }
  });
});

describe('rules the document states in prose', () => {
  it('never lets a ticket leave done or cancelled', () => {
    for (const to of STATE_MACHINES.ticket.states) {
      expect(isTransitionAllowed(STATE_MACHINES.ticket, 'done', to)).toBe(false);
      expect(isTransitionAllowed(STATE_MACHINES.ticket, 'cancelled', to)).toBe(false);
    }
  });

  it('never lets an SOS reach escalated without being claimed first', () => {
    expect(isTransitionAllowed(STATE_MACHINES.sos_request, 'open', 'escalated')).toBe(false);
    expect(isTransitionAllowed(STATE_MACHINES.sos_request, 'claimed', 'escalated')).toBe(true);
  });

  it('never lets an overage become reviewed without being approved first', () => {
    expect(
      isTransitionAllowed(
        STATE_MACHINES.time_overage,
        'pending_customer_approval',
        'management_reviewed',
      ),
    ).toBe(false);
    expect(
      isTransitionAllowed(
        STATE_MACHINES.time_overage,
        'pending_manual_approval',
        'management_reviewed',
      ),
    ).toBe(false);
    expect(
      isTransitionAllowed(STATE_MACHINES.time_overage, 'approved', 'management_reviewed'),
    ).toBe(true);
  });

  it('never lets a rejected overage be revived into an approval', () => {
    expect(isTransitionAllowed(STATE_MACHINES.time_overage, 'rejected', 'approved')).toBe(false);
    expect(
      isTransitionAllowed(STATE_MACHINES.time_overage, 'rejected', 'pending_customer_approval'),
    ).toBe(false);
  });

  it('never lets a paid charge return to unpaid', () => {
    expect(isTransitionAllowed(STATE_MACHINES.charge, 'paid', 'unpaid')).toBe(false);
  });

  it('has no partially paid state to fall into', () => {
    expect(STATE_MACHINES.charge.states).toEqual(['unpaid', 'paid']);
  });

  it('never lets a visit be completed without passing through in_progress', () => {
    expect(isTransitionAllowed(STATE_MACHINES.visit, 'scheduled', 'completed')).toBe(false);
  });
});
