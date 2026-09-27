import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { ApiClient, ApiClientError, getMe } from '@argaman/api-client';
import { disposeOnSessionEnd } from '@argaman/offline-core';
import { SIGN_OUT_SCOPE } from '@argaman/shared-types';

import {
  completeAuthLink,
  readAuthLink,
  setNewPassword,
} from '../../apps/admin-web/src/lib/auth-flow.ts';
import {
  resolveLaunchIdentity,
  signOutOfDevice,
} from '../../packages/mobile-core/src/auth-restore.ts';
import { createBootstrapStore } from '../../packages/mobile-core/src/bootstrap.ts';
import {
  createChunkedStore,
  createMemoryStore,
} from '../../packages/mobile-core/src/chunked-storage.ts';
import type { KeyValueStore } from '../../packages/mobile-core/src/chunked-storage.ts';
import { refusalAwareFetch } from '../../packages/mobile-core/src/session-refusal.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { FAKE_STORAGE_KEY, FakeGoTrue, appSupabaseClient } from '../helpers/fake-gotrue.ts';
import type { FakeUser, StoredSessionJson } from '../helpers/fake-gotrue.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';
import { createOfflineHarness } from '../helpers/offline.ts';

/**
 * A token whose session has ended is refused on its very next request.
 *
 * Supabase access tokens stay valid to anyone who only checks the signature
 * until they expire — 1800 seconds here. Every case below uses a token that is
 * still well inside that lifetime, ends its session the way a person or an
 * administrator really would, and asks the real API, over the real database,
 * whether the token still works.
 *
 * Two halves, and what each is:
 *
 *   * **The auth server's half** — which sessions a sign-out, a password
 *     change or "every device" ends — is played by `FakeGoTrue`, driven by the
 *     real supabase-js client and the apps' own calls (`signOutOfDevice`,
 *     `setNewPassword`, `completeAuthLink`). It does what GoTrue v2.197.0, the
 *     version Staging reports, does: `Logout`, `LogoutSession`,
 *     `LogoutAllExceptMe`. GoTrue keeps its sessions in `auth.sessions` of the
 *     project's own database, so after each auth call the live sessions are
 *     copied there (`mirror`), as GoTrue's own writes would have left them.
 *   * **This system's half** — refusing a token whose session is gone, and a
 *     disablement ending every session — is the production router, handler
 *     and SQL, unmodified.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;

let server: FakeGoTrue;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  server = new FakeGoTrue();

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

/** The person as the auth server knows them: their auth user id and address. */
async function personOf(authUserId: string): Promise<FakeUser> {
  const { rows } = await pool.query<{ email: string }>(
    `select email from auth.users where id = $1`,
    [authUserId],
  );
  return { id: authUserId, email: rows[0]!.email };
}

/** Copies the auth server's live sessions into `auth.sessions`, as GoTrue writes them. */
async function mirror(): Promise<void> {
  const live = server.sessionRows();
  await pool.query(`delete from auth.sessions where not (id = any($1::uuid[]))`, [
    live.map((row) => row.id),
  ]);
  for (const row of live) {
    await pool.query(
      `insert into auth.sessions (id, user_id) values ($1, $2) on conflict (id) do nothing`,
      [row.id, row.userId],
    );
  }
}

interface Device {
  stored: StoredSessionJson;
  storage: KeyValueStore;
  client: ReturnType<typeof appSupabaseClient>;
  /** The access token this device sends. */
  token: string;
}

/** A device signed in as this person, holding what supabase-js persists. */
async function signedInDevice(authUserId: string): Promise<Device> {
  const stored = server.signIn(await personOf(authUserId));
  const storage = createChunkedStore(createMemoryStore());
  await storage.setItem(FAKE_STORAGE_KEY, JSON.stringify(stored));
  await mirror();
  return {
    stored,
    storage,
    client: appSupabaseClient(storage, server),
    token: stored.access_token,
  };
}

async function me(token: string): Promise<ApiCall> {
  return api.get('/me', { as: token });
}

/** The token is still inside its own lifetime: only its session can have ended. */
function expectUnexpired(device: Device): void {
  expect(device.stored.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000) + 600);
}

describe('a token whose session is live', () => {
  it('is served', async () => {
    const phone = await signedInDevice(technician.authUserId);

    const response = await me(phone.token);

    expect(response.status).toBe(200);
  });

  it('is refused when the session was never issued, or belongs to somebody else', async () => {
    const phone = await signedInDevice(technician.authUserId);
    const office = await signedInDevice(officeStaff.authUserId);

    // The technician's user id with the office worker's session id.
    const [header, , signature] = phone.token.split('.');
    const forged = (claims: object) =>
      `${header!}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature!}`;
    const officeSession = JSON.parse(
      Buffer.from(office.token.split('.')[1]!, 'base64url').toString('utf8'),
    ) as { session_id: string };

    const borrowed = await me(
      forged({ sub: technician.authUserId, session_id: officeSession.session_id }),
    );
    const invented = await me(forged({ sub: technician.authUserId, session_id: randomUUID() }));
    const malformed = await me(forged({ sub: technician.authUserId, session_id: 'session-1' }));

    for (const response of [borrowed, invented, malformed]) {
      expect(response.status).toBe(401);
      expect(errorCode(response)).toBe('UNAUTHENTICATED');
    }
  });

  it('is refused once the session is past its not_after', async () => {
    const phone = await signedInDevice(technician.authUserId);
    await pool.query(
      `update auth.sessions set not_after = now() - interval '1 second' where user_id = $1`,
      [technician.authUserId],
    );

    const response = await me(phone.token);

    expect(response.status).toBe(401);
    expect(errorCode(response)).toBe('UNAUTHENTICATED');
  });
});

describe('signing out', () => {
  it('"every device" refuses every other device’s unexpired token on its next request', async () => {
    const phone = await signedInDevice(technician.authUserId);
    const officeBrowser = await signedInDevice(technician.authUserId);
    expect((await me(officeBrowser.token)).status).toBe(200);

    // The phone's "sign out of every device" — the provider's own call.
    await signOutOfDevice(
      phone.client.auth,
      phone.storage,
      FAKE_STORAGE_KEY,
      SIGN_OUT_SCOPE.everywhere,
    );
    await mirror();

    expectUnexpired(officeBrowser);
    const refused = await me(officeBrowser.token);
    expect(refused.status).toBe(401);
    expect(errorCode(refused)).toBe('UNAUTHENTICATED');
    // And the phone's own token, which it no longer holds but somebody might.
    expect((await me(phone.token)).status).toBe(401);
    const { rows } = await pool.query(`select 1 from auth.sessions where user_id = $1`, [
      technician.authUserId,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('on one device refuses that device’s token and leaves the others working', async () => {
    const phone = await signedInDevice(technician.authUserId);
    const officeBrowser = await signedInDevice(technician.authUserId);

    await signOutOfDevice(
      phone.client.auth,
      phone.storage,
      FAKE_STORAGE_KEY,
      SIGN_OUT_SCOPE.thisDevice,
    );
    await mirror();

    expect((await me(phone.token)).status).toBe(401);
    expect((await me(officeBrowser.token)).status).toBe(200);
  });
});

describe('a password change', () => {
  it('made through a recovery link ends every other session; the browser that made it stays in', async () => {
    const person = await personOf(technician.authUserId);
    server.registerUser(person, 'old-password-1');
    const phone = await signedInDevice(technician.authUserId);

    // The recovery e-mail's link, completed by the web's own code.
    const browserStorage = createChunkedStore(createMemoryStore());
    const browser = appSupabaseClient(browserStorage, server);
    const tokenHash = server.issueEmailLink(person, 'recovery');
    const link = readAuthLink(
      new URL(`https://argaman.test/auth/confirm?token_hash=${tokenHash}&type=recovery`),
    );
    expect(await completeAuthLink(browser.auth, link)).toEqual({
      ok: true,
      destination: '/auth/set-password?flow=recovery',
    });
    await mirror();
    const browserToken = (await browser.auth.getSession()).data.session!.access_token;
    expect((await me(phone.token)).status).toBe(200);

    expect(await setNewPassword(browser.auth, 'new-password-2', 'new-password-2')).toEqual({
      ok: true,
    });
    await mirror();

    expectUnexpired(phone);
    const refused = await me(phone.token);
    expect(refused.status).toBe(401);
    expect(errorCode(refused)).toBe('UNAUTHENTICATED');
    expect((await me(browserToken)).status).toBe(200);
  });

  it('after an administrator’s reset takes effect when the new password is chosen', async () => {
    const person = await personOf(technician.authUserId);
    server.registerUser(person, 'old-password-1');
    const phone = await signedInDevice(technician.authUserId);

    // The reset itself sends a link and changes nothing: a technician who
    // forgot the password is not thrown off the phone in the field before a
    // new one exists. Suspected compromise is what "disable" is for (below).
    const reset = await api.post(
      `/employees/${technician.employeeId}/password-reset`,
      {},
      {
        as: ownerAdmin.authUserId,
      },
    );
    expect(reset.status).toBe(200);
    expect(api.identity.resets).toEqual([{ email: person.email }]);
    expect((await me(phone.token)).status).toBe(200);

    const browser = appSupabaseClient(createChunkedStore(createMemoryStore()), server);
    const tokenHash = server.issueEmailLink(person, 'recovery');
    await completeAuthLink(
      browser.auth,
      readAuthLink(
        new URL(`https://argaman.test/auth/confirm?token_hash=${tokenHash}&type=recovery`),
      ),
    );
    expect(await setNewPassword(browser.auth, 'new-password-2', 'new-password-2')).toEqual({
      ok: true,
    });
    await mirror();

    expectUnexpired(phone);
    expect((await me(phone.token)).status).toBe(401);
  });
});

describe('disabling an account', () => {
  it('refuses the employee’s unexpired token next time, and ends every session they hold', async () => {
    const phone = await signedInDevice(technician.authUserId);
    const officeBrowser = await signedInDevice(technician.authUserId);

    const disabled = await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );
    expect(disabled.status).toBe(200);

    expectUnexpired(phone);
    const refused = await me(phone.token);
    expect(refused.status).toBe(401);
    expect(errorCode(refused)).toBe('UNAUTHENTICATED');
    const { rows } = await pool.query(`select 1 from auth.sessions where user_id = $1`, [
      technician.authUserId,
    ]);
    expect(rows).toHaveLength(0);

    // DECISIONS.md §21: "sessions and devices revoked". Re-enabling the
    // account does not bring a lost phone's session back.
    const enabled = await api.patch(
      `/employees/${technician.employeeId}`,
      { status: 'active' },
      { as: ownerAdmin.authUserId },
    );
    expect(enabled.status).toBe(200);
    expect((await me(phone.token)).status).toBe(401);
    expect((await me(officeBrowser.token)).status).toBe(401);
    // Signing in again is what gets them back.
    expect((await me((await signedInDevice(technician.authUserId)).token)).status).toBe(200);
  });

  it('does the same for a customer user', async () => {
    const phone = await signedInDevice(accountOwner.authUserId);

    const disabled = await api.patch(
      `/customer-users/${accountOwner.customerUserId}`,
      { status: 'disabled' },
      { as: ownerAdmin.authUserId },
    );
    expect(disabled.status).toBe(200);

    expect((await me(phone.token)).status).toBe(401);
    const { rows } = await pool.query(`select 1 from auth.sessions where user_id = $1`, [
      accountOwner.authUserId,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('refuses a disabled account even with a session the database still holds', async () => {
    const phone = await signedInDevice(technician.authUserId);
    // A disablement written without the API — the account row alone.
    await pool.query(`update public.employees set status = 'disabled' where id = $1`, [
      technician.employeeId,
    ]);

    const refused = await me(phone.token);

    expect(refused.status).toBe(403);
    expect(errorCode(refused)).toBe('ACCOUNT_DISABLED');
  });
});

describe('a role change', () => {
  it('ends every session at once, not merely the reach of the next request (owner decision, 2026-09-28)', async () => {
    /*
     * Before this decision, a role change took effect on the next request
     * without ending the session itself: the token still worked, just under
     * the new (or no longer held) permissions, until it next expired or was
     * refreshed — up to its full lifetime on a still-open app. The owner's
     * decision, release gates item 6, is that a role change disconnects
     * immediately, exactly like a disablement: every session ends at once,
     * and the person must sign in again to continue at all — under the new
     * role from that first request.
     */
    const phone = await signedInDevice(officeStaff.authUserId);
    const browser = await signedInDevice(officeStaff.authUserId);
    expectUnexpired(phone);
    expect((await api.get('/employees', { as: phone.token })).status).toBe(200);

    const changed = await api.patch(
      `/employees/${officeStaff.employeeId}`,
      { role: 'technician' },
      { as: ownerAdmin.authUserId },
    );
    expect(changed.status).toBe(200);

    expectUnexpired(phone);
    const refused = await me(phone.token);
    expect(refused.status).toBe(401);
    expect(errorCode(refused)).toBe('UNAUTHENTICATED');
    expect((await me(browser.token)).status).toBe(401);

    const { rows } = await pool.query(`select 1 from auth.sessions where user_id = $1`, [
      officeStaff.authUserId,
    ]);
    expect(rows).toHaveLength(0);

    // Signing in again is what gets them back, already under the new role.
    const fresh = await signedInDevice(officeStaff.authUserId);
    const now = expectData<{ role: string }>(await me(fresh.token));
    expect(now.role).toBe('technician');
  });

  it('does not revoke a session when the request changes nothing about the role', async () => {
    const browser = await signedInDevice(officeStaff.authUserId);

    const unchanged = await api.patch(
      `/employees/${officeStaff.employeeId}`,
      { role: 'office_staff' },
      { as: ownerAdmin.authUserId },
    );
    expect(unchanged.status).toBe(200);

    expect((await me(browser.token)).status).toBe(200);
  });
});

describe('the phone, when its session ends elsewhere mid-shift', () => {
  it('notices on its next request and, asking /me, is told to sign out', async () => {
    const phone = await signedInDevice(technician.authUserId);
    const officeBrowser = await signedInDevice(technician.authUserId);
    let refusals = 0;
    // The installed app's client: the provider's token, and the provider's fetch.
    const client = new ApiClient({
      baseUrl: 'http://api.test/functions/v1/api',
      getAccessToken: () => phone.token,
      fetch: refusalAwareFetch(
        () => api.fetch,
        () => {
          refusals += 1;
        },
      ),
    });
    expect((await getMe(client)).actor_type).toBe('employee');

    await signOutOfDevice(
      officeBrowser.client.auth,
      officeBrowser.storage,
      FAKE_STORAGE_KEY,
      SIGN_OUT_SCOPE.everywhere,
    );
    await mirror();

    // Any screen's next request is refused, and the provider is told.
    const thrown = await client.get('/visits').catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(ApiClientError);
    expect((thrown as ApiClientError).code).toBe('UNAUTHENTICATED');
    expect(refusals).toBe(1);

    // What the provider then does: ask the server who this is.
    const decided = await resolveLaunchIdentity({
      auth: phone.client.auth,
      storage: phone.storage,
      storageKey: FAKE_STORAGE_KEY,
      bootstrap: createBootstrapStore(createMemoryStore()),
      session: (await phone.client.auth.getSession()).data.session,
      authUserId: technician.authUserId,
      isReachable: () => Promise.resolve(true),
      fetchMe: () => getMe(client),
      now: new Date(),
    });
    expect(decided).toEqual({
      kind: 'identity',
      outcome: { kind: 'sign_out', reason: 'revoked' },
    });
    // The identity check's own refusal is its answer, not another trigger.
    expect(refusals).toBe(1);
  });
});

describe('a field technician with unsent work, when the session ends elsewhere', () => {
  it('is refused on the next sync, and the work is sealed on the phone rather than wiped', async () => {
    const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
    const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
    await assignVisit(pool, visitId, technician.employeeId);
    const ticketId = await createTicket(pool, siteId, {
      visitId,
      status: 'assigned_to_visit',
      createdByEmployeeId: officeStaff.employeeId,
    });
    const phone = await signedInDevice(technician.authUserId);
    const officeBrowser = await signedInDevice(technician.authUserId);
    const harness = createOfflineHarness(api, {
      as: phone.token,
      now: new Date('2026-09-10T07:00:00.000Z'),
    });
    await harness.engine.pullWindow(technician.employeeId);

    const { rows } = await pool.query<{ version: number }>(
      `select version from public.tickets where id = $1`,
      [ticketId],
    );
    harness.setOnline(false);
    await harness.engine.queueChange({
      entity: 'ticket',
      entityId: ticketId,
      operation: {
        kind: 'ticket_status',
        status: 'in_progress',
        incomplete_reason: null,
        note: null,
      },
      localBaseVersion: rows[0]!.version,
      clientChangeId: randomUUID(),
    });

    // From the office computer: "sign out of every device".
    await signOutOfDevice(
      officeBrowser.client.auth,
      officeBrowser.storage,
      FAKE_STORAGE_KEY,
      SIGN_OUT_SCOPE.everywhere,
    );
    await mirror();

    harness.setOnline(true);
    const report = await harness.engine.drain();
    expect(report.sessionRevoked).toBe(true);
    expect(report.applied).toBe(0);

    // What the phone does when its session ends (DECISIONS.md §23): the
    // customers' cached days go, the unsent change stays, sealed.
    const disposal = await disposeOnSessionEnd(harness.store, { discardUnsent: false });
    expect(disposal).toEqual({ disposal: 'sealed', unsent: 1 });
    expect(await harness.store.listDays()).toEqual([]);
    expect(await harness.store.listChanges()).toHaveLength(1);
  });
});
