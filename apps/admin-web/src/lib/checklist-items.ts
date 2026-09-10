import type { ChecklistItem } from '@argaman/api-client';

/**
 * The checklist item editor's one piece of logic.
 *
 * A checklist item is two fields — a stable key and a label a person reads —
 * and a plain HTML form cannot submit an array of objects. This interface has
 * no client-side editor by design, so the smallest honest input is one line
 * per item in the form `key: label`.
 *
 * The key matters more than it looks. An outcome recorded on a visit is stored
 * against the key, so a label can be reworded years later without orphaning
 * what a technician wrote down. Two items sharing a key would silently
 * overwrite one another's outcome, which is why a duplicate is refused here
 * rather than left for the server to notice.
 *
 * Lives outside the screen so it can be tested: it is the only part of the
 * Admin interface that transforms what a person typed into something the API
 * will store.
 */

export interface ParsedItems {
  items: ChecklistItem[];
  /** An API error code, so the screen reports it exactly like a refusal. */
  error: string | null;
}

const SEPARATOR = ':';

export function parseChecklistItems(text: string): ParsedItems {
  const items: ChecklistItem[] = [];
  const keys = new Set<string>();

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    // Blank lines are how people separate groups while typing. Ignoring them
    // is kinder than refusing the whole list over one stray newline.
    if (trimmed === '') continue;

    const separator = trimmed.indexOf(SEPARATOR);
    if (separator <= 0) return { items: [], error: 'VALIDATION_FAILED' };

    const key = trimmed.slice(0, separator).trim();
    // Only the first colon separates: a label may contain one.
    const label = trimmed.slice(separator + 1).trim();

    if (key === '' || label === '' || keys.has(key)) {
      return { items: [], error: 'VALIDATION_FAILED' };
    }

    keys.add(key);
    items.push({ key, label });
  }

  return items.length === 0 ? { items: [], error: 'VALIDATION_FAILED' } : { items, error: null };
}
