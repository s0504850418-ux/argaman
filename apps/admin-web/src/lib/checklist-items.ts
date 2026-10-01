import type { ChecklistItem } from '@argaman/api-client';
import { newChecklistItemKey } from '@argaman/client-core';

/**
 * The checklist item editor's logic, out of the screen so it can be tested.
 *
 * Since the fix run of 2026-10-01 (finding 18) the identifier is internal:
 * the office writes and edits DESCRIPTIONS, and the key an outcome is stored
 * against is minted by the system and never shown. Editing a description
 * keeps its key — so a result a technician recorded years ago keeps its
 * item — and a removed item's key is simply never reused, because minted
 * keys carry a time-and-random tail.
 *
 * The edit form submits, per existing item, `item_key` (hidden),
 * `item_label__<key>`, `item_pos__<key>` and optionally `item_remove__<key>`;
 * new descriptions arrive one per line in `new_items`. This function folds
 * all of that back into the array the API stores.
 */

export interface ParsedItems {
  items: ChecklistItem[];
  /** An API error code, so the screen reports it exactly like a refusal. */
  error: string | null;
}

export function assembleChecklistUpdate(formData: FormData): ParsedItems {
  const keys = formData
    .getAll('item_key')
    .filter((value): value is string => typeof value === 'string');

  const kept: { key: string; label: string; pos: number; index: number }[] = [];
  for (const [index, key] of keys.entries()) {
    if (formData.get(`item_remove__${key}`) !== null) continue;
    const rawLabel = formData.get(`item_label__${key}`);
    const label = typeof rawLabel === 'string' ? rawLabel.trim() : '';
    if (label === '') return { items: [], error: 'VALIDATION_FAILED' };
    const rawPos = formData.get(`item_pos__${key}`);
    const pos = typeof rawPos === 'string' ? Number.parseFloat(rawPos) : Number.NaN;
    kept.push({ key, label, pos: Number.isFinite(pos) ? pos : index + 1, index });
  }
  // The typed position decides; equal positions keep the original order.
  kept.sort((left, right) => left.pos - right.pos || left.index - right.index);

  const rawNew = formData.get('new_items');
  const taken = [...keys];
  const added: ChecklistItem[] = [];
  for (const line of (typeof rawNew === 'string' ? rawNew : '').split('\n')) {
    const label = line.trim();
    if (label === '') continue;
    const key = newChecklistItemKey(taken);
    taken.push(key);
    added.push({ key, label });
  }

  const items = [...kept.map(({ key, label }) => ({ key, label })), ...added];
  return items.length === 0 ? { items: [], error: 'VALIDATION_FAILED' } : { items, error: null };
}
