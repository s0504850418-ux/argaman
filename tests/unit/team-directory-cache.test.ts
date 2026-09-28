import { describe, expect, it, vi } from 'vitest';

import { ApiClient } from '@argaman/api-client';
import type { TeamDirectoryEntry } from '@argaman/api-client';

import { createMemoryStore } from '../../packages/mobile-core/src/chunked-storage.ts';
import {
  clearTeamDirectoryCache,
  readTeamDirectory,
} from '../../apps/mobile-app/src/lib/team-directory.ts';

/**
 * The team directory works with no signal (owner instruction, 2026-09-28,
 * items 12ב and 13): the server's answer is kept on the phone, and when the
 * network fails the phone's copy stands in — marked as such. A failure that
 * is not the network is a failure, never quietly answered from the cache.
 */

const ROWS: TeamDirectoryEntry[] = [
  { name: 'עמי כהן', role: 'owner_admin', phone: '050-000-0001' },
  { name: 'דוד לוי', role: 'technician', phone: '050-000-0002' },
];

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
      jsonResponse(200, { success: true, data: { items: ROWS }, meta: { request_id: 'r1' } }),
    );

const downFetch = () => vi.fn().mockRejectedValue(new TypeError('Network request failed'));

describe('the team directory cache', () => {
  it('serves the server and refreshes the cache while the network answers', async () => {
    const store = createMemoryStore();
    const reading = await readTeamDirectory(clientWith(okFetch() as typeof fetch), store);
    expect(reading.fromCache).toBe(false);
    expect(reading.entries).toEqual(ROWS);
    expect(await store.getItem('argaman.team-directory.v1')).toContain('דוד לוי');
  });

  it('answers from the phone, marked as cached, when the network is gone', async () => {
    const store = createMemoryStore();
    await readTeamDirectory(clientWith(okFetch() as typeof fetch), store);

    const offline = await readTeamDirectory(clientWith(downFetch() as typeof fetch), store);
    expect(offline.fromCache).toBe(true);
    expect(offline.entries).toEqual(ROWS);
  });

  it('fails plainly when the network is gone and nothing was ever cached', async () => {
    const store = createMemoryStore();
    await expect(
      readTeamDirectory(clientWith(downFetch() as typeof fetch), store),
    ).rejects.toThrow();
  });

  it('never answers a refusal from the cache: a 403 is a 403', async () => {
    const store = createMemoryStore();
    await readTeamDirectory(clientWith(okFetch() as typeof fetch), store);

    const refused = vi.fn().mockResolvedValue(
      jsonResponse(403, {
        success: false,
        error: { code: 'ROLE_NOT_PERMITTED', message: 'אין הרשאה.' },
        meta: { request_id: 'r2' },
      }),
    );
    await expect(readTeamDirectory(clientWith(refused as typeof fetch), store)).rejects.toThrow();
  });

  it('wipes with the session', async () => {
    const store = createMemoryStore();
    await readTeamDirectory(clientWith(okFetch() as typeof fetch), store);
    await clearTeamDirectoryCache(store);
    expect(await store.getItem('argaman.team-directory.v1')).toBeNull();
  });
});
