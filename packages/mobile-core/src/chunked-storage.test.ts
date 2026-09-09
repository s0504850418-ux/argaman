import { describe, expect, it } from 'vitest';

import {
  createChunkedStore,
  createMemoryStore,
  splitByUtf8Bytes,
  utf8Length,
} from './chunked-storage.ts';
import type { KeyValueStore } from './chunked-storage.ts';

/**
 * The session store is where a technician's ability to work at all is kept.
 * A silent failure here signs them out in the field, so the cases below are
 * mostly about what happens when something goes wrong rather than when it
 * goes right.
 */

/** A store that refuses anything over the limit, the way SecureStore does. */
function limitedStore(limitBytes: number): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => Promise.resolve(map.get(key) ?? null),
    setItem: (key, value) => {
      if (utf8Length(value) > limitBytes) {
        return Promise.reject(new Error(`value for ${key} exceeds ${String(limitBytes)} bytes`));
      }
      map.set(key, value);
      return Promise.resolve();
    },
    removeItem: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

describe('splitByUtf8Bytes', () => {
  it('measures in bytes, not characters', () => {
    // Each Hebrew letter is two bytes in UTF-8, so four letters fill an
    // eight-byte chunk exactly.
    const parts = splitByUtf8Bytes('אבגדהוזח', 8);
    expect(parts).toEqual(['אבגד', 'הוזח']);
  });

  it('never cuts a multi-byte character in half', () => {
    const parts = splitByUtf8Bytes('אאא', 4);
    expect(parts).toEqual(['אא', 'א']);
    expect(parts.every((part) => utf8Length(part) <= 4)).toBe(true);
  });

  it('keeps astral characters whole', () => {
    const parts = splitByUtf8Bytes('😀😀', 4);
    expect(parts).toEqual(['😀', '😀']);
  });

  it('returns one empty part for an empty value rather than nothing', () => {
    expect(splitByUtf8Bytes('', 16)).toEqual(['']);
  });

  it('refuses a limit no character could fit instead of looping forever', () => {
    expect(() => splitByUtf8Bytes('א', 1)).toThrow(RangeError);
  });
});

describe('createChunkedStore', () => {
  it('round-trips a value larger than the underlying limit', async () => {
    const inner = limitedStore(16);
    const store = createChunkedStore(inner, 16);
    const session = JSON.stringify({ access_token: 'a'.repeat(200), user: { name: 'דנה' } });

    await store.setItem('session', session);

    expect(await store.getItem('session')).toBe(session);
  });

  it('writes a small value plainly, so the common case stays one key', async () => {
    const inner = limitedStore(64);
    const store = createChunkedStore(inner, 64);

    await store.setItem('session', 'short');

    expect(inner.map.get('session')).toBe('short');
    expect([...inner.map.keys()]).toEqual(['session']);
  });

  it('leaves no orphaned chunks when a value shrinks below the limit', async () => {
    const inner = limitedStore(16);
    const store = createChunkedStore(inner, 16);

    await store.setItem('session', 'x'.repeat(100));
    await store.setItem('session', 'small');

    expect(await store.getItem('session')).toBe('small');
    expect([...inner.map.keys()]).toEqual(['session']);
  });

  it('leaves no stale plain value when a value grows past the limit', async () => {
    const inner = limitedStore(16);
    const store = createChunkedStore(inner, 16);

    await store.setItem('session', 'small');
    const grown = 'y'.repeat(100);
    await store.setItem('session', grown);

    expect(await store.getItem('session')).toBe(grown);
    expect(inner.map.has('session')).toBe(false);
  });

  it('removes every chunk and the manifest', async () => {
    const inner = limitedStore(16);
    const store = createChunkedStore(inner, 16);

    await store.setItem('session', 'z'.repeat(100));
    await store.removeItem('session');

    expect(await store.getItem('session')).toBeNull();
    expect(inner.map.size).toBe(0);
  });

  it('returns null rather than a truncated value when a chunk went missing', async () => {
    const inner = limitedStore(16);
    const store = createChunkedStore(inner, 16);

    await store.setItem('session', 'w'.repeat(100));
    // Simulates a partially wiped keychain — half a session is not a session.
    await inner.removeItem('session.__chunk.1');

    expect(await store.getItem('session')).toBeNull();
  });

  it('treats a corrupt manifest as no value at all', async () => {
    const inner = limitedStore(64);
    const store = createChunkedStore(inner, 64);

    await inner.setItem('session.__chunks', 'not-a-number');

    expect(await store.getItem('session')).toBeNull();
  });

  it('never hands the underlying store more than it accepts', async () => {
    const inner = limitedStore(32);
    const store = createChunkedStore(inner, 32);

    // The limited store rejects an oversized write, so this resolving at all
    // is the assertion: every chunk was inside the limit.
    await store.setItem('session', 'שלום '.repeat(200));

    expect(await store.getItem('session')).toBe('שלום '.repeat(200));
  });

  it('reports an absent key as null', async () => {
    const store = createChunkedStore(createMemoryStore(), 16);
    expect(await store.getItem('nothing')).toBeNull();
  });
});
