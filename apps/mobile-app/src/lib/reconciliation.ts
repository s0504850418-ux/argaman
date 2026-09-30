import type { OfflineReconciliationItem } from '@argaman/api-client';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { OfflineReconciliationStatus } from '@argaman/shared-types';

/**
 * Reading an item of unsent offline work, for the owner on the phone.
 *
 * Copied from the web's `apps/admin-web/src/lib/offline-reconciliation.ts`
 * (DECISIONS.md section 23: the office queue says what each item was, whose
 * it was and who handed it over), with the destinations rewritten for the
 * phone's routes. The payload is the device's own record of what the
 * technician did, stored as it was queued. This says what it was in words and
 * where to go to apply it, and reads defensively: a payload from an older app
 * version must still render as something rather than break the queue.
 */

export const OFFLINE_RECONCILIATION_STATUS_LABELS: Readonly<
  Record<OfflineReconciliationStatus, string>
> = {
  pending: 'ממתין לטיפול',
  applied_manually: 'הוחל ידנית',
  dismissed: 'נסגר ללא החלה',
};

type ItemShape = Pick<OfflineReconciliationItem, 'item_kind' | 'entity' | 'entity_id' | 'payload'>;

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function describeOfflineItem(item: ItemShape): string {
  if (item.item_kind === 'photo') {
    const after = text(item.payload.tag) === 'after';
    return `תמונה${after ? ' מסיום העבודה' : ''} שלא הועלתה. הקובץ עצמו לא הועבר לשרת — יש לתאם צילום חוזר או לקבל אותו מהטכנאי.`;
  }

  const operation = record(item.payload.operation);
  const kind = text(operation?.kind);
  const status = text(operation?.status);

  // Working Hebrew (round 2c part ד.11): "שינוי סטטוס ביקור: בביצוע" — a
  // colon before the state's own name, never the stilted "ל־בביצוע".
  if (kind === 'ticket_status' && status !== null) {
    const reason = text(operation?.incomplete_reason);
    const suffix = reason === null ? '' : ` (סיבה: ${reason})`;
    return `שינוי סטטוס קריאה: ${labelFor(TICKET_STATUS_LABELS, status)}${suffix}`;
  }
  if (kind === 'visit_status' && status !== null) {
    return `שינוי סטטוס ביקור: ${labelFor(VISIT_STATUS_LABELS, status)}`;
  }
  if (kind === 'checklist_results') {
    const results = record(operation?.results);
    return `בדיקות תחזוקה — ${String(results === null ? 0 : Object.keys(results).length)} פריטים סומנו`;
  }
  return `שינוי מסוג ${item.entity} שלא ניתן לפענח. רישום המכשיר נשמר כפי שהוא.`;
}

/**
 * The phone screen where the owner can apply it by hand, when there is one.
 * The web's `/tickets/<id>` and `/scheduling/<id>` are the phone's
 * `/staff/tickets/<id>` and `/staff/visits/<id>`; a checklist lives on its
 * visit, and its entity id is `<visit>/<template>` (`@argaman/mobile-core`
 * `checklistEntityId`).
 */
export function offlineItemHref(item: ItemShape): string | null {
  if (item.item_kind === 'photo') {
    const ticketId = text(item.payload.ticketId);
    return ticketId === null ? null : `/staff/tickets/${ticketId}`;
  }
  if (item.entity === 'ticket') return `/staff/tickets/${item.entity_id}`;
  if (item.entity === 'visit') return `/staff/visits/${item.entity_id}`;
  if (item.entity === 'checklist') {
    const visitId = item.entity_id.split('/')[0] ?? '';
    return visitId === '' ? null : `/staff/visits/${visitId}`;
  }
  return null;
}
