import { evaluateSosTransition, isCompensationDue } from '@argaman/business-rules';
import type { TransitionActor } from '@argaman/business-rules';
import {
  API_ERROR_CODES,
  SOS_ARRIVAL_SLA_HOURS,
  asBranded,
  isSosClosed,
} from '@argaman/shared-types';
import type {
  BusinessEventType,
  RequestContext,
  ResponseMeta,
  SiteId,
  SosStatus,
} from '@argaman/shared-types';
import {
  assignSosSchema,
  claimSosSchema,
  closeSosSchema,
  createSosSchema,
  decideSosBillingSchema,
  escalateSosSchema,
  listSosQuerySchema,
  markSosArrivedSchema,
  recordSosTreatmentSchema,
  markSosDepartedSchema,
  updateSosStatusSchema,
} from '@argaman/shared-validation';
import type {
  AssignSosInput,
  CloseSosInput,
  CreateSosInput,
  DecideSosBillingInput,
  EscalateSosInput,
  ListSosQuery,
  UpdateSosStatusInput,
} from '@argaman/shared-validation';
import type { z } from 'zod';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry, writeSosEscalationEvent } from '../audit.ts';
import { issueSosCharge, SOS_LIVE_CHARGE_EXISTS_SQL } from '../billing-service.ts';
import { sosCommitmentForSite } from '../contract-terms.ts';
import type { Database, SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { queueNotifications, recordBusinessEvent } from '../events.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * SOS: the emergency call-out.
 *
 * Three things make this different from a ticket, and all three are visible in
 * the code below.
 *
 * The clock is the server's. A three-hour arrival commitment measured from a
 * time the caller supplied would not be a commitment, so `requested_at`,
 * `commitment_starts_at` and `arrival_target_at` are all set here and none is
 * in any request body. The commitment starts at `sosCommitmentStart`
 * (DECISIONS.md section 38): the opening time inside the site's service
 * window, otherwise the window's next opening.
 *
 * Escalation is technician-initiated only. Never automatic, never by
 * management — STATE_MACHINES.md section 3 is explicit, and the shared
 * evaluator enforces it, so this file cannot quietly disagree.
 *
 * A late arrival flags a charge; it does not price one. ERD.md section 8 keeps
 * the compensation amount an owner_admin judgement per incident, so nothing
 * here computes a figure.
 */

interface SosRow {
  id: string;
  site_id: string;
  site_name: string;
  /** For "ניווט" on the call (owner instruction, round 2a item 6, 2026-09-29). */
  site_address: string;
  /** Null when the site had no visit history to route from. */
  assigned_employee_id: string | null;
  /** The routed technician's name (round 2c part ו.2), null when unassigned. */
  assigned_employee_name: string | null;
  claimed_by_employee_id: string | null;
  escalated_to_employee_id: string | null;
  status: SosStatus;
  description: string | null;
  requested_at: Date;
  arrival_target_at: Date;
  claimed_at: Date | null;
  en_route_at: Date | null;
  technician_arrived_at: Date | null;
  escalated_at: Date | null;
  resolved_at: Date | null;
  compensation_due: boolean;
  /** Set by the reminder sweep when reminders stopped (DECISIONS.md section 30). */
  manual_handling_required_at: Date | null;
  /** Closed without service (DECISIONS.md section 33): who, when, why, and whether the target was missed. */
  closed_by_employee_id: string | null;
  closed_by_name: string | null;
  closed_at: Date | null;
  closure_reason: string | null;
  arrival_target_missed: boolean | null;
  /** DECISIONS.md section 38: when the three hours started. */
  commitment_starts_at: Date;
  /** The contract terms version in force when the call was opened, if any. */
  contract_terms_id: string | null;
  /** DECISIONS.md section 39: the departure the call is billed to, and who recorded it. */
  technician_departed_at: Date | null;
  departure_source: 'technician' | 'management' | null;
  departure_recorded_by_employee_id: string | null;
  departure_recorded_by_name: string | null;
  billing_waived_at: Date | null;
  billing_waived_by_employee_id: string | null;
  billing_waive_reason: string | null;
  sos_trigger_reason_id: string | null;
  sos_trigger_reason_name: string | null;
  /** The call's live charge (the last of its chain), if one exists. */
  charge_id: string | null;
  /** True when every charge the call has is fully offset by credits. */
  charge_fully_credited: boolean | null;
  /** A test call: every notification of it goes to the sink (release gates item 25). */
  test_mode: boolean;
  /** The latest treatment record (finding 4, 2026-10-01), if one exists. */
  treated_at: Date | null;
  treatment_completed: boolean | null;
  treatment_note: string | null;
  treatment_incomplete_reason: string | null;
  treated_by_name: string | null;
  version: number;
}

const SOS_COLUMNS = `s.id, s.site_id, si.name as site_name, si.address as site_address,
        s.assigned_employee_id,
        (select e.full_name from public.employees e where e.id = s.assigned_employee_id) as assigned_employee_name,
        s.claimed_by_employee_id, s.escalated_to_employee_id, s.status::text as status,
        s.description, s.requested_at, s.arrival_target_at, s.claimed_at, s.en_route_at,
        s.technician_arrived_at, s.escalated_at, s.resolved_at, s.compensation_due,
        s.manual_handling_required_at, s.closed_by_employee_id,
        (select e.full_name from public.employees e where e.id = s.closed_by_employee_id) as closed_by_name,
        s.closed_at, s.closure_reason, s.arrival_target_missed,
        s.commitment_starts_at, s.contract_terms_id, s.technician_departed_at,
        s.departure_source, s.departure_recorded_by_employee_id,
        (select e.full_name from public.employees e where e.id = s.departure_recorded_by_employee_id) as departure_recorded_by_name,
        s.billing_waived_at, s.billing_waived_by_employee_id, s.billing_waive_reason,
        s.sos_trigger_reason_id,
        (select r.name from public.sos_trigger_reasons r where r.id = s.sos_trigger_reason_id) as sos_trigger_reason_name,
        (select c.id from public.charges c
          where c.charge_type = 'sos' and c.source_id = s.id
            and not exists (select 1 from public.charges r where r.replaces_charge_id = c.id)
          order by c.created_at desc limit 1) as charge_id,
        (select bool_and(
                  coalesce((select sum(cn.amount) from public.credit_notes cn
                             where cn.related_charge_id = c.id), 0) >= c.amount + c.vat_amount)
           from public.charges c
          where c.charge_type = 'sos' and c.source_id = s.id) as charge_fully_credited,
        s.test_mode,
        (select t.treated_at from public.sos_treatments t where t.sos_request_id = s.id
          order by t.treated_at desc, t.created_at desc limit 1) as treated_at,
        (select t.completed from public.sos_treatments t where t.sos_request_id = s.id
          order by t.treated_at desc, t.created_at desc limit 1) as treatment_completed,
        (select t.note from public.sos_treatments t where t.sos_request_id = s.id
          order by t.treated_at desc, t.created_at desc limit 1) as treatment_note,
        (select t.incomplete_reason from public.sos_treatments t where t.sos_request_id = s.id
          order by t.treated_at desc, t.created_at desc limit 1) as treatment_incomplete_reason,
        (select e.full_name from public.employees e
          where e.id = (select t.treated_by_employee_id from public.sos_treatments t
                         where t.sos_request_id = s.id
                         order by t.treated_at desc, t.created_at desc limit 1))
          as treated_by_name,
        s.version`;

async function loadSos(sql: SqlExecutor, id: string): Promise<SosRow> {
  const rows = await sql.query<SosRow>(
    `select ${SOS_COLUMNS}
       from public.sos_requests s
       join public.sites si on si.id = s.site_id
      where s.id = $1 and s.deleted_at is null`,
    [id],
  );
  const request = rows[0];
  if (request === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'קריאת החירום לא נמצאה.');
  }
  return request;
}

/**
 * Whether the caller is personally attached to this request.
 *
 * Own-scope for an SOS means one of three things: it was routed to you, you
 * took it, or it was escalated to you. A customer user reaches it through
 * their site, which their tenant scope already bounds.
 */
function isHandler(context: RequestContext, request: SosRow): boolean {
  if (context.actor.kind === 'customer_user') {
    return context.tenant.siteIds.includes(request.site_id as SiteId);
  }
  const employeeId = context.actor.employeeId;
  return (
    request.assigned_employee_id === employeeId ||
    request.claimed_by_employee_id === employeeId ||
    request.escalated_to_employee_id === employeeId
  );
}

/** The person currently working the call, which is who may escalate it. */
function isCurrentHandler(context: RequestContext, request: SosRow): boolean {
  if (context.actor.kind !== 'employee') return false;
  const employeeId = context.actor.employeeId;
  return request.escalated_to_employee_id === null
    ? request.claimed_by_employee_id === employeeId
    : request.escalated_to_employee_id === employeeId;
}

function transitionActor(context: RequestContext, request: SosRow): TransitionActor {
  if (context.actor.kind !== 'employee') {
    return { kind: 'customer_user', role: context.actor.role };
  }
  return {
    kind: 'employee',
    role: context.actor.role,
    // For an SOS, "attached to the record" means routed to it, holding it, or
    // escalated into it. The two finer distinctions the evaluator needs —
    // assigned technician, current handler — travel beside the actor.
    isAssignedToRecord: isHandler(context, request),
  };
}

/**
 * The site's regular technician: the default routing target.
 *
 * DECISIONS.md section 3 (as amended 2026-09-29) names two sources, in order.
 * First the technician set on the site itself — `sites.default_technician_id`,
 * chosen in the set-up wizard or on the site card — provided that employee is
 * still an active technician or senior technician; a name that has gone stale
 * is passed over rather than reminded forever. A site with no regular
 * technician set — every site created before 2026-09-29 — falls back to the
 * assignment history: whoever has most recently been sent there. Either way it
 * is only a default: the fan-out reaches every senior technician and
 * management too, and any senior may take the call.
 *
 * A site with neither has no regular technician, and this returns null rather
 * than picking someone. Routing an emergency to an arbitrary person is a
 * decision, not a fallback.
 */
async function findRegularTechnician(sql: SqlExecutor, siteId: string): Promise<string | null> {
  const named = await sql.query<{ employee_id: string }>(
    `select e.id as employee_id
       from public.sites si
       join public.employees e on e.id = si.default_technician_id
      where si.id = $1
        and e.status = 'active'
        and e.deleted_at is null
        and e.role in ('technician', 'senior_technician')`,
    [siteId],
  );
  if (named[0] !== undefined) return named[0].employee_id;

  const rows = await sql.query<{ employee_id: string }>(
    `select va.employee_id
       from public.visit_assignments va
       join public.visits v on v.id = va.visit_id
       join public.employees e on e.id = va.employee_id
      where v.site_id = $1
        and va.deleted_at is null
        and v.deleted_at is null
        and e.status = 'active'
        and e.deleted_at is null
      order by (va.role_on_visit = 'primary') desc, v.scheduled_date desc
      limit 1`,
    [siteId],
  );
  return rows[0]?.employee_id ?? null;
}

/**
 * Everyone the broadcast reaches: the routed technician, seniors, management.
 *
 * With nobody routed — a site with no visit history — the office joins the
 * audience. That is the whole of the "urgent assignment queue": the people who
 * can assign a technician hear at the same moment as the people who could take
 * the call, rather than the request waiting silently for somebody to refresh a
 * screen.
 */
async function findSosAudience(
  sql: SqlExecutor,
  assignedEmployeeId: string | null,
): Promise<{ id: string }[]> {
  return sql.query<{ id: string }>(
    `select distinct id from public.employees
      where status = 'active' and deleted_at is null
        and (
          id = $1::uuid
          or role in ('senior_technician', 'owner_admin')
          or ($1::uuid is null and role = 'office_staff')
        )`,
    [assignedEmployeeId],
  );
}

/*
 * The broadcast, per API_CONTRACTS.md section 4: WhatsApp, push and in-app to
 * technician, senior and management. The delivery rows are written here; the
 * providers behind them arrive with the notifications phase, and a channel
 * that has no adapter yet simply stays pending rather than being left out of
 * the record.
 */
const SOS_BROADCAST_CHANNELS = ['in_app', 'push', 'whatsapp'] as const;

export const createSosRoute: RouteDefinition<CreateSosInput, never> = {
  method: 'POST',
  pattern: '/sos',
  bodySchema: createSosSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    const siteId = asBranded<SiteId>(body.site_id);
    await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sos_requests',
      action: context.actor.kind === 'employee' ? 'create_on_behalf' : 'create',
      siteId,
    });

    /*
     * A test call (release gates item 25): staff only. The matrix's
     * `create_on_behalf` row — owner_admin and office_staff — already bounds
     * which employees reach this line; a customer does not open a test call on
     * their own site. Refused rather than ignored: a real emergency sent with
     * the flag by mistake must not be quietly routed to the sink.
     */
    const testMode = body.test_mode === true;
    if (testMode && context.actor.kind !== 'employee') {
      throw new ApiError(
        API_ERROR_CODES.ROLE_NOT_PERMITTED,
        'קריאת בדיקה נפתחת רק על ידי המשרד או ההנהלה.',
        { field: 'test_mode' },
      );
    }

    // A customer names no technician. Accepting one from them would let a
    // caller choose who gets sent, which is the office's decision.
    const requested =
      context.actor.kind === 'employee' ? (body.assigned_employee_id ?? null) : null;

    /*
     * And the member of staff who names one names somebody who can go.
     *
     * POST /sos/:id/assign has always refused anybody but an active technician
     * or senior technician; opening the call with the same field did not ask
     * (found 2026-09-27, release gates item 5), so an emergency could be routed
     * to a disabled account — reminded, and never answered — or to the office.
     * The same question, in the same words.
     */
    if (requested !== null) {
      const technicians = await database.query<{ id: string }>(
        `select id from public.employees
          where id = $1 and status = 'active' and deleted_at is null
            and role in ('technician', 'senior_technician')`,
        [requested],
      );
      if (technicians[0] === undefined) {
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'יש לבחור טכנאי פעיל.', {
          field: 'assigned_employee_id',
        });
      }
    }

    /*
     * A site with no regular technician set and no visit history has no
     * regular technician.
     *
     * Frozen decision: **do not guess one.** The request is created exactly as
     * any other — same state, same three-hour clock, same broadcast — and left
     * unassigned, which is what places it in the office and management urgent
     * assignment queue. Somebody routes it with POST /sos/:id/assign.
     *
     * The alternative this replaces was refusing the request and telling the
     * caller to telephone, which turned an emergency into a dead end at
     * precisely the moment it mattered most. Routing to an arbitrary available
     * technician was never on the table: no availability or geographic rule
     * has been defined, and inventing one would send somebody to a site nobody
     * chose them for.
     */
    const assignedEmployeeId = requested ?? (await findRegularTechnician(database, siteId));

    // A call is never refused for the hour it is opened at (DECISIONS.md
    // section 37). The window decides when the three hours start, through the
    // one function every consumer reads (section 38).
    const requestedAt = context.now;
    const { terms, commitment } = await sosCommitmentForSite(database, siteId, requestedAt);
    const arrivalTarget = commitment.arrivalTarget;

    if (body.sos_trigger_reason_id != null) {
      const reasons = await database.query<{ id: string }>(
        `select id from public.sos_trigger_reasons where id = $1 and is_active`,
        [body.sos_trigger_reason_id],
      );
      if (reasons[0] === undefined) {
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'סיבת הקריאה אינה ברשימה.', {
          field: 'sos_trigger_reason_id',
        });
      }
    }

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.sos_requests
           (site_id, assigned_employee_id, description, requested_at, arrival_target_at,
            created_by_customer_user_id, created_by_employee_id, client_change_id,
            commitment_starts_at, contract_terms_id, sos_trigger_reason_id, test_mode)
         values ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7, $8,
                 $9::timestamptz, $10, $11, $12)
         returning id`,
        [
          siteId,
          assignedEmployeeId,
          body.description,
          requestedAt.toISOString(),
          arrivalTarget.toISOString(),
          context.actor.kind === 'customer_user' ? context.actor.customerUserId : null,
          context.actor.kind === 'employee' ? context.actor.employeeId : null,
          body.client_change_id ?? null,
          commitment.commitmentStart.toISOString(),
          terms?.id ?? null,
          body.sos_trigger_reason_id ?? null,
          testMode,
        ],
      );

      const sosId = rows[0]!.id;

      const commitmentLine = commitment.openedInsideWindow
        ? `יעד הגעה: ${String(SOS_ARRIVAL_SLA_HOURS)} שעות`
        : `נפתחה מחוץ לחלון השירות של הסניף. יעד הגעה: ${String(SOS_ARRIVAL_SLA_HOURS)} שעות מפתיחת החלון הבא.`;
      await writeSosEscalationEvent(tx, context, {
        sosRequestId: sosId,
        eventType: 'created',
        previousState: null,
        newState: 'open',
        detail: testMode
          ? `קריאת בדיקה: כל ההתראות שלה נרשמות ביעד הבדיקה ואינן נשלחות לאיש. ${commitmentLine}`
          : commitmentLine,
      });

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SOS_CREATED,
        entityType: 'sos_requests',
        entityId: sosId,
        siteId,
        newValue: {
          assigned_employee_id: assignedEmployeeId,
          commitment_starts_at: commitment.commitmentStart.toISOString(),
          arrival_target_at: arrivalTarget.toISOString(),
          contract_terms_id: terms?.id ?? null,
          // Only when set, so the entry of an ordinary call reads as it did.
          ...(testMode ? { test_mode: true } : {}),
        },
      });

      // The deliveries queued below are marked test_mode by the database
      // itself (migration 20260927490000), from this event's related call.
      const eventId = await recordBusinessEvent(tx, {
        type: 'sos_created',
        relatedEntityType: 'sos_requests',
        relatedEntityId: sosId,
        siteId,
        payload: {
          arrival_target_at: arrivalTarget.toISOString(),
          ...(testMode ? { test_mode: true } : {}),
        },
      });

      const audience = await findSosAudience(tx, assignedEmployeeId);
      await queueNotifications(tx, {
        businessEventId: eventId,
        title: 'קריאת חירום חדשה',
        body: body.description,
        recipients: audience.map((employee) => ({
          type: 'employee' as const,
          id: employee.id,
          channels: SOS_BROADCAST_CHANNELS,
        })),
      });

      return loadSos(tx, sosId);
    });

    return { status: 201, body: success(serialiseSos(created), meta) };
  },
};

/**
 * Moves the request, whichever act it is.
 *
 * Claim, escalate, en route and resolve all end up here because they share
 * everything that matters: the same state machine, the same optimistic
 * concurrency, the same append-only event log. Only the authorization action
 * and the columns stamped differ, and both are decided from the target state.
 */
async function transitionSos(
  args: { context: RequestContext; database: Database; meta: ResponseMeta },
  input: {
    sosId: string;
    to: SosStatus;
    note: string | null;
    expectedVersion: number | null;
    /** POST /sos/:id/close — authorised as `close`, which management holds. */
    closure?: boolean;
  },
): Promise<{ status: number; body: unknown }> {
  const { context, database, meta } = args;
  const request = await loadSos(database, input.sosId);

  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'sos_requests',
    // Escalation is its own matrix row; taking the call and then working it
    // are both the "claim" authority, because they are the same job.
    action: input.closure === true ? 'close' : input.to === 'escalated' ? 'escalate' : 'claim',
    siteId: asBranded<SiteId>(request.site_id),
    ownership: { isOwnRecord: isHandler(context, request) },
  });

  if (input.expectedVersion !== null && request.version !== input.expectedVersion) {
    throw new ApiError(
      API_ERROR_CODES.VERSION_CONFLICT,
      'קריאת החירום עודכנה במקום אחר. רעננו ונסו שוב.',
      { current: serialiseSos(request) },
    );
  }

  const verdict = evaluateSosTransition({
    from: request.status,
    to: input.to,
    actor: transitionActor(context, request),
    isAssignedTechnician:
      context.actor.kind === 'employee' &&
      request.assigned_employee_id === context.actor.employeeId,
    isCurrentHandler: isCurrentHandler(context, request),
    closure: input.closure === true,
  });

  if (!verdict.ok) {
    throw new ApiError(verdict.code, verdict.message, {
      ...(verdict.field ? { field: verdict.field } : {}),
    });
  }

  /*
   * Closing takes documentation (finding 4, 2026-10-01), the same evidence
   * rule a ticket's closure has: a recorded treatment, or the closing note
   * itself. A closure WITHOUT service keeps its own required reason and is
   * untouched - nobody did the work, so there is no treatment to document.
   */
  if (
    input.to === 'resolved' &&
    input.closure !== true &&
    request.treated_at === null &&
    (input.note === null || input.note.trim() === '')
  ) {
    throw new ApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      'יש לתעד את הטיפול לפני סגירת הקריאה: מה טופל, או סיבת אי-ההשלמה.',
      { field: 'note' },
    );
  }

  const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;

  const updated = await database.transaction(async (tx) => {
    const rows = await tx.query<{ id: string }>(
      `update public.sos_requests
          set status = $2::public.sos_status,
              claimed_by_employee_id = case
                when $2::text = 'claimed' then $3::uuid else claimed_by_employee_id
              end,
              claimed_at = case when $2::text = 'claimed' then now() else claimed_at end,
              en_route_at = case when $2::text = 'en_route' then now() else en_route_at end,
              -- The escalating technician stays on the row; the senior who
              -- picks it up is recorded when they claim it.
              escalated_to_employee_id = case
                when $2::text = 'claimed' and escalated_at is not null then $3::uuid
                else escalated_to_employee_id
              end,
              escalated_at = case when $2::text = 'escalated' then now() else escalated_at end,
              resolved_at = case when $2::text = 'resolved' then now() else resolved_at end,
              -- Closed without service (DECISIONS.md section 33): who, when and
              -- why, and whether the arrival target had already been missed —
              -- the breach stays on the record. No arrival, working time or
              -- charge is written: billing reads 'resolved' only.
              closed_by_employee_id = case when $5::boolean then $3::uuid else closed_by_employee_id end,
              closed_at = case when $5::boolean then now() else closed_at end,
              closure_reason = case when $5::boolean then $6 else closure_reason end,
              arrival_target_missed = case
                when $5::boolean then
                  (technician_arrived_at is null and now() > arrival_target_at)
                  or technician_arrived_at > arrival_target_at
                else arrival_target_missed
              end
        where id = $1
          and deleted_at is null
          and ($4::int is null or version = $4::int)
        returning id`,
      [
        request.id,
        input.to,
        employeeId,
        input.expectedVersion,
        input.closure === true,
        input.closure === true ? input.note : null,
      ],
    );

    if (rows[0] === undefined) {
      throw new ApiError(
        API_ERROR_CODES.VERSION_CONFLICT,
        'קריאת החירום עודכנה במקום אחר. רעננו ונסו שוב.',
        { current: serialiseSos(request) },
      );
    }

    await writeSosEscalationEvent(tx, context, {
      sosRequestId: request.id,
      eventType: SOS_EVENT_BY_STATUS[input.to],
      previousState: request.status,
      newState: input.to,
      detail: input.note,
    });

    await writeAuditEntry(tx, context, {
      action: AUDIT_ACTIONS.SOS_STATUS_CHANGED,
      entityType: 'sos_requests',
      entityId: request.id,
      siteId: asBranded<SiteId>(request.site_id),
      previousValue: { status: request.status },
      // The reason travels with the change (release gates, item 9): a closure
      // without service is a management act, and its audit entry should say why.
      newValue: { status: input.to, ...(input.note === null ? {} : { note: input.note }) },
    });

    const eventId = await recordBusinessEvent(tx, {
      type: SOS_BUSINESS_EVENT_BY_STATUS[input.to],
      relatedEntityType: 'sos_requests',
      relatedEntityId: request.id,
      siteId: asBranded<SiteId>(request.site_id),
      payload: { from: request.status, to: input.to },
    });

    /*
     * An escalation re-broadcasts. The original technician has said they
     * cannot handle it, so the point is that somebody else hears — a silent
     * escalation is an emergency nobody is coming to.
     */
    if (input.to === 'escalated') {
      const audience = await findSosAudience(tx, request.assigned_employee_id);
      await queueNotifications(tx, {
        businessEventId: eventId,
        title: 'קריאת חירום הוסלמה',
        body: request.description ?? 'נדרש טכנאי בכיר',
        recipients: audience.map((employee) => ({
          type: 'employee' as const,
          id: employee.id,
          channels: SOS_BROADCAST_CHANNELS,
        })),
      });
    }

    return loadSos(tx, request.id);
  });

  return { status: 200, body: success(serialiseSos(updated), meta) };
}

export const claimSosRoute: RouteDefinition<z.infer<typeof claimSosSchema>, never> = {
  method: 'POST',
  pattern: '/sos/:id/claim',
  bodySchema: claimSosSchema,
  idempotent: true,
  handle: async ({ context, database, params, meta }) =>
    transitionSos(
      { context, database, meta },
      { sosId: params['id']!, to: 'claimed', note: null, expectedVersion: null },
    ),
};

export const escalateSosRoute: RouteDefinition<EscalateSosInput, never> = {
  method: 'POST',
  pattern: '/sos/:id/escalate',
  bodySchema: escalateSosSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) =>
    transitionSos(
      { context, database, meta },
      { sosId: params['id']!, to: 'escalated', note: body.reason, expectedVersion: null },
    ),
};

export const updateSosStatusRoute: RouteDefinition<UpdateSosStatusInput, never> = {
  method: 'PATCH',
  pattern: '/sos/:id/status',
  bodySchema: updateSosStatusSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) =>
    transitionSos(
      { context, database, meta },
      {
        sosId: params['id']!,
        to: body.status,
        note: body.note,
        expectedVersion: body.expected_version ?? null,
      },
    ),
};

/**
 * The technician is on site.
 *
 * Not a state transition — STATE_MACHINES.md section 3 has no arrival state,
 * and inventing one would change a frozen machine. It is the one timestamp
 * ERD.md section 6 defines that nothing else sets, and it is what the
 * three-hour SLA is measured against.
 *
 * Stamped from the server clock, and the late-arrival flag is computed from
 * it in the same statement. The flag marks the eventual charge for an
 * owner_admin decision; no amount is calculated here, because ERD.md section 8
 * makes that a judgement per incident.
 */
export const markSosArrivedRoute: RouteDefinition<z.infer<typeof markSosArrivedSchema>, never> = {
  method: 'POST',
  pattern: '/sos/:id/arrived',
  bodySchema: markSosArrivedSchema,
  idempotent: true,
  handle: async ({ context, database, params, meta }) => {
    const request = await loadSos(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sos_requests',
      action: 'claim',
      siteId: asBranded<SiteId>(request.site_id),
      ownership: { isOwnRecord: isHandler(context, request) },
    });

    if (request.technician_arrived_at !== null) {
      // Arrival happens once. A second call is not an error — a flaky sync
      // will produce one — but it must not move the time.
      return { status: 200, body: success(serialiseSos(request), meta) };
    }

    // Measured on the commitment clock (DECISIONS.md section 38), the same
    // one the arrival target was set from.
    const compensationDue = isCompensationDue({
      commitmentStartsAt: request.commitment_starts_at,
      technicianArrivedAt: context.now,
      now: context.now,
    });

    const updated = await database.transaction(async (tx) => {
      await tx.query(
        `update public.sos_requests
            set technician_arrived_at = $2::timestamptz, compensation_due = $3
          where id = $1 and technician_arrived_at is null`,
        [request.id, context.now.toISOString(), compensationDue],
      );

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SOS_STATUS_CHANGED,
        entityType: 'sos_requests',
        entityId: request.id,
        siteId: asBranded<SiteId>(request.site_id),
        previousValue: { technician_arrived_at: null },
        newValue: {
          technician_arrived_at: context.now.toISOString(),
          compensation_due: compensationDue,
        },
      });

      return loadSos(tx, request.id);
    });

    return { status: 200, body: success(serialiseSos(updated), meta) };
  },
};

export const listSosRoute: RouteDefinition<never, ListSosQuery> = {
  method: 'GET',
  pattern: '/sos',
  querySchema: listSosQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sos_requests',
      action: 'read',
      ...(query.site_id ? { siteId: asBranded<SiteId>(query.site_id) } : {}),
      ownership: { isOwnRecord: true },
    });

    const technicianId =
      context.actor.kind === 'employee' && context.actor.role === 'technician'
        ? context.actor.employeeId
        : null;

    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<SosRow>(
      `select ${SOS_COLUMNS}
         from public.sos_requests s
         join public.sites si on si.id = s.site_id
        where s.deleted_at is null${demoFilter(context, 's')}
          and ($1::uuid is null or s.site_id = $1::uuid)
          and ($2::text is null or s.status::text = $2::text)
          and ($3::boolean is not true or s.status not in ('resolved', 'closed_without_service'))
          -- The urgent assignment queue: emergencies at a site with no visit
          -- history, waiting for a person to route them.
          and ($9::boolean is not true or s.assigned_employee_id is null)
          and ($4::boolean or s.site_id = any($5::uuid[]))
          -- A technician sees the calls routed to them, taken by them, or
          -- escalated to them, and no others.
          and (
            $6::uuid is null
            or s.assigned_employee_id = $6::uuid
            or s.claimed_by_employee_id = $6::uuid
            or s.escalated_to_employee_id = $6::uuid
          )
          and ($7::timestamptz is null or (s.requested_at, s.id) < ($7::timestamptz, $11::uuid))
          -- Closed with an arrival and no departure, not yet decided by
          -- management (DECISIONS.md section 39), and with no live charge.
          and (
            $10::boolean is not true
            or (
              s.status = 'resolved'
              and s.technician_arrived_at is not null
              and s.technician_departed_at is null
              and s.billing_waived_at is null
              and not ${SOS_LIVE_CHARGE_EXISTS_SQL}
            )
          )
        order by s.requested_at desc, s.id desc
        limit $8`,
      [
        query.site_id ?? null,
        query.status ?? null,
        query.open_only ?? null,
        context.tenant.allSites,
        context.tenant.allSites ? [] : context.tenant.siteIds,
        technicianId,
        cursor?.instant ?? null,
        query.limit,
        query.unassigned ?? null,
        query.awaiting_billing_decision ?? null,
        cursor?.id ?? null,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.sos_requests', column: 'requested_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((row) =>
            serialiseSos(row, context.actor.kind === 'employee' ? 'staff' : 'customer'),
          ),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const getSosRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/sos/:id',
  handle: async ({ context, database, params, meta }) => {
    const request = await loadSos(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sos_requests',
      action: 'read',
      siteId: asBranded<SiteId>(request.site_id),
      ownership: { isOwnRecord: isHandler(context, request) },
    });

    /*
     * The escalation journal, which Doc 2 section 8 keeps as its own table
     * precisely so it can be read back as a history rather than a blob.
     *
     * Staff only. `sos_escalation_log` has no customer-side RLS policy — the
     * data layer refuses it to both customer roles — and it records internal
     * handling: which technician was reassigned to whom, and why. A customer
     * reading their own emergency sees the request's own timestamps instead,
     * which is what they actually need: when it was raised, when it was taken,
     * when somebody arrived. Returning the journal here would leave the API
     * broader than the data layer, and the two halves of the enforcement are
     * meant to agree.
     */
    const events =
      context.actor.kind !== 'employee'
        ? []
        : await database.query<{
            event_type: string;
            previous_state: string | null;
            new_state: string | null;
            detail: string | null;
            occurred_at: Date;
          }>(
            `select event_type::text as event_type, previous_state::text as previous_state,
              new_state::text as new_state, detail, occurred_at
         from public.sos_escalation_log
        where sos_request_id = $1
        order by occurred_at`,
            [request.id],
          );

    return {
      status: 200,
      body: success(
        {
          ...serialiseSos(request, context.actor.kind === 'employee' ? 'staff' : 'customer'),
          events: events.map((event) => ({
            event_type: event.event_type,
            previous_state: event.previous_state,
            new_state: event.new_state,
            detail: event.detail,
            occurred_at: toIsoString(event.occurred_at),
          })),
        },
        meta,
      ),
    };
  },
};

const SOS_EVENT_BY_STATUS: Readonly<Record<SosStatus, string>> = {
  open: 'created',
  claimed: 'claimed',
  en_route: 'claimed',
  escalated: 'escalated_by_technician',
  resolved: 'resolved',
  closed_without_service: 'closed_without_service',
};

const SOS_BUSINESS_EVENT_BY_STATUS: Readonly<Record<SosStatus, BusinessEventType>> = {
  open: 'sos_created',
  claimed: 'sos_claimed',
  en_route: 'sos_en_route',
  escalated: 'sos_escalated',
  resolved: 'sos_resolved',
  closed_without_service: 'sos_closed_without_service',
};

/**
 * Where a call stands with billing (DECISIONS.md section 39). Only a resolved
 * call is billed at all; a call closed without service never is.
 */
function billingStatusOf(request: SosRow): string {
  if (request.status !== 'resolved') return 'not_applicable';
  if (request.billing_waived_at !== null) return 'waived';
  if (request.technician_arrived_at === null) return 'no_arrival';
  if (request.charge_id !== null && request.charge_fully_credited !== true) return 'charged';
  if (request.technician_departed_at === null) return 'awaiting_management_decision';
  return request.charge_id === null ? 'billable' : 'charged';
}

function serialiseSos(request: SosRow, audience: 'staff' | 'customer' = 'staff') {
  return {
    id: request.id,
    site_id: request.site_id,
    site_name: request.site_name,
    site_address: request.site_address,
    assigned_employee_id: request.assigned_employee_id,
    // The routed technician's name (round 2c part ו.2, the closed_by_name
    // pattern): "שויכה ל" names a person, not an id. Null when unassigned.
    assigned_employee_name: request.assigned_employee_name,
    claimed_by_employee_id: request.claimed_by_employee_id,
    escalated_to_employee_id: request.escalated_to_employee_id,
    status: request.status,
    description: request.description,
    requested_at: toIsoString(request.requested_at),
    arrival_target_at: toIsoString(request.arrival_target_at),
    claimed_at: request.claimed_at === null ? null : toIsoString(request.claimed_at),
    en_route_at: request.en_route_at === null ? null : toIsoString(request.en_route_at),
    technician_arrived_at:
      request.technician_arrived_at === null ? null : toIsoString(request.technician_arrived_at),
    escalated_at: request.escalated_at === null ? null : toIsoString(request.escalated_at),
    resolved_at: request.resolved_at === null ? null : toIsoString(request.resolved_at),
    compensation_due: request.compensation_due,
    manual_handling_required_at:
      request.manual_handling_required_at === null
        ? null
        : toIsoString(request.manual_handling_required_at),
    closed_by_employee_id: request.closed_by_employee_id,
    closed_by_name: request.closed_by_name,
    closed_at: request.closed_at === null ? null : toIsoString(request.closed_at),
    closure_reason: request.closure_reason,
    arrival_target_missed: request.arrival_target_missed,
    commitment_starts_at: toIsoString(request.commitment_starts_at),
    technician_departed_at:
      request.technician_departed_at === null ? null : toIsoString(request.technician_departed_at),
    departure_source: request.departure_source,
    departure_recorded_by_name: request.departure_recorded_by_name,
    sos_trigger_reason_id: request.sos_trigger_reason_id,
    sos_trigger_reason_name: request.sos_trigger_reason_name,
    // The treatment stage (finding 4): the fact and its time for everyone
    // who reads the call; the words are the staff's.
    treated_at: request.treated_at === null ? null : toIsoString(request.treated_at),
    treatment_completed: request.treatment_completed,
    treatment_note: audience === 'staff' ? request.treatment_note : null,
    treatment_incomplete_reason: audience === 'staff' ? request.treatment_incomplete_reason : null,
    treated_by_name: audience === 'staff' ? request.treated_by_name : null,
    billing_status: billingStatusOf(request),
    billing_waived_at:
      request.billing_waived_at === null ? null : toIsoString(request.billing_waived_at),
    // Management's own words on why a call was not billed stay with the staff.
    billing_waive_reason: audience === 'staff' ? request.billing_waive_reason : null,
    charge_id: audience === 'staff' ? request.charge_id : null,
    // Shown to everyone who can read the call, as "קריאת בדיקה".
    test_mode: request.test_mode,
    version: request.version,
  };
}

/**
 * Routing an emergency by hand.
 *
 * Added with the frozen decision on a site with no previous technician. Such a
 * request is created unassigned and waits here until a person decides who
 * goes — the office, a senior technician or management, which is exactly the
 * authority that already assigns a technician to a visit.
 *
 * Assignment is **not** a state transition, and treating it as one would be
 * wrong in a way that costs time: an unassigned request is already `open`, its
 * three-hour clock started when it was raised, and the broadcast has already
 * gone out. What is missing is a name, not a state.
 *
 * A resolved request cannot be reassigned. Everything before that can: a
 * misrouted emergency at a site whose regular technician has left is a real
 * situation, and refusing to correct it would leave the office with no answer
 * but to raise a second one.
 */
export const assignSosRoute: RouteDefinition<AssignSosInput, never> = {
  method: 'POST',
  pattern: '/sos/:id/assign',
  bodySchema: assignSosSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const request = await loadSos(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sos_requests',
      action: 'assign',
      siteId: asBranded<SiteId>(request.site_id),
      // The technician's grant is own-scope (DECISIONS.md section 3, amended
      // 2026-09-29): the regular technician may pass on the call routed to
      // them, while it is still `open` and theirs. Once somebody claimed it —
      // them included — routing it is back to the office, a senior or
      // management, whose `all` scope never reads this fact.
      ownership: {
        isOwnRecord:
          context.actor.kind === 'employee' &&
          request.assigned_employee_id === context.actor.employeeId &&
          request.status === 'open',
      },
    });

    if (isSosClosed(request.status)) {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'קריאת החירום כבר נסגרה ואין למי לשייך אותה.',
      );
    }

    const technicians = await database.query<{ id: string }>(
      `select id from public.employees
        where id = $1 and status = 'active' and deleted_at is null
          and role in ('technician', 'senior_technician')`,
      [body.assigned_employee_id],
    );
    if (technicians[0] === undefined) {
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'יש לבחור טכנאי פעיל.', {
        field: 'assigned_employee_id',
      });
    }

    const updated = await database.transaction(async (tx) => {
      await tx.query(`update public.sos_requests set assigned_employee_id = $2 where id = $1`, [
        request.id,
        body.assigned_employee_id,
      ]);

      // Its own event. Recording a hand-routed call as `created` would read
      // as a call opened twice to whoever reads the journal back.
      await writeSosEscalationEvent(tx, context, {
        sosRequestId: request.id,
        eventType: 'assigned',
        previousState: request.status,
        newState: request.status,
        detail: body.note ?? 'שיוך טכנאי ידני',
      });

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SOS_ASSIGNED,
        entityType: 'sos_requests',
        entityId: request.id,
        siteId: asBranded<SiteId>(request.site_id),
        previousValue: { assigned_employee_id: request.assigned_employee_id },
        newValue: { assigned_employee_id: body.assigned_employee_id },
      });

      const eventId = await recordBusinessEvent(tx, {
        type: 'sos_created',
        relatedEntityType: 'sos_requests',
        relatedEntityId: request.id,
        siteId: asBranded<SiteId>(request.site_id),
        payload: { assigned_employee_id: body.assigned_employee_id, manual_assignment: true },
      });

      // The person now expected to go is told directly. Without this the
      // assignment would be a database change nobody is aware of.
      await queueNotifications(tx, {
        businessEventId: eventId,
        title: 'שויכה אליכם קריאת חירום',
        body: request.description ?? 'נדרש טכנאי בסניף',
        recipients: [
          {
            type: 'employee' as const,
            id: body.assigned_employee_id,
            channels: SOS_BROADCAST_CHANNELS,
          },
        ],
      });

      return loadSos(tx, request.id);
    });

    return { status: 200, body: success(serialiseSos(updated), meta) };
  },
};

/**
 * Closing a call, with a reason (DECISIONS.md section 30).
 *
 * The owner found that a call nobody took could never be closed: resolving
 * was the claim authority, and management holds none. Management may now close
 * any call not yet closed; a technician or a senior, the call they are
 * working. The reason is required and becomes the journal line of the
 * closure. It ends in `closed_without_service`, not `resolved` (DECISIONS.md
 * section 33): a call nobody reached is not "handled", the arrival-target
 * breach stays recorded, and billing — which reads 'resolved' only — never
 * prices it.
 */
export const closeSosRoute: RouteDefinition<CloseSosInput, never> = {
  method: 'POST',
  pattern: '/sos/:id/close',
  bodySchema: closeSosSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) =>
    transitionSos(
      { context, database, meta },
      {
        sosId: params['id']!,
        to: 'closed_without_service',
        note: body.reason,
        expectedVersion: body.expected_version ?? null,
        closure: true,
      },
    ),
};

/**
 * The technician is leaving the site (DECISIONS.md section 39, 2026-09-27).
 *
 * Its own signature, separate from closing: the call is billed from arrival
 * to departure, and closing is an administrative act. Stamped from the server
 * clock by whoever is working the call — the same authority as arrival.
 *
 * Only while the call is open. Once it is closed, a departure signed "now"
 * would bill every hour since the closing; a call closed without one goes to
 * management instead, with the times that were recorded.
 */
export const markSosDepartedRoute: RouteDefinition<z.infer<typeof markSosDepartedSchema>, never> = {
  method: 'POST',
  pattern: '/sos/:id/departed',
  bodySchema: markSosDepartedSchema,
  idempotent: true,
  handle: async ({ context, database, params, meta }) => {
    const request = await loadSos(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sos_requests',
      action: 'claim',
      siteId: asBranded<SiteId>(request.site_id),
      ownership: { isOwnRecord: isHandler(context, request) },
    });

    if (request.technician_departed_at !== null) {
      // Departure happens once; a replayed sync must not move it.
      return { status: 200, body: success(serialiseSos(request), meta) };
    }
    if (isSosClosed(request.status)) {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'הקריאה כבר נסגרה. מועד היציאה של קריאה סגורה נקבע בהחלטת הנהלה.',
      );
    }
    if (request.technician_arrived_at === null) {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'לא נרשמה הגעה לקריאה. יש לרשום הגעה לפני יציאה.',
      );
    }
    const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;

    const updated = await database.transaction(async (tx) => {
      await tx.query(
        `update public.sos_requests
            set technician_departed_at = $2::timestamptz,
                departure_source = 'technician',
                departure_recorded_by_employee_id = $3
          where id = $1 and technician_departed_at is null`,
        [request.id, context.now.toISOString(), employeeId],
      );

      await writeSosEscalationEvent(tx, context, {
        sosRequestId: request.id,
        eventType: 'departed',
        previousState: request.status,
        newState: request.status,
        detail: 'הטכנאי יצא מהסניף',
      });

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SOS_DEPARTED,
        entityType: 'sos_requests',
        entityId: request.id,
        siteId: asBranded<SiteId>(request.site_id),
        previousValue: { technician_departed_at: null },
        newValue: {
          technician_departed_at: context.now.toISOString(),
          departure_source: 'technician',
        },
      });

      await recordBusinessEvent(tx, {
        type: 'sos_departed',
        relatedEntityType: 'sos_requests',
        relatedEntityId: request.id,
        siteId: asBranded<SiteId>(request.site_id),
        payload: { departed_at: context.now.toISOString() },
      });

      return loadSos(tx, request.id);
    });

    return { status: 200, body: success(serialiseSos(updated), meta) };
  },
};

/**
 * Management decides a call that was closed with an arrival and no departure
 * (DECISIONS.md section 39). Nothing is billed for such a call until this
 * decision is made.
 *
 *   * `bill` — records the departure that is billed, between the arrival and
 *     the closing, and issues the charge at once, at the call's rate. When the
 *     call's earlier charge was fully offset by a credit (call 1 on Staging),
 *     the new charge names the one it replaces; the old charge and its credit
 *     stay in history.
 *   * `waive` — records that the call is not billed, and why.
 *
 * Billing authority: `charges` (C), which is owner_admin's alone. The reason
 * is required and becomes the journal line.
 */
export const decideSosBillingRoute: RouteDefinition<DecideSosBillingInput, never> = {
  method: 'POST',
  pattern: '/sos/:id/billing-decision',
  bodySchema: decideSosBillingSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const request = await loadSos(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'charges',
      action: 'create',
      siteId: asBranded<SiteId>(request.site_id),
    });
    const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;

    if (
      request.status !== 'resolved' ||
      request.technician_arrived_at === null ||
      request.technician_departed_at !== null ||
      request.billing_waived_at !== null
    ) {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'הקריאה אינה ממתינה להחלטת הנהלה: רק קריאה שנסגרה עם הגעה ובלי חתימת יציאה, שטרם הוחלט עליה.',
      );
    }

    const result = await database.transaction(async (tx) => {
      // Lock the call, then look for a live charge under the lock, so two
      // decisions sent at once are decided one after the other.
      await tx.query(`select id from public.sos_requests where id = $1 for update`, [request.id]);
      const live = await tx.query<{ live: boolean }>(
        `select ${SOS_LIVE_CHARGE_EXISTS_SQL} as live from public.sos_requests s where s.id = $1`,
        [request.id],
      );
      if (live[0]?.live === true) {
        throw new ApiError(
          API_ERROR_CODES.INVALID_STATUS_TRANSITION,
          'לקריאה כבר קיים חיוב שלא זוכה במלואו. תיקון חיוב קיים נעשה בזיכוי.',
        );
      }

      if (body.decision === 'bill') {
        const departedAt = new Date(body.departed_at);
        const arrivedAt = request.technician_arrived_at!;
        const closedAt = request.resolved_at!;
        if (
          departedAt.getTime() < arrivedAt.getTime() ||
          departedAt.getTime() > closedAt.getTime()
        ) {
          throw new ApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            'מועד היציאה חייב להיות בין ההגעה לבין סגירת הקריאה.',
            { field: 'departed_at' },
          );
        }
        await tx.query(
          `update public.sos_requests
              set technician_departed_at = $2::timestamptz,
                  departure_source = 'management',
                  departure_recorded_by_employee_id = $3
            where id = $1 and technician_departed_at is null`,
          [request.id, departedAt.toISOString(), employeeId],
        );
      } else {
        await tx.query(
          `update public.sos_requests
              set billing_waived_at = now(),
                  billing_waived_by_employee_id = $2,
                  billing_waive_reason = $3
            where id = $1 and billing_waived_at is null`,
          [request.id, employeeId, body.reason],
        );
      }

      await writeSosEscalationEvent(tx, context, {
        sosRequestId: request.id,
        eventType: 'billing_decided',
        previousState: request.status,
        newState: request.status,
        detail:
          body.decision === 'bill'
            ? `החלטת הנהלה: חיוב עד יציאה ב-${body.departed_at}. ${body.reason}`
            : `החלטת הנהלה: ללא חיוב. ${body.reason}`,
      });

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SOS_BILLING_DECIDED,
        entityType: 'sos_requests',
        entityId: request.id,
        siteId: asBranded<SiteId>(request.site_id),
        previousValue: { technician_departed_at: null, billing_waived_at: null },
        newValue:
          body.decision === 'bill'
            ? { decision: 'bill', technician_departed_at: body.departed_at, reason: body.reason }
            : { decision: 'waive', reason: body.reason },
      });

      await recordBusinessEvent(tx, {
        type: 'sos_billing_decided',
        relatedEntityType: 'sos_requests',
        relatedEntityId: request.id,
        siteId: asBranded<SiteId>(request.site_id),
        payload: { decision: body.decision },
      });

      const charge =
        body.decision === 'bill' ? await issueSosCharge(tx, context, request.id) : null;

      return { request: await loadSos(tx, request.id), charge };
    });

    return {
      status: 200,
      body: success(
        {
          ...serialiseSos(result.request),
          issued_charge:
            result.charge === null
              ? null
              : result.charge.ok
                ? {
                    id: result.charge.issued.chargeId,
                    amount: result.charge.issued.amount,
                    vat_amount: result.charge.issued.vatAmount,
                    replaces_charge_id: result.charge.replacesChargeId,
                  }
                : null,
          billing_problem:
            result.charge !== null && !result.charge.ok ? result.charge.reason : null,
        },
        meta,
      ),
    };
  },
};

/**
 * The treatment stage (fix run 2026-10-01, finding 4): what was done on
 * site, documented by the handler after the arrival and before the call is
 * closed — the flow the owner fixed: opened, claimed, en route, arrived,
 * TREATMENT, departed, closed. Append-only: a correction is a newer record.
 * Deliberately outside the billing path and the event clock — the recorded
 * events and their times are untouched, and the charge still runs from
 * arrival to departure.
 */
export const recordSosTreatmentRoute: RouteDefinition<
  z.infer<typeof recordSosTreatmentSchema>,
  never
> = {
  method: 'POST',
  pattern: '/sos/:id/treatment',
  bodySchema: recordSosTreatmentSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const request = await loadSos(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sos_requests',
      // Working the call one holds is the "claim" authority, exactly as the
      // arrival and the departure are.
      action: 'claim',
      siteId: asBranded<SiteId>(request.site_id),
      ownership: { isOwnRecord: isHandler(context, request) },
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'תיעוד הטיפול נרשם על ידי הצוות.');
    }
    if (isSosClosed(request.status)) {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'הקריאה כבר נסגרה; הטיפול מתועד לפני הסגירה.',
      );
    }
    if (request.technician_arrived_at === null) {
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הטיפול מתועד אחרי רישום ההגעה לסניף.');
    }

    const employeeId = context.actor.employeeId;
    const updated = await database.transaction(async (tx) => {
      await tx.query(
        `insert into public.sos_treatments
           (sos_request_id, site_id, treated_by_employee_id, completed, note,
            incomplete_reason, client_change_id)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (client_change_id) where client_change_id is not null do nothing`,
        [
          request.id,
          request.site_id,
          employeeId,
          body.completed,
          body.note,
          body.incomplete_reason,
          body.client_change_id ?? null,
        ],
      );

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SOS_TREATED,
        entityType: 'sos_requests',
        entityId: request.id,
        siteId: asBranded<SiteId>(request.site_id),
        newValue: {
          completed: body.completed,
          ...(body.note === null ? {} : { note: body.note }),
          ...(body.incomplete_reason === null ? {} : { incomplete_reason: body.incomplete_reason }),
        },
      });

      return loadSos(tx, request.id);
    });

    return { status: 200, body: success(serialiseSos(updated), meta) };
  },
};

export const sosRoutes = [
  createSosRoute,
  listSosRoute,
  getSosRoute,
  claimSosRoute,
  escalateSosRoute,
  assignSosRoute,
  markSosArrivedRoute,
  markSosDepartedRoute,
  recordSosTreatmentRoute,
  decideSosBillingRoute,
  updateSosStatusRoute,
  closeSosRoute,
];
