import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The app's side of the sync fixes of 2026-09-27, held on its source.
 *
 * The behaviour is proven in the offline suite against the real server —
 * `network-faults`, `photo-retry`, `close-offline`, `conflicts` and
 * `session-change` in `tests/offline/`. Those tests drive `@argaman/offline-core`
 * and `@argaman/api-client`; the React Native provider and screens that call
 * them cannot run under Node, so the calls themselves are pinned here, where
 * a regression would otherwise go unnoticed until a technician's day did not
 * arrive.
 */

function source(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

describe('the offline provider', () => {
  const provider = source('apps/mobile-app/src/lib/offline.tsx');

  it('gives the engine a client with a deadline, bound to the queue’s owner', () => {
    expect(provider).toMatch(
      /api: api\s*\.withTimeout\(SYNC_REQUEST_TIMEOUT_MS\)\s*\.withTokenGuard\(\(token\) => accessTokenSubject\(token\) === storeOwner\)/,
    );
    expect(provider).toContain('const SYNC_REQUEST_TIMEOUT_MS = 30_000;');
  });

  it('runs the one pass order the offline suite runs, with the guarded uploader', () => {
    expect(provider).toContain('await runSyncPass(');
    expect(provider).toContain('guardPhotoUpload(');
    expect(provider).toContain('{ timeoutMs: PHOTO_UPLOAD_TIMEOUT_MS }');
    // Nothing sends the queue or the photos around the pass.
    expect(provider).not.toMatch(/engine\.drain\(\)|engine\.uploadPhotos\(/);
  });

  it('waits for the radio, and sends everything the moment it is back (round 2a item 0)', () => {
    // No request leaves a phone the listener says is offline, so no backoff
    // grows in a basement.
    expect(provider).toMatch(/if \(!onlineRef\.current\) \{\s*await refresh\(\);\s*return null;/);
    // The signal coming back makes every waiting item due at once.
    expect(provider).toContain('await engine.clearBackoff()');
    expect(provider).toMatch(/if \(reachable && !wasOnline\) \{[^}]*void resumeSync\(\);/s);
  });
});

describe('the sync screen', () => {
  const screen = source('apps/mobile-app/app/field/sync.tsx');

  it('decides about a refused change through keepChange and dropChange', () => {
    expect(screen).toContain('await keepChange(store, id);');
    expect(screen).toContain('await dropChange(store, id);');
    // Not by hand: a hand-made retry re-sent a conflict against its old base,
    // and a hand-made discard left its conflict asking for attention.
    expect(screen).not.toMatch(/store\.removeChange\(|store\.updateChange\(id,/);
  });

  it('lists only the conflicts still waiting for a decision', () => {
    expect(screen).toContain('.filter((conflict) => !conflict.acknowledged)');
  });
});

describe('the checklist screen', () => {
  it('queues each entry with what the item showed before it, for §5’s field-level merge', () => {
    const checklists = source('apps/mobile-app/src/components/visit-checklists.tsx');
    expect(checklists).toMatch(/kind: 'checklist_results',[^}]*baseResults,/s);
    expect(checklists).toContain(
      'return { [row.key]: row.result === null ? null : { result: row.result, note: row.note } };',
    );
  });
});
