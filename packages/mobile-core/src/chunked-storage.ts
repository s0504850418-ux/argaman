/**
 * Splitting a value across several keys so it fits a size-limited store.
 *
 * Expo SecureStore is backed by the iOS keychain and Android EncryptedSharedPreferences,
 * and warns above 2048 bytes per value. A Supabase session is a JSON document
 * carrying an access token, a refresh token and the user record, and routinely
 * exceeds that. A session that silently fails to persist logs the technician
 * out somewhere with no signal, which is the worst possible place for it, so
 * the size limit is handled rather than hoped away.
 *
 * Deliberately free of every Expo and React Native import: the interesting
 * behaviour is the chunking, and keeping it pure is what lets it be tested for
 * real instead of against a mock of the keychain.
 */

export interface KeyValueStore {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

/**
 * Bytes per chunk. Comfortably under SecureStore's 2048-byte warning
 * threshold, with room for the key overhead the platform adds around the
 * value.
 */
export const DEFAULT_CHUNK_BYTES = 1536;

/** Where the chunk count lives. A suffix a Supabase storage key never uses. */
const MANIFEST_SUFFIX = '.__chunks';
const chunkKey = (key: string, index: number): string => `${key}.__chunk.${String(index)}`;

const encoder = new TextEncoder();

/**
 * Splits on code-point boundaries, never inside one.
 *
 * The value is JSON, so it can hold Hebrew — a customer name, a site name —
 * and cutting a multi-byte character in half would corrupt the whole session
 * rather than one field.
 */
export function splitByUtf8Bytes(value: string, limit: number): string[] {
  if (limit <= 0) throw new RangeError('chunk limit must be positive');

  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const character of value) {
    const size = encoder.encode(character).length;
    if (size > limit) {
      throw new RangeError('a single character does not fit the chunk limit');
    }
    if (currentBytes + size > limit) {
      parts.push(current);
      current = '';
      currentBytes = 0;
    }
    current += character;
    currentBytes += size;
  }

  if (current !== '' || parts.length === 0) parts.push(current);
  return parts;
}

export function utf8Length(value: string): number {
  return encoder.encode(value).length;
}

/**
 * Wraps a store so values larger than the limit are transparently split.
 *
 * Two representations exist and exactly one is ever present for a given key:
 * a plain value under the key itself, or a manifest plus numbered chunks. A
 * write clears the other one first, so a value that shrinks below the limit
 * cannot leave orphaned chunks behind that a later read would prefer.
 *
 * A read that finds a manifest but a missing chunk returns null rather than a
 * truncated string. Half a session is not a session; returning null makes the
 * app ask for a sign-in, which is recoverable, instead of handing Supabase a
 * malformed token it will fail on later and less clearly.
 */
export function createChunkedStore(
  inner: KeyValueStore,
  chunkBytes: number = DEFAULT_CHUNK_BYTES,
): KeyValueStore {
  const readManifest = async (key: string): Promise<number | null> => {
    const raw = await inner.getItem(`${key}${MANIFEST_SUFFIX}`);
    if (raw === null) return null;
    const count = Number.parseInt(raw, 10);
    return Number.isInteger(count) && count > 0 ? count : null;
  };

  const clearChunks = async (key: string): Promise<void> => {
    const count = await readManifest(key);
    if (count === null) return;
    for (let index = 0; index < count; index += 1) {
      await inner.removeItem(chunkKey(key, index));
    }
    await inner.removeItem(`${key}${MANIFEST_SUFFIX}`);
  };

  return {
    getItem: async (key) => {
      const plain = await inner.getItem(key);
      if (plain !== null) return plain;

      const count = await readManifest(key);
      if (count === null) return null;

      let value = '';
      for (let index = 0; index < count; index += 1) {
        const part = await inner.getItem(chunkKey(key, index));
        if (part === null) return null;
        value += part;
      }
      return value;
    },

    setItem: async (key, value) => {
      if (utf8Length(value) <= chunkBytes) {
        await clearChunks(key);
        await inner.setItem(key, value);
        return;
      }

      // The plain key goes first, so a crash mid-write cannot leave a stale
      // short value that a read would return in preference to the chunks.
      await inner.removeItem(key);
      await clearChunks(key);

      const parts = splitByUtf8Bytes(value, chunkBytes);
      for (const [index, part] of parts.entries()) {
        await inner.setItem(chunkKey(key, index), part);
      }
      // Written last: the manifest's presence is the promise that every chunk
      // it counts is already there.
      await inner.setItem(`${key}${MANIFEST_SUFFIX}`, String(parts.length));
    },

    removeItem: async (key) => {
      await clearChunks(key);
      await inner.removeItem(key);
    },
  };
}

/** An in-memory store. Used as the fallback when the device store is unusable. */
export function createMemoryStore(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    getItem: (key) => Promise.resolve(map.get(key) ?? null),
    setItem: (key, value) => {
      map.set(key, value);
      return Promise.resolve();
    },
    removeItem: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}
