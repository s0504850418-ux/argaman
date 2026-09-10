import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { allRoutes } from '@argaman/server-core';
import { API_ERROR_CODES } from '@argaman/shared-types';

/**
 * The `/api/v1` promise, enforced rather than only written down.
 *
 * `API_CONTRACTS.md` section 7 is short and absolute: inside `v1`, additive
 * changes only. A new optional field or a new endpoint is safe; removing or
 * renaming anything requires `/api/v2`, with `v1` kept working until the field
 * has adopted the newer client. `PRE_IMPLEMENTATION_CHECKLIST.md` section 5
 * says the same about migrations and ties it to a mobile release gate.
 *
 * The reason it needs enforcing rather than remembering: the clients that
 * break are the ones nobody can update. An Admin web deploy replaces its own
 * front end in one step, but a technician's phone runs whatever version it
 * last downloaded, on a schedule set by an app store and by whether that
 * technician has opened the store this month. A route renamed on a Tuesday
 * takes those installs out of service until each one updates.
 *
 * So the surface is a committed fixture. A pull request that adds an endpoint
 * or a code adds a line to it and passes; one that removes or renames anything
 * fails here, and the failure names the v2 process rather than inviting the
 * fixture to be edited into agreement.
 */

interface Surface {
  routes: string[];
  error_codes: string[];
}

const SURFACE_PATH = fileURLToPath(new URL('../fixtures/api-v1-surface.json', import.meta.url));
const frozen = JSON.parse(readFileSync(SURFACE_PATH, 'utf8')) as Surface;

const current = {
  routes: allRoutes.map((route) => `${route.method} ${route.pattern}`).sort(),
  codes: (Object.values(API_ERROR_CODES) as string[]).sort(),
};

const BREAKING_CHANGE_NOTICE =
  'Removing or renaming this is a breaking change to /api/v1. ' +
  'API_CONTRACTS.md §7 requires a new /api/v2 path, with v1 kept working until the ' +
  'minimum supported mobile version has adopted the new client — see docs/RELEASE.md. ' +
  'Do not edit tests/fixtures/api-v1-surface.json to make this pass.';

describe('the shipped v1 surface', () => {
  it('still serves every route it has ever served', () => {
    const missing = frozen.routes.filter((route) => !current.routes.includes(route));

    expect(missing, BREAKING_CHANGE_NOTICE).toEqual([]);
  });

  it('still answers with every error code it has ever answered with', () => {
    // Codes are the one thing clients are told to branch on, so a removed code
    // is a client that silently stops handling a case it used to handle.
    const missing = frozen.error_codes.filter((code) => !current.codes.includes(code));

    expect(missing, BREAKING_CHANGE_NOTICE).toEqual([]);
  });

  it('accepts additions, which is the whole point of the rule', () => {
    // Stated as a test so the intent is not mistaken for "the surface is
    // frozen". Adding an endpoint or a code is safe and expected; the fixture
    // is updated in the same commit that adds it.
    const added = current.routes.filter((route) => !frozen.routes.includes(route));

    for (const route of added) {
      expect(route).toMatch(/^(GET|POST|PATCH|DELETE) \//);
    }
  });

  it('keeps every route under a versioned path', () => {
    // The prefix is stripped before the router sees a request, so what is
    // checked here is that no pattern tries to reintroduce one of its own or
    // to escape the version.
    for (const route of current.routes) {
      expect(route).not.toContain('/api/');
      expect(route).not.toContain('/v2/');
    }
  });
});

describe('the meaning of a code, which never changes once shipped', () => {
  it('keeps the codes clients branch on spelled exactly as they shipped', () => {
    // A rename is indistinguishable from a removal to an installed app: it
    // stops recognising the code and falls through to its generic handler.
    for (const code of frozen.error_codes) {
      expect(current.codes, `${code} is gone or renamed. ${BREAKING_CHANGE_NOTICE}`).toContain(
        code,
      );
    }
  });

  it('has no code whose value disagrees with its name', () => {
    // The map is `{ NAME: 'NAME' }` by construction. A pair that drifted apart
    // would let one half be renamed while the other kept working.
    for (const [name, value] of Object.entries(API_ERROR_CODES)) {
      expect(value).toBe(name);
    }
  });
});
