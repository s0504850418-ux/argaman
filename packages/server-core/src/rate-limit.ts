import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';

/**
 * Throttling for the endpoints where abuse would cost something.
 *
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 8 sets the shape: Supabase Auth's
 * own limits cover login, password reset and OTP, and this layer adds per-user
 * throttling inside the API for sensitive custom endpoints, "to blunt
 * abuse/duplicate-spam beyond what idempotency alone prevents".
 *
 * Three decisions worth stating, because each has a cost that was accepted
 * rather than overlooked.
 *
 * **Named endpoints, not a blanket limit.** Every limited request costs one
 * write, so a global limit would put a write in front of every read in the
 * system — including the customer app's balance screen, which legitimately
 * asks about several sites at once. The checklist names sensitive endpoints,
 * and that is what this is. Reading is limited only where reading is the abuse
 * (search, and signing download links for attachments).
 *
 * **Per actor, not per IP.** Every route in this API requires an authenticated
 * caller, so an actor id is always available and is the thing worth limiting:
 * a shared office address must not throttle four people because one of them is
 * busy, and a phone changing cell towers must not reset its own allowance.
 * Unauthenticated abuse never reaches a handler, and Supabase's own limits sit
 * in front of the endpoints that issue tokens.
 *
 * **Generous, and set against real use.** A limit that a busy office trips on
 * an ordinary morning would be turned off within a week. Each number below is
 * an order of magnitude above what the work looks like, so tripping one means
 * a script, a stuck retry loop, or a person doing something they should
 * telephone about.
 */

export interface RateLimitPolicy {
  /** The shared allowance this operation draws on. */
  bucket: string;
  /** Requests permitted per window, per actor. */
  limit: number;
  windowSeconds: number;
  /**
   * A sentence added to the refusal, for an operation where "wait" is not the
   * whole answer. It says what to do instead, never which limit was hit.
   */
  refusalHint?: string;
}

const MINUTE = 60;
const HOUR = 3600;

/**
 * The limits, keyed by `METHOD pattern` exactly as the router knows them.
 *
 * Kept as one table rather than as a field on each route so the whole policy
 * can be read, reviewed and tested in one place; a limit scattered across
 * seventy route definitions is a limit nobody can audit.
 */
export const RATE_LIMIT_POLICIES: Readonly<Record<string, RateLimitPolicy>> = {
  // --- creation, where a duplicate is a real record --------------------------
  // A branch raising more than thirty faults an hour is not reporting faults.
  'POST /tickets': { bucket: 'tickets.create', limit: 30, windowSeconds: HOUR },
  // An emergency is rare by definition. Ten an hour covers a multi-branch
  // customer having a genuinely terrible morning. Per person, never per site:
  // a limit shared by a site would let one colleague's stuck retry loop take
  // the emergency line away from everybody else there. A replayed request
  // (the same Idempotency-Key) is not counted, and neither is one the schema
  // refuses, so a person's first real call of the hour is always served
  // (router.ts). The refusal points at the telephone, because "wait an hour"
  // is not an answer to an emergency.
  'POST /sos': {
    bucket: 'sos.create',
    limit: 10,
    windowSeconds: HOUR,
    refusalHint: 'לקריאה דחופה התקשרו למשרד ארגמן.',
  },
  'POST /overages': { bucket: 'overages.create', limit: 60, windowSeconds: HOUR },
  'POST /quotes': { bucket: 'quotes.create', limit: 60, windowSeconds: HOUR },

  // --- approvals and other decisions that move money ------------------------
  'POST /overages/:id/customer-decision': {
    bucket: 'overages.decide',
    limit: 60,
    windowSeconds: HOUR,
  },
  'POST /overages/:id/manual-approval': {
    bucket: 'overages.decide',
    limit: 60,
    windowSeconds: HOUR,
  },
  'POST /overages/:id/manual-fallback': {
    bucket: 'overages.decide',
    limit: 60,
    windowSeconds: HOUR,
  },
  'POST /overages/:id/management-review': {
    bucket: 'overages.decide',
    limit: 60,
    windowSeconds: HOUR,
  },
  'POST /quotes/:id/approve': { bucket: 'quotes.decide', limit: 60, windowSeconds: HOUR },
  'POST /quotes/:id/record-outcome': { bucket: 'quotes.decide', limit: 60, windowSeconds: HOUR },

  // --- finance ---------------------------------------------------------------
  'POST /charges/:id/payment': { bucket: 'finance.write', limit: 120, windowSeconds: HOUR },
  'POST /credit-notes': { bucket: 'finance.write', limit: 60, windowSeconds: HOUR },
  // Salary records (finding 19): the owner typing the staff in, not a loop.
  'POST /salaries': { bucket: 'finance.write', limit: 60, windowSeconds: HOUR },
  'POST /expenses': { bucket: 'finance.write', limit: 300, windowSeconds: HOUR },

  /*
   * The heavy jobs.
   *
   * Both walk every site and write in bulk, and both are idempotent, so a
   * second run is not a correctness problem — it is a load problem. A handful
   * an hour is more than a person ever needs and far less than a stuck retry
   * loop would produce.
   */
  'POST /billing/run': { bucket: 'jobs.heavy', limit: 6, windowSeconds: HOUR },
  // The dialog's dry run (finding 14): the same pass rolled back, so it costs
  // what a run costs — its own bucket, or every preview would eat the run's
  // budget before the person confirms.
  'GET /billing/preview': { bucket: 'jobs.preview', limit: 12, windowSeconds: HOUR },
  'POST /scheduling/generate': { bucket: 'jobs.heavy', limit: 6, windowSeconds: HOUR },

  // --- uploads ---------------------------------------------------------------
  // Each one signs a URL and reserves a key in the bucket, so the limit exists
  // to stop a loop filling storage rather than to ration photographs.
  'POST /tickets/:id/attachments': { bucket: 'uploads.create', limit: 120, windowSeconds: HOUR },
  'POST /expenses/import': { bucket: 'uploads.import', limit: 20, windowSeconds: HOUR },
  'POST /expenses/import/:id/parse': { bucket: 'uploads.import', limit: 60, windowSeconds: HOUR },
  /*
   * The expense import's last two steps (release gates, item 22). Both read
   * the whole workbook again, and the confirmation writes every row, so they
   * are limited like the lead import's two steps: an allowance of their own,
   * apart from the upload's, and a confirmation ceiling above the preview's so
   * a person who previewed a stubborn file many times can still confirm the
   * one they finally got right.
   */
  'POST /expenses/import/:id/preview': {
    bucket: 'uploads.import.review',
    limit: 60,
    windowSeconds: HOUR,
  },
  'POST /expenses/import/:id/confirm': {
    bucket: 'uploads.import.review',
    limit: 90,
    windowSeconds: HOUR,
  },

  // --- reads that are expensive to serve ------------------------------------
  // The one limited read. Search scans four tables per term, and a script
  // walking the alphabet through it is the cheapest way to enumerate a
  // customer list.
  'GET /search': { bucket: 'search.read', limit: 120, windowSeconds: 5 * MINUTE },
  /*
   * The one download. There is no export endpoint in this API — no CSV, XLSX
   * or PDF is generated, and every list is paginated with a hard ceiling — so
   * the only way to take files away in bulk is to ask for one signed link
   * after another. A customer's ticket page asks for one per photo, which is a
   * handful; six hundred an hour is a person reading sixty such pages, and a
   * script walking every attachment it can reach meets the limit instead.
   */
  'GET /tickets/:id/attachments/:attachmentId/url': {
    bucket: 'downloads.sign',
    limit: 600,
    windowSeconds: HOUR,
  },

  // --- permission changes ----------------------------------------------------
  // Not expensive, but each one is audited and reaches someone's access.
  'PATCH /customer-users/:id': { bucket: 'access.change', limit: 60, windowSeconds: HOUR },
  'PATCH /employees/:id': { bucket: 'access.change', limit: 60, windowSeconds: HOUR },
  'POST /sites/:id/plan/change': { bucket: 'plans.change', limit: 30, windowSeconds: HOUR },
  'POST /sites/:id/plan/freeze': { bucket: 'plans.change', limit: 30, windowSeconds: HOUR },

  // --- identity operations ---------------------------------------------------
  // Each one sends somebody an e-mail on this system's behalf. Supabase's own
  // limits sit in front of the address that receives it; this one sits in
  // front of the actor who asks, so a stuck retry loop in the Admin cannot
  // turn a support action into a mail flood.
  'POST /employees/invite': { bucket: 'identity.email', limit: 30, windowSeconds: HOUR },
  'POST /customer-users/invite': { bucket: 'identity.email', limit: 30, windowSeconds: HOUR },
  'POST /profile/password-reset': {
    bucket: 'profile.password_reset',
    limit: 6,
    windowSeconds: HOUR,
    refusalHint: 'נשלחו כבר כמה קישורי איפוס. בדקו את תיבת הדוא״ל שלכם.',
  },
  'POST /employees/:id/password-reset': {
    bucket: 'identity.email',
    limit: 30,
    windowSeconds: HOUR,
  },
  'POST /customer-users/:id/password-reset': {
    bucket: 'identity.email',
    limit: 30,
    windowSeconds: HOUR,
  },

  // --- the second factor (Doc 2 §19.2) ---------------------------------------
  // Redeeming a recovery code is the one place a guess is worth something: a
  // code removes the account's factor. Six tries in fifteen minutes is room
  // for a person mistyping from a sheet of paper and nothing like room for a
  // search of a 60-bit space. Every refusal inside the allowance is also
  // audited (routes/mfa.ts).
  'POST /me/mfa/recovery': { bucket: 'mfa.recovery', limit: 6, windowSeconds: 15 * MINUTE },
  // Managing the factor itself: new codes, removing a factor, resetting
  // somebody else's. Rare by nature; each one is audited.
  'POST /me/mfa/recovery-codes': { bucket: 'mfa.manage', limit: 10, windowSeconds: HOUR },
  'DELETE /me/mfa/factors/:id': { bucket: 'mfa.manage', limit: 10, windowSeconds: HOUR },
  'POST /employees/:id/mfa/reset': { bucket: 'mfa.manage', limit: 10, windowSeconds: HOUR },

  // --- CRM -------------------------------------------------------------------
  // A lead is a record somebody has to read later, and a conversion creates a
  // customer and a site. Both are idempotent per key, so these are load
  // limits rather than duplicate guards — and both are far above what a busy
  // office does in an hour.
  'POST /leads': { bucket: 'leads.create', limit: 120, windowSeconds: HOUR },
  'POST /leads/:id/convert': { bucket: 'leads.convert', limit: 60, windowSeconds: HOUR },

  /*
   * The one-time import, the same shape as the expense import: one allowance,
   * two ceilings. A preview reads and plans two whole files and records them;
   * a confirmation plans them again and writes every row. Twenty previews an
   * hour is a person fixing a stubborn file many times over, and the
   * confirmation's higher ceiling means that person can still confirm the
   * file they finally got right.
   */
  'POST /lead-imports': { bucket: 'leads.import', limit: 20, windowSeconds: HOUR },
  'POST /lead-imports/:id/confirm': { bucket: 'leads.import', limit: 30, windowSeconds: HOUR },
};

/** The policy for a route, or null where the route is not limited. */
export function policyFor(method: string, pattern: string): RateLimitPolicy | null {
  // A Map lookup rather than property access: the key is built from a request,
  // and a plain object would answer `constructor` with something that is not a
  // policy.
  return POLICY_INDEX.get(`${method} ${pattern}`) ?? null;
}

const POLICY_INDEX = new Map<string, RateLimitPolicy>(Object.entries(RATE_LIMIT_POLICIES));

/**
 * The window an instant falls in.
 *
 * Truncated to a multiple of the window length since the epoch, so every
 * instance of the function agrees on where a window starts without
 * coordinating. Two instances counting into different windows would each
 * enforce their own limit, which is the memory-counter failure this table
 * exists to avoid.
 */
export function windowStart(now: Date, windowSeconds: number): Date {
  const size = windowSeconds * 1000;
  return new Date(Math.floor(now.getTime() / size) * size);
}

/** Who the allowance belongs to. Never a name, an e-mail or a phone number. */
export function subjectOf(context: RequestContext): string {
  return context.actor.kind === 'employee'
    ? `employee:${context.actor.employeeId}`
    : `customer_user:${context.actor.customerUserId}`;
}

export interface RateLimitVerdict {
  allowed: boolean;
  /** Requests left in this window. Zero once the limit is reached. */
  remaining: number;
  /** Seconds until the window rolls over. */
  retryAfterSeconds: number;
}

/**
 * Counts one request against a policy and says whether it may proceed.
 *
 * The increment and the read are one statement. Two requests arriving together
 * would otherwise both read the old count and both be allowed, which is exactly
 * the burst a limit is for.
 *
 * A refused request still counts. That is deliberate: an actor hammering the
 * endpoint does not get a fresh allowance by being refused, and the window has
 * to pass before anything succeeds again.
 */
export async function consumeRateLimit(
  sql: SqlExecutor,
  input: { policy: RateLimitPolicy; subject: string; now: Date },
): Promise<RateLimitVerdict> {
  const start = windowStart(input.now, input.policy.windowSeconds);

  const rows = await sql.query<{ request_count: number }>(
    `insert into public.rate_limit_counters (bucket, subject, window_start, request_count)
     values ($1, $2, $3::timestamptz, 1)
     on conflict (bucket, subject, window_start)
     do update set request_count = public.rate_limit_counters.request_count + 1
     returning request_count`,
    [input.policy.bucket, input.subject, start.toISOString()],
  );

  const count = rows[0]?.request_count ?? 1;
  const elapsedSeconds = Math.floor((input.now.getTime() - start.getTime()) / 1000);

  return {
    allowed: count <= input.policy.limit,
    remaining: Math.max(0, input.policy.limit - count),
    retryAfterSeconds: Math.max(1, input.policy.windowSeconds - elapsedSeconds),
  };
}

/**
 * The refusal.
 *
 * `RATE_LIMITED` is already in the frozen code list and maps to 429. The
 * message says how long to wait rather than which limit was hit: the second is
 * a map of what is worth attacking.
 *
 * A subclass rather than a plain `ApiError` so the router can put the wait on
 * a `Retry-After` header without parsing it back out of a sentence.
 */
export class RateLimitedError extends ApiError {
  readonly retryAfterSeconds: number;

  constructor(verdict: RateLimitVerdict, policy?: RateLimitPolicy) {
    const hint = policy?.refusalHint === undefined ? '' : ` ${policy.refusalHint}`;
    super(
      API_ERROR_CODES.RATE_LIMITED,
      `בוצעו יותר מדי בקשות. נסו שוב בעוד ${waitInWords(verdict.retryAfterSeconds)}.${hint}`,
      { cause: `rate limit exceeded; retry after ${String(verdict.retryAfterSeconds)}s` },
    );
    this.name = 'RateLimitedError';
    this.retryAfterSeconds = verdict.retryAfterSeconds;
  }
}

/** "45 שניות" or "12 דקות" — a person reads minutes, a client reads Retry-After. */
export function waitInWords(seconds: number): string {
  if (seconds < 120) return `${String(seconds)} שניות`;
  return `${String(Math.ceil(seconds / 60))} דקות`;
}

/**
 * Drops windows that have closed.
 *
 * Nothing reads a counter once its window has passed, so the rows are pure
 * growth. Called from the scheduled maintenance job rather than from the
 * request path: a delete on every request would be a second write on the
 * endpoints that are already the busiest.
 */
export async function pruneRateLimits(
  sql: SqlExecutor,
  input: { olderThan: Date },
): Promise<number> {
  const rows = await sql.query<{ id: string }>(
    `delete from public.rate_limit_counters
      where window_start < $1::timestamptz
      returning bucket as id`,
    [input.olderThan.toISOString()],
  );
  return rows.length;
}
