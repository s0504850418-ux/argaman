import { describe, expect, it, vi } from 'vitest';

import { ApiClient } from '@argaman/api-client';
import type { OpsSummary } from '@argaman/api-client';

import { createMemoryStore } from '../../packages/mobile-core/src/chunked-storage.ts';
import { clearOpsSummaryCache, readOpsSummary } from '../../apps/mobile-app/src/lib/ops-summary.ts';

/**
 * The operations dashboard's last loaded numbers (round 2d item 1.6): the
 * server's answer is kept on the phone with the hour it was fetched, and when
 * the network fails the phone's copy stands in — marked as such, so the home
 * screen can say "נכון ל<שעה>". A failure that is not the network is a
 * failure, never quietly answered from the cache. The exact contract of the
 * team directory's cache, which is the staff surface's offline precedent.
 */

const SUMMARY: OpsSummary = {
  as_of: '2026-09-10T08:00:00.000Z',
  today: '2026-09-10',
  month: { from: '2026-09-01', to: '2026-09-30' },
  technicians_in_field: 2,
  customers: { active: 14 },
  visits: {
    today: { planned: 6, done: 4 },
    month: { planned: 120, done: 80 },
  },
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function clientWith(fetchImpl: typeof globalThis.fetch): ApiClient {
  return new ApiClient({
    baseUrl: 'https://api.test/api/v1',
    getAccessToken: () => 'token',
    fetch: fetchImpl,
  });
}

const okFetch = () =>
  vi
    .fn()
    .mockResolvedValue(
      jsonResponse(200, { success: true, data: SUMMARY, meta: { request_id: 'r1' } }),
    );

const downFetch = () => vi.fn().mockRejectedValue(new TypeError('Network request failed'));

describe('the operations dashboard cache', () => {
  it('serves the server and refreshes the cache while the network answers', async () => {
    const store = createMemoryStore();
    const reading = await readOpsSummary(
      clientWith(okFetch() as typeof fetch),
      store,
      () => new Date('2026-09-10T08:05:00.000Z'),
    );
    expect(reading.fromCache).toBe(false);
    expect(reading.summary).toEqual(SUMMARY);
    expect(reading.fetchedAt).toBe('2026-09-10T08:05:00.000Z');
    expect(await store.getItem('argaman.ops-summary.v1')).toContain('technicians_in_field');
  });

  it('answers from the phone, marked as cached with its hour, when the network is gone', async () => {
    const store = createMemoryStore();
    await readOpsSummary(
      clientWith(okFetch() as typeof fetch),
      store,
      () => new Date('2026-09-10T08:05:00.000Z'),
    );

    const offline = await readOpsSummary(clientWith(downFetch() as typeof fetch), store);
    expect(offline.fromCache).toBe(true);
    expect(offline.summary).toEqual(SUMMARY);
    expect(offline.fetchedAt).toBe('2026-09-10T08:05:00.000Z');
  });

  it('fails plainly when the network is gone and nothing was ever cached', async () => {
    const store = createMemoryStore();
    await expect(readOpsSummary(clientWith(downFetch() as typeof fetch), store)).rejects.toThrow();
  });

  it('never answers a refusal from the cache: a 403 is a 403', async () => {
    const store = createMemoryStore();
    await readOpsSummary(clientWith(okFetch() as typeof fetch), store);

    const refused = vi.fn().mockResolvedValue(
      jsonResponse(403, {
        success: false,
        error: { code: 'ROLE_NOT_PERMITTED', message: 'אין הרשאה.' },
        meta: { request_id: 'r2' },
      }),
    );
    await expect(readOpsSummary(clientWith(refused as typeof fetch), store)).rejects.toThrow();
  });

  it('wipes with the session', async () => {
    const store = createMemoryStore();
    await readOpsSummary(clientWith(okFetch() as typeof fetch), store);
    await clearOpsSummaryCache(store);
    expect(await store.getItem('argaman.ops-summary.v1')).toBeNull();
  });
});
