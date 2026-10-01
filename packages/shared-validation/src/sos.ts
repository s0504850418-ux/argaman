import { z } from 'zod';

import { SOS_STATUSES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * SOS request schemas.
 *
 * Two things are deliberately absent. There is no `requested_at`: the arrival
 * clock starts on the server, because a three-hour commitment measured from a
 * time the caller supplies is not a commitment. And there is no
 * `arrival_target_at`: it is derived, not negotiated.
 */

export const createSosSchema = z.object({
  site_id: uuidSchema,
  description: nonEmptyText(2000, 'תיאור התקלה'),
  /**
   * Who to send.
   *
   * Staff creating a request on behalf of a customer who telephoned already
   * know who is nearest, and ERD.md section 6 makes the assignment the default
   * routing target rather than an exclusive claim. Absent — always, for a
   * customer, whose value here is ignored — it falls back to the site's regular
   * technician.
   */
  assigned_employee_id: uuidSchema.nullish(),
  /**
   * What the emergency is, from the catalog's closed list (2026-09-27,
   * DECISIONS.md section 40). Optional: a caller who cannot name it still
   * gets through.
   */
  sos_trigger_reason_id: uuidSchema.nullish(),
  /**
   * A test call, "קריאת בדיקה" (release gates item 25, 2026-09-27).
   *
   * The call runs the whole path — broadcast, reminders, claim, arrival,
   * departure — and every one of its notifications goes to the sink rather
   * than to a person. Staff who may open a call on a customer's behalf only;
   * a customer sending it is refused, not ignored, so a portal that offered
   * it by mistake finds out at once. Fixed when the call is opened.
   */
  test_mode: z.boolean().optional(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateSosInput = z.infer<typeof createSosSchema>;

export const claimSosSchema = z.object({
  client_change_id: clientChangeIdSchema.nullish(),
});

export const escalateSosSchema = z.object({
  reason: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type EscalateSosInput = z.infer<typeof escalateSosSchema>;

/**
 * The rest of the handling states.
 *
 * `claimed` and `escalated` have endpoints of their own because they are
 * distinct acts with distinct rules; `en_route` and `resolved` are the
 * technician working the call they already hold.
 */
export const updateSosStatusSchema = z.object({
  status: z.enum(SOS_STATUSES),
  note: optionalText(2000),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type UpdateSosStatusInput = z.infer<typeof updateSosStatusSchema>;

export const listSosQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
  status: z.enum(SOS_STATUSES).nullish(),
  /** Only requests that have not been resolved. What a dispatch board shows. */
  open_only: z.coerce.boolean().nullish(),
  /** Requests with no technician routed to them: the urgent assignment queue. */
  unassigned: z.coerce.boolean().nullish(),
  /**
   * Closed with an arrival and no departure, waiting for management to record
   * the departure that is billed or waive the charge (DECISIONS.md section 39).
   */
  awaiting_billing_decision: z.coerce.boolean().nullish(),
});

export type ListSosQuery = z.infer<typeof listSosQuerySchema>;

export const markSosArrivedSchema = z.object({
  client_change_id: clientChangeIdSchema.nullish(),
});

/**
 * The treatment stage (fix run 2026-10-01, finding 4): what was done on
 * site, documented by the handler after arrival — the same evidence rule a
 * regular ticket's closure has. Completed takes a note saying what was
 * treated; not completed takes the reason.
 */
export const recordSosTreatmentSchema = z
  .object({
    completed: z.boolean(),
    note: optionalText(2000),
    incomplete_reason: optionalText(1000),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine((value) => !value.completed || value.note !== null, {
    message: 'יש לתעד מה טופל.',
    path: ['note'],
  })
  .refine((value) => value.completed || value.incomplete_reason !== null, {
    message: 'יש לציין מדוע הטיפול לא הושלם.',
    path: ['incomplete_reason'],
  });

export type RecordSosTreatmentInput = z.infer<typeof recordSosTreatmentSchema>;

/**
 * Attaching a technician to a request nobody was routed to.
 *
 * Added with the frozen decision on a site with no previous technician: such a
 * request is created unassigned rather than refused, and waits in the office
 * queue until a person routes it. Assignment is not a state transition — the
 * request is already `open`, its three-hour clock is already running, and the
 * broadcast has already gone out.
 */
export const assignSosSchema = z.object({
  assigned_employee_id: uuidSchema,
  note: optionalText(1000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type AssignSosInput = z.infer<typeof assignSosSchema>;

/**
 * Closing a call with a stated reason (2026-09-24, DECISIONS.md section 30).
 *
 * The reason is required, not optional like a status note: a call closed
 * without anyone arriving has to say why, and the journal is where the next
 * person reads it.
 */
export const closeSosSchema = z.object({
  reason: nonEmptyText(2000, 'סיבת הסגירה'),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CloseSosInput = z.infer<typeof closeSosSchema>;

/**
 * The technician is leaving the site (2026-09-27, DECISIONS.md section 39).
 *
 * Its own act, separate from closing the call: the time is billed from
 * arrival to departure, and closing is administrative. Stamped from the
 * server clock, like arrival.
 */
export const markSosDepartedSchema = z.object({
  client_change_id: clientChangeIdSchema.nullish(),
});

/**
 * Management decides a call closed with an arrival and no departure
 * (DECISIONS.md section 39): record the departure that is billed, or waive the
 * charge. Either way the reason is required and goes to the call's journal.
 */
export const decideSosBillingSchema = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('bill'),
    /** The departure that is billed: between the arrival and the closing of the call. */
    departed_at: z.iso.datetime({ offset: true, message: 'מועד היציאה אינו תקין.' }),
    reason: nonEmptyText(2000, 'הסיבה'),
    client_change_id: clientChangeIdSchema.nullish(),
  }),
  z.object({
    decision: z.literal('waive'),
    reason: nonEmptyText(2000, 'סיבת הוויתור'),
    client_change_id: clientChangeIdSchema.nullish(),
  }),
]);

export type DecideSosBillingInput = z.infer<typeof decideSosBillingSchema>;
