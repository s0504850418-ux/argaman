import {
  businessDate,
  periodOfRow,
  serviceWindowOf,
  sosArrivalCommitment,
  versionStatusOn,
} from '@argaman/business-rules';
import type { ServiceSchedule, ServiceWindow, SosArrivalCommitment } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';
import { toIsoString } from './pagination.ts';
import { inEffectOnSql } from './versions-sql.ts';

/**
 * A site's contract terms, read (DECISIONS.md section 37, 2026-09-27).
 *
 * Versioned by date exactly as plans are, so "the terms in force" is a lookup
 * by date, and a call remembers the version it was opened under
 * (`sos_requests.contract_terms_id`). Versions are immutable in the database,
 * which is what makes that pointer a snapshot.
 */

export interface ContractTermsRow {
  id: string;
  site_id: string;
  service_schedule: ServiceSchedule | null;
  night_coverage: boolean;
  /** Null: the plan's rate applies. Never zero. */
  agreed_sos_rate: string | null;
  notes: string | null;
  valid_from: IsoDate;
  valid_to: IsoDate | null;
  change_reason: string | null;
  created_by_employee_id: string;
  created_by_name: string | null;
  created_at: Date;
}

const TERMS_COLUMNS = `t.id, t.site_id, t.service_schedule, t.night_coverage,
       t.agreed_sos_rate::text as agreed_sos_rate, t.notes,
       t.valid_from::text as valid_from, t.valid_to::text as valid_to, t.change_reason,
       t.created_by_employee_id,
       (select e.full_name from public.employees e where e.id = t.created_by_employee_id) as created_by_name,
       t.created_at`;

/** The version in force on a business date, or null when the site had none. */
export async function contractTermsInForce(
  sql: SqlExecutor,
  siteId: string,
  onDate: IsoDate,
): Promise<ContractTermsRow | null> {
  const rows = await sql.query<ContractTermsRow>(
    `select ${TERMS_COLUMNS}
       from public.site_contract_terms t
      where t.site_id = $1 and ${inEffectOnSql('t', '$2::date')}`,
    [siteId, onDate],
  );
  return rows[0] ?? null;
}

/** One version by id — the snapshot a call carries. */
export async function loadContractTerms(
  sql: SqlExecutor,
  id: string | null,
): Promise<ContractTermsRow | null> {
  if (id === null) return null;
  const rows = await sql.query<ContractTermsRow>(
    `select ${TERMS_COLUMNS} from public.site_contract_terms t where t.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Every version of a site, newest first. */
export async function listContractTerms(
  sql: SqlExecutor,
  siteId: string,
): Promise<ContractTermsRow[]> {
  return sql.query<ContractTermsRow>(
    `select ${TERMS_COLUMNS}
       from public.site_contract_terms t
      where t.site_id = $1
      order by t.valid_from desc`,
    [siteId],
  );
}

export function windowOfTerms(terms: ContractTermsRow | null): ServiceWindow {
  return serviceWindowOf(
    terms === null
      ? null
      : { service_schedule: terms.service_schedule, night_coverage: terms.night_coverage },
  );
}

/**
 * The commitment a call opened at `openedAt` at this site gets, and the terms
 * it was computed from. The one place a server path computes a commitment;
 * the arithmetic itself is `sosCommitmentStart` (business-rules).
 */
export async function sosCommitmentForSite(
  sql: SqlExecutor,
  siteId: string,
  openedAt: Date,
): Promise<{
  terms: ContractTermsRow | null;
  window: ServiceWindow;
  commitment: SosArrivalCommitment;
}> {
  const terms = await contractTermsInForce(sql, siteId, businessDate(openedAt));
  const window = windowOfTerms(terms);
  return { terms, window, commitment: sosArrivalCommitment(openedAt, window) };
}

/**
 * The wire shape of one version. With `onDate`, it carries `status` — where the
 * version stands on that business date, from the one rule — so no screen
 * works it out from `valid_to` (release-gates round, 2026-09-27).
 */
export function serialiseContractTerms(terms: ContractTermsRow, onDate?: IsoDate) {
  return {
    ...(onDate === undefined ? {} : { status: versionStatusOn(periodOfRow(terms), onDate) }),
    id: terms.id,
    site_id: terms.site_id,
    service_schedule: terms.service_schedule,
    night_coverage: terms.night_coverage,
    agreed_sos_rate: terms.agreed_sos_rate,
    notes: terms.notes,
    valid_from: terms.valid_from,
    valid_to: terms.valid_to,
    change_reason: terms.change_reason,
    created_by_employee_id: terms.created_by_employee_id,
    created_by_name: terms.created_by_name,
    created_at: toIsoString(terms.created_at),
  };
}

/** The window as the customer and the office may see it: no rate, no notes. */
export function serialiseServiceWindow(window: ServiceWindow) {
  return {
    source: window.source,
    night_coverage: window.nightCoverage,
    schedule: window.schedule,
  };
}
