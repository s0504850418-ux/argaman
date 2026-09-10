import type { DevicePlatform } from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';

/**
 * The push device registry.
 *
 * `PRE_IMPLEMENTATION_CHECKLIST.md` names push as a delivery channel and the
 * ERD defined no table for device registrations, so push could not have sent
 * anything even with a provider credential. This is that foundation, and it is
 * built to standard secure practice rather than to whatever a provider's SDK
 * would have imposed:
 *
 *   * **Server-owned.** A client sends the token its operating system gave it
 *     and never says whose it is. The server knows who is calling. The table
 *     has RLS on and no policy at all, so nobody reads it directly — not even
 *     the owner of the row.
 *   * **One row per installation.** The token is unique. Re-registering a
 *     token that belonged to somebody else *moves* it, which is what stops a
 *     handset that changed hands delivering the previous person's
 *     notifications to the next one.
 *   * **Revocation is real.** Signing out revokes; disabling an account
 *     revokes everything it holds. A revoked row is kept rather than deleted,
 *     so "this device stopped receiving on this date" stays answerable.
 *   * **No credential anywhere near it.** Provider secrets belong to the Edge
 *     Functions runtime. Nothing in this file, and nothing a client sends,
 *     touches one.
 */

export interface DeviceOwner {
  type: 'employee' | 'customer_user';
  id: string;
}

export interface DeviceTokenRecord {
  id: string;
  platform: DevicePlatform;
  device_name: string | null;
  app_version: string | null;
  last_seen_at: Date;
  created_at: Date;
}

export interface RegisterDeviceTokenInput {
  owner: DeviceOwner;
  token: string;
  platform: DevicePlatform;
  deviceName: string | null;
  appVersion: string | null;
}

/**
 * Registers a device, or refreshes the registration it already had.
 *
 * The upsert is on the token itself rather than on (owner, token), and that is
 * the whole security property: a token can only ever belong to one actor, so
 * re-registering it under a new one reassigns it and clears any revocation.
 * Two people sharing a phone therefore never share a queue.
 */
export async function registerDeviceToken(
  sql: SqlExecutor,
  input: RegisterDeviceTokenInput,
): Promise<{ id: string; reassigned: boolean; previousOwner: DeviceOwner | null }> {
  const existing = await sql.query<{
    id: string;
    owner_employee_id: string | null;
    owner_customer_user_id: string | null;
  }>(
    `select id, owner_employee_id, owner_customer_user_id
       from public.device_tokens where token = $1`,
    [input.token],
  );

  const previous = existing[0];
  const previousOwnerId =
    previous === undefined ? null : (previous.owner_employee_id ?? previous.owner_customer_user_id);

  const rows = await sql.query<{ id: string }>(
    `insert into public.device_tokens
       (owner_type, owner_employee_id, owner_customer_user_id, platform, token,
        device_name, app_version, last_seen_at, revoked_at)
     values ($1::public.actor_type, $2, $3, $4::public.device_platform, $5, $6, $7, now(), null)
     on conflict (token) do update
        set owner_type = excluded.owner_type,
            owner_employee_id = excluded.owner_employee_id,
            owner_customer_user_id = excluded.owner_customer_user_id,
            platform = excluded.platform,
            device_name = excluded.device_name,
            app_version = excluded.app_version,
            last_seen_at = now(),
            revoked_at = null
     returning id`,
    [
      input.owner.type,
      input.owner.type === 'employee' ? input.owner.id : null,
      input.owner.type === 'customer_user' ? input.owner.id : null,
      input.platform,
      input.token,
      input.deviceName,
      input.appVersion,
    ],
  );

  const previousOwner: DeviceOwner | null =
    previous === undefined || previousOwnerId === null
      ? null
      : {
          type: previous.owner_employee_id !== null ? 'employee' : 'customer_user',
          id: previousOwnerId,
        };

  return {
    id: rows[0]!.id,
    reassigned: previousOwnerId !== null && previousOwnerId !== input.owner.id,
    previousOwner,
  };
}

/**
 * Revokes one token, but only if it belongs to the caller.
 *
 * The ownership condition is in the WHERE clause rather than in a check before
 * it, so there is no window between deciding and acting, and no way for the
 * answer to differ from what was done. A token that is not the caller's is
 * simply not found.
 */
export async function revokeDeviceToken(
  sql: SqlExecutor,
  owner: DeviceOwner,
  token: string,
): Promise<boolean> {
  const rows = await sql.query<{ id: string }>(
    `update public.device_tokens
        set revoked_at = now()
      where token = $1
        and revoked_at is null
        and (($2::text = 'employee' and owner_employee_id = $3::uuid)
             or ($2::text = 'customer_user' and owner_customer_user_id = $3::uuid))
      returning id`,
    [token, owner.type, owner.id],
  );
  return rows[0] !== undefined;
}

/**
 * Revokes every device an actor holds.
 *
 * Called when an account is disabled and when somebody signs out of every
 * device. Without it a disabled account keeps receiving push, which is the one
 * channel that survives losing access to everything else — the message arrives
 * on a lock screen whether or not the account behind it still works.
 */
export async function revokeAllDeviceTokens(sql: SqlExecutor, owner: DeviceOwner): Promise<number> {
  const rows = await sql.query<{ id: string }>(
    `update public.device_tokens
        set revoked_at = now()
      where revoked_at is null
        and (($1::text = 'employee' and owner_employee_id = $2::uuid)
             or ($1::text = 'customer_user' and owner_customer_user_id = $2::uuid))
      returning id`,
    [owner.type, owner.id],
  );
  return rows.length;
}

/** The caller's own devices, newest first. Never anybody else's. */
export async function listDeviceTokens(
  sql: SqlExecutor,
  owner: DeviceOwner,
): Promise<DeviceTokenRecord[]> {
  return sql.query<DeviceTokenRecord>(
    `select id, platform::text as platform, device_name, app_version, last_seen_at, created_at
       from public.device_tokens
      where revoked_at is null
        and (($1::text = 'employee' and owner_employee_id = $2::uuid)
             or ($1::text = 'customer_user' and owner_customer_user_id = $2::uuid))
      order by last_seen_at desc`,
    [owner.type, owner.id],
  );
}

/**
 * The tokens a push adapter should send to for one recipient.
 *
 * Joined to the owner's record and filtered on `status = 'active'`, so a
 * disabled account's devices cannot be reached even if a delivery row for them
 * is already queued. The delivery worker asks this rather than the table, so
 * that rule is applied in one place.
 */
export async function activeDeviceTokensFor(
  sql: SqlExecutor,
  owner: DeviceOwner,
): Promise<string[]> {
  const rows = await sql.query<{ token: string }>(
    `select d.token
       from public.device_tokens d
       left join public.employees e on e.id = d.owner_employee_id
       left join public.customer_users cu on cu.id = d.owner_customer_user_id
      where d.revoked_at is null
        and (($1::text = 'employee' and d.owner_employee_id = $2::uuid)
             or ($1::text = 'customer_user' and d.owner_customer_user_id = $2::uuid))
        and (d.owner_employee_id is null or (e.status = 'active' and e.deleted_at is null))
        and (d.owner_customer_user_id is null
             or (cu.status = 'active' and cu.deleted_at is null))
      order by d.last_seen_at desc`,
    [owner.type, owner.id],
  );
  return rows.map((row) => row.token);
}
