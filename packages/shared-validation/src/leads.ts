import { z } from 'zod';

import { LEAD_CALL_OUTCOMES, LEAD_SOURCES, LEAD_STAGES } from '@argaman/shared-types';

import { maintenanceRowsSchema } from './maintenance-plans.ts';
import { initialPlanSchema } from './plans.ts';
import {
  clientChangeIdSchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * CRM leads.
 *
 * One rule shapes every schema here: **a lead is a record of a conversation,
 * and a conversation may start with almost nothing.** A lead arriving from a
 * web form, or forwarded as a WhatsApp message, might carry a company name and
 * no telephone number for a day. Demanding more would mean the office either
 * cannot write the lead down at all or invents a value to get past the form,
 * and an invented telephone number is worse than an absent one.
 *
 * So `business_name` is required and nothing else is. Everything the pipeline
 * genuinely needs — a reason before a lead is marked lost, a stage that only
 * moves forward — is enforced where it actually matters, at the transition.
 */

const emailSchema = z
  .string()
  .trim()
  .max(320)
  .refine(
    (value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    'כתובת דוא״ל אינה תקינה.',
  )
  .nullish()
  .transform((value) => (value == null || value === '' ? null : value));

/**
 * A telephone number, stored as typed.
 *
 * Length-bounded and nothing else. Numbers arrive as `052-555-1234`, as
 * `+972 52 555 1234` and occasionally with an extension written after them;
 * normalising here would lose information the office put in on purpose, and
 * refusing an unusual one would lose the lead.
 */
const phoneSchema = optionalText(40);

export const createLeadSchema = z.object({
  business_name: nonEmptyText(200, 'שם העסק'),
  contact_name: optionalText(200),
  phone: phoneSchema,
  email: emailSchema,
  address: optionalText(500),
  service_area: optionalText(200),
  source: z.enum(LEAD_SOURCES).default('other'),
  notes: optionalText(4000),
  /** Optional at creation: a lead may exist before anybody owns it. */
  assigned_employee_id: uuidSchema.nullish(),
  next_follow_up_at: z.iso.datetime({ offset: true }).nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateLeadInput = z.infer<typeof createLeadSchema>;

/**
 * Editing the details.
 *
 * Deliberately not the stage, the assignment or the follow-up: each of those
 * is its own act with its own rule and its own timeline entry, and folding
 * them into a general update would make "who moved this lead to negotiation"
 * unanswerable.
 *
 * The body **replaces** the editable details rather than patching them one
 * field at a time: an omitted optional field is cleared. That is what an edit
 * form actually does — it submits every box, including the ones somebody
 * emptied — and the alternative, treating absent and empty differently, gives
 * a form no way to clear a value at all. `expected_version` is what makes it
 * safe: two people editing the same lead produce a conflict rather than a
 * silent overwrite.
 */
export const updateLeadSchema = z.object({
  business_name: nonEmptyText(200, 'שם העסק'),
  contact_name: optionalText(200),
  phone: phoneSchema,
  email: emailSchema,
  address: optionalText(500),
  service_area: optionalText(200),
  source: z.enum(LEAD_SOURCES),
  notes: optionalText(4000),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type UpdateLeadInput = z.infer<typeof updateLeadSchema>;

export const changeLeadStageSchema = z.object({
  stage: z.enum(LEAD_STAGES),
  /** Required when the stage is `lost`, refused by the evaluator otherwise. */
  lost_reason: optionalText(1000),
  note: optionalText(1000),
  expected_version: z.number().int().positive().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ChangeLeadStageInput = z.infer<typeof changeLeadStageSchema>;

/**
 * Manual assignment, and only manual.
 *
 * `null` unassigns, which is a real act rather than an omission: a colleague
 * leaving means their leads go back to the pool, and the timeline should say
 * so. Nothing in this system assigns a lead automatically.
 */
export const assignLeadSchema = z.object({
  assigned_employee_id: uuidSchema.nullable(),
  note: optionalText(1000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type AssignLeadInput = z.infer<typeof assignLeadSchema>;

/**
 * The single next follow-up.
 *
 * `at: null` completes it — the date is cleared and the timeline records that
 * the follow-up was done, which is the only "completion" a single next-action
 * date can have.
 */
export const scheduleFollowUpSchema = z.object({
  at: z.iso.datetime({ offset: true }).nullable(),
  note: optionalText(1000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ScheduleFollowUpInput = z.infer<typeof scheduleFollowUpSchema>;

export const addLeadNoteSchema = z.object({
  body: nonEmptyText(4000, 'הערה'),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type AddLeadNoteInput = z.infer<typeof addLeadNoteSchema>;

/**
 * A telephone call, recorded by the person who made it (2026-09-24). The time
 * is the server's; the outcome is one of three; the note is optional.
 */
export const logLeadCallSchema = z.object({
  outcome: z.enum(LEAD_CALL_OUTCOMES),
  note: optionalText(2000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type LogLeadCallInput = z.infer<typeof logLeadCallSchema>;

/**
 * Turning a won lead into a customer — the set-up wizard's finish
 * (DECISIONS.md §5 and §26, both amended 2026-09-29).
 *
 * The body is the whole set-up `POST /sites` takes, because since round 2b
 * conversion *is* the wizard's finish: the customer or a branch of an
 * existing one, the site with its branch contact, the regular technician,
 * and the first plan with its weekly visit day. The plan is **required** —
 * the old conversion form, which created a site with no plan, is removed,
 * and no screen creates a site without a plan any more. A plan-less body is
 * refused with `VALIDATION_FAILED`.
 *
 * One detail is still deliberately **not** here: nothing that would let the
 * caller attach the lead to an unrelated existing customer by guessing an id
 * they should not know. `customer_id` is accepted so a second branch of an
 * existing customer can be opened from a lead, and the handler checks it
 * exists before using it.
 */
export const convertLeadSchema = z.object({
  /** Reuse an existing customer instead of creating one. */
  customer_id: uuidSchema.nullish(),
  /** Defaults to the lead's business name. */
  customer_name: optionalText(200),
  legal_name: optionalText(200),
  /**
   * The business owner - the person the deal was closed with (fix run
   * 2026-10-01, finding 1). Stored on the customer; meaningful when a new
   * customer is created and ignored when an existing one is reused.
   */
  owner_contact_name: optionalText(200),
  owner_contact_phone: phoneSchema,
  site_name: optionalText(200),
  site_address: nonEmptyText(500, 'כתובת'),
  service_area: optionalText(200),
  /** The contact person at the branch and their telephone, stored on the site. */
  contact_name: optionalText(200),
  contact_phone: phoneSchema,
  /**
   * Kept for the invitation screen's prefill. The account itself is a
   * Supabase Auth operation with its own endpoint and its own invitation;
   * conversion records who the person is and creates no identity.
   */
  contact_email: emailSchema,
  /** "טכנאי קבוע": an active technician or senior technician, or nobody. */
  default_technician_id: uuidSchema.nullish(),
  /**
   * The site's first plan, required: the site is created with its plan and
   * its weekly visit day, in the conversion's one transaction.
   */
  plan: initialPlanSchema,
  /**
   * The wizard's optional preventive-maintenance rows (round 2d part 2,
   * decision 4): filled, they ride the conversion's transaction too.
   */
  maintenance_rows: maintenanceRowsSchema,
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ConvertLeadInput = z.infer<typeof convertLeadSchema>;

export const listLeadsQuerySchema = paginationSchema.extend({
  stage: z.enum(LEAD_STAGES).nullish(),
  source: z.enum(LEAD_SOURCES).nullish(),
  assigned_employee_id: uuidSchema.nullish(),
  /** Sent only when true, like every other boolean on this API. */
  unassigned: z.coerce.boolean().nullish(),
  /** Leads still in the pipeline — neither won nor lost. */
  open_only: z.coerce.boolean().nullish(),
  /** `today`, `overdue` or `scheduled`, by business date. */
  follow_up: z.enum(['today', 'overdue', 'scheduled']).nullish(),
  /** Substring over business name, contact, telephone and address. */
  q: optionalText(200),
});

export type ListLeadsQuery = z.infer<typeof listLeadsQuerySchema>;
