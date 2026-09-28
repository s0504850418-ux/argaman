import { describe, expect, it } from 'vitest';

import { fieldMergeBase } from './merge.ts';
import type { QueuedChange, QueuedOperation } from './types.ts';

/**
 * §5's merge rule on its own. The offline suite (`tests/offline/conflicts.test.ts`)
 * runs it against the real server; this pins the cases one by one.
 */

function change(operation: QueuedOperation): QueuedChange {
  return {
    id: 'c1',
    entity: operation.kind === 'checklist_results' ? 'checklist' : 'ticket',
    entityId: 'v1/t1',
    operation,
    localBaseVersion: 1,
    clientChangeId: '00000000-0000-4000-8000-000000000001',
    clientTimestamp: '2026-09-10T06:00:00.000Z',
    sequence: 1,
    status: 'syncing',
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
  };
}

const checklistChange = (
  results: Record<string, { result: 'pass' | 'fail'; note: string | null }>,
  baseResults?: Record<string, { result: 'pass' | 'fail'; note: string | null } | null>,
) =>
  change({
    kind: 'checklist_results',
    templateId: 't1',
    results,
    completed: false,
    ...(baseResults === undefined ? {} : { baseResults }),
  });

const server = (results: Record<string, unknown>, version = 2) => ({ id: 'i1', version, results });

describe('field-level merge where safe', () => {
  it('merges when every written item still holds what the phone saw', () => {
    expect(
      fieldMergeBase(
        checklistChange({ gas: { result: 'pass', note: null } }, { gas: null }),
        server({ filters: { result: 'pass', note: null }, drain: { result: 'fail' } }, 5),
      ),
    ).toBe(5);
    expect(
      fieldMergeBase(
        checklistChange(
          { gas: { result: 'fail', note: 'דליפה' } },
          { gas: { result: 'pass', note: null } },
        ),
        // A server entry saved with no note at all is the same as a null note.
        server({ gas: { result: 'pass' } }),
      ),
    ).toBe(2);
  });

  it('does not merge an item the other writer also changed — result or note', () => {
    const mine = checklistChange(
      { gas: { result: 'fail', note: null } },
      { gas: { result: 'pass', note: null } },
    );
    expect(
      fieldMergeBase(mine, server({ gas: { result: 'not_applicable', note: null } })),
    ).toBeNull();
    expect(fieldMergeBase(mine, server({ gas: { result: 'pass', note: 'נבדק' } }))).toBeNull();
    // Set on the server where the phone saw nothing.
    const fresh = checklistChange({ gas: { result: 'pass', note: null } }, { gas: null });
    expect(fieldMergeBase(fresh, server({ gas: { result: 'pass', note: null } }))).toBeNull();
  });

  it('does not merge without evidence', () => {
    // No base at all: a queue entry from before bases were kept.
    expect(
      fieldMergeBase(checklistChange({ gas: { result: 'pass', note: null } }), server({})),
    ).toBeNull();
    // A written item the base does not mention.
    expect(
      fieldMergeBase(
        checklistChange(
          { gas: { result: 'pass', note: null }, drain: { result: 'pass', note: null } },
          { gas: null },
        ),
        server({}),
      ),
    ).toBeNull();
    // A server state that is not a checklist.
    for (const current of [undefined, null, 'x', { version: 2 }, { results: {} }, [1]]) {
      expect(
        fieldMergeBase(
          checklistChange({ gas: { result: 'pass', note: null } }, { gas: null }),
          current,
        ),
      ).toBeNull();
    }
  });

  it('never merges a status: §5’s hard exception', () => {
    const status = change({
      kind: 'ticket_status',
      status: 'in_progress',
      incomplete_reason: null,
      note: null,
    });
    expect(fieldMergeBase(status, { id: 't', version: 3, status: 'cancelled', results: {} })).toBe(
      null,
    );
    expect(
      fieldMergeBase(change({ kind: 'visit_status', status: 'in_progress' }), server({})),
    ).toBeNull();
  });
});
