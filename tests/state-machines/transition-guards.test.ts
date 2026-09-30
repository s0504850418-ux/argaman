import { describe, expect, it } from 'vitest';

import {
  evaluateChargeTransition,
  evaluateOverageTransition,
  evaluateQuoteTransition,
  evaluateSosTransition,
  evaluateTicketTransition,
  evaluateVisitTransition,
} from '@argaman/business-rules';
import type { TransitionActor } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';

/**
 * The conditions attached to a legal transition: who may make it, and what has
 * to be true first.
 *
 * The exhaustive suite proves the shape of each machine. This proves the rules
 * the document states in prose around it — the mandatory photo, the reason for
 * incomplete work, the cancellation windows, escalation being technician-only,
 * management review being management-only, and full payment.
 */

const NOW = new Date('2026-03-10T09:00:00Z');
const FAR_FUTURE = '2026-06-01' as IsoDate;

const technician: TransitionActor = {
  kind: 'employee',
  role: 'technician',
  isAssignedToRecord: true,
};
const otherTechnician: TransitionActor = {
  kind: 'employee',
  role: 'technician',
  isAssignedToRecord: false,
};
const seniorTechnician: TransitionActor = {
  kind: 'employee',
  role: 'senior_technician',
  isAssignedToRecord: true,
};
const officeStaff: TransitionActor = {
  kind: 'employee',
  role: 'office_staff',
  isAssignedToRecord: false,
};
const ownerAdmin: TransitionActor = {
  kind: 'employee',
  role: 'owner_admin',
  isAssignedToRecord: false,
};
const accountOwner: TransitionActor = { kind: 'customer_user', role: 'primary_account_owner' };
const siteEmployee: TransitionActor = { kind: 'customer_user', role: 'site_employee' };

function ticket(overrides: Partial<Parameters<typeof evaluateTicketTransition>[0]> = {}) {
  return evaluateTicketTransition({
    from: 'in_progress',
    to: 'done',
    actor: technician,
    hasAfterPhoto: true,
    incompleteReason: null,
    visitDate: FAR_FUTURE,
    targetVisitId: 'visit-1',
    now: NOW,
    ...overrides,
  });
}

describe('ticket completion requires evidence', () => {
  it('refuses done with no after photo and no closing note', () => {
    const result = ticket({ hasAfterPhoto: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('TICKET_PHOTO_REQUIRED');
  });

  it('refuses done when the closure note flag is explicitly false', () => {
    const result = ticket({ hasAfterPhoto: false, hasClosureNote: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('TICKET_PHOTO_REQUIRED');
  });

  it('accepts done once a photo is attached', () => {
    expect(ticket({ hasAfterPhoto: true }).ok).toBe(true);
  });

  it('accepts done on a closing note alone (owner decision 2026-09-30)', () => {
    expect(ticket({ hasAfterPhoto: false, hasClosureNote: true }).ok).toBe(true);
  });

  it('refuses incomplete with no reason', () => {
    const result = ticket({ to: 'incomplete', incompleteReason: null });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INCOMPLETE_REASON_REQUIRED');
  });

  it('refuses incomplete with a blank reason', () => {
    const result = ticket({ to: 'incomplete', incompleteReason: '   ' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INCOMPLETE_REASON_REQUIRED');
  });

  it('accepts incomplete with a reason', () => {
    expect(ticket({ to: 'incomplete', incompleteReason: 'חסר חלק חילוף' }).ok).toBe(true);
  });

  it('refuses assigning to a visit without naming one', () => {
    const result = ticket({
      from: 'incomplete',
      to: 'assigned_to_visit',
      actor: ownerAdmin,
      targetVisitId: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('TICKET_REQUIRES_VISIT');
  });
});

describe('who may move a ticket', () => {
  it('lets the assigned technician start and finish the work', () => {
    expect(ticket({ from: 'assigned_to_visit', to: 'in_progress', actor: technician }).ok).toBe(
      true,
    );
    expect(ticket({ from: 'in_progress', to: 'done', actor: technician }).ok).toBe(true);
  });

  it('refuses a technician who is not assigned to the ticket', () => {
    const result = ticket({ from: 'assigned_to_visit', to: 'in_progress', actor: otherTechnician });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ROLE_NOT_PERMITTED');
  });

  it('refuses office staff a work-status change', () => {
    // The matrix gives office_staff no ticket status authority; cancelling is a
    // separate action they do hold.
    expect(ticket({ from: 'assigned_to_visit', to: 'in_progress', actor: officeStaff }).ok).toBe(
      false,
    );
    expect(
      ticket({
        from: 'assigned_to_visit',
        to: 'cancelled',
        actor: officeStaff,
        hasAfterPhoto: false,
      }).ok,
    ).toBe(true);
  });

  it('lets a senior technician work a ticket assigned to them', () => {
    expect(ticket({ from: 'in_progress', to: 'done', actor: seniorTechnician }).ok).toBe(true);
  });

  it('keeps moving an incomplete ticket to another visit with management', () => {
    expect(ticket({ from: 'incomplete', to: 'assigned_to_visit', actor: ownerAdmin }).ok).toBe(
      true,
    );
    expect(ticket({ from: 'incomplete', to: 'assigned_to_visit', actor: officeStaff }).ok).toBe(
      false,
    );
    expect(ticket({ from: 'incomplete', to: 'assigned_to_visit', actor: technician }).ok).toBe(
      false,
    );
  });

  it('never lets a customer change a work status', () => {
    expect(ticket({ from: 'assigned_to_visit', to: 'in_progress', actor: accountOwner }).ok).toBe(
      false,
    );
  });
});

describe('customer ticket cancellation window', () => {
  const visitDate = '2026-03-12' as IsoDate;

  it('allows cancelling well before the cutoff', () => {
    const result = ticket({
      from: 'assigned_to_visit',
      to: 'cancelled',
      actor: accountOwner,
      visitDate,
      hasAfterPhoto: false,
      // 11 March 08:00 Jerusalem, comfortably before 16:00 on the day before.
      now: new Date('2026-03-11T06:00:00Z'),
    });
    expect(result.ok).toBe(true);
  });

  it('refuses cancelling after 16:00 on the day before', () => {
    const result = ticket({
      from: 'assigned_to_visit',
      to: 'cancelled',
      actor: accountOwner,
      visitDate,
      hasAfterPhoto: false,
      // 11 March 17:00 Jerusalem.
      now: new Date('2026-03-11T15:00:00Z'),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CANCELLATION_WINDOW_CLOSED');
  });

  it('refuses cancelling on the day of the visit', () => {
    const result = ticket({
      from: 'assigned_to_visit',
      to: 'cancelled',
      actor: accountOwner,
      visitDate,
      hasAfterPhoto: false,
      now: new Date('2026-03-12T05:00:00Z'),
    });
    expect(result.ok).toBe(false);
  });

  it('lets a site employee cancel too, since the matrix gives both roles it', () => {
    const result = ticket({
      from: 'open',
      to: 'cancelled',
      actor: siteEmployee,
      visitDate: null,
      hasAfterPhoto: false,
    });
    expect(result.ok).toBe(true);
  });

  it('refuses a customer cancelling work already in progress', () => {
    const result = ticket({
      from: 'in_progress',
      to: 'cancelled',
      actor: accountOwner,
      hasAfterPhoto: false,
    });
    // in_progress to cancelled is not in the machine at all.
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('lets the office cancel after the customer window has closed', () => {
    const result = ticket({
      from: 'assigned_to_visit',
      to: 'cancelled',
      actor: officeStaff,
      visitDate,
      hasAfterPhoto: false,
      now: new Date('2026-03-12T05:00:00Z'),
    });
    expect(result.ok).toBe(true);
  });
});

describe('visit transitions', () => {
  function visit(overrides: Partial<Parameters<typeof evaluateVisitTransition>[0]> = {}) {
    return evaluateVisitTransition({
      from: 'scheduled',
      to: 'in_progress',
      actor: technician,
      scheduledDate: FAR_FUTURE,
      allTicketsTerminal: true,
      now: NOW,
      ...overrides,
    });
  }

  it('refuses completing a visit with tickets still open', () => {
    const result = visit({ from: 'in_progress', to: 'completed', allTicketsTerminal: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('completes once every ticket has reached a terminal state', () => {
    expect(visit({ from: 'in_progress', to: 'completed', allTicketsTerminal: true }).ok).toBe(true);
  });

  it('lets a customer cancel seven or more days ahead', () => {
    const result = visit({
      to: 'cancelled',
      actor: accountOwner,
      scheduledDate: '2026-03-20' as IsoDate,
      now: new Date('2026-03-10T09:00:00Z'),
    });
    expect(result.ok).toBe(true);
  });

  it('refuses a customer cancelling inside seven days', () => {
    const result = visit({
      to: 'cancelled',
      actor: accountOwner,
      scheduledDate: '2026-03-15' as IsoDate,
      now: new Date('2026-03-10T09:00:00Z'),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CANCELLATION_WINDOW_CLOSED');
  });

  it('allows exactly seven days ahead, since the rule is seven or more', () => {
    const result = visit({
      to: 'cancelled',
      actor: accountOwner,
      scheduledDate: '2026-03-17' as IsoDate,
      now: new Date('2026-03-10T09:00:00Z'),
    });
    expect(result.ok).toBe(true);
  });

  it('lets the office cancel at any notice', () => {
    const result = visit({
      to: 'cancelled',
      actor: officeStaff,
      scheduledDate: '2026-03-11' as IsoDate,
      now: new Date('2026-03-10T09:00:00Z'),
    });
    expect(result.ok).toBe(true);
  });

  it('refuses a senior technician cancelling a visit', () => {
    const result = visit({ to: 'cancelled', actor: seniorTechnician });
    expect(result.ok).toBe(false);
  });
});

describe('SOS transitions', () => {
  function sos(overrides: Partial<Parameters<typeof evaluateSosTransition>[0]> = {}) {
    return evaluateSosTransition({
      from: 'claimed',
      to: 'en_route',
      actor: technician,
      isAssignedTechnician: true,
      isCurrentHandler: true,
      ...overrides,
    });
  }

  it('lets the assigned technician claim their own request', () => {
    expect(sos({ from: 'open', to: 'claimed', isAssignedTechnician: true }).ok).toBe(true);
  });

  it('refuses a technician claiming someone else’s request', () => {
    expect(
      sos({ from: 'open', to: 'claimed', actor: otherTechnician, isAssignedTechnician: false }).ok,
    ).toBe(false);
  });

  it('lets a senior technician claim any request, which is how escalation is picked up', () => {
    expect(
      sos({
        from: 'escalated',
        to: 'claimed',
        actor: seniorTechnician,
        isAssignedTechnician: false,
      }).ok,
    ).toBe(true);
  });

  it('lets only a senior technician pick up an escalated request, not the one who escalated it', () => {
    expect(
      sos({ from: 'escalated', to: 'claimed', actor: technician, isAssignedTechnician: true }).ok,
    ).toBe(false);
    // Closing it is still theirs, from any state before resolved.
    expect(sos({ from: 'escalated', to: 'resolved', actor: technician }).ok).toBe(true);
  });

  it('lets only a technician escalate', () => {
    const bySenior = sos({ to: 'escalated', actor: seniorTechnician });
    expect(bySenior.ok).toBe(false);
    if (!bySenior.ok) expect(bySenior.code).toBe('SOS_ESCALATION_TECHNICIAN_ONLY');

    const byManagement = sos({ to: 'escalated', actor: ownerAdmin });
    expect(byManagement.ok).toBe(false);
    if (!byManagement.ok) expect(byManagement.code).toBe('SOS_ESCALATION_TECHNICIAN_ONLY');
  });

  it('refuses escalation by a technician who does not hold the call', () => {
    const result = sos({ to: 'escalated', actor: technician, isCurrentHandler: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('SOS_ESCALATION_REQUIRES_CLAIM');
  });

  it('never allows escalation straight from open', () => {
    const result = sos({ from: 'open', to: 'escalated' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('never lets a customer act on an SOS request', () => {
    expect(sos({ from: 'open', to: 'claimed', actor: accountOwner }).ok).toBe(false);
  });
});

describe('overage approval', () => {
  function overage(overrides: Partial<Parameters<typeof evaluateOverageTransition>[0]> = {}) {
    return evaluateOverageTransition({
      from: 'pending_customer_approval',
      to: 'approved',
      actor: accountOwner,
      ...overrides,
    });
  }

  it('lets the account owner approve or decline the digital request', () => {
    expect(overage({ to: 'approved' }).ok).toBe(true);
    expect(overage({ to: 'rejected' }).ok).toBe(true);
  });

  it('refuses a site employee approving spend', () => {
    expect(overage({ actor: siteEmployee }).ok).toBe(false);
  });

  it('refuses staff approving on the customer’s behalf through the digital path', () => {
    expect(overage({ actor: officeStaff }).ok).toBe(false);
    expect(overage({ actor: ownerAdmin }).ok).toBe(false);
  });

  it('lets the office record a manual approval when the customer is unreachable', () => {
    expect(
      overage({ from: 'pending_manual_approval', to: 'approved', actor: officeStaff }).ok,
    ).toBe(true);
  });

  it('never lets a technician record a manual approval', () => {
    const result = overage({
      from: 'pending_manual_approval',
      to: 'approved',
      actor: technician,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('MANUAL_APPROVAL_REQUIRES_OFFICE_STAFF');
  });

  it('never approves automatically on timeout, only falls back to a human', () => {
    const fallback = overage({
      to: 'pending_manual_approval',
      actor: { kind: 'system' },
    });
    expect(fallback.ok).toBe(true);

    const autoApprove = overage({ to: 'approved', actor: { kind: 'system' } });
    expect(autoApprove.ok).toBe(false);
  });

  it('reserves management review for management', () => {
    expect(overage({ from: 'approved', to: 'management_reviewed', actor: ownerAdmin }).ok).toBe(
      true,
    );

    const byOffice = overage({
      from: 'approved',
      to: 'management_reviewed',
      actor: officeStaff,
    });
    expect(byOffice.ok).toBe(false);
    if (!byOffice.ok) expect(byOffice.code).toBe('OVERAGE_MANAGEMENT_REVIEW_REQUIRED');
  });
});

describe('quotes', () => {
  function quote(overrides: Partial<Parameters<typeof evaluateQuoteTransition>[0]> = {}) {
    return evaluateQuoteTransition({
      from: 'pending',
      to: 'accepted',
      actor: officeStaff,
      isStandard: true,
      hasManagementApproval: false,
      ...overrides,
    });
  }

  it('records a standard quote as accepted without management approval', () => {
    expect(quote().ok).toBe(true);
  });

  it('refuses a non-standard quote with no management approval', () => {
    const result = quote({ isStandard: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('QUOTE_REQUIRES_MANAGEMENT_APPROVAL');
  });

  it('accepts a non-standard quote once management has approved it', () => {
    expect(quote({ isStandard: false, hasManagementApproval: true }).ok).toBe(true);
  });

  it('refuses a technician recording a quote outcome', () => {
    expect(quote({ actor: technician }).ok).toBe(false);
  });
});

describe('charges and payments', () => {
  function charge(overrides: Partial<Parameters<typeof evaluateChargeTransition>[0]> = {}) {
    return evaluateChargeTransition({
      from: 'unpaid',
      to: 'paid',
      actor: ownerAdmin,
      paymentSettlesInFull: true,
      ...overrides,
    });
  }

  it('lets management record a full payment', () => {
    expect(charge().ok).toBe(true);
  });

  it('refuses office staff recording a payment despite their broad access', () => {
    const result = charge({ actor: officeStaff });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('PAYMENT_RECORDING_OWNER_ADMIN_ONLY');
  });

  it('refuses a partial payment', () => {
    const result = charge({ paymentSettlesInFull: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('PARTIAL_PAYMENT_NOT_SUPPORTED');
  });

  it('never marks a paid charge unpaid again', () => {
    const result = charge({ from: 'paid', to: 'unpaid' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_STATUS_TRANSITION');
  });
});
