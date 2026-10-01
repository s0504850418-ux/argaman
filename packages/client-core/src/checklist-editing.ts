/**
 * Checklist item identifiers, out of sight (fix run 2026-10-01, finding 18,
 * owner condition: "as long as hiding the identifier jams nothing").
 *
 * An outcome a technician recorded is stored against the item's key, so the
 * key must stay stable while the description is reworded — but nobody needs
 * to SEE or invent it. Adding an item mints an internal key here: the time
 * in base-36 plus a random tail, checked against the keys in hand, so a new
 * item never collides with a live one — and, for a key that was removed and
 * forgotten, the random tail makes a repeat practically impossible. Existing
 * keys are never rewritten, so every past result keeps its item.
 */

export function newChecklistItemKey(taken: Iterable<string>): string {
  const held = new Set(taken);
  for (;;) {
    const key = `it-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!held.has(key)) return key;
  }
}

export interface ParsedChecklistDescriptions {
  items: { key: string; label: string }[];
  /** An API error code, so the screens report it exactly like a refusal. */
  error: string | null;
}

/**
 * A new checklist typed as descriptions alone — one per line, blank lines
 * ignored — each minted its own internal key. Nothing to collide and nothing
 * to spell: the person writes what is checked, the system does the rest.
 */
export function parseChecklistDescriptions(text: string): ParsedChecklistDescriptions {
  const items: { key: string; label: string }[] = [];
  const taken: string[] = [];
  for (const line of text.split('\n')) {
    const label = line.trim();
    if (label === '') continue;
    const key = newChecklistItemKey(taken);
    taken.push(key);
    items.push({ key, label });
  }
  return items.length === 0 ? { items: [], error: 'VALIDATION_FAILED' } : { items, error: null };
}
