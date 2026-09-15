import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * QA low finding 5: Next 16 deprecates `middleware.ts` for `proxy.ts`. The
 * build now reports "Proxy (Middleware)" with no deprecation warning. These
 * checks keep the file convention and the parts of it that matter: the session
 * refresh, the redirect for a caller with no session, and the public account
 * link pages.
 */

const SRC = new URL('../../apps/admin-web/src/', import.meta.url);

describe('the request proxy', () => {
  it('uses the proxy convention and not the deprecated middleware one', () => {
    expect(existsSync(fileURLToPath(new URL('proxy.ts', SRC)))).toBe(true);
    expect(existsSync(fileURLToPath(new URL('middleware.ts', SRC)))).toBe(false);
  });

  it('refreshes the session, redirects a caller with none, and leaves public paths open', () => {
    const source = readFileSync(fileURLToPath(new URL('proxy.ts', SRC)), 'utf8');
    expect(source).toMatch(/export async function proxy\(request: NextRequest\)/);
    expect(source).toContain('await supabase.auth.getUser()');
    expect(source).toContain('if (data.user === null && !isPublicPath(request.nextUrl.pathname))');
    expect(source).toContain("url.pathname = '/login'");
    expect(source).toMatch(/export const config = \{\s*matcher:/);
    // A proxy always runs on Node.js; a runtime export would fail the build.
    expect(source).not.toMatch(/export const runtime/);
  });
});
