import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { corsHeadersFor, parseAllowedOrigins } from './cors.ts';

/**
 * QA low finding 1: the function sent `Access-Control-Allow-Origin: *` whenever
 * ALLOWED_ORIGIN was unset — which on Staging and Production it was.
 */

describe('which origins ALLOWED_ORIGIN names', () => {
  it('is nobody when it is unset or empty', () => {
    expect(parseAllowedOrigins(undefined)).toEqual([]);
    expect(parseAllowedOrigins(null)).toEqual([]);
    expect(parseAllowedOrigins('')).toEqual([]);
  });

  it('never accepts a wildcard, a path, or something that is not an origin', () => {
    expect(
      parseAllowedOrigins(
        '*, https://app.example.com/path, ftp://files.example.com, not a url, https://user:pw@x.example.com',
      ),
    ).toEqual([]);
  });

  it('keeps each exact origin once, in order', () => {
    expect(
      parseAllowedOrigins(' https://a.example.com ,http://127.0.0.1:3000,https://a.example.com'),
    ).toEqual(['https://a.example.com', 'http://127.0.0.1:3000']);
  });
});

describe('the headers a response carries', () => {
  const allowed = ['https://app.example.com'];

  it('lets a listed origin read the response, naming that origin and no other', () => {
    expect(corsHeadersFor('https://app.example.com', allowed)).toMatchObject({
      'Access-Control-Allow-Origin': 'https://app.example.com',
      Vary: 'Origin',
    });
  });

  it('lets no other page read it: no Allow-Origin at all', () => {
    for (const origin of ['https://evil.example.com', 'null', 'https://app.example.com.evil.com']) {
      expect(corsHeadersFor(origin, allowed)).not.toHaveProperty('Access-Control-Allow-Origin');
    }
    expect(corsHeadersFor('https://anything.example.com', [])).not.toHaveProperty(
      'Access-Control-Allow-Origin',
    );
  });

  it('changes nothing for a caller that sends no Origin: the web server and the mobile app', () => {
    const headers = corsHeadersFor(null, allowed);
    expect(headers).not.toHaveProperty('Access-Control-Allow-Origin');
    expect(headers['Access-Control-Expose-Headers']).toBe('Retry-After');
  });
});

describe('the Edge Function', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../../../supabase/functions/api/index.ts', import.meta.url)),
    'utf8',
  );

  it('uses these rules and has no wildcard left', () => {
    expect(source).toContain("parseAllowedOrigins(Deno.env.get('ALLOWED_ORIGIN'))");
    expect(source).toContain("corsHeadersFor(request.headers.get('Origin'), ALLOWED_ORIGINS)");
    expect(source).not.toMatch(/Access-Control-Allow-Origin['"]?\s*:/);
    expect(source).not.toMatch(/\?\?\s*'\*'/);
  });
});
