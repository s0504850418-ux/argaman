import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The three health endpoints live in the Edge Function, outside the router,
 * so neither `allRoutes` nor the permission matrix sees them
 * (tests/permissions/api-route-matrix.test.ts reads the router). Their access
 * rules are held here, on the source, the way `cors.test.ts` holds the
 * function's CORS rules:
 *
 *   * `/health` is public and touches nothing;
 *   * `/ready` needs a platform or jobs key;
 *   * `/health/deep` needs the monitor key (or those), and is checked before
 *     the report is built — the report is counts and job names, but it is a
 *     map of the deployment's health and not for anybody who asks.
 *
 * What the report contains is proven against a database in
 * tests/integration/health.test.ts.
 */

const source = readFileSync(
  fileURLToPath(new URL('../../supabase/functions/api/index.ts', import.meta.url)),
  'utf8',
);

/** The body of `if (path === '<path>') { ... }`, up to its closing brace. */
function handlerOf(test: string): string {
  const start = source.indexOf(`if (path === ${test}) {`);
  expect(start, test).toBeGreaterThan(-1);
  const end = source.indexOf('\n  }\n', start);
  return source.slice(start, end);
}

describe('the Edge Function health endpoints', () => {
  it('answers /health without a key and without the database', () => {
    const handler = handlerOf("'/health'");
    expect(handler).not.toMatch(/isScheduler|isMonitor|database\.|deepHealth/);
  });

  it('keeps /ready behind the platform and jobs keys', () => {
    const handler = handlerOf("'/ready'");
    expect(handler).toMatch(/if \(!\(await isScheduler\(request\)\)\) return notPermitted\(\);/);
  });

  it('checks the monitor key before it builds the deep report', () => {
    const handler = handlerOf('HEALTH_DEEP_PATH');
    const gate = handler.indexOf('if (!(await isMonitor(request))) return notPermitted();');
    expect(gate).toBeGreaterThan(-1);
    // Neither the cache nor the report is reached before the gate.
    expect(handler.indexOf('deepHealthCache')).toBeGreaterThan(gate);
    expect(handler.indexOf('deepHealth(')).toBeGreaterThan(gate);
    expect(source).toContain("const HEALTH_DEEP_PATH = '/health/deep';");
  });

  it('reads the monitor key from Vault by name, and otherwise asks what /ready asks', () => {
    const start = source.indexOf('async function isMonitor(');
    const body = source.slice(start, source.indexOf('\n}\n', start));
    expect(body).toContain('monitorKeyFromVault()');
    expect(body).toContain('sameSecret(bearer, key)');
    expect(body).toMatch(/return isScheduler\(request\);\s*$/);
    expect(source).toContain(
      "select decrypted_secret from vault.decrypted_secrets where name = 'argaman_monitor_key'",
    );
  });
});
