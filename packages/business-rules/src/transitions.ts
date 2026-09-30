import { API_ERROR_CODES } from '@argaman/shared-types';
import type {
  ChargeStatus,
  CustomerUserRole,
  EmployeeRole,
  IsoDate,
  LeadStage,
  OverageStatus,
  QuoteOutcome,
  SosStatus,
  TicketStatus,
  VisitStatus,
} from '@argaman/shared-types';

import { canCustomerCancelTicket, canCustomerCancelVisit } from './cancellation.ts';
import { RULE_OK, firstFailure, ruleFailure } from './rule-result.ts';
import type { RuleResult } from './rule-result.ts';
import {
  CHARGE_MACHINE,
  LEAD_MACHINE,
  OVERAGE_MACHINE,
  QUOTE_MACHINE,
  SOS_MACHINE,
  TICKET_MACHINE,
  VISIT_MACHINE,
  isTransitionAllowed,
} from './state-machines.ts';
import type { StateMachine } from './state-machines.ts';

/**
 * Transition rules: the shape of the move, plus the conditions attached to it.
 *
 * The state machine says which moves exist. This says who may make them and
 * what has to be true first — a photo before a ticket is done, a reason before
 * it is incomplete, a claim before an SOS is escalated, a management review
 * before an overage becomes a charge.
 *
 * Splitting the two matters because the answers differ: an illegal move is
 * INVALID_STATUS_TRANSITION whatever the circumstances, while a legal move
 * that is not yet permitted gets a code the client can act on, such as
 * TICKET_PHOTO_REQUIRED or CANCELLATION_WINDOW_CLOSED.
 */

export type TransitionActor =
  | { kind: 'employee'; role: EmployeeRole; isAssignedToRecord: boolean }
  | { kind: 'customer_user'; role: CustomerUserRole }
  | { kind: 'system' };

function checkShape<TState extends string>(
  machine: StateMachine<TState>,
  from: TState,
  to: TState,
): RuleResult {
  if (from === to) {
    return ruleFailure(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
      `הסטטוס כבר "${from}".`,
      'status',
    );
  }
  if (!isTransitionAllowed(machine, from, to)) {
    return ruleFailure(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
      `לא ניתן לשנות סטטוס מ-"${from}" ל-"${to}".`,
      'status',
    );
  }
  return RULE_OK;
}

function notPermitted(message: string): RuleResult {
  return ruleFailure(API_ERROR_CODES.ROLE_NOT_PERMITTED, message);
}

// ---------------------------------------------------------------------------
// Ticket
// ---------------------------------------------------------------------------

export interface TicketTransitionInput {
  from: TicketStatus;
  to: TicketStatus;
  actor: TransitionActor;
  /** An "after" attachment record exists. The upload may still be queued. */
  hasAfterPhoto: boolean;
  /**
   * A non-empty closing note rides with the transition (owner decision
   * 2026-09-30, round 2c): a photo OR a note is evidence enough to close.
   * Optional so callers that predate the decision keep their behaviour —
   * absent means no note.
   */
  hasClosureNote?: boolean;
  incompleteReason: string | null;
  /** The date of the visit this ticket is attached to, if any. */
  visitDate: IsoDate | null;
  /** Set when moving to assigned_to_visit. */
  targetVisitId: string | null;
  now: Date;
}

export function evaluateTicketTransition(input: TicketTransitionInput): RuleResult {
  const shape = checkShape(TICKET_MACHINE, input.from, input.to);
  if (!shape.ok) return shape;

  return firstFailure(ticketActorRule(input), ticketPreconditionRule(input));
}

function ticketActorRule(input: TicketTransitionInput): RuleResult {
  const { actor, from, to } = input;

  if (actor.kind === 'system') return RULE_OK;

  if (to === 'cancelled') {
    if (actor.kind === 'customer_user') {
      // The customer may cancel their own request while it is still theirs to
      // cancel — before work has started, and inside the window.
      if (from !== 'open' && from !== 'assigned_to_visit') {
        return notPermitted('לא ניתן לבטל קריאה שכבר בטיפול. פנו למשרד.');
      }
      return canCustomerCancelTicket({ visitDate: input.visitDate, now: input.now });
    }
    // Office and management cancel at any time; a technician never cancels.
    if (actor.role === 'owner_admin' || actor.role === 'office_staff') return RULE_OK;
    return notPermitted('ביטול קריאה מתבצע על ידי המשרד או ההנהלה בלבד.');
  }

  if (actor.kind === 'customer_user') {
    return notPermitted('שינוי סטטוס הקריאה מתבצע על ידי הצוות בלבד.');
  }

  if (from === 'incomplete' && to === 'assigned_to_visit') {
    // Deciding what happens to unfinished work is a management call. The
    // matrix gives office_staff no ticket status authority, so moving an
    // incomplete ticket forward stays with owner_admin.
    if (actor.role !== 'owner_admin') {
      return notPermitted('העברת קריאה שלא הושלמה לביקור אחר מתבצעת על ידי ההנהלה.');
    }
    return RULE_OK;
  }

  if (to === 'assigned_to_visit') {
    if (actor.role !== 'owner_admin' && actor.role !== 'office_staff') {
      return notPermitted('שיוך קריאה לביקור מתבצע על ידי המשרד או ההנהלה.');
    }
    return RULE_OK;
  }

  // Starting, finishing and reporting incomplete work is the technician on the
  // job — or management, who hold the action outright.
  if (actor.role === 'owner_admin') return RULE_OK;
  if (actor.role === 'technician' || actor.role === 'senior_technician') {
    if (!actor.isAssignedToRecord) {
      return notPermitted('ניתן לעדכן רק קריאות שהוקצו לך.');
    }
    return RULE_OK;
  }

  return notPermitted('אין לך הרשאה לעדכן את סטטוס הקריאה.');
}

function ticketPreconditionRule(input: TicketTransitionInput): RuleResult {
  if (input.to === 'done' && !input.hasAfterPhoto && input.hasClosureNote !== true) {
    return ruleFailure(
      API_ERROR_CODES.TICKET_PHOTO_REQUIRED,
      'יש לצרף תמונה של העבודה שבוצעה או הערת סיכום לפני סגירת הקריאה.',
      'attachments',
    );
  }

  if (input.to === 'incomplete' && (input.incompleteReason ?? '').trim().length === 0) {
    return ruleFailure(
      API_ERROR_CODES.INCOMPLETE_REASON_REQUIRED,
      'יש לציין מדוע הקריאה לא הושלמה.',
      'incomplete_reason',
    );
  }

  if (input.to === 'assigned_to_visit' && input.targetVisitId === null) {
    return ruleFailure(
      API_ERROR_CODES.TICKET_REQUIRES_VISIT,
      'יש לבחור ביקור שאליו תשויך הקריאה.',
      'visit_id',
    );
  }

  return RULE_OK;
}

// ---------------------------------------------------------------------------
// Visit
// ---------------------------------------------------------------------------

export interface VisitTransitionInput {
  from: VisitStatus;
  to: VisitStatus;
  actor: TransitionActor;
  scheduledDate: IsoDate;
  /** Every ticket attached to the visit has reached done, incomplete or cancelled. */
  allTicketsTerminal: boolean;
  now: Date;
}

export function evaluateVisitTransition(input: VisitTransitionInput): RuleResult {
  const shape = checkShape(VISIT_MACHINE, input.from, input.to);
  if (!shape.ok) return shape;

  if (input.to === 'cancelled') {
    if (input.actor.kind === 'customer_user') {
      return canCustomerCancelVisit({ scheduledDate: input.scheduledDate, now: input.now });
    }
    if (input.actor.kind === 'employee') {
      if (input.actor.role !== 'owner_admin' && input.actor.role !== 'office_staff') {
        return notPermitted('ביטול ביקור מתבצע על ידי המשרד או ההנהלה בלבד.');
      }
    }
    return RULE_OK;
  }

  if (input.actor.kind === 'customer_user') {
    return notPermitted('עדכון מצב הביקור מתבצע על ידי הצוות בלבד.');
  }

  if (input.to === 'completed' && !input.allTicketsTerminal) {
    return ruleFailure(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
      'לא ניתן לסגור ביקור כל עוד יש בו קריאות פתוחות.',
      'status',
    );
  }

  if (input.actor.kind === 'employee' && input.actor.role === 'technician') {
    if (!input.actor.isAssignedToRecord) {
      return notPermitted('ניתן לעדכן רק ביקורים שהוקצו לך.');
    }
  }

  return RULE_OK;
}

// ---------------------------------------------------------------------------
// SOS
// ---------------------------------------------------------------------------

export interface SosTransitionInput {
  from: SosStatus;
  to: SosStatus;
  actor: TransitionActor;
  /** The actor is the request's assigned technician. */
  isAssignedTechnician: boolean;
  /** The actor is the one who currently holds the request. */
  isCurrentHandler: boolean;
  /**
   * An explicit closure with a stated reason (POST /sos/:id/close, 2026-09-24).
   * Management may close any call not yet closed — including one nobody took,
   * which before this could never be closed by anyone.
   */
  closure?: boolean;
}

export function evaluateSosTransition(input: SosTransitionInput): RuleResult {
  const shape = checkShape(SOS_MACHINE, input.from, input.to);
  if (!shape.ok) return shape;

  if (input.actor.kind === 'system') return RULE_OK;

  if (input.actor.kind === 'customer_user') {
    return notPermitted('טיפול בקריאת חירום מתבצע על ידי הצוות בלבד.');
  }

  const { role } = input.actor;

  switch (input.to) {
    case 'claimed': {
      // A senior technician may take any request, which is how an escalated
      // one gets picked up. A regular technician may only take their own.
      if (role === 'senior_technician') return RULE_OK;
      if (role === 'technician') {
        // STATE_MACHINES.md section 3: escalated -> claimed is the senior
        // technician picking it up. The technician who escalated has said they
        // cannot handle it; taking it back would put their name in the
        // escalated-to column the senior's pickup is recorded in.
        if (input.from === 'escalated') {
          return notPermitted('קריאה שהוסלמה נלקחת על ידי טכנאי בכיר.');
        }
        return input.isAssignedTechnician
          ? RULE_OK
          : notPermitted('ניתן לקחת רק קריאות חירום שהוקצו לך.');
      }
      return notPermitted('לקיחת קריאת חירום מתבצעת על ידי טכנאי בלבד.');
    }

    case 'escalated': {
      // Technician-initiated only, never automatic and never by management,
      // and only by the technician actually holding the call.
      if (role !== 'technician') {
        return ruleFailure(
          API_ERROR_CODES.SOS_ESCALATION_TECHNICIAN_ONLY,
          'הסלמה של קריאת חירום מתבצעת על ידי הטכנאי המטפל בלבד.',
        );
      }
      if (!input.isCurrentHandler) {
        return ruleFailure(
          API_ERROR_CODES.SOS_ESCALATION_REQUIRES_CLAIM,
          'ניתן להסלים רק קריאה שאתה מטפל בה.',
        );
      }
      return RULE_OK;
    }

    case 'closed_without_service': {
      // Only through the close route, with its reason (DECISIONS.md section
      // 33): management on any call not yet closed, a technician or senior on
      // the call they are working. Never through the status route.
      if (input.closure !== true) {
        return notPermitted('סגירה ללא ביצוע נעשית בכפתור "סגירה מנהלית", עם סיבה.');
      }
      if (role === 'owner_admin') return RULE_OK;
      if (role !== 'technician' && role !== 'senior_technician') {
        return notPermitted('סגירת קריאת חירום שמורה להנהלה ולטכנאי המטפל.');
      }
      return input.isCurrentHandler
        ? RULE_OK
        : notPermitted('ניתן לסגור רק קריאת חירום שאתה מטפל בה.');
    }

    case 'en_route':
    case 'resolved': {
      if (role !== 'technician' && role !== 'senior_technician') {
        return notPermitted('עדכון מצב קריאת חירום מתבצע על ידי הטכנאי המטפל.');
      }
      return input.isCurrentHandler
        ? RULE_OK
        : notPermitted('ניתן לעדכן רק קריאת חירום שאתה מטפל בה.');
    }

    case 'open':
      return notPermitted('לא ניתן להחזיר קריאת חירום למצב פתוח.');
  }
}

// ---------------------------------------------------------------------------
// Time overage
// ---------------------------------------------------------------------------

export interface OverageTransitionInput {
  from: OverageStatus;
  to: OverageStatus;
  actor: TransitionActor;
}

export function evaluateOverageTransition(input: OverageTransitionInput): RuleResult {
  const shape = checkShape(OVERAGE_MACHINE, input.from, input.to);
  if (!shape.ok) return shape;

  const { actor } = input;

  // The customer's own decision on the digital request.
  if (
    input.from === 'pending_customer_approval' &&
    (input.to === 'approved' || input.to === 'rejected')
  ) {
    if (actor.kind !== 'customer_user') {
      return notPermitted('אישור דיגיטלי של חריגה מתבצע על ידי הלקוח.');
    }
    if (actor.role !== 'primary_account_owner') {
      return notPermitted('רק בעל החשבון יכול לאשר זמן נוסף בתשלום.');
    }
    return RULE_OK;
  }

  if (actor.kind === 'customer_user') {
    return notPermitted('פעולה זו מתבצעת על ידי הצוות.');
  }
  if (actor.kind === 'system') {
    // The only move the system makes on its own is the timeout fallback, and
    // it is a fallback to a human decision, never to an approval.
    return input.to === 'pending_manual_approval'
      ? RULE_OK
      : notPermitted('אישור חריגה לעולם אינו אוטומטי.');
  }

  if (input.to === 'pending_manual_approval') {
    if (actor.role !== 'owner_admin' && actor.role !== 'office_staff') {
      return notPermitted('העברה לאישור ידני מתבצעת על ידי המשרד או ההנהלה.');
    }
    return RULE_OK;
  }

  if (
    input.from === 'pending_manual_approval' &&
    (input.to === 'approved' || input.to === 'rejected')
  ) {
    // Manual approval is office staff, explicitly not technicians: the person
    // who did the work never records the approval for it.
    if (actor.role !== 'owner_admin' && actor.role !== 'office_staff') {
      return ruleFailure(
        API_ERROR_CODES.MANUAL_APPROVAL_REQUIRES_OFFICE_STAFF,
        'אישור ידני של חריגה מתבצע על ידי עובדת משרד או ההנהלה בלבד.',
      );
    }
    return RULE_OK;
  }

  if (input.to === 'management_reviewed') {
    if (actor.role !== 'owner_admin') {
      return ruleFailure(
        API_ERROR_CODES.OVERAGE_MANAGEMENT_REVIEW_REQUIRED,
        'סקירת הנהלה לחריגה מתבצעת על ידי ההנהלה בלבד.',
      );
    }
    return RULE_OK;
  }

  return notPermitted('אין לך הרשאה לבצע פעולה זו.');
}

// ---------------------------------------------------------------------------
// Quote
// ---------------------------------------------------------------------------

export interface QuoteTransitionInput {
  from: QuoteOutcome;
  to: QuoteOutcome;
  actor: TransitionActor;
  isStandard: boolean;
  hasManagementApproval: boolean;
}

export function evaluateQuoteTransition(input: QuoteTransitionInput): RuleResult {
  const shape = checkShape(QUOTE_MACHINE, input.from, input.to);
  if (!shape.ok) return shape;

  if (input.actor.kind !== 'employee') {
    return notPermitted('רישום תוצאת הצעת מחיר מתבצע על ידי הצוות.');
  }
  if (input.actor.role !== 'owner_admin' && input.actor.role !== 'office_staff') {
    return notPermitted('רישום תוצאת הצעת מחיר מתבצע על ידי המשרד או ההנהלה.');
  }

  // A non-standard price cannot be recorded as closed until management has
  // approved it — the approval precedes the deal, not the other way round.
  if (!input.isStandard && !input.hasManagementApproval) {
    return ruleFailure(
      API_ERROR_CODES.QUOTE_REQUIRES_MANAGEMENT_APPROVAL,
      'הצעת מחיר שאינה לפי מחירון דורשת אישור הנהלה לפני סגירה.',
      'management_approved_by',
    );
  }

  return RULE_OK;
}

// ---------------------------------------------------------------------------
// Charge
// ---------------------------------------------------------------------------

export interface ChargeTransitionInput {
  from: ChargeStatus;
  to: ChargeStatus;
  actor: TransitionActor;
  /** The payment settles the charge in full, including VAT. */
  paymentSettlesInFull: boolean;
}

export function evaluateChargeTransition(input: ChargeTransitionInput): RuleResult {
  const shape = checkShape(CHARGE_MACHINE, input.from, input.to);
  if (!shape.ok) return shape;

  if (input.actor.kind !== 'employee' || input.actor.role !== 'owner_admin') {
    return ruleFailure(
      API_ERROR_CODES.PAYMENT_RECORDING_OWNER_ADMIN_ONLY,
      'רישום תשלום מתבצע על ידי ההנהלה בלבד.',
    );
  }

  if (!input.paymentSettlesInFull) {
    return ruleFailure(
      API_ERROR_CODES.PARTIAL_PAYMENT_NOT_SUPPORTED,
      'המערכת אינה תומכת בתשלום חלקי. יש לרשום תשלום מלא של החיוב.',
      'amount',
    );
  }

  return RULE_OK;
}

// ---------------------------------------------------------------------------
// Lead — STATE_MACHINES.md section 8
// ---------------------------------------------------------------------------

export interface LeadStageTransitionInput {
  from: LeadStage;
  to: LeadStage;
  actor: TransitionActor;
  /** Free text, required when the lead is being marked lost. */
  lostReason: string | null;
}

/**
 * Moving a lead along the pipeline.
 *
 * Two conditions beyond the shape of the move:
 *
 *   * Only management and the office may move one at all. That is the CRM row
 *     in the matrix, mirrored here rather than assumed, so an offline or
 *     scripted caller reaches the same verdict as a screen would.
 *   * `lost` needs a reason. A pipeline full of leads that went cold for
 *     reasons nobody wrote down is the one thing a CRM cannot be allowed to
 *     become, and the table refuses it too.
 */
export function evaluateLeadStageTransition(input: LeadStageTransitionInput): RuleResult {
  const shape = checkShape(LEAD_MACHINE, input.from, input.to);
  if (!shape.ok) return shape;

  if (input.actor.kind !== 'employee') {
    return notPermitted('ניהול לידים מתבצע על ידי צוות ארגמן.');
  }
  if (input.actor.role !== 'owner_admin' && input.actor.role !== 'office_staff') {
    return notPermitted('ניהול לידים מתבצע על ידי המשרד או ההנהלה.');
  }

  if (input.to === 'lost' && (input.lostReason === null || input.lostReason.trim() === '')) {
    return ruleFailure(
      API_ERROR_CODES.VALIDATION_FAILED,
      'יש לציין מדוע הליד נסגר ללא עסקה.',
      'lost_reason',
    );
  }

  return RULE_OK;
}

/**
 * Whether a lead may be turned into a customer.
 *
 * Kept apart from the stage machine on purpose: winning is one act and
 * converting is another, and `STATE_MACHINES.md` section 8 says so in as many
 * words. A won lead that nobody has converted yet is a normal, expected state
 * — somebody still has to agree the site details before an operational record
 * exists.
 */
export function evaluateLeadConversion(input: {
  stage: LeadStage;
  actor: TransitionActor;
}): RuleResult {
  if (input.actor.kind !== 'employee') {
    return notPermitted('המרת ליד ללקוח מתבצעת על ידי צוות ארגמן.');
  }
  if (input.actor.role !== 'owner_admin' && input.actor.role !== 'office_staff') {
    return notPermitted('המרת ליד ללקוח מתבצעת על ידי המשרד או ההנהלה.');
  }
  if (input.stage !== 'won') {
    return ruleFailure(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
      'רק ליד שנסגר בהצלחה ניתן להמיר ללקוח.',
      'stage',
    );
  }
  return RULE_OK;
}
