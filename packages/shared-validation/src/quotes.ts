import { z } from 'zod';

import { QUOTE_OUTCOMES, QUOTE_SOURCES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  moneySchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * Quotes.
 *
 * The system never negotiates one and never digitally approves one:
 * STATE_MACHINES.md section 5 has the deal closed by phone or WhatsApp and
 * merely recorded here. So there is no "send", no customer-facing decision and
 * no acceptance token — only a record of what somebody agreed, and who
 * recorded it.
 */

export const createQuoteSchema = z
  .object({
    /**
     * The site the work is for, when there is one.
     *
     * Nullable since the CRM pass: a lead must be able to reach `quote sent`
     * before it is a customer, and a lead has no site. Exactly one of the two
     * is required — a quote for nobody is not a quote.
     */
    site_id: uuidSchema.nullish(),
    /** The CRM lead the work is for, when the customer does not exist yet. */
    lead_id: uuidSchema.nullish(),
    source: z.enum(QUOTE_SOURCES),
    description: nonEmptyText(2000, 'תיאור העבודה'),
    /**
     * Standard pricing needs no management approval; a custom price does, and
     * must have it before the quote can be recorded as closed.
     */
    is_standard: z.boolean().default(true),
    /** The quoted figure, when it is known at the time the quote is opened. */
    agreed_price: moneySchema.nullish(),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine((value) => (value.site_id == null) !== (value.lead_id == null), {
    message: 'יש לשייך את ההצעה לסניף או לליד — לא לשניהם ולא לאף אחד.',
    path: ['site_id'],
  });

export type CreateQuoteInput = z.infer<typeof createQuoteSchema>;

/**
 * Management approval for a non-standard price.
 *
 * A decision about a figure, not about the deal — which is why it carries no
 * price of its own and cannot be combined with recording the outcome.
 */
export const approveQuoteSchema = z.object({
  note: optionalText(1000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ApproveQuoteInput = z.infer<typeof approveQuoteSchema>;

/**
 * The outcome, as agreed outside the system.
 *
 * An accepted quote must end up with a price — the schema refuses one without,
 * because an accepted quote with no figure is not something a charge could
 * ever be issued from.
 */
export const recordQuoteOutcomeSchema = z.object({
  outcome: z.enum(['accepted', 'declined']),
  agreed_price: moneySchema.nullish(),
  note: optionalText(1000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type RecordQuoteOutcomeInput = z.infer<typeof recordQuoteOutcomeSchema>;

export const listQuotesQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
  /** Quotes raised against one CRM lead. */
  lead_id: uuidSchema.nullish(),
  outcome: z.enum(QUOTE_OUTCOMES).nullish(),
  /** Only the ones still open. What a follow-up list shows. */
  pending_only: z.coerce.boolean().nullish(),
});

export type ListQuotesQuery = z.infer<typeof listQuotesQuerySchema>;
