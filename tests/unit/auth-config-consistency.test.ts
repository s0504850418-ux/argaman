import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * QA low finding 4: `supabase/config.toml` set the access token to 1800 seconds
 * while the Staging runbook told the owner to set 3600 — Supabase's default,
 * which is not the shortened lifetime PRE_IMPLEMENTATION_CHECKLIST.md §8 asks
 * for. The local stack and the hosted projects must be configured alike, so
 * the documents are held to the file.
 */

function read(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

describe('the access token lifetime', () => {
  const configured = Number(/^jwt_expiry = (\d+)$/m.exec(read('supabase/config.toml'))?.[1]);

  it('is shortened below Supabase’s one-hour default', () => {
    expect(configured).toBeGreaterThan(0);
    expect(configured).toBeLessThan(3600);
  });

  it.each(['docs/STAGING_RUNBOOK.md', 'docs/STAGING_SETUP.md'])(
    'is the value %s tells the owner to set',
    (doc) => {
      const row = read(doc)
        .split('\n')
        .find((line) => line.includes('Access token expiry'));
      expect(row, doc).toBeDefined();
      const first = /\|\s*Auth → Sessions → Access token expiry\s*\|\s*(\d+)/.exec(row!)?.[1];
      expect(Number(first), doc).toBe(configured);
    },
  );
});
