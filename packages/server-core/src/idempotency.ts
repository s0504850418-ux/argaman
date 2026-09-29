import { API_ERROR_CODES, IDEMPOTENCY_RETENTION_HOURS } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';

import type { Database, SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';

/**
 * Idempotency for state-changing requests.
 *
 * API_CONTRACTS.md section 5 requires an Idempotency-Key on anything that
 * creates a financial or business-critical record, and OFFLINE_SYNC_SPEC.md
 * section 3 reuses the same value as the offline queue's client_change_id.
 * They are one mechanism on purpose: a technician's queued change replayed
 * after a flaky sync and an office worker's double-click are the same problem,
 * and solving it twice would leave two ways to get it wrong.
 *
 * Three outcomes, all of them deliberate:
 *
 *   * First time — the key is claimed, the handler runs, the response is
 *     stored against the key. A route that answered a secret exactly once
 *     (DECISIONS.md §8's initial password) hands a redacted copy to store
 *     instead, so the secret never rests in `idempotency_keys`.
 *   * Retry of the same call — the stored response is replayed. Nothing runs
 *     twice, and the client sees exactly what it saw the first time — minus
 *     any once-only secret, which exists in no store to replay from.
 *   * Same key, different body — rejected. That is a client bug, and returning
 *     the first call's response for a second, different request would be worse
 *     than an error.
 */

export interface IdempotencyHit {
  status: number;
  body: unknown;
}

export async function findStoredResponse(
  sql: SqlExecutor,
  context: RequestContext,
  input: { endpoint: string; fingerprint: string },
): Promise<IdempotencyHit | null> {
  if (context.idempotencyKey === null) return null;

  const rows = await sql.query<{
    request_fingerprint: string;
    response_status: number | null;
    response_body: unknown;
    completed_at: Date | null;
  }>(
    `select request_fingerprint, response_status, response_body, completed_at
       from public.idempotency_keys
      where actor_type = $1 and actor_id = $2 and endpoint = $3 and key = $4
        and expires_at > now()`,
    [context.actor.kind, actorId(context), input.endpoint, context.idempotencyKey],
  );

  const stored = rows[0];
  if (stored === undefined) return null;

  if (stored.request_fingerprint !== input.fingerprint) {
    throw new ApiError(
      API_ERROR_CODES.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
      'המפתח שנשלח כבר שימש לבקשה אחרת. יש לייצר מפתח חדש.',
      { field: 'Idempotency-Key' },
    );
  }

  if (stored.completed_at === null || stored.response_status === null) {
    // The original request claimed the key and has not finished. Two devices
    // replaying the same queued change at once land here; the second is told
    // to wait rather than being allowed to run the same operation in parallel.
    throw new ApiError(API_ERROR_CODES.CONFLICT, 'הבקשה כבר בטיפול. נסו שוב בעוד רגע.', {
      cause: `idempotency key ${context.idempotencyKey} is in flight`,
    });
  }

  return { status: stored.response_status, body: stored.response_body };
}

/**
 * Claims the key before the handler runs, so a concurrent replay collides here.
 *
 * A row whose expiry has passed is taken over rather than collided with. A key
 * stops being consulted at its expiry (the lookup ignores it) but is deleted
 * only by the daily prune, and until 2026-09-27 the insert met that row on
 * the unique constraint, the re-read ignored it too, and every replay of the
 * key answered 500 until the prune ran (found by the offline suite). Now an
 * expired key is unseen: the claim replaces its row. A live row is left alone
 * and the claim throws, exactly as the unique violation did, so the caller's
 * re-read turns it into a replay or an in-flight conflict — and two requests
 * racing for one expired key still produce one write, because the second
 * waits for the first's row lock and then finds the row live.
 */
export async function claimKey(
  sql: SqlExecutor,
  context: RequestContext,
  input: { endpoint: string; fingerprint: string },
): Promise<void> {
  if (context.idempotencyKey === null) return;

  const claimed = await sql.query<{ id: string }>(
    `insert into public.idempotency_keys
       (key, actor_type, actor_id, endpoint, request_fingerprint, expires_at)
     values ($1, $2, $3, $4, $5, now() + ($6 || ' hours')::interval)
     on conflict on constraint idempotency_keys_unique do update
        set request_fingerprint = excluded.request_fingerprint,
            response_status = null,
            response_body = null,
            completed_at = null,
            created_at = now(),
            expires_at = excluded.expires_at
      where public.idempotency_keys.expires_at <= now()
     returning id`,
    [
      context.idempotencyKey,
      context.actor.kind,
      actorId(context),
      input.endpoint,
      input.fingerprint,
      String(IDEMPOTENCY_RETENTION_HOURS),
    ],
  );
  if (claimed.length === 0) {
    throw new Error(`idempotency key ${context.idempotencyKey} is already claimed`);
  }
}

export async function storeResponse(
  sql: SqlExecutor,
  context: RequestContext,
  input: { endpoint: string; status: number; body: unknown },
): Promise<void> {
  if (context.idempotencyKey === null) return;

  await sql.query(
    `update public.idempotency_keys
        set response_status = $1, response_body = $2, completed_at = now()
      where actor_type = $3 and actor_id = $4 and endpoint = $5 and key = $6`,
    [
      input.status,
      JSON.stringify(input.body),
      context.actor.kind,
      actorId(context),
      input.endpoint,
      context.idempotencyKey,
    ],
  );
}

/**
 * Releases a key whose request failed.
 *
 * A failed call must be retryable with the same key: if the ticket was not
 * created because validation rejected it, the client fixing the payload and
 * retrying should not be met with "that key is already in use". Only successful
 * responses are worth replaying.
 */
export async function releaseKey(
  sql: SqlExecutor,
  context: RequestContext,
  endpoint: string,
): Promise<void> {
  if (context.idempotencyKey === null) return;

  await sql.query(
    `delete from public.idempotency_keys
      where actor_type = $1 and actor_id = $2 and endpoint = $3 and key = $4
        and completed_at is null`,
    [context.actor.kind, actorId(context), endpoint, context.idempotencyKey],
  );
}

function actorId(context: RequestContext): string {
  return context.actor.kind === 'employee'
    ? context.actor.employeeId
    : context.actor.customerUserId;
}

/**
 * A stable fingerprint of the request body.
 *
 * Object key order varies between clients and between serialisations of the
 * same object, so keys are sorted before hashing; otherwise the same request
 * sent twice could look like two different ones and defeat the whole
 * mechanism.
 */
export function fingerprintPayload(payload: unknown): string {
  return hashString(stableStringify(payload));
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`);
  return `{${entries.join(',')}}`;
}

/**
 * FNV-1a, 64-bit.
 *
 * This is a fingerprint for equality, not a security primitive: it decides
 * whether two requests are the same request. It is deliberately synchronous
 * and dependency-free so it behaves identically in Deno, Node and the mobile
 * runtime, which matters because the client computes the same fingerprint
 * when queueing an offline change.
 */
function hashString(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index));
    hash = (hash * prime) & mask;
  }

  return hash.toString(16).padStart(16, '0');
}

/**
 * Runs a state-changing operation under the idempotency contract.
 *
 * The claim is committed on its own before the handler runs. Doing it inside
 * the handler's transaction would mean a rollback also erased the claim, and
 * two concurrent replays would both proceed.
 */
export async function withIdempotency<T>(
  database: Database,
  context: RequestContext,
  input: {
    endpoint: string;
    payload: unknown;
    /**
     * Runs only for a key seen for the first time: after the lookup has found
     * no stored answer, before the key is claimed. The router's rate limit
     * sits here, so a replay is never counted and a refusal claims nothing.
     */
    beforeFirstRun?: () => Promise<void>;
  },
  work: () => Promise<{ status: number; body: T; storedBody?: unknown }>,
): Promise<{ status: number; body: T; replayed: boolean }> {
  const fingerprint = fingerprintPayload(input.payload);

  const stored = await findStoredResponse(database, context, {
    endpoint: input.endpoint,
    fingerprint,
  });
  if (stored !== null) {
    return { status: stored.status, body: stored.body as T, replayed: true };
  }

  await input.beforeFirstRun?.();

  try {
    await claimKey(database, context, { endpoint: input.endpoint, fingerprint });
  } catch (error) {
    // A unique-violation here means another request claimed the key between
    // the read above and this insert. Re-reading resolves it into either a
    // replay or an in-flight conflict.
    const race = await findStoredResponse(database, context, {
      endpoint: input.endpoint,
      fingerprint,
    });
    if (race !== null) return { status: race.status, body: race.body as T, replayed: true };
    throw error;
  }

  try {
    const result = await work();
    await storeResponse(database, context, {
      endpoint: input.endpoint,
      status: result.status,
      // The redacted copy when the route supplied one ("never stored",
      // DECISIONS.md §8); otherwise the answer itself.
      body: result.storedBody === undefined ? result.body : result.storedBody,
    });
    return { status: result.status, body: result.body, replayed: false };
  } catch (error) {
    await releaseKey(database, context, input.endpoint);
    throw error;
  }
}
