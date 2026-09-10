import { describe, expect, it } from 'vitest';

import { parseChecklistItems } from '../../apps/admin-web/src/lib/checklist-items.ts';

/**
 * The one transformation the Admin interface performs on what a person typed.
 *
 * Everything else the screens do is display or a pass-through to the API. This
 * turns lines of text into checklist items, and the case that matters most is
 * the duplicate key: two items sharing one key would silently overwrite each
 * other's outcome on every visit that ever used the template.
 */

describe('parsing checklist items', () => {
  it('reads one item per line', () => {
    const parsed = parseChecklistItems('filters: ניקוי מסננים\ngas: בדיקת לחץ גז');

    expect(parsed.error).toBeNull();
    expect(parsed.items).toEqual([
      { key: 'filters', label: 'ניקוי מסננים' },
      { key: 'gas', label: 'בדיקת לחץ גז' },
    ]);
  });

  it('ignores blank lines, which is how people group things while typing', () => {
    const parsed = parseChecklistItems('\nfilters: מסננים\n\n\ngas: גז\n');

    expect(parsed.items).toHaveLength(2);
  });

  it('splits on the first colon only, so a label may contain one', () => {
    const parsed = parseChecklistItems('temp: טמפרטורה: עד 4 מעלות');

    expect(parsed.items[0]).toEqual({ key: 'temp', label: 'טמפרטורה: עד 4 מעלות' });
  });

  it('refuses two items sharing a key', () => {
    const parsed = parseChecklistItems('gas: לחץ גז\ngas: דליפת גז');

    // The outcome of a filled checklist is stored against the key. Two items
    // on one key would overwrite each other quietly, on every visit.
    expect(parsed.error).toBe('VALIDATION_FAILED');
    expect(parsed.items).toEqual([]);
  });

  it('refuses a line with no separator', () => {
    expect(parseChecklistItems('ניקוי מסננים').error).toBe('VALIDATION_FAILED');
  });

  it('refuses a line with no key', () => {
    expect(parseChecklistItems(': ניקוי מסננים').error).toBe('VALIDATION_FAILED');
  });

  it('refuses a line with no label', () => {
    expect(parseChecklistItems('filters:   ').error).toBe('VALIDATION_FAILED');
  });

  it('refuses an empty list rather than creating a template with no items', () => {
    expect(parseChecklistItems('   \n\n').error).toBe('VALIDATION_FAILED');
  });

  it('reports a code the screen already knows how to word', () => {
    // The parser speaks the API's error vocabulary, so a client-side refusal
    // and a server-side one read identically to the person who hit it.
    expect(parseChecklistItems('nonsense').error).toBe('VALIDATION_FAILED');
  });
});
