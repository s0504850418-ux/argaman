import {
  addDaysToIsoDate,
  businessDate,
  businessLocalToInstant,
  evaluateLeadConversion,
  evaluateLeadStageTransition,
  followUpBucket,
  isClosedStage,
} from '@argaman/business-rules';
import type { FollowUpBucket, TransitionActor } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type {
  LeadActivityType,
  LeadSource,
  LeadStage,
  RequestContext,
  SiteId,
} from '@argaman/shared-types';
import {
  addLeadNoteSchema,
  logLeadCallSchema,
  assignLeadSchema,
  changeLeadStageSchema,
  convertLeadSchema,
  createLeadSchema,
  listLeadsQuerySchema,
  scheduleFollowUpSchema,
  updateLeadSchema,
} from '@argaman/shared-validation';
import type {
  AddLeadNoteInput,
  LogLeadCallInput,
  AssignLeadInput,
  ChangeLeadStageInput,
  ConvertLeadInput,
  CreateLeadInput,
  ListLeadsQuery,
  ScheduleFollowUpInput,
  UpdateLeadInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { setUpSiteWithCustomer } from '../customer-service.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';
import { canonicalServiceArea } from '../service-areas.ts';

/**
 * CRM leads.
 *
 * The one sentence this file is built around: **a lead is the record of a
 * conversation that has not yet become a business relationship.** Everything
 * else follows from it.
 *
 * *It is not tenant-scoped.* A lead has no `site_id` because it has no site,
 * and no customer because it is not yet anybody's customer. Its scope is the
 * Argaman tenant, the same as `employees` and `audit_log`, and every
 * authorization check below therefore omits `siteId` deliberately rather than
 * by oversight. No customer-side role holds any lead row, so the matrix
 * refuses them at the API and the RLS policy names two employee roles and
 * nothing else at the data layer.
 *
 * *Every act is its own act.* Editing details, moving a stage, assigning an
 * owner and scheduling a follow-up are four endpoints rather than one general
 * update. Folding them together would save a little code and make "who moved
 * this to negotiation, and when" unanswerable — which is the question a CRM
 * exists to answer.
 *
 * *Winning is not converting.* `stage = 'won'` records that a deal was agreed.
 * It creates nothing. The operational records are created by an explicit,
 * idempotent conversion that a person triggers after checking the details, and
 * the lead survives it with its whole history intact.
 */

interface LeadRow {
  id: string;
  business_name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  service_area: string | null;
  source: LeadSource;
  notes: string | null;
  assigned_employee_id: string | null;
  assigned_employee_name: string | null;
  stage: LeadStage;
  next_follow_up_at: Date | null;
  lost_reason: string | null;
  won_at: Date | null;
  lost_at: Date | null;
  converted_customer_id: string | null;
  converted_site_id: string | null;
  converted_at: Date | null;
  created_by_employee_id: string;
  created_at: Date;
  updated_at: Date;
  version: number;
}

const LEAD_COLUMNS = `l.id, l.business_name, l.contact_name, l.phone, l.email, l.address,
        l.service_area, l.source::text as source, l.notes, l.assigned_employee_id,
        e.full_name as assigned_employee_name, l.stage::text as stage, l.next_follow_up_at,
        l.lost_reason, l.won_at, l.lost_at, l.converted_customer_id, l.converted_site_id,
        l.converted_at, l.created_by_employee_id, l.created_at, l.updated_at, l.version`;

const LEAD_FROM = `from public.leads l
       left join public.employees e on e.id = l.assigned_employee_id`;

async function loadLead(sql: SqlExecutor, id: string): Promise<LeadRow> {
  const rows = await sql.query<LeadRow>(
    `select ${LEAD_COLUMNS} ${LEAD_FROM} where l.id = $1 and l.deleted_at is null`,
    [id],
  );
  const lead = rows[0];
  if (lead === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הליד לא נמצא.');
  }
  return lead;
}

function serialiseLead(lead: LeadRow, now: Date) {
  /*
   * A closed lead is owed nothing, whatever date is still on it.
   *
   * The date itself is kept rather than cleared — "we were going to ring them
   * on Thursday and on Tuesday they said no" is worth keeping — but it stops
   * being a claim on anybody's morning. Without this the field would disagree
   * with the two places that already apply the rule: the follow-up filters in
   * the list query below, and every count on the CRM dashboard, both of which
   * exclude `won` and `lost`. A lead the list calls overdue while the
   * dashboard does not count it is worse than either answer alone.
   */
  const bucket: FollowUpBucket = isClosedStage(lead.stage)
    ? 'none'
    : followUpBucket(lead.next_follow_up_at, now);

  return {
    id: lead.id,
    business_name: lead.business_name,
    contact_name: lead.contact_name,
    phone: lead.phone,
    email: lead.email,
    address: lead.address,
    service_area: lead.service_area,
    source: lead.source,
    notes: lead.notes,
    assigned_employee_id: lead.assigned_employee_id,
    assigned_employee_name: lead.assigned_employee_name,
    stage: lead.stage,
    next_follow_up_at: lead.next_follow_up_at === null ? null : toIsoString(lead.next_follow_up_at),
    /*
     * Computed here rather than on each screen.
     *
     * The list, the attention view and the dashboard all have to agree about
     * what "overdue" means, and a lead the list calls overdue while the
     * dashboard does not count it is worse than either answer alone. The rule
     * itself lives in the shared business rules, so the offline-free clients
     * and the server reach it the same way.
     */
    follow_up_bucket: bucket,
    lost_reason: lead.lost_reason,
    won_at: lead.won_at === null ? null : toIsoString(lead.won_at),
    lost_at: lead.lost_at === null ? null : toIsoString(lead.lost_at),
    converted_customer_id: lead.converted_customer_id,
    converted_site_id: lead.converted_site_id,
    converted_at: lead.converted_at === null ? null : toIsoString(lead.converted_at),
    created_by_employee_id: lead.created_by_employee_id,
    created_at: toIsoString(lead.created_at),
    updated_at: toIsoString(lead.updated_at),
    version: lead.version,
  };
}

function employeeIdOf(context: RequestContext): string {
  if (context.actor.kind !== 'employee') {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
  }
  return context.actor.employeeId;
}

function transitionActor(context: RequestContext): TransitionActor {
  if (context.actor.kind !== 'employee') {
    return { kind: 'customer_user', role: context.actor.role };
  }
  // A lead has no notion of a record somebody is personally attached to: the
  // matrix grants the CRM rows in full scope, and the assigned colleague is an
  // operational fact rather than a permission.
  return { kind: 'employee', role: context.actor.role, isAssignedToRecord: true };
}

/**
 * The CRM timeline.
 *
 * Written in the same transaction as the change it describes, exactly as the
 * audit entry is, and for the same reason: an entry that survived a rolled-back
 * change would describe something that never happened.
 *
 * `previousValue` and `newValue` carry the fields that moved and nothing else.
 * A lead's notes and contact details are not copied into history on every
 * edit — the timeline says what changed, not what the record contained.
 */
async function writeLeadActivity(
  sql: SqlExecutor,
  context: RequestContext,
  input: {
    leadId: string;
    type: LeadActivityType;
    body?: string | null;
    previousValue?: Record<string, unknown> | null;
    newValue?: Record<string, unknown> | null;
  },
): Promise<void> {
  await sql.query(
    `insert into public.lead_activities
       (lead_id, activity_type, actor_employee_id, body, previous_value, new_value)
     values ($1, $2::public.lead_activity_type, $3, $4, $5, $6)`,
    [
      input.leadId,
      input.type,
      context.actor.kind === 'employee' ? context.actor.employeeId : null,
      input.body ?? null,
      input.previousValue == null ? null : JSON.stringify(input.previousValue),
      input.newValue == null ? null : JSON.stringify(input.newValue),
    ],
  );
}

function assertLeadAccess(
  context: RequestContext,
  action: 'read' | 'create' | 'update' | 'assign' | 'delete' | 'convert',
) {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'leads',
    action,
  });
}

function conflict(lead: LeadRow, now: Date): never {
  throw new ApiError(API_ERROR_CODES.VERSION_CONFLICT, 'הליד עודכן במקום אחר. רעננו ונסו שוב.', {
    current: serialiseLead(lead, now),
  });
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export const createLeadRoute: RouteDefinition<CreateLeadInput, never> = {
  method: 'POST',
  pattern: '/leads',
  bodySchema: createLeadSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertLeadAccess(context, 'create');
    const employeeId = employeeIdOf(context);

    if (body.assigned_employee_id != null) {
      await assertEmployeeExists(database, body.assigned_employee_id);
    }

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.leads
           (business_name, contact_name, phone, email, address, service_area, source, notes,
            assigned_employee_id, next_follow_up_at, created_by_employee_id, client_change_id)
         values ($1, $2, $3, $4, $5, $6, $7::public.lead_source, $8, $9, $10::timestamptz, $11, $12)
         returning id`,
        [
          body.business_name,
          body.contact_name,
          body.phone,
          body.email,
          body.address,
          await canonicalServiceArea(tx, body.service_area),
          body.source,
          body.notes,
          body.assigned_employee_id ?? null,
          body.next_follow_up_at ?? null,
          employeeId,
          body.client_change_id ?? null,
        ],
      );

      const leadId = rows[0]!.id;

      await writeLeadActivity(tx, context, {
        leadId,
        type: 'created',
        newValue: { business_name: body.business_name, source: body.source },
      });

      if (body.assigned_employee_id != null) {
        await writeLeadActivity(tx, context, {
          leadId,
          type: 'assignment_changed',
          newValue: { assigned_employee_id: body.assigned_employee_id },
        });
      }

      if (body.next_follow_up_at != null) {
        await writeLeadActivity(tx, context, {
          leadId,
          type: 'follow_up_scheduled',
          newValue: { next_follow_up_at: body.next_follow_up_at },
        });
      }

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.LEAD_CREATED,
        entityType: 'leads',
        entityId: leadId,
        newValue: { business_name: body.business_name, source: body.source },
      });

      return loadLead(tx, leadId);
    });

    return { status: 201, body: success(serialiseLead(created, context.now), meta) };
  },
};

async function assertEmployeeExists(sql: SqlExecutor, employeeId: string): Promise<void> {
  const rows = await sql.query<{ id: string }>(
    `select id from public.employees
      where id = $1 and status = 'active' and deleted_at is null`,
    [employeeId],
  );
  if (rows[0] === undefined) {
    throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'העובד שנבחר אינו פעיל.', {
      field: 'assigned_employee_id',
    });
  }
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export const listLeadsRoute: RouteDefinition<never, ListLeadsQuery> = {
  method: 'GET',
  pattern: '/leads',
  querySchema: listLeadsQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertLeadAccess(context, 'read');

    /*
     * The follow-up filters are day comparisons, not clock comparisons.
     *
     * A follow-up set for nine this morning is still today's work at two in
     * the afternoon. The cut is therefore made against the start of the
     * business day rather than against `now`, which is the same rule
     * `followUpBucket` applies to the row once it is loaded — the filter and
     * the label must not be able to disagree.
     */
    const today = businessDate(context.now);
    const dayStart = businessLocalToInstant(today);
    const nextDayStart = businessLocalToInstant(addDaysToIsoDate(today, 1));

    const cursor = decodeInstantCursor(query.cursor);

    const rows = await database.query<LeadRow>(
      `select ${LEAD_COLUMNS} ${LEAD_FROM}
        where l.deleted_at is null${demoFilter(context, 'l')}
          and ($1::text is null or l.stage::text = $1::text)
          and ($2::text is null or l.source::text = $2::text)
          and ($3::uuid is null or l.assigned_employee_id = $3::uuid)
          and ($4::boolean is not true or l.assigned_employee_id is null)
          and ($5::boolean is not true or l.stage not in ('won', 'lost'))
          and (
            $6::text is null
            or ($6 = 'overdue' and l.next_follow_up_at is not null
                and l.next_follow_up_at < $7::timestamptz
                and l.stage not in ('won', 'lost'))
            or ($6 = 'today' and l.next_follow_up_at >= $7::timestamptz
                and l.next_follow_up_at < $8::timestamptz
                and l.stage not in ('won', 'lost'))
            or ($6 = 'scheduled' and l.next_follow_up_at >= $8::timestamptz
                and l.stage not in ('won', 'lost'))
          )
          and (
            $9::text is null
            or position(lower($9) in lower(l.business_name)) > 0
            or position(lower($9) in lower(coalesce(l.contact_name, ''))) > 0
            or position(lower($9) in lower(coalesce(l.phone, ''))) > 0
            or position(lower($9) in lower(coalesce(l.email, ''))) > 0
            or position(lower($9) in lower(coalesce(l.address, ''))) > 0
          )
          and ($10::timestamptz is null or (l.created_at, l.id) < ($10::timestamptz, $11::uuid))
        order by l.created_at desc, l.id desc
        limit $12`,
      [
        query.stage ?? null,
        query.source ?? null,
        query.assigned_employee_id ?? null,
        query.unassigned ?? null,
        query.open_only ?? null,
        query.follow_up ?? null,
        dayStart.toISOString(),
        nextDayStart.toISOString(),
        query.q ?? null,
        cursor?.instant ?? null,
        cursor?.id ?? null,
        query.limit,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.leads', column: 'created_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map((row) => serialiseLead(row, context.now)) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

interface ActivityRow {
  id: string;
  activity_type: LeadActivityType;
  actor_employee_id: string | null;
  actor_name: string | null;
  body: string | null;
  previous_value: unknown;
  new_value: unknown;
  occurred_at: Date;
}

interface LeadQuoteRow {
  id: string;
  description: string;
  is_standard: boolean;
  outcome: string;
  agreed_price: string | null;
  site_id: string | null;
  management_approved_at: Date | null;
  created_at: Date;
}

export const getLeadRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/leads/:id',
  handle: async ({ context, database, params, meta }) => {
    assertLeadAccess(context, 'read');
    const lead = await loadLead(database, params['id']!);

    const activities = await database.query<ActivityRow>(
      `select a.id, a.activity_type::text as activity_type, a.actor_employee_id,
              e.full_name as actor_name, a.body, a.previous_value, a.new_value, a.occurred_at
         from public.lead_activities a
         left join public.employees e on e.id = a.actor_employee_id
        where a.lead_id = $1
        order by a.occurred_at desc, a.id desc
        limit 200`,
      [lead.id],
    );

    const quotes = await database.query<LeadQuoteRow>(
      `select q.id, q.description, q.is_standard, q.outcome::text as outcome,
              q.agreed_price::text as agreed_price, q.site_id, q.management_approved_at,
              q.created_at
         from public.quotes q
        where q.lead_id = $1 and q.deleted_at is null
        order by q.created_at desc`,
      [lead.id],
    );

    return {
      status: 200,
      body: success(
        {
          ...serialiseLead(lead, context.now),
          activities: activities.map((row) => ({
            id: row.id,
            activity_type: row.activity_type,
            actor_employee_id: row.actor_employee_id,
            actor_name: row.actor_name,
            body: row.body,
            previous_value: row.previous_value,
            new_value: row.new_value,
            occurred_at: toIsoString(row.occurred_at),
          })),
          quotes: quotes.map((row) => ({
            id: row.id,
            description: row.description,
            is_standard: row.is_standard,
            outcome: row.outcome,
            agreed_price: row.agreed_price,
            site_id: row.site_id,
            management_approved_at:
              row.management_approved_at === null ? null : toIsoString(row.management_approved_at),
            created_at: toIsoString(row.created_at),
          })),
        },
        meta,
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// Edit the details
// ---------------------------------------------------------------------------

/** The detail fields, so "what changed" is computed from one list. */
const DETAIL_FIELDS = [
  'business_name',
  'contact_name',
  'phone',
  'email',
  'address',
  'service_area',
  'source',
  'notes',
] as const;

export const updateLeadRoute: RouteDefinition<UpdateLeadInput, never> = {
  method: 'PATCH',
  pattern: '/leads/:id',
  bodySchema: updateLeadSchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertLeadAccess(context, 'update');
    const lead = await loadLead(database, params['id']!);

    if (body.expected_version != null && lead.version !== body.expected_version) {
      conflict(lead, context.now);
    }

    // One spelling per area (service-areas.ts), settled before the comparison
    // so that re-saving "ירושלים " over "ירושלים" is not recorded as a change.
    const details = {
      ...body,
      service_area: await canonicalServiceArea(database, body.service_area),
    };

    // Only the fields that actually moved reach the timeline and the audit
    // log. An edit that changed a telephone number should not read as though
    // somebody rewrote the whole record.
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const field of DETAIL_FIELDS) {
      const previous = lead[field];
      const next = details[field];
      if (previous !== next) {
        before[field] = previous;
        after[field] = next;
      }
    }

    const updated = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `update public.leads
            set business_name = $2, contact_name = $3, phone = $4, email = $5, address = $6,
                service_area = $7, source = $8::public.lead_source, notes = $9
          where id = $1 and deleted_at is null and ($10::int is null or version = $10::int)
          returning id`,
        [
          lead.id,
          body.business_name,
          body.contact_name,
          body.phone,
          body.email,
          body.address,
          details.service_area,
          body.source,
          body.notes,
          body.expected_version ?? null,
        ],
      );

      if (rows[0] === undefined) conflict(lead, context.now);

      if (Object.keys(after).length > 0) {
        await writeLeadActivity(tx, context, {
          leadId: lead.id,
          type: 'details_changed',
          previousValue: before,
          newValue: after,
        });

        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.LEAD_UPDATED,
          entityType: 'leads',
          entityId: lead.id,
          previousValue: before,
          newValue: after,
        });
      }

      return loadLead(tx, lead.id);
    });

    return { status: 200, body: success(serialiseLead(updated, context.now), meta) };
  },
};

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

export const changeLeadStageRoute: RouteDefinition<ChangeLeadStageInput, never> = {
  method: 'POST',
  pattern: '/leads/:id/stage',
  bodySchema: changeLeadStageSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    assertLeadAccess(context, 'update');
    const lead = await loadLead(database, params['id']!);

    if (body.expected_version != null && lead.version !== body.expected_version) {
      conflict(lead, context.now);
    }

    const verdict = evaluateLeadStageTransition({
      from: lead.stage,
      to: body.stage,
      actor: transitionActor(context),
      lostReason: body.lost_reason,
    });

    if (!verdict.ok) {
      throw new ApiError(verdict.code, verdict.message, {
        ...(verdict.field ? { field: verdict.field } : {}),
      });
    }

    const updated = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `update public.leads
            set stage = $2::public.lead_stage,
                lost_reason = case when $2::text = 'lost' then $3 else lost_reason end,
                won_at = case when $2::text = 'won' then now() else won_at end,
                lost_at = case when $2::text = 'lost' then now() else lost_at end
          where id = $1 and deleted_at is null and stage = $4::public.lead_stage
          returning id`,
        [lead.id, body.stage, body.lost_reason, lead.stage],
      );

      if (rows[0] === undefined) {
        // Somebody moved it between the load and this statement. Refusing is
        // the only safe answer: the transition was judged against a stage the
        // lead no longer holds.
        conflict(lead, context.now);
      }

      await writeLeadActivity(tx, context, {
        leadId: lead.id,
        type: body.stage === 'won' ? 'won' : body.stage === 'lost' ? 'lost' : 'stage_changed',
        body: body.note,
        previousValue: { stage: lead.stage },
        newValue: {
          stage: body.stage,
          ...(body.stage === 'lost' ? { lost_reason: body.lost_reason } : {}),
        },
      });

      await writeAuditEntry(tx, context, {
        action:
          body.stage === 'won'
            ? AUDIT_ACTIONS.LEAD_WON
            : body.stage === 'lost'
              ? AUDIT_ACTIONS.LEAD_LOST
              : AUDIT_ACTIONS.LEAD_STAGE_CHANGED,
        entityType: 'leads',
        entityId: lead.id,
        previousValue: { stage: lead.stage },
        newValue: { stage: body.stage },
      });

      return loadLead(tx, lead.id);
    });

    return { status: 200, body: success(serialiseLead(updated, context.now), meta) };
  },
};

// ---------------------------------------------------------------------------
// Assignment — manual, and only manual
// ---------------------------------------------------------------------------

export const assignLeadRoute: RouteDefinition<AssignLeadInput, never> = {
  method: 'POST',
  pattern: '/leads/:id/assign',
  bodySchema: assignLeadSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    assertLeadAccess(context, 'assign');
    const lead = await loadLead(database, params['id']!);

    if (body.assigned_employee_id !== null) {
      await assertEmployeeExists(database, body.assigned_employee_id);
    }

    const updated = await database.transaction(async (tx) => {
      await tx.query(`update public.leads set assigned_employee_id = $2 where id = $1`, [
        lead.id,
        body.assigned_employee_id,
      ]);

      await writeLeadActivity(tx, context, {
        leadId: lead.id,
        type: 'assignment_changed',
        body: body.note,
        previousValue: { assigned_employee_id: lead.assigned_employee_id },
        newValue: { assigned_employee_id: body.assigned_employee_id },
      });

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.LEAD_ASSIGNED,
        entityType: 'leads',
        entityId: lead.id,
        previousValue: { assigned_employee_id: lead.assigned_employee_id },
        newValue: { assigned_employee_id: body.assigned_employee_id },
      });

      return loadLead(tx, lead.id);
    });

    return { status: 200, body: success(serialiseLead(updated, context.now), meta) };
  },
};

// ---------------------------------------------------------------------------
// Follow-up
// ---------------------------------------------------------------------------

export const scheduleFollowUpRoute: RouteDefinition<ScheduleFollowUpInput, never> = {
  method: 'POST',
  pattern: '/leads/:id/follow-up',
  bodySchema: scheduleFollowUpSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    assertLeadAccess(context, 'update');
    const lead = await loadLead(database, params['id']!);

    /*
     * Three acts, one column.
     *
     * Scheduling where there was nothing, moving one that already existed, and
     * completing one by clearing the date. They are the same write and three
     * different entries in the timeline, because "the follow-up was done" and
     * "the follow-up was moved to Thursday" are not the same event to somebody
     * reading the history a month later.
     */
    const type: LeadActivityType =
      body.at === null
        ? 'follow_up_completed'
        : lead.next_follow_up_at === null
          ? 'follow_up_scheduled'
          : 'follow_up_changed';

    const updated = await database.transaction(async (tx) => {
      await tx.query(`update public.leads set next_follow_up_at = $2::timestamptz where id = $1`, [
        lead.id,
        body.at,
      ]);

      await writeLeadActivity(tx, context, {
        leadId: lead.id,
        type,
        body: body.note,
        previousValue: {
          next_follow_up_at:
            lead.next_follow_up_at === null ? null : toIsoString(lead.next_follow_up_at),
        },
        newValue: { next_follow_up_at: body.at },
      });

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.LEAD_FOLLOW_UP_CHANGED,
        entityType: 'leads',
        entityId: lead.id,
        newValue: { next_follow_up_at: body.at },
      });

      return loadLead(tx, lead.id);
    });

    return { status: 200, body: success(serialiseLead(updated, context.now), meta) };
  },
};

export const addLeadNoteRoute: RouteDefinition<AddLeadNoteInput, never> = {
  method: 'POST',
  pattern: '/leads/:id/notes',
  bodySchema: addLeadNoteSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'lead_activities',
      action: 'create',
    });

    const lead = await loadLead(database, params['id']!);

    await database.transaction(async (tx) => {
      await writeLeadActivity(tx, context, {
        leadId: lead.id,
        type: 'note_added',
        body: body.body,
      });
    });

    /*
     * A note is not an audit entry.
     *
     * Doc 2 section 9 lists what the audit log must cover, and a remark
     * somebody typed about a telephone call is not among them. Copying it
     * there as well would put free customer-supplied text into the one table
     * nobody may ever delete a row from — which is the opposite of keeping
     * sensitive payloads out of audit.
     */
    return { status: 201, body: success({ lead_id: lead.id }, meta) };
  },
};

/**
 * "תיעוד שיחה": a telephone call to the lead, and how it went (owner
 * instruction 8, 2026-09-24).
 *
 * The business rings from private mobile phones and has no switchboard, so
 * nothing is dialled or recorded by the system: the person who rang says
 * answered, no answer or call back, with an optional line of note. The time is
 * the server's. It is a timeline entry under the same authority as a note,
 * `lead_activities` (C), and for the same reason as a note it is not copied
 * into the audit log.
 */
export const logLeadCallRoute: RouteDefinition<LogLeadCallInput, never> = {
  method: 'POST',
  pattern: '/leads/:id/calls',
  bodySchema: logLeadCallSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'lead_activities',
      action: 'create',
    });

    const lead = await loadLead(database, params['id']!);

    await database.transaction(async (tx) => {
      await writeLeadActivity(tx, context, {
        leadId: lead.id,
        type: 'call_logged',
        body: body.note,
        newValue: { outcome: body.outcome },
      });
    });

    return {
      status: 201,
      body: success({ lead_id: lead.id, outcome: body.outcome }, meta),
    };
  },
};

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

interface ConversionResult {
  customerId: string;
  siteId: string;
  createdCustomer: boolean;
  createdSite: boolean;
  linkedQuotes: number;
  plan: unknown;
  visitsCreated: number;
}

/**
 * Turning a won lead into an operational customer and site — the set-up
 * wizard's finish (DECISIONS.md §5 and §26, both amended 2026-09-29).
 *
 * Four properties, and each one is a decision rather than an accident:
 *
 *   * **Explicit.** Winning a lead creates nothing. Somebody opens the
 *     set-up wizard prefilled from the lead, checks the details, chooses the
 *     plan and its weekly visit day, and finishes. `STATE_MACHINES.md`
 *     section 8 says so, and this endpoint is the only path.
 *   * **Idempotent.** A lead that has already been converted returns the
 *     customer and site it produced the first time. Retrying a request whose
 *     response was lost cannot create a second site — the endpoint checks, the
 *     idempotency key catches a genuine retry, and a unique index on
 *     `converted_site_id` is the backstop under both.
 *   * **Transaction-safe.** Customer, site, the site's plan with its pattern
 *     and visits, the lead's pointer and the lead's quotes all move together
 *     or not at all — through the same set-up function `POST /sites` uses
 *     (`setUpSiteWithCustomer`, customer-service.ts), so a customer who came
 *     through the CRM and one who did not are made the same way. Nothing
 *     external is called from inside it, which is why inviting the contact is
 *     deliberately a separate step: a Supabase Auth call inside this
 *     transaction would make it neither atomic nor retryable.
 *   * **One customer store.** No CRM shadow of a customer exists afterwards.
 *     The lead keeps its whole history and a pointer to what it became, and
 *     everything operational reads the real tables.
 *
 * The plan is required (`convertLeadSchema`): the old plan-less conversion
 * is gone, and no screen creates a site without a plan any more.
 */
export const convertLeadRoute: RouteDefinition<ConvertLeadInput, never> = {
  method: 'POST',
  pattern: '/leads/:id/convert',
  bodySchema: convertLeadSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    assertLeadAccess(context, 'convert');
    // The conversion now always carries the site's first plan, so the same
    // second row `POST /sites` asks about is asked about here.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_plans',
      action: 'create',
    });
    if ((body.maintenance_rows ?? []).length > 0) {
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'site_maintenance_plans',
        action: 'create',
      });
    }
    const lead = await loadLead(database, params['id']!);

    const verdict = evaluateLeadConversion({ stage: lead.stage, actor: transitionActor(context) });
    if (!verdict.ok) {
      throw new ApiError(verdict.code, verdict.message, {
        ...(verdict.field ? { field: verdict.field } : {}),
      });
    }

    // Already done. Answering with what it produced is the honest response to
    // a repeated request, and it keeps a lost reply from becoming a duplicate.
    if (lead.converted_at !== null) {
      return {
        status: 200,
        body: success(
          {
            lead: serialiseLead(lead, context.now),
            customer_id: lead.converted_customer_id,
            site_id: lead.converted_site_id,
            created_customer: false,
            created_site: false,
            linked_quotes: 0,
            already_converted: true,
          },
          meta,
        ),
      };
    }

    if (body.customer_id != null) {
      const rows = await database.query<{ id: string }>(
        `select id from public.customers where id = $1 and deleted_at is null`,
        [body.customer_id],
      );
      if (rows[0] === undefined) {
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הלקוח שנבחר לא נמצא.', {
          field: 'customer_id',
        });
      }
    }

    const outcome = await database.transaction<ConversionResult>(async (tx) => {
      // The same set-up `POST /sites` performs, so a customer who came through
      // the CRM and one who did not are made the same way (customer-service.ts):
      // customer, site, branch contact, regular technician, and the first plan
      // whose pattern generates the visits at once, assigned to that technician.
      const created = await setUpSiteWithCustomer(tx, context, {
        customerId: body.customer_id ?? null,
        customerName: body.customer_name ?? lead.business_name,
        legalName: body.legal_name,
        // The person the deal was closed with (finding 1): the wizard sends
        // them; an older caller falls back to the lead's own contact.
        ownerContactName: body.owner_contact_name ?? lead.contact_name,
        ownerContactPhone: body.owner_contact_phone ?? lead.phone,
        siteName: body.site_name ?? body.customer_name ?? lead.business_name,
        address: body.site_address,
        serviceArea: body.service_area ?? lead.service_area,
        contactName: body.contact_name,
        contactPhone: body.contact_phone,
        defaultTechnicianId: body.default_technician_id ?? null,
        plan: body.plan,
        maintenanceRows: body.maintenance_rows ?? null,
        origin: { fromLeadId: lead.id },
      });
      const { customerId, siteId, createdCustomer } = created;

      /*
       * The lead's quotes follow it.
       *
       * An accepted quote raised against a lead could not be billed while the
       * lead had no site — `charges.site_id` cannot be null, so the billing
       * run skipped it. Attaching the site here is what makes it billable, and
       * the moment is the right one: there was nobody to invoice before it.
       * `lead_id` is kept, so the deal stays traceable to the conversation
       * that produced it.
       */
      const linked = await tx.query<{ id: string }>(
        `update public.quotes
            set site_id = $2
          where lead_id = $1 and site_id is null and deleted_at is null
          returning id`,
        [lead.id, siteId],
      );

      const updated = await tx.query<{ id: string }>(
        `update public.leads
            set converted_customer_id = $2, converted_site_id = $3, converted_at = now()
          where id = $1 and converted_at is null
          returning id`,
        [lead.id, customerId, siteId],
      );

      if (updated[0] === undefined) {
        // Two conversions raced. The loser rolls back entirely rather than
        // leaving a stray customer and site behind.
        throw new ApiError(API_ERROR_CODES.CONFLICT, 'הליד כבר הומר ללקוח.', {
          cause: `lead ${lead.id} was converted concurrently`,
        });
      }

      await writeLeadActivity(tx, context, {
        leadId: lead.id,
        type: 'converted',
        newValue: { customer_id: customerId, site_id: siteId, linked_quotes: linked.length },
      });

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.LEAD_CONVERTED,
        entityType: 'leads',
        entityId: lead.id,
        siteId: asBranded<SiteId>(siteId),
        newValue: { customer_id: customerId, site_id: siteId },
      });

      return {
        customerId,
        siteId,
        createdCustomer,
        createdSite: true,
        linkedQuotes: linked.length,
        plan: created.plan?.plan ?? null,
        visitsCreated: created.plan?.visitsCreated ?? 0,
      };
    });

    const refreshed = await loadLead(database, lead.id);

    return {
      status: 201,
      body: success(
        {
          lead: serialiseLead(refreshed, context.now),
          customer_id: outcome.customerId,
          site_id: outcome.siteId,
          created_customer: outcome.createdCustomer,
          created_site: outcome.createdSite,
          linked_quotes: outcome.linkedQuotes,
          already_converted: false,
          plan: outcome.plan,
          visits_created: outcome.visitsCreated,
          /*
           * Echoed, not acted on.
           *
           * The customer-side account is a Supabase Auth operation with its
           * own endpoint and its own invitation e-mail. Conversion hands the
           * details forward so the next screen is pre-filled; it does not
           * create an identity, because an external call inside a transaction
           * would make this endpoint neither atomic nor retryable.
           */
          contact: {
            full_name: body.contact_name ?? lead.contact_name,
            phone: body.contact_phone ?? lead.phone,
            email: body.contact_email ?? lead.email,
          },
        },
        meta,
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// Soft-delete
// ---------------------------------------------------------------------------

export const deleteLeadRoute: RouteDefinition<never, never> = {
  method: 'DELETE',
  pattern: '/leads/:id',
  handle: async ({ context, database, params, meta }) => {
    assertLeadAccess(context, 'delete');
    const lead = await loadLead(database, params['id']!);

    if (lead.converted_at !== null) {
      // The customer exists. Removing the record of where they came from would
      // leave an unexplained site and break the traceability conversion exists
      // to preserve.
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'לא ניתן למחוק ליד שכבר הומר ללקוח.', {
        cause: `lead ${lead.id} is converted to site ${String(lead.converted_site_id)}`,
      });
    }

    await database.transaction(async (tx) => {
      await tx.query(`update public.leads set deleted_at = now() where id = $1`, [lead.id]);
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.LEAD_DELETED,
        entityType: 'leads',
        entityId: lead.id,
        previousValue: { business_name: lead.business_name, stage: lead.stage },
      });
    });

    return { status: 200, body: success({ id: lead.id, deleted: true }, meta) };
  },
};

export const leadRoutes = [
  createLeadRoute,
  listLeadsRoute,
  getLeadRoute,
  updateLeadRoute,
  changeLeadStageRoute,
  assignLeadRoute,
  scheduleFollowUpRoute,
  addLeadNoteRoute,
  logLeadCallRoute,
  convertLeadRoute,
  deleteLeadRoute,
];
