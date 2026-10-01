import type { RequestContext, SiteId } from '@argaman/shared-types';

import type { SqlExecutor } from './database.ts';

/**
 * Audit logging.
 *
 * Doc 2 section 9 requires an append-only record of every plan change, price
 * change, overage, approval, permission change, assignment, charge,
 * cancellation and freeze, written by the server and never trusted from a
 * client. The table refuses UPDATE and DELETE outright, so the only thing this
 * has to get right is writing the entry at all.
 *
 * Every write takes the same transaction handle as the change it describes.
 * That is deliberate: an audit entry that survives a rolled-back change would
 * describe something that never happened, and a change that commits without
 * its entry is invisible.
 */

export const AUDIT_ACTIONS = {
  SITE_CREATED: 'site.created',
  SITE_UPDATED: 'site.updated',
  SITE_CANCELLED: 'site.cancelled',
  PLAN_CHANGED: 'plan.changed',
  PLAN_FROZEN: 'plan.frozen',
  PLAN_TEMPLATE_CREATED: 'plan_template.created',
  PLAN_TEMPLATE_UPDATED: 'plan_template.updated',
  MAINTENANCE_CATALOG_CREATED: 'maintenance_catalog.created',
  MAINTENANCE_CATALOG_UPDATED: 'maintenance_catalog.updated',
  VISIT_ASSIGNED: 'visit.assigned',
  VISIT_UNASSIGNED: 'visit.unassigned',
  VISIT_CANCELLED: 'visit.cancelled',
  VISIT_STATUS_CHANGED: 'visit.status_changed',
  TICKET_CREATED: 'ticket.created',
  TICKET_STATUS_CHANGED: 'ticket.status_changed',
  TICKET_CANCELLED: 'ticket.cancelled',
  SOS_CREATED: 'sos.created',
  SOS_STATUS_CHANGED: 'sos.status_changed',
  OVERAGE_CREATED: 'overage.created',
  OVERAGE_APPROVED: 'overage.approved',
  OVERAGE_REJECTED: 'overage.rejected',
  OVERAGE_MANAGEMENT_REVIEWED: 'overage.management_reviewed',
  QUOTE_CREATED: 'quote.created',
  QUOTE_APPROVED: 'quote.approved',
  QUOTE_RECORDED: 'quote.recorded',
  LEAD_CREATED: 'lead.created',
  LEAD_UPDATED: 'lead.updated',
  LEAD_ASSIGNED: 'lead.assigned',
  LEAD_STAGE_CHANGED: 'lead.stage_changed',
  LEAD_FOLLOW_UP_CHANGED: 'lead.follow_up_changed',
  LEAD_WON: 'lead.won',
  LEAD_LOST: 'lead.lost',
  LEAD_CONVERTED: 'lead.converted',
  LEAD_DELETED: 'lead.deleted',
  LEAD_IMPORTED: 'lead.imported',
  CUSTOMER_CREATED: 'customer.created',
  CUSTOMER_UPDATED: 'customer.updated',
  DEVICE_TOKEN_REGISTERED: 'device_token.registered',
  DEVICE_TOKEN_REVOKED: 'device_token.revoked',
  EMPLOYEE_INVITED: 'employee.invited',
  /** The first owner_admin of an environment, attached by supabase/bootstrap/owner-admin.sql. */
  EMPLOYEE_BOOTSTRAPPED: 'employee.bootstrapped',
  /** Unsent offline work handed from a phone to the office queue (OFFLINE_SYNC_SPEC.md §7). */
  OFFLINE_WORK_SUBMITTED: 'offline_work.submitted',
  OFFLINE_WORK_RESOLVED: 'offline_work.resolved',
  CUSTOMER_USER_INVITED: 'customer_user.invited',
  PASSWORD_RESET_SENT: 'identity.password_reset_sent',
  /*
   * Added 2026-09-29 (round 2b item 6, DECISIONS.md §8 as amended): an
   * employee created with a management-issued initial password instead of an
   * e-mail invitation, and a management reset through the same mechanism.
   * The entry's newValue carries the required Hebrew sentence naming who did
   * it ("נוצר עם סיסמה ראשונית על ידי <שם>" / "סיסמה אופסה על ידי <שם>") and
   * never the password.
   */
  INITIAL_PASSWORD_CREATED: 'identity.initial_password_created',
  INITIAL_PASSWORD_RESET: 'identity.initial_password_reset',
  /** A new set of one-time recovery codes for the second factor; the old set is void (Doc 2 §19.2). */
  MFA_RECOVERY_CODES_GENERATED: 'mfa.recovery_codes_generated',
  /** A recovery code accepted: used up, and the account's factors removed. */
  MFA_RECOVERY_CODE_USED: 'mfa.recovery_code_used',
  /** A recovery code refused. Written even though the request fails. */
  MFA_RECOVERY_CODE_REJECTED: 'mfa.recovery_code_rejected',
  /** A person removing their own second factor. */
  MFA_FACTOR_REMOVED: 'mfa.factor_removed',
  /** Management resetting somebody's second factor, for a person locked out. */
  MFA_RESET: 'mfa.reset',
  SOS_ASSIGNED: 'sos.assigned',
  SOS_DEPARTED: 'sos.departed',
  SOS_TREATED: 'sos.treated',
  SOS_BILLING_DECIDED: 'sos.billing_decided',
  CONTRACT_TERMS_CREATED: 'contract_terms.created',
  CUSTOMER_PAYMENT_TERMS_CREATED: 'customer_payment_terms.created',
  TICKET_TIER_SET: 'ticket.tier_set',
  SURCHARGE_REQUESTED: 'surcharge.requested',
  SURCHARGE_DECIDED: 'surcharge.decided',
  IMPORT_DUPLICATE_CONFIRMED: 'import.duplicate_confirmed',
  CHARGE_CREATED: 'charge.created',
  CHARGE_PAID: 'charge.paid',
  CREDIT_NOTE_ISSUED: 'credit_note.issued',
  EXPENSE_RECORDED: 'expense.recorded',
  EXPENSE_CORRECTED: 'expense.corrected',
  EXPENSE_IMPORTED: 'expense.imported',
  /** A technician hour cost typed in by management for a month (DECISIONS.md §41). */
  TECHNICIAN_HOUR_COST_OVERRIDDEN: 'technician_hour_cost.overridden',
  ROLE_CHANGED: 'role.changed',
  CUSTOMER_USER_DISABLED: 'customer_user.disabled',
  CUSTOMER_USER_ENABLED: 'customer_user.enabled',
  CUSTOMER_USER_ACCESS_CHANGED: 'customer_user.access_changed',
  CUSTOMER_USER_UPDATED: 'customer_user.updated',
  EMPLOYEE_STATUS_CHANGED: 'employee.status_changed',
  TENANT_BOUNDARY_OVERRIDE_USED: 'tenant_boundary.override_used',
  /** Turning the flag on or off, as distinct from using it. */
  TENANT_BOUNDARY_OVERRIDE_CHANGED: 'tenant_boundary.override_changed',
  /*
   * Added 2026-09-27 (release gates, item 9): management acts that changed
   * something, or tried to, and left no trace. The expense-category list is
   * owner-managed (DECISIONS.md §16) and its payroll flag decides what the
   * office may see (§41); the demonstration switch decides what a person is
   * shown (§42); and a request to turn the removed super-admin switch back on
   * is refused (§35) but is exactly the attempt Doc 2 §19.18 wants recorded.
   */
  EXPENSE_CATEGORY_CREATED: 'expense_category.created',
  EXPENSE_CATEGORY_UPDATED: 'expense_category.updated',
  DEMO_DATA_PREFERENCE_CHANGED: 'preferences.demo_data_changed',
  TENANT_BOUNDARY_OVERRIDE_REFUSED: 'tenant_boundary.override_refused',
  /*
   * Added 2026-09-29 (round 2a): archiving and restoring a customer (item
   * 4 — a status, never a delete), an employee's details corrected (name,
   * telephone, service area; item 4), and a customer's answer to an
   * upcoming visit (item 8a).
   */
  CUSTOMER_ARCHIVED: 'customer.archived',
  CUSTOMER_RESTORED: 'customer.restored',
  EMPLOYEE_UPDATED: 'employee.updated',
  VISIT_CUSTOMER_RESPONDED: 'visit.customer_responded',
  /**
   * Added 2026-09-29 (round 2b, item 8): the office marked a customer's
   * change request handled — "טופל" — with who, when and the optional note.
   */
  VISIT_CHANGE_REQUEST_RESOLVED: 'visit.change_request_resolved',
  /*
   * Added 2026-09-30 (round 2d part 2): the preventive-maintenance plan of
   * a site. A row added, edited, disabled or brought back is the office
   * changing what a visit will ask for; a row marked done on a visit is the
   * technician's act, recorded with the cycle it satisfied.
   */
  MAINTENANCE_PLAN_ROW_ADDED: 'maintenance_plan.row_added',
  MAINTENANCE_PLAN_ROW_UPDATED: 'maintenance_plan.row_updated',
  MAINTENANCE_PLAN_ROW_DISABLED: 'maintenance_plan.row_disabled',
  MAINTENANCE_PLAN_ROW_ENABLED: 'maintenance_plan.row_enabled',
  MAINTENANCE_PLAN_ROW_COMPLETED: 'maintenance_plan.row_completed',
  /** A salary record written (finding 19, 2026-10-01). The entry names who and when, never the amounts. */
  SALARY_RECORDED: 'salary.recorded',
  /** The owner entered display mode as another user (finding 20, 2026-10-01). */
  IMPERSONATION_STARTED: 'impersonation.started',
  /** And left it. */
  IMPERSONATION_ENDED: 'impersonation.ended',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export interface AuditEntry {
  action: AuditAction;
  entityType: string;
  entityId: string | null;
  siteId?: SiteId | null;
  previousValue?: unknown;
  newValue?: unknown;
}

/**
 * A scheduled run acting as the platform: no person. Recorded exactly as the
 * audit_log schema describes it — "Null for an action taken by a background
 * job rather than a person" — with the run's own id as the correlation id.
 */
export interface JobActorContext {
  requestId: string;
  actor: null;
  now: Date;
}

export async function writeAuditEntry(
  sql: SqlExecutor,
  context: RequestContext | JobActorContext,
  entry: AuditEntry,
): Promise<void> {
  /*
   * Display mode (finding 20): the context's actor is the DISPLAYED user,
   * but the person acting is the owner — and an audit trail that named the
   * mask would lie. So the actor columns carry the owner, and the entry is
   * marked in the owner's approved words with who was displayed.
   */
  const impersonation = 'impersonation' in context ? context.impersonation : undefined;
  const actorType =
    impersonation !== undefined ? 'employee' : context.actor === null ? null : context.actor.kind;
  const employeeId =
    impersonation !== undefined
      ? impersonation.ownerEmployeeId
      : context.actor !== null && context.actor.kind === 'employee'
        ? context.actor.employeeId
        : null;
  const customerUserId =
    impersonation !== undefined
      ? null
      : context.actor !== null && context.actor.kind === 'customer_user'
        ? context.actor.customerUserId
        : null;
  const newValue =
    impersonation === undefined
      ? entry.newValue
      : {
          ...(typeof entry.newValue === 'object' && entry.newValue !== null
            ? (entry.newValue as Record<string, unknown>)
            : entry.newValue === undefined
              ? {}
              : { value: entry.newValue }),
          display_mode: `בוצע על ידי הבעלים במצב הצגה כ-${impersonation.displayedName}`,
        };
  // The tenant-boundary override was removed (owner decision, 2026-09-24,
  // DECISIONS.md section 35): it opened nothing, since only management could
  // carry it and management already sees the whole tenant, so marking an entry
  // "made with the override" said something untrue. New entries are never
  // marked; the column stays for the entries written before.
  const overrideUsed = false;

  await sql.query(
    `insert into public.audit_log
       (actor_type, actor_employee_id, actor_customer_user_id, action, entity_type, entity_id,
        site_id, previous_value, new_value, request_id, tenant_boundary_override_used)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      actorType,
      employeeId,
      customerUserId,
      entry.action,
      entry.entityType,
      entry.entityId,
      entry.siteId ?? null,
      entry.previousValue === undefined ? null : JSON.stringify(entry.previousValue),
      newValue === undefined ? null : JSON.stringify(newValue),
      context.requestId,
      overrideUsed,
    ],
  );
}

/**
 * Records the ticket's own status history alongside the audit entry.
 *
 * ERD.md gives tickets a dedicated history table as well as the audit log,
 * because the two answer different questions: the audit log is for
 * investigating what someone did, the history table is what the ticket screen
 * shows the office and what the state machine is reconstructed from.
 */
export async function writeTicketStatusHistory(
  sql: SqlExecutor,
  context: RequestContext,
  input: {
    ticketId: string;
    fromStatus: string | null;
    toStatus: string;
    note?: string | null;
  },
): Promise<void> {
  await sql.query(
    `insert into public.ticket_status_history
       (ticket_id, from_status, to_status, changed_by_type,
        changed_by_customer_user_id, changed_by_employee_id, note)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      input.ticketId,
      input.fromStatus,
      input.toStatus,
      context.actor.kind,
      context.actor.kind === 'customer_user' ? context.actor.customerUserId : null,
      context.actor.kind === 'employee' ? context.actor.employeeId : null,
      input.note ?? null,
    ],
  );
}

export async function writeSosEscalationEvent(
  sql: SqlExecutor,
  context: RequestContext,
  input: {
    sosRequestId: string;
    eventType: string;
    previousState: string | null;
    newState: string | null;
    detail?: string | null;
  },
): Promise<void> {
  await sql.query(
    `insert into public.sos_escalation_log
       (sos_request_id, event_type, actor_employee_id, previous_state, new_state, detail)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      input.sosRequestId,
      input.eventType,
      context.actor.kind === 'employee' ? context.actor.employeeId : null,
      input.previousState,
      input.newState,
      input.detail ?? null,
    ],
  );
}
