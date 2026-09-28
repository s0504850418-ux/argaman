import { describe, expect, it } from 'vitest';

import { ApiClient } from '@argaman/api-client';

import { createMemoryStore } from './memory-store.ts';
import { SyncEngine } from './sync.ts';

/**
 * The network coming back is the moment the backoff was waiting for (owner
 * instruction, round 2a item 0, 2026-09-29; OFFLINE_SYNC_SPEC.md §4 step 1).
 */
describe('SyncEngine.clearBackoff', () => {
  it('makes every waiting change and photo due now, and leaves a refused one alone', async () => {
    const store = createMemoryStore();
    let id = 0;
    const engine = new SyncEngine({
      store,
      api: new ApiClient({
        baseUrl: 'http://api.test/api/v1',
        getAccessToken: () => 't',
        fetch: () => Promise.reject(new TypeError('unused')),
      }),
      now: () => new Date('2026-10-05T08:00:00Z'),
      newId: () => `id-${String((id += 1))}`,
    });

    const waiting = await engine.queueChange({
      entity: 'visit',
      entityId: 'v1',
      operation: { kind: 'visit_status', status: 'in_progress' },
      localBaseVersion: 1,
      clientChangeId: 'k1',
    });
    const refused = await engine.queueChange({
      entity: 'ticket',
      entityId: 't1',
      operation: { kind: 'ticket_status', status: 'done', incomplete_reason: null, note: null },
      localBaseVersion: 1,
      clientChangeId: 'k2',
    });
    const photo = await engine.queuePhoto({
      ticketId: 't1',
      localUri: 'file:///after.jpg',
      sizeBytes: 3,
      mimeType: 'image/jpeg',
      tag: 'after',
      clientChangeId: 'k3',
    });

    const later = '2026-10-05T08:15:00.000Z';
    await store.updateChange(waiting.id, { attempts: 7, nextAttemptAt: later });
    await store.updateChange(refused.id, { status: 'failed', nextAttemptAt: later });
    await store.updatePhoto(photo.id, { attempts: 3, nextAttemptAt: later });

    await engine.clearBackoff();

    const changes = new Map((await store.listChanges()).map((change) => [change.id, change]));
    expect(changes.get(waiting.id)).toMatchObject({ status: 'pending', nextAttemptAt: null });
    expect(changes.get(refused.id)).toMatchObject({ status: 'failed', nextAttemptAt: later });
    expect((await store.listPhotos())[0]).toMatchObject({ nextAttemptAt: null });
  });
});
