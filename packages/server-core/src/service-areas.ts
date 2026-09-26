import { normaliseServiceArea, serviceAreaKey } from '@argaman/shared-validation';

import type { SqlExecutor } from './database.ts';

/**
 * Service areas: one spelling per area.
 *
 * `service_area` is free text on a site and on a lead, and nothing stopped
 * "ירושלים", "ירושלים " and "ירושלים  " becoming three areas. The owner asked
 * for a list instead of a text box (owner instruction, part E, 2026-09-27),
 * without inventing a list of regions: the choices are the areas already in
 * use, and a new one is typed only when none of them fits.
 *
 * The screens show the list; this module is what keeps it clean. Every write
 * of `service_area` passes through `canonicalServiceArea`: the value is
 * trimmed and its inner whitespace collapsed, and when it matches an area
 * already in use — ignoring case and spacing — the spelling already in use is
 * stored instead. "י-ם" is not caught here and is not meant to be; the person
 * saw "ירושלים" in the list before typing it.
 *
 * There is no table of areas and no migration: the areas are read from the
 * records that carry them, so an area nobody uses any more simply stops being
 * offered. What makes two spellings one area is defined in shared-validation,
 * because the forms ask the same question.
 */

function compareAreas(a: string, b: string): number {
  return a.localeCompare(b, 'he');
}

/** A spelling as stored, and how many records store it. */
export interface ServiceAreaUsage {
  area: string;
  uses: number;
}

/**
 * The areas in use, one entry each, in list order.
 *
 * Where records disagree on the spelling of one area, the one most records
 * use wins, and a tie goes to the first in list order — so the answer does
 * not depend on the order the database returned the rows in.
 */
export function groupServiceAreas(usage: readonly ServiceAreaUsage[]): string[] {
  const byKey = new Map<string, Map<string, number>>();
  for (const { area, uses } of usage) {
    const spelling = normaliseServiceArea(area);
    if (spelling === null) continue;
    const key = serviceAreaKey(spelling);
    const spellings = byKey.get(key) ?? new Map<string, number>();
    spellings.set(spelling, (spellings.get(spelling) ?? 0) + uses);
    byKey.set(key, spellings);
  }

  const areas: string[] = [];
  for (const spellings of byKey.values()) {
    const [winner] = [...spellings.entries()].sort(
      ([a, aUses], [b, bUses]) => bUses - aUses || compareAreas(a, b),
    );
    if (winner !== undefined) areas.push(winner[0]);
  }
  return areas.sort(compareAreas);
}

/** Whose records the list is read from. */
export interface ServiceAreaScope {
  /** Every site in the tenant, or only `siteIds`. */
  allSites: boolean;
  siteIds: readonly string[];
  /** Leads are staff-only; a caller who may not read them does not see their areas. */
  includeLeads: boolean;
}

const FULL_SCOPE: ServiceAreaScope = { allSites: true, siteIds: [], includeLeads: true };

async function readUsage(sql: SqlExecutor, scope: ServiceAreaScope): Promise<ServiceAreaUsage[]> {
  return sql.query<ServiceAreaUsage>(
    `select area, count(*)::int as uses
       from (
         select s.service_area as area
           from public.sites s
          where s.deleted_at is null
            and s.service_area is not null
            and ($1::boolean or s.id = any($2::uuid[]))
         union all
         select l.service_area
           from public.leads l
          where $3::boolean
            and l.deleted_at is null
            and l.service_area is not null
       ) used
      group by area`,
    [scope.allSites, scope.allSites ? [] : scope.siteIds, scope.includeLeads],
  );
}

/** The areas in use within `scope`, one spelling each, in list order. */
export async function listServiceAreas(
  sql: SqlExecutor,
  scope: ServiceAreaScope,
): Promise<string[]> {
  return groupServiceAreas(await readUsage(sql, scope));
}

/**
 * The areas in use, keyed for matching.
 *
 * `resolve` answers the spelling to store for a value. Once a new area has
 * been resolved it is remembered, so a batch (an import) that introduces an
 * area on one row and misspells its spacing on the next still ends up with
 * one spelling.
 */
export interface ServiceAreaIndex {
  resolve(value: string | null | undefined): string | null;
}

export function serviceAreaIndex(areas: readonly string[]): ServiceAreaIndex {
  const byKey = new Map<string, string>();
  for (const area of areas) byKey.set(serviceAreaKey(area), area);
  return {
    resolve(value) {
      const tidy = normaliseServiceArea(value);
      if (tidy === null) return null;
      const key = serviceAreaKey(tidy);
      const known = byKey.get(key);
      if (known !== undefined) return known;
      byKey.set(key, tidy);
      return tidy;
    },
  };
}

/** The whole tenant's areas, for resolving writes. Writes are staff-only. */
export async function loadServiceAreaIndex(sql: SqlExecutor): Promise<ServiceAreaIndex> {
  return serviceAreaIndex(await listServiceAreas(sql, FULL_SCOPE));
}

/**
 * The spelling to store for one written value.
 *
 * Null and blank stay null without a query, so a PATCH that leaves the field
 * alone costs nothing.
 */
export async function canonicalServiceArea(
  sql: SqlExecutor,
  value: string | null | undefined,
): Promise<string | null> {
  if (normaliseServiceArea(value) === null) return null;
  return (await loadServiceAreaIndex(sql)).resolve(value);
}
