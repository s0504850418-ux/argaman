import { evaluateLeadStageTransition, isClosedStage } from '@argaman/business-rules';
import type { LeadSource, LeadStage } from '@argaman/shared-types';

import type { SqlExecutor } from '../database.ts';
import { loadServiceAreaIndex } from '../service-areas.ts';
import { parseCsv } from '../workbook/csv.ts';
import { readActivityRows, readLeadRows } from './rows.ts';
import type { ActivityImportRow, ImportRowError, LeadImportRow } from './rows.ts';

/**
 * What an import would do, before it does it.
 *
 * The plan is computed the same way for a preview and for a confirmation —
 * the confirmation simply computes it again inside the transaction and
 * refuses if anything changed — so the only thing a person ever agrees to is
 * what this function said.
 *
 * Three questions are answered against the database and nowhere else:
 *
 *   * **Who is this owner?** By e-mail, exact after trimming and lower-casing,
 *     against the sign-in address of active employees. No display name is
 *     matched, no nearest name is chosen. An address that maps to nobody — no
 *     such person, or a person who has left — is reported by name and blocks
 *     the row.
 *   * **Has this record been imported before?** By `(external_source,
 *     external_id)`. A match is an update or a skip, never a second lead.
 *   * **May this stage change?** By the same rule the pipeline enforces
 *     everywhere else. An export that says a lead went backwards is wrong,
 *     and is refused rather than applied.
 */

export type RowAction = 'create' | 'update' | 'skip' | 'error';

export interface LeadImportRowResult {
  file: 'leads' | 'activities';
  row: number;
  external_id: string | null;
  action: RowAction;
  errors: ImportRowError[];
}

export interface LeadImportSummary {
  leads: {
    total: number;
    valid: number;
    invalid: number;
    would_create: number;
    would_update: number;
    would_skip: number;
  };
  activities: {
    total: number;
    valid: number;
    invalid: number;
    would_create: number;
    would_skip: number;
  };
  /** Sorted, unique, lower-cased. Empty when every owner mapped. */
  unmapped_owners: string[];
  can_import: boolean;
}

export interface ExistingLead {
  id: string;
  external_id: string;
  business_name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  service_area: string | null;
  source: LeadSource;
  notes: string | null;
  assigned_employee_id: string | null;
  stage: LeadStage;
  next_follow_up_at: Date | null;
  lost_reason: string | null;
  version: number;
}

export interface DetailChange {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface PlannedLead {
  row: LeadImportRow;
  ownerId: string | null;
}

export interface PlannedLeadUpdate extends PlannedLead {
  existing: ExistingLead;
  details: DetailChange | null;
  owner: { from: string | null; to: string | null } | null;
  followUp: { from: string | null; to: string | null } | null;
  stage: { from: LeadStage; to: LeadStage } | null;
}

export interface PlannedActivity {
  row: ActivityImportRow;
  actorId: string | null;
  /** Null when the lead is created by this same import. */
  existingLeadId: string | null;
}

export interface LeadImportPlan {
  summary: LeadImportSummary;
  results: LeadImportRowResult[];
  creates: PlannedLead[];
  updates: PlannedLeadUpdate[];
  skips: LeadImportRow[];
  activities: PlannedActivity[];
}

export interface PlanInput {
  externalSource: string;
  leadsCsv: string;
  activitiesCsv: string | null;
}

/** Resolved e-mail addresses: an employee id, or why there is none. */
interface OwnerLookup {
  byEmail: Map<string, string>;
  ambiguous: Set<string>;
}

async function lookupOwners(sql: SqlExecutor, emails: readonly string[]): Promise<OwnerLookup> {
  const byEmail = new Map<string, string>();
  const ambiguous = new Set<string>();
  if (emails.length === 0) return { byEmail, ambiguous };

  /*
   * The address an employee signs in with, held by Supabase Auth.
   *
   * The employee record carries no e-mail of its own, and adding one would
   * be a second copy of the identity that already exists. The auth user is
   * the identity, so it is what an export's owner address is matched to.
   */
  const rows = await sql.query<{ id: string; email: string }>(
    `select e.id, lower(btrim(u.email)) as email
       from public.employees e
       join auth.users u on u.id = e.auth_user_id
      where e.status = 'active' and e.deleted_at is null and u.email is not null
        and lower(btrim(u.email)) = any($1::text[])`,
    [emails],
  );

  for (const row of rows) {
    if (byEmail.has(row.email) || ambiguous.has(row.email)) {
      // Two active people share an address. Choosing one would be a guess.
      byEmail.delete(row.email);
      ambiguous.add(row.email);
    } else {
      byEmail.set(row.email, row.id);
    }
  }
  return { byEmail, ambiguous };
}

async function lookupExistingLeads(
  sql: SqlExecutor,
  source: string,
  externalIds: readonly string[],
): Promise<Map<string, ExistingLead>> {
  const found = new Map<string, ExistingLead>();
  if (externalIds.length === 0) return found;

  const rows = await sql.query<ExistingLead>(
    `select id, external_id, business_name, contact_name, phone, email, address, service_area,
            source::text as source, notes, assigned_employee_id, stage::text as stage,
            next_follow_up_at, lost_reason, version
       from public.leads
      where external_source = $1 and external_id = any($2::text[]) and deleted_at is null`,
    [source, externalIds],
  );
  for (const row of rows) found.set(row.external_id, row);
  return found;
}

async function lookupExistingActivities(
  sql: SqlExecutor,
  source: string,
  externalIds: readonly string[],
): Promise<Set<string>> {
  if (externalIds.length === 0) return new Set();
  const rows = await sql.query<{ external_id: string }>(
    `select external_id from public.lead_activities
      where external_source = $1 and external_id = any($2::text[])`,
    [source, externalIds],
  );
  return new Set(rows.map((row) => row.external_id));
}

const DETAIL_FIELDS = [
  ['business_name', 'businessName'],
  ['contact_name', 'contactName'],
  ['phone', 'phone'],
  ['email', 'email'],
  ['address', 'address'],
  ['service_area', 'serviceArea'],
  ['source', 'source'],
  ['notes', 'notes'],
] as const;

function detailChanges(existing: ExistingLead, row: LeadImportRow): DetailChange | null {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [column, field] of DETAIL_FIELDS) {
    const previous = existing[column];
    const next = row[field];
    if (previous !== next) {
      before[column] = previous;
      after[column] = next;
    }
  }
  return Object.keys(after).length === 0 ? null : { before, after };
}

export async function planLeadImport(sql: SqlExecutor, input: PlanInput): Promise<LeadImportPlan> {
  const leadsRead = readLeadRows(parseCsv(input.leadsCsv));
  // One spelling per area, as for every other write of it (service-areas.ts).
  // Settled here rather than at the write, so the preview shows what is stored.
  const areas = await loadServiceAreaIndex(sql);
  for (const row of leadsRead.rows) row.serviceArea = areas.resolve(row.serviceArea);
  const activitiesRead =
    input.activitiesCsv === null
      ? { rows: [], errors: [] }
      : readActivityRows(parseCsv(input.activitiesCsv));

  const results: LeadImportRowResult[] = [];
  const invalidLeadRows = new Set<number>();

  for (const error of leadsRead.errors) {
    invalidLeadRows.add(error.row);
  }

  // Owners and actors are resolved in one query, by address.
  const emails = new Set<string>();
  for (const row of leadsRead.rows) if (row.ownerEmail !== null) emails.add(row.ownerEmail);
  for (const row of activitiesRead.rows) if (row.actorEmail !== null) emails.add(row.actorEmail);
  const owners = await lookupOwners(sql, [...emails]);
  const unmapped = new Set<string>();

  const resolveEmail = (email: string | null): { id: string | null; ok: boolean } => {
    if (email === null) return { id: null, ok: true };
    const id = owners.byEmail.get(email);
    if (id === undefined) {
      unmapped.add(email);
      return { id: null, ok: false };
    }
    return { id, ok: true };
  };

  const existing = await lookupExistingLeads(
    sql,
    input.externalSource,
    leadsRead.rows.map((row) => row.externalId),
  );

  const creates: PlannedLead[] = [];
  const updates: PlannedLeadUpdate[] = [];
  const skips: LeadImportRow[] = [];
  /** External ids that will exist once the import runs: created, updated or skipped. */
  const knownLeadIds = new Map<string, string | null>();

  for (const row of leadsRead.rows) {
    const errors: ImportRowError[] = [];
    const owner = resolveEmail(row.ownerEmail);
    if (!owner.ok) {
      errors.push({
        row: row.row,
        column: 'owner_email',
        code: owners.ambiguous.has(row.ownerEmail ?? '') ? 'AMBIGUOUS_OWNER' : 'UNMAPPED_OWNER',
        message: owners.ambiguous.has(row.ownerEmail ?? '')
          ? 'הכתובת שייכת ליותר מעובד פעיל אחד. אין דרך לבחור.'
          : 'לא נמצא עובד פעיל עם הכתובת הזו. הליד לא ייובא עד שהמיפוי יתוקן.',
      });
    }

    const current = existing.get(row.externalId);

    if (current === undefined) {
      if (errors.length === 0) {
        creates.push({ row, ownerId: owner.id });
        knownLeadIds.set(row.externalId, null);
        results.push({
          file: 'leads',
          row: row.row,
          external_id: row.externalId,
          action: 'create',
          errors,
        });
      }
    } else {
      let stage: PlannedLeadUpdate['stage'] = null;
      if (current.stage !== row.stage) {
        if (isClosedStage(current.stage)) {
          errors.push({
            row: row.row,
            column: 'stage',
            code: 'STAGE_LOCKED',
            message: `הליד כבר נסגר במערכת (${current.stage}) ואינו משתנה בייבוא.`,
          });
        } else {
          const verdict = evaluateLeadStageTransition({
            from: current.stage,
            to: row.stage,
            actor: { kind: 'employee', role: 'owner_admin', isAssignedToRecord: true },
            lostReason: row.lostReason,
          });
          if (verdict.ok) {
            stage = { from: current.stage, to: row.stage };
          } else {
            errors.push({
              row: row.row,
              column: 'stage',
              code: 'STAGE_NOT_ALLOWED',
              message: verdict.message,
            });
          }
        }
      }

      if (errors.length === 0) {
        const details = detailChanges(current, row);
        const ownerChange =
          current.assigned_employee_id === owner.id
            ? null
            : { from: current.assigned_employee_id, to: owner.id };
        const currentFollowUp =
          current.next_follow_up_at === null ? null : current.next_follow_up_at.toISOString();
        const followUp =
          currentFollowUp === row.nextFollowUpAt
            ? null
            : { from: currentFollowUp, to: row.nextFollowUpAt };

        knownLeadIds.set(row.externalId, current.id);

        if (details === null && ownerChange === null && followUp === null && stage === null) {
          skips.push(row);
          results.push({
            file: 'leads',
            row: row.row,
            external_id: row.externalId,
            action: 'skip',
            errors,
          });
        } else {
          updates.push({
            row,
            ownerId: owner.id,
            existing: current,
            details,
            owner: ownerChange,
            followUp,
            stage,
          });
          results.push({
            file: 'leads',
            row: row.row,
            external_id: row.externalId,
            action: 'update',
            errors,
          });
        }
      }
    }

    if (errors.length > 0) {
      invalidLeadRows.add(row.row);
      results.push({
        file: 'leads',
        row: row.row,
        external_id: row.externalId,
        action: 'error',
        errors,
      });
    }
  }

  // Parser errors, grouped per row so the screen shows one line per row.
  const parserErrorsByRow = new Map<number, ImportRowError[]>();
  for (const error of leadsRead.errors) {
    const list = parserErrorsByRow.get(error.row) ?? [];
    list.push(error);
    parserErrorsByRow.set(error.row, list);
  }
  for (const [row, errors] of parserErrorsByRow) {
    results.push({ file: 'leads', row, external_id: null, action: 'error', errors });
  }

  // Activities: append-only, so an existing one is skipped and never rewritten.
  const existingActivities = await lookupExistingActivities(
    sql,
    input.externalSource,
    activitiesRead.rows.map((row) => row.externalId),
  );
  const leadsInFile = new Set(leadsRead.rows.map((row) => row.externalId));
  const leadsOnlyInDatabase = await lookupExistingLeads(
    sql,
    input.externalSource,
    activitiesRead.rows.map((row) => row.leadExternalId).filter((id) => !leadsInFile.has(id)),
  );

  const activities: PlannedActivity[] = [];
  let activitySkips = 0;
  let activityInvalid = 0;

  for (const row of activitiesRead.rows) {
    const errors: ImportRowError[] = [];
    const actor = resolveEmail(row.actorEmail);
    if (!actor.ok) {
      errors.push({
        row: row.row,
        column: 'actor_email',
        code: 'UNMAPPED_OWNER',
        message: 'לא נמצא עובד פעיל עם הכתובת הזו.',
      });
    }

    let existingLeadId: string | null = null;
    if (knownLeadIds.has(row.leadExternalId)) {
      existingLeadId = knownLeadIds.get(row.leadExternalId) ?? null;
    } else if (leadsOnlyInDatabase.has(row.leadExternalId)) {
      existingLeadId = leadsOnlyInDatabase.get(row.leadExternalId)!.id;
    } else if (leadsInFile.has(row.leadExternalId)) {
      errors.push({
        row: row.row,
        column: 'lead_external_id',
        code: 'LEAD_ROW_INVALID',
        message: 'שורת הליד שהפעילות שייכת לה נדחתה.',
      });
    } else {
      errors.push({
        row: row.row,
        column: 'lead_external_id',
        code: 'UNKNOWN_LEAD',
        message: 'לא נמצא ליד עם המזהה הזה, לא בקובץ ולא במערכת.',
      });
    }

    if (errors.length > 0) {
      activityInvalid += 1;
      results.push({
        file: 'activities',
        row: row.row,
        external_id: row.externalId,
        action: 'error',
        errors,
      });
      continue;
    }

    if (existingActivities.has(row.externalId)) {
      activitySkips += 1;
      results.push({
        file: 'activities',
        row: row.row,
        external_id: row.externalId,
        action: 'skip',
        errors,
      });
      continue;
    }

    activities.push({ row, actorId: actor.id, existingLeadId });
    results.push({
      file: 'activities',
      row: row.row,
      external_id: row.externalId,
      action: 'create',
      errors,
    });
  }

  const activityParserErrors = new Map<number, ImportRowError[]>();
  for (const error of activitiesRead.errors) {
    const list = activityParserErrors.get(error.row) ?? [];
    list.push(error);
    activityParserErrors.set(error.row, list);
  }
  for (const [row, errors] of activityParserErrors) {
    activityInvalid += 1;
    results.push({ file: 'activities', row, external_id: null, action: 'error', errors });
  }

  results.sort((left, right) =>
    left.file === right.file ? left.row - right.row : left.file === 'leads' ? -1 : 1,
  );

  const leadsInvalid = invalidLeadRows.size;
  const leadsTotal = leadsRead.rows.length + parserErrorsByRow.size;
  const activitiesTotal = activitiesRead.rows.length + activityParserErrors.size;

  const summary: LeadImportSummary = {
    leads: {
      total: leadsTotal,
      valid: creates.length + updates.length + skips.length,
      invalid: leadsInvalid,
      would_create: creates.length,
      would_update: updates.length,
      would_skip: skips.length,
    },
    activities: {
      total: activitiesTotal,
      valid: activities.length + activitySkips,
      invalid: activityInvalid,
      would_create: activities.length,
      would_skip: activitySkips,
    },
    unmapped_owners: [...unmapped].sort(),
    can_import: leadsInvalid === 0 && activityInvalid === 0 && leadsTotal > 0,
  };

  return { summary, results, creates, updates, skips, activities };
}
