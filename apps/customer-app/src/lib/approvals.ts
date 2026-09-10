import { evaluateOverageTransition } from '@argaman/business-rules';
import { OVERAGE_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { CustomerUserRole, OverageStatus } from '@argaman/shared-types';

/**
 * Whether this person may still decide on this overage.
 *
 * The role half is not restated here — it is asked of
 * `evaluateOverageTransition`, the same rule the server runs before it writes
 * the approval, so the app and the API cannot disagree about who may approve
 * spend or from which state. The server stays the authority; this only decides
 * whether to offer the two buttons or explain why they are absent.
 *
 * The state half is worded again, and deliberately. The shared rule reports a
 * settled record as `הסטטוס כבר approved`, which names the enum value; a
 * customer reading their own request should be told what happened to it in
 * words, so the status label is used instead.
 */

export interface DecisionGate {
  /** True when approve and reject are both open to this person. */
  ok: boolean;
  /** Why they are not, when they are not. */
  message: string | null;
}

export function customerDecisionGate(input: {
  status: OverageStatus;
  role: CustomerUserRole;
}): DecisionGate {
  const verdict = evaluateOverageTransition({
    from: input.status,
    to: 'approved',
    actor: { kind: 'customer_user', role: input.role },
  });

  if (verdict.ok) return { ok: true, message: null };

  if (input.status !== 'pending_customer_approval') {
    // Already decided, or handed to the office because nobody answered. Either
    // way the decision is no longer this person's to make.
    return {
      ok: false,
      message: `הבקשה כבר טופלה — ${labelFor(OVERAGE_STATUS_LABELS, input.status)}.`,
    };
  }

  return { ok: false, message: verdict.message };
}

/**
 * The overages worth showing a customer.
 *
 * The list endpoint is filtered by the server to the sites they may reach, but
 * it returns every overage on those sites — including ones raised inside the
 * twenty-minute tolerance, which were never anybody's decision and are not
 * billable. Showing those under a heading about approvals would ask for a
 * decision that does not exist.
 */
export function awaitingDecision<T extends { status: OverageStatus }>(items: readonly T[]): T[] {
  return items.filter((item) => item.status === 'pending_customer_approval');
}
