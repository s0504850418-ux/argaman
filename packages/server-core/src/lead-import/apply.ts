import type { LeadActivityType, RequestContext } from '@argaman/shared-types';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import type { LeadImportPlan, PlannedLead, PlannedLeadUpdate } from './plan.ts';

/**
 * Writing a plan into the tables, inside the caller's transaction.
 *
 * Every write carries the record's external identity, so a second import of
 * the same export finds it and does nothing; every change reaches the CRM
 * timeline and the audit log the way the same change made by hand would, so a
 * lead imported from the temporary tool reads no differently from one typed
 * in. The one difference is dated honestly: the timeline entry that opens an
 * imported lead says where it came from.
 *
 * Original timestamps are preserved where the schema lets them be: a created
 * lead keeps its `created_at`, `updated_at`, `won_at` and `lost_at` from the
 * export, and an activity keeps its `occurred_at`. A lead that already existed
 * and is changed by a later import is stamped with the time of the change,
 * exactly as any other edit is.
 */

export interface ApplyResult {
  leads_created: number;
  leads_updated: number;
  activities_created: number;
}

async function writeImportedActivity(
  sql: SqlExecutor,
  input: {
    leadId: string;
    type: LeadActivityType;
    actorEmployeeId: string | null;
    body?: string | null;
    previousValue?: Record<string, unknown> | null;
    newValue?: Record<string, unknown> | null;
    occurredAt?: string | null;
    externalSource?: string | null;
    externalId?: string | null;
  },
): Promise<void> {
  await sql.query(
    `insert into public.lead_activities
       (lead_id, activity_type, actor_employee_id, body, previous_value, new_value,
        occurred_at, external_source, external_id)
     values ($1, $2::public.lead_activity_type, $3, $4, $5, $6,
             coalesce($7::timestamptz, now()), $8, $9)`,
    [
      input.leadId,
      input.type,
      input.actorEmployeeId,
      input.body ?? null,
      input.previousValue == null ? null : JSON.stringify(input.previousValue),
      input.newValue == null ? null : JSON.stringify(input.newValue),
      input.occurredAt ?? null,
      input.externalSource ?? null,
      input.externalId ?? null,
    ],
  );
}

async function createLead(
  tx: SqlExecutor,
  context: RequestContext,
  source: string,
  importerId: string,
  planned: PlannedLead,
): Promise<string> {
  const { row } = planned;
  const rows = await tx.query<{ id: string }>(
    `insert into public.leads
       (business_name, contact_name, phone, email, address, service_area, source, notes,
        assigned_employee_id, stage, next_follow_up_at, lost_reason, won_at, lost_at,
        created_by_employee_id, external_source, external_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7::public.lead_source, $8,
             $9, $10::public.lead_stage, $11::timestamptz, $12, $13::timestamptz, $14::timestamptz,
             $15, $16, $17,
             coalesce($18::timestamptz, now()), coalesce($19::timestamptz, $18::timestamptz, now()))
     returning id`,
    [
      row.businessName,
      row.contactName,
      row.phone,
      row.email,
      row.address,
      row.serviceArea,
      row.source,
      row.notes,
      planned.ownerId,
      row.stage,
      row.nextFollowUpAt,
      row.lostReason,
      row.wonAt,
      row.lostAt,
      importerId,
      source,
      row.externalId,
      row.createdAt,
      row.updatedAt,
    ],
  );
  const leadId = rows[0]!.id;

  // The opening entry says where the lead came from, and is dated when the
  // lead was actually opened there rather than when it arrived here.
  await writeImportedActivity(tx, {
    leadId,
    type: 'created',
    actorEmployeeId: importerId,
    newValue: {
      business_name: row.businessName,
      source: row.source,
      imported_from: source,
      external_id: row.externalId,
    },
    occurredAt: row.createdAt,
  });

  if (planned.ownerId !== null) {
    await writeImportedActivity(tx, {
      leadId,
      type: 'assignment_changed',
      actorEmployeeId: importerId,
      newValue: { assigned_employee_id: planned.ownerId },
      occurredAt: row.createdAt,
    });
  }

  if (row.stage !== 'new') {
    await writeImportedActivity(tx, {
      leadId,
      type: row.stage === 'won' ? 'won' : row.stage === 'lost' ? 'lost' : 'stage_changed',
      actorEmployeeId: importerId,
      previousValue: { stage: 'new' },
      newValue: {
        stage: row.stage,
        ...(row.stage === 'lost' ? { lost_reason: row.lostReason } : {}),
        imported_from: source,
      },
      occurredAt: row.wonAt ?? row.lostAt ?? row.updatedAt ?? row.createdAt,
    });
  }

  if (row.nextFollowUpAt !== null) {
    await writeImportedActivity(tx, {
      leadId,
      type: 'follow_up_scheduled',
      actorEmployeeId: importerId,
      newValue: { next_follow_up_at: row.nextFollowUpAt },
      occurredAt: row.updatedAt ?? row.createdAt,
    });
  }

  await writeAuditEntry(tx, context, {
    action: AUDIT_ACTIONS.LEAD_CREATED,
    entityType: 'leads',
    entityId: leadId,
    newValue: {
      business_name: row.businessName,
      source: row.source,
      stage: row.stage,
      external_source: source,
      external_id: row.externalId,
    },
  });

  return leadId;
}

async function updateLead(
  tx: SqlExecutor,
  context: RequestContext,
  source: string,
  importerId: string,
  planned: PlannedLeadUpdate,
): Promise<void> {
  const { row, existing } = planned;

  const updated = await tx.query<{ id: string }>(
    `update public.leads
        set business_name = $2, contact_name = $3, phone = $4, email = $5, address = $6,
            service_area = $7, source = $8::public.lead_source, notes = $9,
            assigned_employee_id = $10, next_follow_up_at = $11::timestamptz,
            stage = $12::public.lead_stage,
            lost_reason = case when $12::text = 'lost' then $13 else lost_reason end,
            won_at = case when $12::text = 'won' then coalesce(won_at, $14::timestamptz, now()) else won_at end,
            lost_at = case when $12::text = 'lost' then coalesce(lost_at, $15::timestamptz, now()) else lost_at end
      where id = $1 and deleted_at is null and version = $16
      returning id`,
    [
      existing.id,
      row.businessName,
      row.contactName,
      row.phone,
      row.email,
      row.address,
      row.serviceArea,
      row.source,
      row.notes,
      planned.ownerId,
      row.nextFollowUpAt,
      row.stage,
      row.lostReason,
      row.wonAt,
      row.lostAt,
      existing.version,
    ],
  );
  if (updated[0] === undefined) {
    // Somebody edited the lead between the plan and this statement. The
    // caller rolls the whole import back; the person previews again.
    throw new LeadImportConflict(existing.external_id);
  }

  if (planned.details !== null) {
    await writeImportedActivity(tx, {
      leadId: existing.id,
      type: 'details_changed',
      actorEmployeeId: importerId,
      previousValue: planned.details.before,
      newValue: { ...planned.details.after, imported_from: source },
    });
    await writeAuditEntry(tx, context, {
      action: AUDIT_ACTIONS.LEAD_UPDATED,
      entityType: 'leads',
      entityId: existing.id,
      previousValue: planned.details.before,
      newValue: planned.details.after,
    });
  }

  if (planned.owner !== null) {
    await writeImportedActivity(tx, {
      leadId: existing.id,
      type: 'assignment_changed',
      actorEmployeeId: importerId,
      previousValue: { assigned_employee_id: planned.owner.from },
      newValue: { assigned_employee_id: planned.owner.to, imported_from: source },
    });
    await writeAuditEntry(tx, context, {
      action: AUDIT_ACTIONS.LEAD_ASSIGNED,
      entityType: 'leads',
      entityId: existing.id,
      previousValue: { assigned_employee_id: planned.owner.from },
      newValue: { assigned_employee_id: planned.owner.to },
    });
  }

  if (planned.followUp !== null) {
    const type: LeadActivityType =
      planned.followUp.to === null
        ? 'follow_up_completed'
        : planned.followUp.from === null
          ? 'follow_up_scheduled'
          : 'follow_up_changed';
    await writeImportedActivity(tx, {
      leadId: existing.id,
      type,
      actorEmployeeId: importerId,
      previousValue: { next_follow_up_at: planned.followUp.from },
      newValue: { next_follow_up_at: planned.followUp.to, imported_from: source },
    });
    await writeAuditEntry(tx, context, {
      action: AUDIT_ACTIONS.LEAD_FOLLOW_UP_CHANGED,
      entityType: 'leads',
      entityId: existing.id,
      newValue: { next_follow_up_at: planned.followUp.to },
    });
  }

  if (planned.stage !== null) {
    const to = planned.stage.to;
    await writeImportedActivity(tx, {
      leadId: existing.id,
      type: to === 'won' ? 'won' : to === 'lost' ? 'lost' : 'stage_changed',
      actorEmployeeId: importerId,
      previousValue: { stage: planned.stage.from },
      newValue: {
        stage: to,
        ...(to === 'lost' ? { lost_reason: row.lostReason } : {}),
        imported_from: source,
      },
      occurredAt: to === 'won' ? row.wonAt : to === 'lost' ? row.lostAt : null,
    });
    await writeAuditEntry(tx, context, {
      action:
        to === 'won'
          ? AUDIT_ACTIONS.LEAD_WON
          : to === 'lost'
            ? AUDIT_ACTIONS.LEAD_LOST
            : AUDIT_ACTIONS.LEAD_STAGE_CHANGED,
      entityType: 'leads',
      entityId: existing.id,
      previousValue: { stage: planned.stage.from },
      newValue: { stage: to },
    });
  }
}

/** Raised when a lead moved under the import; the transaction rolls back. */
export class LeadImportConflict extends Error {
  constructor(public readonly externalId: string) {
    super(`lead ${externalId} changed between the preview and the import`);
    this.name = 'LeadImportConflict';
  }
}

export async function applyLeadImport(
  tx: SqlExecutor,
  context: RequestContext,
  input: { source: string; importerId: string; plan: LeadImportPlan },
): Promise<ApplyResult> {
  const { source, importerId, plan } = input;
  const leadIds = new Map<string, string>();

  for (const planned of plan.creates) {
    leadIds.set(planned.row.externalId, await createLead(tx, context, source, importerId, planned));
  }
  for (const planned of plan.updates) {
    await updateLead(tx, context, source, importerId, planned);
    leadIds.set(planned.row.externalId, planned.existing.id);
  }

  for (const planned of plan.activities) {
    const leadId = planned.existingLeadId ?? leadIds.get(planned.row.leadExternalId);
    if (leadId === undefined) {
      // The planner refuses such a row; reaching here would be its bug.
      throw new Error(`no lead for activity ${planned.row.externalId}`);
    }
    await writeImportedActivity(tx, {
      leadId,
      type: planned.row.activityType,
      actorEmployeeId: planned.actorId,
      body: planned.row.body,
      newValue: { imported_from: source },
      occurredAt: planned.row.occurredAt,
      externalSource: source,
      externalId: planned.row.externalId,
    });
  }

  return {
    leads_created: plan.creates.length,
    leads_updated: plan.updates.length,
    activities_created: plan.activities.length,
  };
}
