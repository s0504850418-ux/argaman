/**
 * Every enumerated domain value in ERD.md, in one place.
 *
 * These are the single source of the string literals used by the database
 * enums, the Zod schemas, the state machines and the three client apps. If a
 * value is added here it must also be added to the corresponding Postgres
 * enum via a migration — the integration suite asserts the two are in sync.
 */

export const CUSTOMER_STATUSES = ['active', 'frozen', 'cancelled'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

export const SITE_STATUSES = ['active', 'frozen', 'cancelled'] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];

export const CUSTOMER_USER_ROLES = ['primary_account_owner', 'site_employee'] as const;
export type CustomerUserRole = (typeof CUSTOMER_USER_ROLES)[number];

export const CUSTOMER_USER_STATUSES = ['active', 'disabled'] as const;
export type CustomerUserStatus = (typeof CUSTOMER_USER_STATUSES)[number];

export const EMPLOYEE_ROLES = [
  'owner_admin',
  'senior_technician',
  'office_staff',
  'technician',
] as const;
export type EmployeeRole = (typeof EMPLOYEE_ROLES)[number];

export const EMPLOYEE_STATUSES = ['active', 'disabled'] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

export const PLAN_TYPES = ['standard', 'frozen'] as const;
export type PlanType = (typeof PLAN_TYPES)[number];

/**
 * Where a dated version — a site's plan, a site's contract terms — stands on a
 * business date D. One rule decides it (`versionStatusOn` in business-rules):
 * in effect when `valid_from <= D < valid_to`, a null `valid_to` being open;
 * upcoming before `valid_from`; ended from `valid_to` on.
 */
export const VERSION_STATUSES = ['in_effect', 'upcoming', 'ended'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const VISIT_FREQUENCIES = ['weekly', 'biweekly', 'custom'] as const;
export type VisitFrequency = (typeof VISIT_FREQUENCIES)[number];

/** STATE_MACHINES.md §2 */
export const VISIT_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled'] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

export const VISIT_ASSIGNMENT_ROLES = ['primary', 'assisting'] as const;
export type VisitAssignmentRole = (typeof VISIT_ASSIGNMENT_ROLES)[number];

export const WAITLIST_STATUSES = ['pending', 'fulfilled', 'expired'] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];

/** STATE_MACHINES.md §1 */
export const TICKET_STATUSES = [
  'open',
  'assigned_to_visit',
  'in_progress',
  'done',
  'incomplete',
  'cancelled',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'sos'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const ACTOR_TYPES = ['customer_user', 'employee'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const ATTACHMENT_TAGS = ['before', 'after', 'general'] as const;
export type AttachmentTag = (typeof ATTACHMENT_TAGS)[number];

/** STATE_MACHINES.md §3 */
export const SOS_STATUSES = [
  'open',
  'claimed',
  'en_route',
  'escalated',
  'resolved',
  /**
   * Closed by management (or its handler) **without service**, with a reason
   * (DECISIONS.md section 33, 2026-09-24). Not "resolved": nobody did the work,
   * and it is never billed.
   */
  'closed_without_service',
] as const;
export type SosStatus = (typeof SOS_STATUSES)[number];

/** The two end states. A call in either is no longer waiting for anybody. */
export const SOS_CLOSED_STATUSES = ['resolved', 'closed_without_service'] as const;

export function isSosClosed(status: SosStatus): boolean {
  return (SOS_CLOSED_STATUSES as readonly string[]).includes(status);
}

export const SOS_EVENT_TYPES = [
  'created',
  'reminder_sent',
  'escalated_by_technician',
  'claimed',
  'resolved',
  /**
   * A technician attached by hand through POST /sos/:id/assign — the office
   * queue for a site with no visit history (STATE_MACHINES.md §3). Its own
   * event rather than a second `created`, so the journal reads as history.
   */
  'assigned',
  /** Reminders stopped three hours past the arrival target (DECISIONS.md section 30). */
  'manual_handling_required',
  /** Closed without service, with its reason (DECISIONS.md section 33). */
  'closed_without_service',
  /** The technician signed their departure from the site (DECISIONS.md section 39). */
  'departed',
  /** Management decided a call closed with no departure: billed or waived (section 39). */
  'billing_decided',
] as const;
export type SosEventType = (typeof SOS_EVENT_TYPES)[number];

/** STATE_MACHINES.md §4 */
export const OVERAGE_STATUSES = [
  'pending_customer_approval',
  'pending_manual_approval',
  'approved',
  'rejected',
  'management_reviewed',
] as const;
export type OverageStatus = (typeof OVERAGE_STATUSES)[number];

export const APPROVAL_CHANNELS = ['customer_digital', 'manual_by_staff'] as const;
export type ApprovalChannel = (typeof APPROVAL_CHANNELS)[number];

export const APPROVAL_DECISIONS = ['approved', 'rejected'] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export const QUOTE_SOURCES = ['technician_identified', 'customer_requested'] as const;
export type QuoteSource = (typeof QUOTE_SOURCES)[number];

/** STATE_MACHINES.md §5 */
export const QUOTE_OUTCOMES = ['pending', 'accepted', 'declined'] as const;
export type QuoteOutcome = (typeof QUOTE_OUTCOMES)[number];

/**
 * `surcharge` (2026-09-27, DECISIONS.md section 40): a fixed-price addition from
 * the maintenance catalog, charged separately, only after the customer's
 * recorded approval.
 */
export const CHARGE_TYPES = ['plan_monthly', 'sos', 'overage', 'quote_work', 'surcharge'] as const;
export type ChargeType = (typeof CHARGE_TYPES)[number];

/** STATE_MACHINES.md §6 — binary only, no `partially_paid` in MVP. */
export const CHARGE_STATUSES = ['unpaid', 'paid'] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];

export const EXPENSE_SOURCES = ['manual', 'excel_import'] as const;
export type ExpenseSource = (typeof EXPENSE_SOURCES)[number];

/**
 * An expense's cost classification (DECISIONS.md §41, owner instruction
 * 2026-09-27, part D.5). Required on every expense. `direct` belongs to a job
 * — parts, a subcontractor — and may be attributed to a customer, site or
 * visit; `fixed` belongs to no customer and carries a second mark.
 */
export const EXPENSE_COST_CLASSES = ['direct', 'fixed'] as const;
export type ExpenseCostClass = (typeof EXPENSE_COST_CLASSES)[number];

/**
 * The second mark on a fixed cost: `field_crew` (technician pay, vehicle,
 * fuel, equipment) — what the technician hour cost is computed from — or
 * `overhead` (office pay, rent, communications).
 */
export const EXPENSE_FIXED_KINDS = ['field_crew', 'overhead'] as const;
export type ExpenseFixedKind = (typeof EXPENSE_FIXED_KINDS)[number];

/**
 * Why a month has no technician hour cost (DECISIONS.md §41). Either or both;
 * the rule and its floors are `TECHNICIAN_HOUR_COST_MIN_*` in constants.ts.
 */
export const HOUR_COST_INSUFFICIENT_REASONS = [
  'too_few_field_crew_expenses',
  'too_few_worked_hours',
] as const;
export type HourCostInsufficientReason = (typeof HOUR_COST_INSUFFICIENT_REASONS)[number];

export const IMPORT_BATCH_STATUSES = [
  'uploaded',
  'validated',
  'previewed',
  'confirmed',
  'imported',
  'failed',
] as const;
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

/**
 * OFFLINE_SYNC_SPEC.md section 7: unsynced work handed from a phone to the
 * office queue. Pending until a person records what they did with it.
 */
export const OFFLINE_RECONCILIATION_STATUSES = [
  'pending',
  'applied_manually',
  'dismissed',
] as const;
export type OfflineReconciliationStatus = (typeof OFFLINE_RECONCILIATION_STATUSES)[number];

export const NOTIFICATION_RECIPIENT_TYPES = ['employee', 'customer_user'] as const;
export type NotificationRecipientType = (typeof NOTIFICATION_RECIPIENT_TYPES)[number];

export const NOTIFICATION_CHANNELS = ['in_app', 'push', 'whatsapp', 'sms', 'email'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_DELIVERY_STATUSES = ['pending', 'sent', 'failed', 'delivered'] as const;
export type NotificationDeliveryStatus = (typeof NOTIFICATION_DELIVERY_STATUSES)[number];

/**
 * Business event types (ERD.md §11). The event is what happened; delivery over
 * a channel is a separate record (Doc 2 §10).
 */
export const BUSINESS_EVENT_TYPES = [
  'visit_scheduled',
  'visit_cancelled',
  'visit_completed',
  /** A customer asked to move an upcoming visit (owner instruction, round 2a item 8a). */
  'visit_change_requested',
  'technician_en_route',
  'ticket_created',
  'ticket_assigned_to_visit',
  'ticket_completed',
  'ticket_incomplete',
  'ticket_cancelled',
  'sos_created',
  'sos_claimed',
  'sos_en_route',
  'sos_escalated',
  'sos_resolved',
  'sos_reminder_due',
  'sos_manual_handling_required',
  'sos_closed_without_service',
  /** The technician signed their departure (DECISIONS.md section 39). */
  'sos_departed',
  /** Management decided a call closed with no departure (section 39). */
  'sos_billing_decided',
  /** A catalog surcharge waits for the customer's approval (DECISIONS.md section 40). */
  'surcharge_approval_needed',
  'surcharge_decided',
  'overage_approval_needed',
  'overage_customer_decided',
  'overage_management_reviewed',
  'quote_recorded',
  'charge_created',
  'charge_paid',
  'credit_note_issued',
  'plan_changed',
  'plan_frozen',
  /** The monthly billing run finished; the owner reads the summary (finding 3א). */
  'billing_run_completed',
  /** The monthly billing run failed; the owner must hear, not find out (finding 3א). */
  'billing_run_failed',
] as const;
export type BusinessEventType = (typeof BUSINESS_EVENT_TYPES)[number];

export const CHECKLIST_ITEM_RESULTS = ['pass', 'fail', 'not_applicable'] as const;
export type ChecklistItemResult = (typeof CHECKLIST_ITEM_RESULTS)[number];

// ---------------------------------------------------------------------------
// CRM — ERD.md section 14, added after the freeze.
// ---------------------------------------------------------------------------

export const LEAD_SOURCES = [
  'website',
  'whatsapp',
  'phone',
  'referral',
  'outbound',
  'other',
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

/**
 * STATE_MACHINES.md §8. The order of this array is the pipeline: a lead moves
 * forward through it or out of it to `lost`, and never backwards.
 */
export const LEAD_STAGES = [
  'new',
  'contacted',
  'needs_discovery',
  'visit_meeting',
  'quote_sent',
  'negotiation',
  'won',
  'lost',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

/** The stages that form the ordered pipeline, with the two outcomes removed. */
export const LEAD_PIPELINE_STAGES = [
  'new',
  'contacted',
  'needs_discovery',
  'visit_meeting',
  'quote_sent',
  'negotiation',
] as const;
export type LeadPipelineStage = (typeof LEAD_PIPELINE_STAGES)[number];

export const LEAD_ACTIVITY_TYPES = [
  'created',
  'details_changed',
  'assignment_changed',
  'stage_changed',
  'follow_up_scheduled',
  'follow_up_changed',
  'follow_up_completed',
  'note_added',
  /** A telephone call, with how it went (2026-09-24). */
  'call_logged',
  'quote_linked',
  'won',
  'lost',
  'converted',
] as const;
export type LeadActivityType = (typeof LEAD_ACTIVITY_TYPES)[number];

/**
 * How a call to a lead went (owner instruction 8, 2026-09-24). There is no
 * switchboard: the person who rang records it by hand, with a line of note.
 */
export const LEAD_CALL_OUTCOMES = ['answered', 'no_answer', 'call_back'] as const;
export type LeadCallOutcome = (typeof LEAD_CALL_OUTCOMES)[number];

/** ERD.md section 14.5 — the push registry. */
export const DEVICE_PLATFORMS = ['ios', 'android', 'web'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];
