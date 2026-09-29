import type {
  PortalDocument,
  VisitChangeRequestResolution,
  VisitCustomerResponse,
  VisitSummary,
} from '@argaman/api-client';
import {
  VISIT_CHANGE_WINDOW_CLOSED_MESSAGE,
  canCustomerRequestVisitChange,
  canCustomerRespondToVisit,
} from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';

/**
 * The customer's answer to their next visit, and the documents list (owner
 * instruction, round 2a item 8, 2026-09-29), worked out once for the web
 * portal and the phone.
 *
 * What may be offered is read from the same shared rules the API enforces —
 * scheduled and not yet past; a change only seven days ahead or more — so a
 * button is not shown to be refused. The server stays the authority: a
 * device clock is not something a rule may depend on, and a refusal that does
 * come back is shown.
 */

export interface VisitAnswerOptions {
  /** "אישור": offered unless the latest answer already confirmed. */
  mayConfirm: boolean;
  /** "שינוי מועד": offered while the visit is seven days away or more. */
  mayRequestChange: boolean;
  /**
   * Said in place of "שינוי מועד" when the visit is closer than a week — the
   * owner's own sentence, the one the API answers with.
   */
  changeClosedMessage: string | null;
}

export function visitAnswerOptions(
  visit: Pick<VisitSummary, 'status' | 'scheduled_date' | 'customer_response'>,
  now: Date,
): VisitAnswerOptions {
  const scheduledDate = visit.scheduled_date as IsoDate;
  const answerable = canCustomerRespondToVisit({ status: visit.status, scheduledDate, now }).ok;
  if (!answerable) return { mayConfirm: false, mayRequestChange: false, changeClosedMessage: null };

  const windowOpen = canCustomerRequestVisitChange({ scheduledDate, now }).ok;
  return {
    mayConfirm: visit.customer_response?.action !== 'confirm',
    mayRequestChange: windowOpen,
    changeClosedMessage: windowOpen ? null : VISIT_CHANGE_WINDOW_CLOSED_MESSAGE,
  };
}

/**
 * The latest answer in words, for whoever reads it: the customer ("you
 * confirmed") or the office ("the customer confirmed"). `date` is the
 * surface's own formatting of a `YYYY-MM-DD`.
 */
export function visitAnswerSummary(
  response: VisitCustomerResponse,
  audience: 'customer' | 'staff',
  date: (iso: string) => string,
): string {
  const asked = response.requested_date === null ? '' : ` ל-${date(response.requested_date)}`;
  if (audience === 'customer') {
    return response.action === 'confirm'
      ? 'אישרתם את הביקור'
      : `ביקשתם לשנות את מועד הביקור${asked}. המשרד יחזור אליכם.`;
  }
  return response.action === 'confirm'
    ? `הלקוח אישר את הביקור (${response.responded_by_name})`
    : `הלקוח ביקש לשנות את המועד${asked} (${response.responded_by_name})`;
}

/**
 * The office's "טופל" mark in words (round 2b item 8, 2026-09-29), for
 * whoever reads it: the customer is told the office handled their request —
 * the one sentence the portal shows, plus the office's note when it left one
 * — and the staff read who marked it. Every surface renders these rather
 * than composing its own.
 */
export function visitResolutionSummary(
  resolution: VisitChangeRequestResolution,
  audience: 'customer' | 'staff',
): string {
  if (audience === 'customer') {
    return resolution.note == null ? 'המשרד טיפל בבקשה' : `המשרד טיפל בבקשה: ${resolution.note}`;
  }
  return `הבקשה טופלה על ידי ${resolution.resolved_by_name}`;
}

/** What each kind of document is called on the screen. */
export const PORTAL_DOCUMENT_KIND_LABELS: Readonly<Record<PortalDocument['kind'], string>> = {
  visit_report: 'דוח ביקור',
  charge: 'חיוב',
  payment: 'תשלום',
};

/**
 * Where a document opens. The web portal and the phone share these
 * addresses: a visit report is the visit's own page, a charge is its page
 * under its site, and a payment is the charge it settled. Null only for a
 * payment whose charge the server did not name.
 */
export function portalDocumentHref(document: PortalDocument): string | null {
  switch (document.kind) {
    case 'visit_report':
      return `/portal/visits/${document.id}`;
    case 'charge':
      return `/portal/finance/${document.site_id}/${document.id}`;
    case 'payment':
      return document.charge_id == null
        ? null
        : `/portal/finance/${document.site_id}/${document.charge_id}`;
  }
}

/** How many documents the portal's home shows before "הכול". */
export const HOME_DOCUMENTS_SHOWN = 3;
