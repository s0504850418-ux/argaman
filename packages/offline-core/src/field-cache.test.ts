import { describe, expect, it } from 'vitest';

import { ApiClient, ApiClientError } from '@argaman/api-client';
import type { DayVisit, TechnicianDay } from '@argaman/api-client';

import {
  NotOnThisPhoneError,
  prefetchWindowDetails,
  queuedStatusFor,
  readThrough,
  recordKey,
  ticketFromDays,
  visitFromDays,
  withQueuedDay,
  withQueuedTicket,
  withQueuedVisit,
} from './field-cache.ts';
import { createMemoryStore } from './memory-store.ts';
import type { QueuedChange } from './types.ts';

/**
 * What a field screen shows with no signal (owner instruction, round 2a item
 * 0, 2026-09-29): the kept copy, the copy inside a cached day, and what the
 * phone did on top of either.
 */

const NOW = new Date('2026-10-05T08:00:00Z');
const now = () => NOW;
const offline = () => Promise.reject(new ApiClientError('NETWORK_ERROR', 'no signal'));

function dayVisit(overrides: Partial<DayVisit> = {}): DayVisit {
  return {
    id: 'v1',
    site_id: 's1',
    site_name: 'סניף ראשי',
    site_address: 'הדגן 3',
    scheduled_date: '2026-10-05',
    scheduled_start_time: '08:00:00',
    planned_duration_minutes: 120,
    status: 'scheduled',
    version: 1,
    actual_start_at: null,
    actual_end_at: null,
    tickets: [
      {
        id: 't1',
        title: 'נזילה',
        description: 'מתחת לכיור',
        status: 'assigned_to_visit',
        priority: 'normal',
        version: 3,
        has_after_photo: false,
      },
    ],
    ...overrides,
  };
}

function queued(overrides: Partial<QueuedChange>): QueuedChange {
  return {
    id: overrides.id ?? 'c1',
    entity: 'visit',
    entityId: 'v1',
    operation: { kind: 'visit_status', status: 'in_progress' },
    localBaseVersion: 1,
    clientChangeId: 'k1',
    clientTimestamp: NOW.toISOString(),
    sequence: 1,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    ...overrides,
  };
}

async function storeWithDay(day: TechnicianDay) {
  const store = createMemoryStore();
  await store.putDay({
    date: day.date,
    payload: day,
    fetchedAt: NOW.toISOString(),
    fullySyncedAt: null,
  });
  return store;
}

describe('readThrough', () => {
  it('keeps every answer read with a signal', async () => {
    const store = createMemoryStore();
    const read = await readThrough({
      store,
      key: 'visit:v1',
      online: true,
      fetch: () => Promise.resolve({ id: 'v1' }),
      now,
    });
    expect(read).toEqual({ data: { id: 'v1' }, source: 'server', fetchedAt: null });
    expect((await store.getRecord('visit:v1'))?.payload).toEqual({ id: 'v1' });
  });

  it('answers from the phone when the listener says there is no signal, without asking the server', async () => {
    const store = createMemoryStore();
    await store.putRecord({ key: 'k', payload: 'kept', fetchedAt: '2026-10-05T07:00:00.000Z' });
    let asked = false;
    const read = await readThrough({
      store,
      key: 'k',
      online: false,
      fetch: () => {
        asked = true;
        return Promise.resolve('fresh');
      },
      now,
    });
    expect(asked).toBe(false);
    expect(read).toEqual({ data: 'kept', source: 'cache', fetchedAt: '2026-10-05T07:00:00.000Z' });
  });

  it('answers from the phone when a request fails for want of a signal', async () => {
    const store = createMemoryStore();
    await store.putRecord({ key: 'k', payload: 'kept', fetchedAt: NOW.toISOString() });
    const read = await readThrough({ store, key: 'k', online: true, fetch: offline, now });
    expect(read.source).toBe('cache');
  });

  it("shows the server's refusal as it is, and never the phone's copy instead", async () => {
    const store = createMemoryStore();
    await store.putRecord({ key: 'k', payload: 'kept', fetchedAt: NOW.toISOString() });
    await expect(
      readThrough({
        store,
        key: 'k',
        online: true,
        fetch: () => Promise.reject(new ApiClientError('NOT_FOUND', 'לא נמצא')),
        now,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('falls back to the cached day, and says so in words about the phone when nothing is there', async () => {
    const store = createMemoryStore();
    const fromDay = await readThrough({
      store,
      key: 'k',
      online: false,
      fetch: offline,
      fromDays: () => Promise.resolve('from the day'),
      now,
    });
    expect(fromDay).toEqual({ data: 'from the day', source: 'day', fetchedAt: null });

    await expect(
      readThrough({ store, key: 'missing', online: false, fetch: offline, now }),
    ).rejects.toBeInstanceOf(NotOnThisPhoneError);
  });
});

describe('the copy inside a cached day', () => {
  it('rebuilds the visit and its tickets', async () => {
    const store = await storeWithDay({ date: '2026-10-05', visits: [dayVisit()] });
    const visit = await visitFromDays(store, 'v1');
    expect(visit).toMatchObject({ id: 'v1', site_name: 'סניף ראשי', all_tickets_terminal: false });
    const ticket = await ticketFromDays(store, 't1');
    expect(ticket).toMatchObject({
      ticket: { id: 't1', visit_id: 'v1', version: 3, visit_scheduled_date: '2026-10-05' },
      attachments: [],
      afterPhotoOnServer: false,
    });
    expect(await visitFromDays(store, 'other')).toBeNull();
  });
});

describe('what the phone did and has not sent yet', () => {
  it('lays queued statuses over the visit and its tickets, and recounts the tickets', async () => {
    const store = await storeWithDay({ date: '2026-10-05', visits: [dayVisit()] });
    const visit = (await visitFromDays(store, 'v1'))!;
    const changes = [
      queued({ id: 'c1', sequence: 1 }),
      queued({
        id: 'c2',
        sequence: 2,
        entity: 'ticket',
        entityId: 't1',
        operation: { kind: 'ticket_status', status: 'done', incomplete_reason: null, note: null },
      }),
    ];
    const shown = withQueuedVisit(visit, changes);
    expect(shown.status).toBe('in_progress');
    expect(shown.tickets[0]?.status).toBe('done');
    expect(shown.all_tickets_terminal).toBe(true);

    const day = withQueuedDay({ date: '2026-10-05', visits: [dayVisit()] }, changes);
    expect(day.visits[0]?.status).toBe('in_progress');

    const ticket = withQueuedTicket((await ticketFromDays(store, 't1'))!, changes);
    expect(ticket.ticket.status).toBe('done');
  });

  it('takes the latest queued status, and never a refused one', () => {
    const changes = [
      queued({ id: 'a', sequence: 1 }),
      queued({ id: 'b', sequence: 2, operation: { kind: 'visit_status', status: 'completed' } }),
    ];
    expect(queuedStatusFor(changes, 'visit', 'v1')).toBe('completed');
    expect(queuedStatusFor([queued({ status: 'failed' })], 'visit', 'v1')).toBeNull();
    expect(queuedStatusFor(changes, 'visit', 'v2')).toBeNull();
  });
});

describe('prefetchWindowDetails', () => {
  function fakeApi(online: () => boolean, counts: Map<string, number>) {
    const fetchStub: typeof fetch = (input) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      const path = url.pathname.replace(/^\/api\/v1/, '');
      counts.set(path, (counts.get(path) ?? 0) + 1);
      if (!online()) return Promise.reject(new TypeError('Network request failed'));
      const data: unknown =
        path === '/checklist-templates'
          ? { items: [] }
          : path === '/maintenance-catalog'
            ? { tiers: [] }
            : path.endsWith('/checklists')
              ? { items: [] }
              : path.endsWith('/attachments')
                ? { items: [] }
                : path.startsWith('/visits/')
                  ? { ...dayVisit(), all_tickets_terminal: false }
                  : { id: 't1', status: 'assigned_to_visit' };
      return Promise.resolve(
        new Response(JSON.stringify({ success: true, data, meta: { request_id: 'r' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };
    return new ApiClient({
      baseUrl: 'http://api.test/api/v1',
      getAccessToken: () => 't',
      fetch: fetchStub,
    });
  }

  it('keeps each visit, its checklists, its tickets with attachments, the templates and the catalog', async () => {
    const store = await storeWithDay({
      date: '2026-10-05',
      visits: [dayVisit(), dayVisit({ id: 'v2', status: 'cancelled', tickets: [] })],
    });
    const counts = new Map<string, number>();
    const report = await prefetchWindowDetails({ store, api: fakeApi(() => true, counts), now });
    expect(report).toEqual({ visits: 1, tickets: 1, checklists: 1, failed: 0, interrupted: false });
    for (const key of [
      recordKey.visit('v1'),
      recordKey.ticket('t1'),
      recordKey.checklists('v1'),
      recordKey.checklistTemplates(),
      recordKey.maintenanceCatalog(),
    ]) {
      expect(await store.getRecord(key), key).not.toBeNull();
    }
    // A cancelled visit leads nowhere worth carrying into a basement.
    expect(await store.getRecord(recordKey.visit('v2'))).toBeNull();
  });

  it('does not read again what is still fresh, unless forced', async () => {
    const store = await storeWithDay({ date: '2026-10-05', visits: [dayVisit()] });
    const counts = new Map<string, number>();
    const api = fakeApi(() => true, counts);
    await prefetchWindowDetails({ store, api, now });
    await prefetchWindowDetails({ store, api, now });
    expect(counts.get('/visits/v1')).toBe(1);
    await prefetchWindowDetails({ store, api, now, force: true });
    expect(counts.get('/visits/v1')).toBe(2);
  });

  it('stops at the first sign the signal went, keeping what it read', async () => {
    const store = await storeWithDay({ date: '2026-10-05', visits: [dayVisit()] });
    const counts = new Map<string, number>();
    const report = await prefetchWindowDetails({ store, api: fakeApi(() => false, counts), now });
    expect(report.interrupted).toBe(true);
    expect([...counts.values()].reduce((sum, count) => sum + count, 0)).toBe(1);
  });
});
