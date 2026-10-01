import type { CurrentActor, SosSummary } from '@argaman/api-client';
import { evaluateSosTransition } from '@argaman/business-rules';
import type { RuleResult } from '@argaman/business-rules';
import { employeePermissionScope, isSosClosed } from '@argaman/shared-types';
import type { EmployeeRole, SosStatus } from '@argaman/shared-types';

/**
 * An emergency call as a field role works it on the phone.
 *
 * Which buttons a technician or senior technician is offered, which calls are
 * theirs to act on, and what the screen says when a button is absent. Every
 * decision is asked of the rules the server runs — the permission matrix and
 * `evaluateSosTransition`, given the same "assigned technician" and "current
 * handler" facts the route derives — so the phone and the API cannot disagree
 * about who may claim, escalate or resolve. The server stays the authority.
 *
 * Every SOS action is live-only. OFFLINE_SYNC_SPEC.md section 1 puts escalation
 * explicitly out of offline scope, and the others do not belong in the queue
 * either: a claim is what stops the reminder escalation reaching everyone
 * else, so a claim that waited on a phone in a basement would leave the office
 * believing nobody had taken the call.
 */

export type SosFieldAction = 'claim' | 'en_route' | 'arrived' | 'departed' | 'resolve' | 'escalate';

export interface SosActionGate {
  offered: boolean;
  /** Why not, in words, when it is not offered and the reason is worth saying. */
  reason: string | null;
}

export type SosFieldActions = Readonly<Record<SosFieldAction, SosActionGate>>;

/** The phone needs a connection for any of this, and says so in one sentence. */
export const SOS_LIVE_ONLY_MESSAGE =
  'פעולות בקריאת חירום דורשות חיבור לרשת: הן מעדכנות מיד את המשרד, את ההנהלה ואת הלקוח. ' +
  'לא ניתן לשמור אותן במכשיר ולשלוח מאוחר יותר.';

const FIELD_ROLES: readonly EmployeeRole[] = ['technician', 'senior_technician'];

function employeeRole(actor: CurrentActor | null): EmployeeRole | null {
  return actor?.actor_type === 'employee' ? actor.role : null;
}

/** Routed to it, holding it, or escalated into it: the server's own-scope for an SOS. */
export function isSosHandler(sos: SosSummary, employeeId: string): boolean {
  return (
    sos.assigned_employee_id === employeeId ||
    sos.claimed_by_employee_id === employeeId ||
    sos.escalated_to_employee_id === employeeId
  );
}

/** The person working the call now: the senior it was escalated to, or whoever claimed it. */
export function isCurrentSosHandler(sos: SosSummary, employeeId: string): boolean {
  return sos.escalated_to_employee_id === null
    ? sos.claimed_by_employee_id === employeeId
    : sos.escalated_to_employee_id === employeeId;
}

const CLOSED: SosActionGate = { offered: false, reason: 'קריאת החירום טופלה ונסגרה.' };

function gate(result: RuleResult): SosActionGate {
  return result.ok ? { offered: true, reason: null } : { offered: false, reason: result.message };
}

function transition(
  sos: SosSummary,
  role: EmployeeRole,
  employeeId: string,
  to: SosStatus,
): SosActionGate {
  const scope = employeePermissionScope(
    role,
    'sos_requests',
    to === 'escalated' ? 'escalate' : 'claim',
  );
  const handler = isSosHandler(sos, employeeId);
  if (scope === 'none' || (scope === 'own' && !handler)) {
    return { offered: false, reason: 'קריאת החירום הזו אינה משויכת אליך.' };
  }
  return gate(
    evaluateSosTransition({
      from: sos.status,
      to,
      actor: { kind: 'employee', role, isAssignedToRecord: handler },
      isAssignedTechnician: sos.assigned_employee_id === employeeId,
      isCurrentHandler: isCurrentSosHandler(sos, employeeId),
    }),
  );
}

export function sosFieldActions(sos: SosSummary, actor: CurrentActor | null): SosFieldActions {
  const role = employeeRole(actor);
  const employeeId = actor?.id ?? '';

  if (role === null || !FIELD_ROLES.includes(role)) {
    const none: SosActionGate = {
      offered: false,
      reason: 'טיפול בקריאת חירום בשטח מתבצע על ידי טכנאים.',
    };
    return {
      claim: none,
      en_route: none,
      arrived: none,
      departed: none,
      resolve: none,
      escalate: none,
    };
  }

  if (isSosClosed(sos.status)) {
    return {
      claim: CLOSED,
      en_route: CLOSED,
      arrived: CLOSED,
      departed: CLOSED,
      resolve: CLOSED,
      escalate: CLOSED,
    };
  }

  /*
   * Arrival is a timestamp, not a state (STATE_MACHINES.md section 3), stamped
   * once from the server clock. It is offered to the person working the call,
   * after it was taken and before it is closed.
   */
  const arrived: SosActionGate =
    sos.technician_arrived_at !== null
      ? { offered: false, reason: 'ההגעה כבר נרשמה.' }
      : (sos.status === 'claimed' || sos.status === 'en_route') &&
          isCurrentSosHandler(sos, employeeId)
        ? { offered: true, reason: null }
        : { offered: false, reason: 'רישום הגעה אפשרי לאחר לקיחת הקריאה, על ידי המטפל בה.' };

  /*
   * Departure (DECISIONS.md section 39): its own signature, separate from
   * closing, because the call is billed from arrival to departure. Offered to
   * the person working the call once the arrival is recorded, and only while
   * the call is open — a closed call's departure is management's decision.
   */
  const departed: SosActionGate =
    sos.technician_departed_at != null
      ? { offered: false, reason: 'היציאה כבר נרשמה.' }
      : sos.technician_arrived_at === null
        ? { offered: false, reason: 'רישום יציאה אפשרי לאחר רישום ההגעה.' }
        : isCurrentSosHandler(sos, employeeId)
          ? { offered: true, reason: null }
          : { offered: false, reason: 'רישום יציאה על ידי המטפל בקריאה.' };

  /*
   * Closing takes documentation (finding 4, 2026-10-01): the server refuses a
   * resolve with no recorded treatment and no closing note. The phone's
   * resolve button sends no note — the treatment card is its documentation —
   * so it appears only once a treatment is recorded, exactly as the server
   * would answer the bare request. Closing without service keeps its own
   * path and its own required reason, untouched.
   */
  const resolveTransition = transition(sos, role, employeeId, 'resolved');
  const resolve: SosActionGate =
    resolveTransition.offered && sos.treated_at == null
      ? {
          offered: false,
          reason: 'לסגירת הקריאה יש לתעד קודם את הטיפול: מה טופל, או סיבת אי-ההשלמה.',
        }
      : resolveTransition;

  return {
    claim: transition(sos, role, employeeId, 'claimed'),
    en_route: transition(sos, role, employeeId, 'en_route'),
    arrived,
    departed,
    resolve,
    escalate: transition(sos, role, employeeId, 'escalated'),
  };
}

export interface SosFieldQueues {
  /** Calls this person is working now. */
  mine: SosSummary[];
  /** Calls this person may take: routed to them, or escalated and waiting for a senior. */
  toClaim: SosSummary[];
  /**
   * Calls raised at a site with no visit history, with nobody routed to them.
   * Only a senior technician sees these on the phone (a technician's list is
   * own-scope); the office routes them, and a senior may take one directly.
   */
  unassigned: SosSummary[];
  /** Everything else that is open and visible, for context: handled by somebody else. */
  others: SosSummary[];
}

/** Sorts the open calls a field role can see into what they should look at first. */
export function sosFieldQueues(
  items: readonly SosSummary[],
  actor: CurrentActor | null,
): SosFieldQueues {
  const queues: SosFieldQueues = { mine: [], toClaim: [], unassigned: [], others: [] };
  const employeeId = actor?.id ?? '';

  for (const sos of items) {
    if (isSosClosed(sos.status)) continue;
    const actions = sosFieldActions(sos, actor);
    if (isCurrentSosHandler(sos, employeeId) && sos.status !== 'escalated') {
      queues.mine.push(sos);
    } else if (
      actions.claim.offered &&
      sos.assigned_employee_id === null &&
      sos.status === 'open'
    ) {
      queues.unassigned.push(sos);
    } else if (actions.claim.offered) {
      queues.toClaim.push(sos);
    } else {
      queues.others.push(sos);
    }
  }

  return queues;
}

/** Minutes left until the three-hour arrival target; negative once it has passed. */
export function minutesToArrivalTarget(
  sos: Pick<SosSummary, 'arrival_target_at'>,
  now: Date,
): number {
  return Math.floor((new Date(sos.arrival_target_at).getTime() - now.getTime()) / 60_000);
}

/** The confirmation a technician reads before closing a call with no arrival recorded. */
export function resolveConfirmation(
  sos: Pick<SosSummary, 'technician_arrived_at' | 'technician_departed_at'>,
): string {
  if (sos.technician_arrived_at === null) {
    return 'לא נרשמה הגעה לסניף. קריאה שנסגרת ללא מועד הגעה אינה מחויבת, ומדווחת למשרד לבירור. לסגור בכל זאת?';
  }
  if (sos.technician_departed_at == null) {
    // DECISIONS.md section 39: the departure is what is billed; a call closed
    // without one waits for management instead of being billed.
    return 'לא נרשמה יציאה מהסניף. קריאה שנסגרת בלי חתימת יציאה אינה מחויבת לבד — היא עוברת להחלטת הנהלה עם הזמנים שנרשמו. מומלץ לרשום יציאה לפני הסגירה. לסגור בכל זאת?';
  }
  return 'לסמן את קריאת החירום כמטופלת? לא ניתן לפתוח אותה מחדש.';
}
