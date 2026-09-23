import { describe, expect, it } from 'vitest';

import {
  checklistEntityId,
  mergeChecklistRows,
  openedTemplateIds,
  parseChecklistEntityId,
} from './checklists.ts';

/**
 * A checklist on the phone is the server's record with the unsent queue laid
 * over it, one item at a time. These cases hold the merge to its two rules:
 * the newest queued write for an item wins, and an item no write touched keeps
 * whatever the server said.
 */

const ITEMS = [
  { key: 'valves', label: 'ברזים' },
  { key: 'pressure', label: 'לחץ' },
  { key: 'drain', label: 'ניקוז' },
];

describe('mergeChecklistRows', () => {
  it('reads an item nobody has touched as not checked yet', () => {
    const rows = mergeChecklistRows({ items: ITEMS, serverResults: null, queued: [] });
    expect(rows).toEqual([
      { key: 'valves', label: 'ברזים', result: null, note: null, pending: false },
      { key: 'pressure', label: 'לחץ', result: null, note: null, pending: false },
      { key: 'drain', label: 'ניקוז', result: null, note: null, pending: false },
    ]);
  });

  it('shows the server value for an item no queued write touched', () => {
    const rows = mergeChecklistRows({
      items: ITEMS,
      serverResults: { valves: { result: 'pass' }, drain: { result: 'fail', note: 'סתום' } },
      queued: [{ pressure: { result: 'not_applicable', note: null } }],
    });
    expect(rows.map((row) => [row.key, row.result, row.note, row.pending])).toEqual([
      ['valves', 'pass', null, false],
      ['pressure', 'not_applicable', null, true],
      ['drain', 'fail', 'סתום', false],
    ]);
  });

  it('lets the newest queued write win over an older one and over the server', () => {
    const rows = mergeChecklistRows({
      items: ITEMS,
      serverResults: { valves: { result: 'pass' } },
      queued: [
        { valves: { result: 'fail', note: 'דולף' } },
        { valves: { result: 'pass', note: 'תוקן' } },
      ],
    });
    expect(rows[0]).toEqual({
      key: 'valves',
      label: 'ברזים',
      result: 'pass',
      note: 'תוקן',
      pending: true,
    });
  });

  it('keeps template order and ignores results for keys the template no longer has', () => {
    const rows = mergeChecklistRows({
      items: ITEMS,
      serverResults: { removed: { result: 'pass' }, drain: { result: 'pass' } },
      queued: [],
    });
    expect(rows.map((row) => row.key)).toEqual(['valves', 'pressure', 'drain']);
    expect(rows[2]?.result).toBe('pass');
  });
});

describe('checklist entity ids', () => {
  it('round-trips the visit and template pair', () => {
    const id = checklistEntityId('visit-1', 'template-9');
    expect(id).toBe('visit-1/template-9');
    expect(parseChecklistEntityId(id)).toEqual({ visitId: 'visit-1', templateId: 'template-9' });
  });

  it('refuses an id with a missing half', () => {
    expect(parseChecklistEntityId('visit-1/')).toBeNull();
    expect(parseChecklistEntityId('/template-9')).toBeNull();
    expect(parseChecklistEntityId('visit-1')).toBeNull();
  });
});

describe('openedTemplateIds', () => {
  it('lists the server instances first, then what the queue will create, once each', () => {
    expect(
      openedTemplateIds({
        visitId: 'v1',
        instanceTemplateIds: ['t1', 't2'],
        queuedEntityIds: ['v1/t2', 'v1/t3', 'v2/t4', 'v1/t3'],
      }),
    ).toEqual(['t1', 't2', 't3']);
  });
});
