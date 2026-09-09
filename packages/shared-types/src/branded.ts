/**
 * Branded identifier types.
 *
 * Every primary key in ERD.md is a UUID, which means every id is structurally
 * `string` and therefore freely interchangeable at the type level. That is
 * exactly the class of mistake — passing a `site_id` where a `visit_id` was
 * expected — that silently crosses tenant boundaries. Branding makes those
 * swaps a compile error.
 */

declare const brand: unique symbol;

export type Branded<T, B extends string> = T & { readonly [brand]: B };

export type Uuid = string;

export type CustomerId = Branded<Uuid, 'CustomerId'>;
export type SiteId = Branded<Uuid, 'SiteId'>;
export type CustomerUserId = Branded<Uuid, 'CustomerUserId'>;
export type EmployeeId = Branded<Uuid, 'EmployeeId'>;
export type AuthUserId = Branded<Uuid, 'AuthUserId'>;
export type PlanTemplateId = Branded<Uuid, 'PlanTemplateId'>;
export type SitePlanId = Branded<Uuid, 'SitePlanId'>;
export type RecurringVisitPatternId = Branded<Uuid, 'RecurringVisitPatternId'>;
export type VisitId = Branded<Uuid, 'VisitId'>;
export type VisitAssignmentId = Branded<Uuid, 'VisitAssignmentId'>;
export type WaitlistEntryId = Branded<Uuid, 'WaitlistEntryId'>;
export type TicketId = Branded<Uuid, 'TicketId'>;
export type TicketAttachmentId = Branded<Uuid, 'TicketAttachmentId'>;
export type SosRequestId = Branded<Uuid, 'SosRequestId'>;
export type TimeOverageId = Branded<Uuid, 'TimeOverageId'>;
export type OverageApprovalId = Branded<Uuid, 'OverageApprovalId'>;
export type QuoteId = Branded<Uuid, 'QuoteId'>;
export type ChargeId = Branded<Uuid, 'ChargeId'>;
export type PaymentId = Branded<Uuid, 'PaymentId'>;
export type CreditNoteId = Branded<Uuid, 'CreditNoteId'>;
export type ExpenseId = Branded<Uuid, 'ExpenseId'>;
export type ExcelImportBatchId = Branded<Uuid, 'ExcelImportBatchId'>;
export type ChecklistTemplateId = Branded<Uuid, 'ChecklistTemplateId'>;
export type ChecklistInstanceId = Branded<Uuid, 'ChecklistInstanceId'>;
export type AssetId = Branded<Uuid, 'AssetId'>;
export type BusinessEventId = Branded<Uuid, 'BusinessEventId'>;
export type NotificationDeliveryId = Branded<Uuid, 'NotificationDeliveryId'>;
export type InternalNoteId = Branded<Uuid, 'InternalNoteId'>;
export type AuditLogId = Branded<Uuid, 'AuditLogId'>;

/**
 * Client-generated change identifier. Doubles as the `Idempotency-Key` on the
 * wire (API_CONTRACTS.md §5) and as the offline queue's `client_change_id`
 * (OFFLINE_SYNC_SPEC.md §3) — deliberately the same value, so a change made
 * offline and a change made online are de-duplicated by one mechanism.
 */
export type ClientChangeId = Branded<Uuid, 'ClientChangeId'>;

/** Server-authoritative optimistic-concurrency counter (OFFLINE_SYNC_SPEC.md §3). */
export type EntityVersion = number;

/**
 * An ISO-8601 timestamp in UTC. All timestamps are stored UTC (Doc 2 section 7).
 * Branded so it cannot be confused with a calendar date or a display string.
 */
export type IsoUtcTimestamp = Branded<string, 'IsoUtcTimestamp'>;

/**
 * A calendar date, `YYYY-MM-DD`, read in the business timezone.
 *
 * Branded for the same reason money is: a date and a timestamp are both
 * strings, and the cancellation windows are exactly where mixing them up would
 * be both easy and expensive.
 */
export type IsoDate = Branded<string, 'IsoDate'>;

/**
 * A monetary amount, carried as a decimal string, never a JS number.
 * `NUMERIC(12,2)` in Postgres; float is banned end to end (Doc 2 §6).
 */
export type MoneyString = Branded<string, 'MoneyString'>;

export function asBranded<B extends Branded<string, string>>(value: string): B {
  return value as B;
}
