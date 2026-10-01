import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Display mode — "הצגה כ…" (finding 20, owner approval 2026-10-01): the
 * server mechanism, the forged-header refusal, the audit trail and the
 * production write gate are integration facts (impersonation.test.ts).
 * Here the clients are held to the shape the owner asked for: the entry on
 * the profile, the constant mark on every screen with its one-press way
 * back, the one header every request carries, and the phone's offline layer
 * asleep for as long as a mask is on.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');

describe('display mode is wired where the owner will look', () => {
  it('the phone: the strip rides the one header, the entry sits in the profile, offline sleeps', () => {
    const header = read('apps/mobile-app/src/components/app-header.tsx');
    expect(header).toContain('DisplayModeStrip');
    expect(header).toContain('חזרה לבעלים');
    expect(header).toContain('מצב הצגה');

    const profile = read('apps/mobile-app/src/components/profile-screen.tsx');
    expect(profile).toContain('הצגה כ…');
    expect(profile).toContain('startDisplayAs');

    const offline = read('apps/mobile-app/src/lib/offline.tsx');
    expect(offline).toContain('displayAs === null');

    const session = read('packages/mobile-core/src/session.tsx');
    expect(session).toContain('X-Display-As');
  });

  it('the web: the bar rides the root layout, the entry sits in the profile, the cookie feeds the header', () => {
    expect(read('apps/admin-web/src/app/layout.tsx')).toContain('DisplayModeBar');

    const bar = read('apps/admin-web/src/components/display-mode-bar.tsx');
    expect(bar).toContain('חזרה לבעלים');
    expect(bar).toContain('מצב הצגה');

    expect(read('apps/admin-web/src/app/(app)/profile/page.tsx')).toContain('הצגה כ…');
    expect(read('apps/admin-web/src/lib/api.ts')).toContain('X-Display-As');
  });
});
