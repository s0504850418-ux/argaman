import type { OverageDraftField, OverageSourceKind } from '@argaman/client-core';

/**
 * The overage form's refusals, as codes a redirect can carry.
 *
 * A server action cannot hand a message back to a server-rendered page, so a
 * form that fails its own validation redirects with a code, as an API refusal
 * does (lib/forms.ts). These codes never come from the API; they name which
 * field of this one form was wrong, so the page can say so instead of "one of
 * the fields is invalid". The words are in ERROR_LABELS.
 */
export const OVERAGE_PROBLEM_CODES: Readonly<Record<OverageDraftField, string>> = {
  minutes: 'OVERAGE_MINUTES_INVALID',
  cost: 'OVERAGE_COST_INVALID',
  reason: 'OVERAGE_REASON_REQUIRED',
  source: 'VALIDATION_FAILED',
};

/** Where each kind of work is shown, which is where its form returns to. */
export function overageSourceHref(kind: OverageSourceKind, id: string): string {
  switch (kind) {
    case 'ticket':
      return `/tickets/${id}`;
    case 'visit':
      return `/scheduling/${id}`;
    case 'sos_request':
      return `/sos/${id}`;
  }
}

/** The screen a raised overage opens on, saying what just happened to it. */
export function raisedOverageHref(overageId: string): string {
  return `/approvals/${overageId}?raised=1`;
}
