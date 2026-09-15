import type { CreateOverageBody, CurrentActor, OverageSummary } from '@argaman/api-client';
import {
  OVERAGE_STATUS_LABELS,
  OVERAGE_TOLERANCE_MINUTES,
  employeePermissionScope,
  labelFor,
} from '@argaman/shared-types';
import { createOverageSchema } from '@argaman/shared-validation';

/**
 * Raising a time overage, on any surface.
 *
 * The office raises one from the web, a technician from the ticket on their
 * phone, and both must offer the form to the same people, read it the same way
 * and say the same thing about what happens next. One definition of each, with
 * no React and no I/O.
 *
 * None of it is a security boundary. The server runs the permission matrix,
 * the own-work check and the same schema again before it writes anything.
 */

export type OverageSourceKind = 'ticket' | 'visit' | 'sos_request';

export interface OverageSourceRef {
  kind: OverageSourceKind;
  id: string;
}

export const OVERAGE_SOURCE_KINDS: readonly OverageSourceKind[] = [
  'ticket',
  'visit',
  'sos_request',
];

export function isOverageSourceKind(value: string): value is OverageSourceKind {
  return (OVERAGE_SOURCE_KINDS as readonly string[]).includes(value);
}

/**
 * Whether to offer the form to this person, for this piece of work.
 *
 * Read from the matrix rather than restated: management and the office may
 * raise one on any work; a technician only on their own (the caller says
 * whether it is — assigned to the visit, or handling the SOS); a senior
 * technician and every customer may not raise one at all.
 */
export function canRaiseOverage(actor: CurrentActor | null, work: { isOwnWork: boolean }): boolean {
  if (actor?.actor_type !== 'employee') return false;
  const scope = employeePermissionScope(actor.role, 'time_overages', 'create');
  return scope === 'all' || (scope === 'own' && work.isOwnWork);
}

/** The form as typed: every field a string, because that is what inputs hold. */
export interface OverageDraft {
  minutes: string;
  cost: string;
  reason: string;
  emergencyProceed: boolean;
}

export type OverageDraftField = 'minutes' | 'cost' | 'reason' | 'source';

export type OverageDraftResult =
  { ok: true; body: CreateOverageBody } | { ok: false; field: OverageDraftField; message: string };

const FIELD_FOR_PATH: Readonly<Record<string, OverageDraftField>> = {
  estimated_extra_minutes: 'minutes',
  estimated_extra_cost: 'cost',
  reason: 'reason',
  ticket_id: 'source',
  visit_id: 'source',
  sos_request_id: 'source',
};

/**
 * Turns the typed form into the request, or says what is wrong with it.
 *
 * Validated with `createOverageSchema`, the schema the server validates with,
 * so the form never accepts what the API would refuse. Minutes must be typed
 * as a whole number: "1.5" is not quietly read as one minute, and "90 דקות" is
 * not quietly read as ninety.
 */
export function readOverageDraft(
  source: OverageSourceRef,
  draft: OverageDraft,
  clientChangeId: string | null = null,
): OverageDraftResult {
  const minutesText = draft.minutes.trim();
  if (!/^\d+$/.test(minutesText)) {
    return { ok: false, field: 'minutes', message: 'יש להזין את הזמן הנוסף בדקות שלמות.' };
  }

  const parsed = createOverageSchema.safeParse({
    ticket_id: source.kind === 'ticket' ? source.id : null,
    visit_id: source.kind === 'visit' ? source.id : null,
    sos_request_id: source.kind === 'sos_request' ? source.id : null,
    estimated_extra_minutes: Number(minutesText),
    estimated_extra_cost: draft.cost.trim(),
    reason: draft.reason,
    emergency_proceed: draft.emergencyProceed,
    client_change_id: clientChangeId,
  });

  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = String(issue?.path[0] ?? '');
    return {
      ok: false,
      field: FIELD_FOR_PATH[path] ?? 'source',
      message: issue?.message ?? 'הטופס אינו תקין.',
    };
  }

  const common = {
    estimated_extra_minutes: parsed.data.estimated_extra_minutes,
    estimated_extra_cost: parsed.data.estimated_extra_cost,
    reason: parsed.data.reason,
    emergency_proceed: parsed.data.emergency_proceed,
    client_change_id: parsed.data.client_change_id ?? null,
  };

  switch (source.kind) {
    case 'ticket':
      return { ok: true, body: { ticket_id: source.id, ...common } };
    case 'visit':
      return { ok: true, body: { visit_id: source.id, ...common } };
    case 'sos_request':
      return { ok: true, body: { sos_request_id: source.id, ...common } };
  }
}

/** What the form says before anything is sent: nothing here is billed on submit. */
export const OVERAGE_FORM_EXPLANATION =
  `עד ${String(OVERAGE_TOLERANCE_MINUTES)} דקות נוספות נרשמות לתיעוד בלבד, ללא אישור וללא חיוב. ` +
  'מעבר לכך נשלחת לבעל החשבון בקשת אישור, והחריגה תחויב רק לאחר אישורו ולאחר סקירת הנהלה.';

/** Why the form is not there on a phone without a connection. */
export const OVERAGE_NEEDS_CONNECTION =
  'דיווח חריגת זמן דורש חיבור לרשת: בקשת האישור נשלחת ללקוח מיד. נסו שוב כשתהיה רשת.';

/** What just happened to the overage that was raised, in words. */
export function describeRaisedOverage(
  overage: Pick<OverageSummary, 'status' | 'tolerance_applied'>,
): string {
  if (overage.tolerance_applied) {
    return `החריגה נרשמה. היא בתוך ${String(OVERAGE_TOLERANCE_MINUTES)} דקות הסבילות, ולכן אינה דורשת אישור ואינה מחויבת.`;
  }
  if (overage.status === 'pending_customer_approval') {
    return 'החריגה נרשמה ונשלחה לבעל החשבון לאישור. היא לא תחויב לפני אישורו ולפני סקירת הנהלה.';
  }
  return `החריגה נרשמה — ${labelFor(OVERAGE_STATUS_LABELS, overage.status)}.`;
}

/**
 * Where an overage stands on its way to a charge, and what has to happen next.
 *
 * STATE_MACHINES.md section 4 in one sentence per state: nothing is billed
 * until a decision and management review have both happened, a rejection is
 * final, and time inside the tolerance is never billed at all.
 */
export function overageNextStep(
  overage: Pick<OverageSummary, 'status' | 'tolerance_applied'>,
): string {
  if (overage.tolerance_applied) {
    return 'בתוך הסבילות: נרשמה לתיעוד ולא תחויב.';
  }
  switch (overage.status) {
    case 'pending_customer_approval':
      return 'ממתינה לאישור בעל החשבון. אם לא יענה, המשרד יכול להעביר אותה לאישור ידני.';
    case 'pending_manual_approval':
      return 'ממתינה לתיעוד תשובת הלקוח על ידי המשרד.';
    case 'approved':
      return 'אושרה. לא תחויב לפני סקירת הנהלה.';
    case 'rejected':
      return 'נדחתה. לא תחויב.';
    case 'management_reviewed':
      return 'נסקרה על ידי ההנהלה. תחויב בהרצת החיובים הבאה.';
  }
}
