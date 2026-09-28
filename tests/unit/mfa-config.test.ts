import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The local stack's second-factor settings, pinned (Doc 2 §19.2).
 *
 * The API holds management to a verified TOTP factor
 * (packages/server-core/src/mfa.ts), and the web and phone screens enrol and
 * answer one through Supabase Auth. If enrolment or verification were
 * switched off in `supabase/config.toml`, the screens would fail at their
 * first call and an owner with a factor could not sign in at all. And the
 * gate counts TOTP factors only, so a second kind of factor switched on here
 * without the gate learning about it would be a factor the API ignores.
 *
 * The hosted projects keep these in their dashboards (Auth → Multi-Factor);
 * Supabase enables TOTP by default, and STAGING_RUNBOOK.md says to leave it.
 */

const CONFIG = readFileSync(
  fileURLToPath(new URL('../../supabase/config.toml', import.meta.url)),
  'utf8',
);

/** The `key = value` lines of one `[section]`, without comments. */
function section(name: string): Record<string, string> {
  const lines = CONFIG.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `[${name}]`);
  if (start < 0) return {};
  const values: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[')) break;
    const match = /^([a-z_]+)\s*=\s*(.+)$/.exec(trimmed);
    if (match !== null) values[match[1]!] = match[2]!.trim();
  }
  return values;
}

describe('supabase/config.toml, second factor', () => {
  it('lets a person enrol a TOTP factor and verify it', () => {
    const totp = section('auth.mfa.totp');
    expect(totp['enroll_enabled']).toBe('true');
    expect(totp['verify_enabled']).toBe('true');
  });

  it('has the MFA section at all', () => {
    expect(Number(section('auth.mfa')['max_enrolled_factors'])).toBeGreaterThan(0);
  });

  it('switches on no other kind of factor the gate would not count', () => {
    for (const kind of ['auth.mfa.phone', 'auth.mfa.web_authn']) {
      const values = section(kind);
      expect(values['enroll_enabled'] ?? 'false', kind).toBe('false');
      expect(values['verify_enabled'] ?? 'false', kind).toBe('false');
    }
  });
});
