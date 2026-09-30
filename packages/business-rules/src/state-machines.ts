import {
  CHARGE_STATUSES,
  LEAD_STAGES,
  OVERAGE_STATUSES,
  QUOTE_OUTCOMES,
  SOS_STATUSES,
  TICKET_STATUSES,
  VISIT_STATUSES,
} from '@argaman/shared-types';
import type {
  ChargeStatus,
  LeadStage,
  OverageStatus,
  QuoteOutcome,
  SosStatus,
  TicketStatus,
  VisitStatus,
} from '@argaman/shared-types';

/**
 * STATE_MACHINES.md, transcribed transition by transition.
 *
 * The document is explicit that no status field may be set from any value to
 * any value, and that enforcement belongs in the service layer rather than in
 * a database constraint alone. This is that enforcement, in one place, shared
 * by the API handlers and by the offline sync endpoint — which matters,
 * because a change made offline must be judged by exactly the same rules as
 * one made online, or a technician's queued work would be accepted or refused
 * depending on whether they had signal.
 *
 * The database carries a narrower backstop covering terminal states only. The
 * full table lives here.
 */

export interface StateMachine<TState extends string> {
  readonly name: string;
  readonly states: readonly TState[];
  /** Statuses a newly created record may hold. */
  readonly initialStates: readonly TState[];
  /** Statuses nothing may leave. */
  readonly terminalStates: readonly TState[];
  readonly transitions: Readonly<Record<TState, readonly TState[]>>;
}

// ---------------------------------------------------------------------------
// Ticket — STATE_MACHINES.md section 1
// ---------------------------------------------------------------------------
export const TICKET_MACHINE: StateMachine<TicketStatus> = {
  name: 'ticket',
  states: TICKET_STATUSES,
  initialStates: ['open'],
  terminalStates: ['done', 'cancelled'],
  transitions: {
    // Assignment on creation, whether the system chose the visit or the
    // customer did. Cancellation before assignment is the customer's own.
    open: ['assigned_to_visit', 'cancelled'],
    // Forward into work, or cancelled by the customer inside the window or by
    // the office at any time.
    assigned_to_visit: ['in_progress', 'cancelled'],
    // Done requires evidence — an "after" photo OR a non-empty closing note
    // (owner decision 2026-09-30, round 2c); incomplete requires a reason.
    // Both are checked separately, because they are preconditions rather
    // than transitions.
    in_progress: ['done', 'incomplete'],
    // Management decides what happens to unfinished work: move it to a future
    // visit, or cancel it. Since round 2c a technician's own incomplete
    // ticket is also moved automatically (as the system) to the site's next
    // scheduled visit when its visit completes.
    incomplete: ['assigned_to_visit', 'cancelled'],
    done: [],
    cancelled: [],
  },
};

// ---------------------------------------------------------------------------
// Visit — STATE_MACHINES.md section 2
// ---------------------------------------------------------------------------
export const VISIT_MACHINE: StateMachine<VisitStatus> = {
  name: 'visit',
  states: VISIT_STATUSES,
  initialStates: ['scheduled'],
  terminalStates: ['completed', 'cancelled'],
  transitions: {
    scheduled: ['in_progress', 'cancelled'],
    // Completed once every assigned ticket has reached a terminal state.
    in_progress: ['completed'],
    completed: [],
    cancelled: [],
  },
};

// ---------------------------------------------------------------------------
// SOS request — STATE_MACHINES.md section 3
// ---------------------------------------------------------------------------
export const SOS_MACHINE: StateMachine<SosStatus> = {
  name: 'sos_request',
  states: SOS_STATUSES,
  initialStates: ['open'],
  terminalStates: ['resolved', 'closed_without_service'],
  transitions: {
    // Claiming is what stops the reminder escalation.
    // Closing without service is open from every state before the end
    // (DECISIONS.md section 33): it records that nobody did the work.
    open: ['claimed', 'resolved', 'closed_without_service'],
    // Escalation is technician-initiated only, and only from claimed: there is
    // no path that reaches a senior technician without someone having taken
    // the call first.
    claimed: ['en_route', 'escalated', 'resolved', 'closed_without_service'],
    en_route: ['resolved', 'closed_without_service'],
    // A senior technician picks it up. The original assignment stays visible
    // for the audit trail but is no longer the active handler.
    escalated: ['claimed', 'resolved', 'closed_without_service'],
    resolved: [],
    closed_without_service: [],
  },
};

// ---------------------------------------------------------------------------
// Time overage — STATE_MACHINES.md section 4
// ---------------------------------------------------------------------------
export const OVERAGE_MACHINE: StateMachine<OverageStatus> = {
  name: 'time_overage',
  states: OVERAGE_STATUSES,
  // Either path may be the starting point: the digital request by default, the
  // manual one when the customer could not be reached.
  initialStates: ['pending_customer_approval', 'pending_manual_approval'],
  terminalStates: ['rejected', 'management_reviewed'],
  transitions: {
    // Falling back to manual is a timeout or an unreachable customer. There is
    // no automatic approval anywhere in this machine.
    pending_customer_approval: ['approved', 'rejected', 'pending_manual_approval'],
    pending_manual_approval: ['approved', 'rejected'],
    // Every approved overage passes management review before it can become a
    // charge. That is the whole point of the two-stage model.
    approved: ['management_reviewed'],
    rejected: [],
    management_reviewed: [],
  },
};

// ---------------------------------------------------------------------------
// Quote — STATE_MACHINES.md section 5
// ---------------------------------------------------------------------------
export const QUOTE_MACHINE: StateMachine<QuoteOutcome> = {
  name: 'quote',
  states: QUOTE_OUTCOMES,
  initialStates: ['pending'],
  terminalStates: ['accepted', 'declined'],
  transitions: {
    // The system never negotiates or digitally approves a quote; it records
    // what was agreed by phone or WhatsApp.
    pending: ['accepted', 'declined'],
    accepted: [],
    declined: [],
  },
};

// ---------------------------------------------------------------------------
// Charge — STATE_MACHINES.md section 6
// ---------------------------------------------------------------------------
export const CHARGE_MACHINE: StateMachine<ChargeStatus> = {
  name: 'charge',
  states: CHARGE_STATUSES,
  initialStates: ['unpaid'],
  terminalStates: ['paid'],
  transitions: {
    // There is no partially_paid state to pass through, and no way back:
    // a correction is a new offsetting record, never a rewrite.
    unpaid: ['paid'],
    paid: [],
  },
};

// ---------------------------------------------------------------------------
// Lead — STATE_MACHINES.md section 8 (CRM, added after the freeze)
// ---------------------------------------------------------------------------

/**
 * The pipeline is an order, and the order is the rule.
 *
 * A lead moves forward through the stages or out of them to `lost`. Skipping
 * forward is allowed and is not a different kind of move — a referral can
 * arrive with a meeting already booked, and making somebody click through four
 * stages first would only write a history that did not happen.
 *
 * Backwards is refused. What actually happened is in `lead_activities`;
 * rewriting the stage to an earlier one would erase it. Both outcomes are
 * terminal, and `won` in particular creates nothing on its own: converting a
 * won lead into a customer is a separate, explicit act.
 */
export const LEAD_MACHINE: StateMachine<LeadStage> = {
  name: 'lead',
  states: LEAD_STAGES,
  initialStates: ['new'],
  terminalStates: ['won', 'lost'],
  transitions: {
    new: [
      'contacted',
      'needs_discovery',
      'visit_meeting',
      'quote_sent',
      'negotiation',
      'won',
      'lost',
    ],
    contacted: ['needs_discovery', 'visit_meeting', 'quote_sent', 'negotiation', 'won', 'lost'],
    needs_discovery: ['visit_meeting', 'quote_sent', 'negotiation', 'won', 'lost'],
    visit_meeting: ['quote_sent', 'negotiation', 'won', 'lost'],
    quote_sent: ['negotiation', 'won', 'lost'],
    negotiation: ['won', 'lost'],
    won: [],
    lost: [],
  },
};

export const STATE_MACHINES = {
  ticket: TICKET_MACHINE,
  visit: VISIT_MACHINE,
  sos_request: SOS_MACHINE,
  time_overage: OVERAGE_MACHINE,
  quote: QUOTE_MACHINE,
  charge: CHARGE_MACHINE,
  lead: LEAD_MACHINE,
} as const;

export type StateMachineName = keyof typeof STATE_MACHINES;

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function isTransitionAllowed<TState extends string>(
  machine: StateMachine<TState>,
  from: TState,
  to: TState,
): boolean {
  return (machine.transitions[from] ?? []).includes(to);
}

export function isTerminal<TState extends string>(
  machine: StateMachine<TState>,
  state: TState,
): boolean {
  return machine.terminalStates.includes(state);
}

export function allowedNextStates<TState extends string>(
  machine: StateMachine<TState>,
  from: TState,
): readonly TState[] {
  return machine.transitions[from] ?? [];
}

/**
 * Every ordered pair of distinct states, tagged with whether the machine
 * allows it. The exhaustive state-machine suite iterates this, so a transition
 * that was never considered still gets a test rather than being invisible.
 */
export function allTransitionPairs<TState extends string>(
  machine: StateMachine<TState>,
): { from: TState; to: TState; allowed: boolean }[] {
  const pairs: { from: TState; to: TState; allowed: boolean }[] = [];
  for (const from of machine.states) {
    for (const to of machine.states) {
      pairs.push({ from, to, allowed: isTransitionAllowed(machine, from, to) });
    }
  }
  return pairs;
}
