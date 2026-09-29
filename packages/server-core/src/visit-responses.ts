import type { SqlExecutor } from './database.ts';

/**
 * A customer's answer to an upcoming visit (owner instruction, round 2a item
 * 8a, 2026-09-29): "confirm", or "request_change" with an optional date and
 * note. The answers are append-only (`visit_customer_responses`); the latest
 * one is what a visit "carries" and what every screen shows.
 *
 * "Latest" is the newest `created_at`, then the larger id — one answer is one
 * transaction, so two answers never share an instant in practice, and the id
 * only settles the order the database would otherwise leave open.
 *
 * Round 2b item 8 adds the office's "handled" mark. The answers table is
 * frozen append-only, so the mark is its own append-only fact
 * (`visit_change_request_resolutions`): a request counts as resolved when a
 * resolution row is newer than the latest answer, and a newer request_change
 * answer reopens the question by the same comparison. The latest answer
 * therefore carries its `resolution` — the newest resolution written after
 * it, or null.
 */

export interface CustomerResponseResolutionJson {
  resolved_at: string;
  resolved_by_name: string;
  note: string | null;
}

export interface CustomerResponseJson {
  action: 'confirm' | 'request_change';
  /** `YYYY-MM-DD`, on a change request that named a date. */
  requested_date: string | null;
  note: string | null;
  responded_at: string;
  responded_by_name: string;
  /** The office's "handled" mark written after this answer, or null (round 2b item 8). */
  resolution: CustomerResponseResolutionJson | null;
}

interface ResponseRow {
  visit_id: string;
  action: 'confirm' | 'request_change';
  requested_date: string | null;
  note: string | null;
  responded_at: Date;
  responded_by_name: string;
  resolved_at: Date | null;
  resolved_by_name: string | null;
  resolution_note: string | null;
}

/**
 * The latest answer to each of these visits, by visit id; a visit nobody
 * answered is absent. One read for a whole page, over the (visit_id,
 * created_at desc) index the table was made with. Each answer carries the
 * newest resolution written after it, over the resolutions table's own
 * matching index.
 */
export async function loadCustomerResponses(
  sql: SqlExecutor,
  visitIds: readonly string[],
): Promise<Map<string, CustomerResponseJson>> {
  if (visitIds.length === 0) return new Map();
  const rows = await sql.query<ResponseRow>(
    `select distinct on (r.visit_id)
            r.visit_id, r.action, r.requested_date::text as requested_date, r.note,
            r.created_at as responded_at, cu.full_name as responded_by_name,
            done.created_at as resolved_at, e.full_name as resolved_by_name,
            done.resolution_note
       from public.visit_customer_responses r
       join public.customer_users cu on cu.id = r.customer_user_id
       left join lateral (
         select d.created_at, d.resolution_note, d.resolved_by_employee_id
           from public.visit_change_request_resolutions d
          where d.visit_id = r.visit_id and d.created_at > r.created_at
          order by d.created_at desc, d.id desc
          limit 1
       ) done on true
       left join public.employees e on e.id = done.resolved_by_employee_id
      where r.visit_id = any($1::uuid[])
      order by r.visit_id, r.created_at desc, r.id desc`,
    [visitIds],
  );
  return new Map(rows.map((row) => [row.visit_id, serialiseCustomerResponse(row)]));
}

export function serialiseCustomerResponse(row: {
  action: 'confirm' | 'request_change';
  requested_date: string | null;
  note: string | null;
  responded_at: Date;
  responded_by_name: string;
  resolved_at?: Date | null;
  resolved_by_name?: string | null;
  resolution_note?: string | null;
}): CustomerResponseJson {
  return {
    action: row.action,
    requested_date: row.requested_date,
    note: row.note,
    responded_at: row.responded_at.toISOString(),
    responded_by_name: row.responded_by_name,
    resolution:
      row.resolved_at == null
        ? null
        : {
            resolved_at: row.resolved_at.toISOString(),
            resolved_by_name: row.resolved_by_name ?? '',
            note: row.resolution_note ?? null,
          },
  };
}

/**
 * "The latest answer to this response's visit is this response": no later
 * answer to the same visit exists. `alias` names a `visit_customer_responses`
 * row in the calling query; it is a constant written beside the call, checked
 * to be a plain identifier, never input.
 */
export function isLatestResponseSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) {
    throw new Error(`isLatestResponseSql: "${alias}" is not a table alias`);
  }
  return `not exists (
            select 1 from public.visit_customer_responses later
             where later.visit_id = ${alias}.visit_id
               and (later.created_at, later.id) > (${alias}.created_at, ${alias}.id))`;
}

/**
 * "No resolution was written after this answer" — the office has not marked
 * it handled since (round 2b item 8). A resolution older than the answer does
 * not count: a new request_change after a resolution stands open again.
 */
export function isUnresolvedResponseSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) {
    throw new Error(`isUnresolvedResponseSql: "${alias}" is not a table alias`);
  }
  return `not exists (
            select 1 from public.visit_change_request_resolutions handled
             where handled.visit_id = ${alias}.visit_id
               and handled.created_at > ${alias}.created_at)`;
}

/**
 * "This visit's latest answer is a change request the office has not marked
 * handled", for a visit aliased `visitAlias`. The office's "בקשות לשינוי
 * מועד" are the future scheduled visits this holds for; the caller adds those
 * two conditions.
 */
export function latestAnswerIsChangeRequestSql(visitAlias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(visitAlias)) {
    throw new Error(`latestAnswerIsChangeRequestSql: "${visitAlias}" is not a table alias`);
  }
  return `exists (
            select 1 from public.visit_customer_responses asked
             where asked.visit_id = ${visitAlias}.id
               and asked.action = 'request_change'
               and ${isLatestResponseSql('asked')}
               and ${isUnresolvedResponseSql('asked')})`;
}
