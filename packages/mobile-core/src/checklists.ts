import type { ChecklistItemResult } from '@argaman/shared-types';

/**
 * What a checklist looks like on the phone: the server's record with the
 * device's unsent changes laid over it.
 *
 * A technician fills a checklist one item at a time, often with no signal, and
 * every item is queued on its own as a partial write the server merges. So at
 * any moment the true state of one item is: the newest queued change that
 * touched it, or failing that what the server last said, or failing that
 * nothing. This module works that out and nothing else — it neither reads the
 * queue nor calls the API, which is what makes it testable on its own.
 *
 * The queue entity id is `<visit>/<template>`, the pair the instance table is
 * unique on (`@argaman/offline-core` types). The parsing lives here so the
 * screen and the helper agree on it.
 */

export interface ChecklistEntry {
  result: ChecklistItemResult;
  note?: string | null;
}

export type ChecklistResults = Readonly<Record<string, ChecklistEntry>>;

export interface ChecklistRowView {
  key: string;
  label: string;
  /** Null reads "not checked yet". */
  result: ChecklistItemResult | null;
  note: string | null;
  /** True when the value shown comes from a change the server has not accepted yet. */
  pending: boolean;
}

export function checklistEntityId(visitId: string, templateId: string): string {
  return `${visitId}/${templateId}`;
}

/**
 * The queue id of an "other" preventive-maintenance mark (round 2d part 2):
 * a row with no template writes no instance, so its identity is the visit
 * and the plan row — prefixed so nothing ever reads it as a template.
 */
export function maintenanceRowEntityId(visitId: string, planRowId: string): string {
  return `${visitId}/row:${planRowId}`;
}

export function parseChecklistEntityId(
  entityId: string,
): { visitId: string; templateId: string } | null {
  const separator = entityId.indexOf('/');
  if (separator <= 0 || separator === entityId.length - 1) return null;
  const templateId = entityId.slice(separator + 1);
  // An "other" maintenance mark is not a checklist instance.
  if (templateId.startsWith('row:')) return null;
  return { visitId: entityId.slice(0, separator), templateId };
}

/**
 * One row per template item, in template order.
 *
 * `queued` is every unsent partial write for this visit and template, oldest
 * first — the order the technician made them in, which is the order the
 * server will apply them in. Later writes win per item; an item no write
 * touched keeps the server's value.
 */
export function mergeChecklistRows(input: {
  items: readonly { key: string; label: string }[];
  serverResults: ChecklistResults | null;
  queued: readonly ChecklistResults[];
}): ChecklistRowView[] {
  const pendingKeys = new Set<string>();
  const merged: Record<string, ChecklistEntry> = { ...(input.serverResults ?? {}) };

  for (const write of input.queued) {
    for (const [key, entry] of Object.entries(write)) {
      merged[key] = entry;
      pendingKeys.add(key);
    }
  }

  return input.items.map((item) => {
    const entry = merged[item.key];
    return {
      key: item.key,
      label: item.label,
      result: entry?.result ?? null,
      note: entry?.note ?? null,
      pending: pendingKeys.has(item.key),
    };
  });
}

/**
 * The templates that are open on a visit: the ones the server holds an
 * instance for, plus the ones a queued write will create when it lands.
 * Server order first, then queue order, with no duplicates.
 */
export function openedTemplateIds(input: {
  visitId: string;
  instanceTemplateIds: readonly string[];
  queuedEntityIds: readonly string[];
}): string[] {
  const seen = new Set<string>();
  const opened: string[] = [];
  const add = (templateId: string) => {
    if (seen.has(templateId)) return;
    seen.add(templateId);
    opened.push(templateId);
  };

  for (const templateId of input.instanceTemplateIds) add(templateId);
  for (const entityId of input.queuedEntityIds) {
    const parsed = parseChecklistEntityId(entityId);
    if (parsed !== null && parsed.visitId === input.visitId) add(parsed.templateId);
  }
  return opened;
}

export const CHECKLIST_RESULT_LABELS: Readonly<Record<ChecklistItemResult, string>> = {
  pass: 'תקין',
  fail: 'נמצא ליקוי',
  not_applicable: 'לא רלוונטי',
};

export const CHECKLIST_UNCHECKED_LABEL = 'טרם נבדק';
