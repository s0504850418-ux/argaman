import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * `GET /me` once per render request.
 *
 * The staff layout, the template and the page each ask who is signed in, and
 * each ask used to be its own request to the API. They are now wrapped in
 * React's `cache`, which memoises for one server request and forgets — a
 * per-request memo, never a shared cache that could hand one caller another
 * caller's identity.
 *
 * Checked at the source rather than by calling the functions: the unit
 * harness has no `@/` alias and `next/headers` has no request scope outside
 * Next, so `lib/actor.ts` and `lib/supabase/server.ts` cannot be imported
 * here — the same reason `admin-proxy.test.ts` reads `proxy.ts` as text. What
 * the check holds is the shape that makes the memo per request: `cache` from
 * `react` around each function, and no module-level store beside it.
 */

const SRC = new URL('../../apps/admin-web/src/', import.meta.url);
const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, SRC)), 'utf8');

describe('the per-request memo', () => {
  it('resolves the actor through React cache', () => {
    const source = read('lib/actor.ts');
    expect(source).toMatch(/^import \{ cache \} from 'react';/m);
    expect(source).toMatch(/^export const currentActor = cache\(async \(\)/m);
  });

  it('builds the Supabase client and reads the access token through React cache', () => {
    const source = read('lib/supabase/server.ts');
    expect(source).toMatch(/^import \{ cache \} from 'react';/m);
    expect(source).toMatch(/^export const createSupabaseServerClient = cache\(async \(\)/m);
    expect(source).toMatch(/^export const currentAccessToken = cache\(async \(\)/m);
  });

  it('keeps nothing across requests: no module-level store and no Next data cache', () => {
    for (const file of ['lib/actor.ts', 'lib/supabase/server.ts']) {
      const source = read(file);
      expect(source, file).not.toMatch(/^(let|var) /m);
      expect(source, file).not.toMatch(/new Map\(|new WeakMap\(|unstable_cache|globalThis/);
    }
  });
});
