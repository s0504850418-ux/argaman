import { describe, expect, it } from 'vitest';

import { newChecklistItemKey, parseChecklistDescriptions } from '@argaman/client-core';

import { assembleChecklistUpdate } from '../../apps/admin-web/src/lib/checklist-items.ts';

/**
 * The checklist editor with the identifier out of sight (fix run 2026-10-01,
 * finding 18, owner condition: hiding it must jam nothing). The office types
 * descriptions; the system mints each item an internal key and keeps it for
 * the item's whole life, so a result a technician recorded stays attached
 * however the description is reworded, reordered, or neighboured by new and
 * removed items.
 */

describe('newChecklistItemKey', () => {
  it('never answers a key already in hand, and two mints differ', () => {
    const first = newChecklistItemKey([]);
    const second = newChecklistItemKey([first]);
    expect(second).not.toBe(first);
    expect(first).toMatch(/^it-/);
    // Within the schema's bound for an item key.
    expect(first.length).toBeLessThanOrEqual(64);
  });
});

describe('parseChecklistDescriptions — a new checklist', () => {
  it('turns one description per line into items, each with its own minted key', () => {
    const parsed = parseChecklistDescriptions('ניקוי מסננים\nבדיקת לחץ גז');
    expect(parsed.error).toBeNull();
    expect(parsed.items.map((item) => item.label)).toEqual(['ניקוי מסננים', 'בדיקת לחץ גז']);
    expect(new Set(parsed.items.map((item) => item.key)).size).toBe(2);
  });

  it('ignores blank lines, keeps a colon inside a description, refuses emptiness', () => {
    const parsed = parseChecklistDescriptions('\nטמפרטורה: עד 4 מעלות\n\n');
    expect(parsed.error).toBeNull();
    expect(parsed.items[0]?.label).toBe('טמפרטורה: עד 4 מעלות');
    expect(parseChecklistDescriptions('   \n\n').error).toBe('VALIDATION_FAILED');
  });
});

describe('assembleChecklistUpdate — the edit form', () => {
  const form = (entries: [string, string][]) => {
    const data = new FormData();
    for (const [key, value] of entries) data.append(key, value);
    return data;
  };

  it('a reworded description keeps its key: the recorded results keep their item', () => {
    const parsed = assembleChecklistUpdate(
      form([
        ['item_key', 'filters'],
        ['item_label__filters', 'ניקוי מסננים — כולל מסנן עליון'],
        ['item_pos__filters', '1'],
      ]),
    );
    expect(parsed.error).toBeNull();
    expect(parsed.items).toEqual([{ key: 'filters', label: 'ניקוי מסננים — כולל מסנן עליון' }]);
  });

  it('the typed position reorders without touching keys', () => {
    const parsed = assembleChecklistUpdate(
      form([
        ['item_key', 'a'],
        ['item_label__a', 'ראשון במקור'],
        ['item_pos__a', '2'],
        ['item_key', 'b'],
        ['item_label__b', 'שני במקור'],
        ['item_pos__b', '1'],
      ]),
    );
    expect(parsed.items.map((item) => item.key)).toEqual(['b', 'a']);
  });

  it('a removed item leaves; a new description arrives with a fresh key that collides with nothing', () => {
    const parsed = assembleChecklistUpdate(
      form([
        ['item_key', 'gone'],
        ['item_label__gone', 'יוסר'],
        ['item_pos__gone', '1'],
        ['item_remove__gone', '1'],
        ['item_key', 'stays'],
        ['item_label__stays', 'נשאר'],
        ['item_pos__stays', '2'],
        ['new_items', 'סעיף חדש\nעוד סעיף'],
      ]),
    );
    expect(parsed.error).toBeNull();
    const keys = parsed.items.map((item) => item.key);
    expect(keys[0]).toBe('stays');
    expect(keys).not.toContain('gone');
    // The two minted keys are unique against everything submitted — the
    // removed key included, so remove-and-re-add cannot collide.
    expect(new Set(keys).size).toBe(keys.length);
    expect(parsed.items.map((item) => item.label)).toEqual(['נשאר', 'סעיף חדש', 'עוד סעיף']);
  });

  it('refuses an emptied description and an emptied list, like the API would', () => {
    expect(
      assembleChecklistUpdate(
        form([
          ['item_key', 'a'],
          ['item_label__a', '   '],
          ['item_pos__a', '1'],
        ]),
      ).error,
    ).toBe('VALIDATION_FAILED');
    expect(
      assembleChecklistUpdate(
        form([
          ['item_key', 'a'],
          ['item_label__a', 'יחיד'],
          ['item_pos__a', '1'],
          ['item_remove__a', '1'],
        ]),
      ).error,
    ).toBe('VALIDATION_FAILED');
  });
});
