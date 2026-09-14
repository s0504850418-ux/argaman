import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SIGN_OUT_SCOPE } from '@argaman/shared-types';

import { restoreSession, signOutOfDevice } from '../../packages/mobile-core/src/auth-restore.ts';
import {
  createChunkedStore,
  createMemoryStore,
} from '../../packages/mobile-core/src/chunked-storage.ts';
import type { KeyValueStore } from '../../packages/mobile-core/src/chunked-storage.ts';
import { FAKE_STORAGE_KEY, FakeGoTrue, appSupabaseClient } from '../helpers/fake-gotrue.ts';
import type { FakeUser, StoredSessionJson } from '../helpers/fake-gotrue.ts';

/**
 * QA finding D2: the ordinary sign-out was a global one.
 *
 * supabase-js defaults `signOut()` to `scope: 'global'`, and neither client
 * passed a scope. A senior technician signing out of the office computer was
 * therefore revoking the session on their own phone in the field, and the
 * "sign out of every device" button did nothing the ordinary one did not.
 *
 * Three layers of proof, from the strongest claim this repository can make to
 * the one it cannot:
 *
 *   1. **What each button sends.** The real supabase-js client, asked to sign
 *      out the way each client now asks, is watched on the wire: `local` for
 *      the ordinary sign-out, `global` for "every device".
 *   2. **What that does to the other devices.** Two and three real clients —
 *      an office browser, a phone, a second phone — share one account on a
 *      model auth server that implements Supabase's documented logout scopes.
 *      Whether the hosted Supabase Auth honours those scopes exactly is a
 *      Staging check; what is proven here is that our calls ask for the right
 *      thing and our restore reacts correctly to the answer.
 *   3. **That no call can drift back.** Every `auth.signOut(` in the
 *      application source names a scope from the one shared definition.
 */

const PERSON: FakeUser = { id: 'auth-senior', email: 'senior@example.test' };
const STORAGE_KEY = FAKE_STORAGE_KEY;

interface Device {
  storage: KeyValueStore;
  client: ReturnType<typeof appSupabaseClient>;
  stored: StoredSessionJson;
}

async function deviceFor(server: FakeGoTrue, stored: StoredSessionJson): Promise<Device> {
  const storage = createChunkedStore(createMemoryStore());
  await storage.setItem(STORAGE_KEY, JSON.stringify(stored));
  return { storage, client: appSupabaseClient(storage, server), stored };
}

/**
 * The device's next launch, after its access token has expired.
 *
 * Going on requires a refresh, so the answer is the auth server's verdict on
 * that device's refresh token: `active` if the session survived, `signed_out`
 * if it was revoked.
 */
async function relaunch(server: FakeGoTrue, device: Device) {
  const expired = { ...device.stored, expires_at: Math.floor(Date.now() / 1000) - 60 };
  const next = await deviceFor(server, expired);
  return restoreSession(next.client.auth, next.storage, STORAGE_KEY);
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the scopes themselves', () => {
  it('are local for the ordinary sign-out and global only for "every device"', () => {
    expect(SIGN_OUT_SCOPE.thisDevice).toBe('local');
    expect(SIGN_OUT_SCOPE.everywhere).toBe('global');
  });
});

describe('what each button sends, on the real client', () => {
  it('asks the auth server for scope=local on an ordinary sign-out, and clears this device', async () => {
    const server = new FakeGoTrue();
    const device = await deviceFor(server, server.signIn(PERSON));

    await signOutOfDevice(
      device.client.auth,
      device.storage,
      STORAGE_KEY,
      SIGN_OUT_SCOPE.thisDevice,
    );

    const logouts = server.requests.filter((request) => request.path === '/auth/v1/logout');
    expect(logouts).toEqual([{ method: 'POST', path: '/auth/v1/logout', scope: 'local' }]);
    expect(await device.storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('asks for scope=global only for "sign out of every device"', async () => {
    const server = new FakeGoTrue();
    const device = await deviceFor(server, server.signIn(PERSON));

    await signOutOfDevice(
      device.client.auth,
      device.storage,
      STORAGE_KEY,
      SIGN_OUT_SCOPE.everywhere,
    );

    const logouts = server.requests.filter((request) => request.path === '/auth/v1/logout');
    expect(logouts).toEqual([{ method: 'POST', path: '/auth/v1/logout', scope: 'global' }]);
  });

  it('would have sent scope=global for a sign-out that names no scope — the defect', async () => {
    const server = new FakeGoTrue();
    const device = await deviceFor(server, server.signIn(PERSON));

    await device.client.auth.signOut();

    expect(server.requests.find((request) => request.path === '/auth/v1/logout')?.scope).toBe(
      'global',
    );
  });
});

describe('what an ordinary sign-out leaves alone', () => {
  it('an ordinary sign-out on the web does not end the session on the phone', async () => {
    const server = new FakeGoTrue();
    const officeBrowser = await deviceFor(server, server.signIn(PERSON));
    const phone = await deviceFor(server, server.signIn(PERSON));

    // The web action's own call: `signOut({ scope: SIGN_OUT_SCOPE.thisDevice })`.
    await officeBrowser.client.auth.signOut({ scope: SIGN_OUT_SCOPE.thisDevice });

    expect(server.isLive(officeBrowser.stored)).toBe(false);
    expect(server.isLive(phone.stored)).toBe(true);
    expect((await relaunch(server, phone)).kind).toBe('active');
  });

  it('an ordinary sign-out on one phone does not end the session on another device', async () => {
    const server = new FakeGoTrue();
    const phone = await deviceFor(server, server.signIn(PERSON));
    const secondPhone = await deviceFor(server, server.signIn(PERSON));
    const officeBrowser = await deviceFor(server, server.signIn(PERSON));

    await signOutOfDevice(phone.client.auth, phone.storage, STORAGE_KEY, SIGN_OUT_SCOPE.thisDevice);

    expect(server.liveSessionsFor(PERSON.id)).toBe(2);
    expect((await relaunch(server, secondPhone)).kind).toBe('active');
    expect((await relaunch(server, officeBrowser)).kind).toBe('active');
  });
});

describe('what "sign out of every device" ends', () => {
  it('from the web, it ends the phone’s session at the phone’s next refresh', async () => {
    const server = new FakeGoTrue();
    const officeBrowser = await deviceFor(server, server.signIn(PERSON));
    const phone = await deviceFor(server, server.signIn(PERSON));

    await officeBrowser.client.auth.signOut({ scope: SIGN_OUT_SCOPE.everywhere });

    expect(server.liveSessionsFor(PERSON.id)).toBe(0);
    // A refusal, not a network failure: the phone is signed out, not offline.
    expect(await relaunch(server, phone)).toEqual({ kind: 'signed_out' });
  });

  it('from the phone, it ends every other session too', async () => {
    const server = new FakeGoTrue();
    const phone = await deviceFor(server, server.signIn(PERSON));
    const officeBrowser = await deviceFor(server, server.signIn(PERSON));

    await signOutOfDevice(phone.client.auth, phone.storage, STORAGE_KEY, SIGN_OUT_SCOPE.everywhere);

    expect(server.liveSessionsFor(PERSON.id)).toBe(0);
    expect(await relaunch(server, officeBrowser)).toEqual({ kind: 'signed_out' });
  });
});

// ---------------------------------------------------------------------------
// No call may drift back to the default.
// ---------------------------------------------------------------------------

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SOURCE_ROOTS = ['apps', 'packages'];
const SKIP_DIRECTORIES = new Set(['node_modules', '.next', '.expo', 'dist', 'build']);

function sourceFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (SKIP_DIRECTORIES.has(entry)) continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      found.push(...sourceFiles(path));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.(test|d)\.tsx?$/.test(entry)) {
      found.push(path);
    }
  }
  return found;
}

function functionBody(source: string, opening: string): string {
  const start = source.indexOf(opening);
  expect(start, `expected to find "${opening}"`).toBeGreaterThanOrEqual(0);
  // Up to the next top-level definition is plenty for these short functions.
  return source.slice(start, start + 900);
}

describe('every sign-out in the application source', () => {
  it('names its scope, from the one shared definition', () => {
    const offenders: string[] = [];
    let calls = 0;

    for (const root of SOURCE_ROOTS) {
      for (const file of sourceFiles(join(ROOT, root))) {
        const source = readFileSync(file, 'utf8');
        for (const match of source.matchAll(/\.signOut\(([^)]*)\)/g)) {
          calls += 1;
          const argument = match[1] ?? '';
          const namedScope = /scope:\s*SIGN_OUT_SCOPE\.(thisDevice|everywhere)\b/.test(argument);
          // The one helper that passes a scope it was handed.
          const forwarded =
            relative(ROOT, file).replace(/\\/g, '/') ===
              'packages/mobile-core/src/auth-restore.ts' &&
            /^\{\s*scope\s*\}$/.test(argument.trim());
          if (!namedScope && !forwarded) {
            offenders.push(`${relative(ROOT, file)}: .signOut(${argument})`);
          }
        }
      }
    }

    expect(
      calls,
      'the scan found no sign-out calls at all, so it is looking in the wrong place',
    ).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  it('uses the local scope for the ordinary sign-out on the web and on the phone', () => {
    const web = readFileSync(join(ROOT, 'apps/admin-web/src/lib/session-actions.ts'), 'utf8');
    expect(functionBody(web, 'export async function signOut()')).toMatch(
      /SIGN_OUT_SCOPE\.thisDevice/,
    );
    expect(functionBody(web, 'export async function signOutEverywhere()')).toMatch(
      /SIGN_OUT_SCOPE\.everywhere/,
    );

    const mobile = readFileSync(join(ROOT, 'packages/mobile-core/src/session.tsx'), 'utf8');
    expect(functionBody(mobile, 'const signOut = useCallback')).toMatch(
      /SIGN_OUT_SCOPE\.thisDevice/,
    );
    expect(functionBody(mobile, 'const signOutEverywhere = useCallback')).toMatch(
      /SIGN_OUT_SCOPE\.everywhere/,
    );
  });
});
