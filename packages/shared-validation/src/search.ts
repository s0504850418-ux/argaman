import { z } from 'zod';

/**
 * Global search.
 *
 * One term, matched against the things a person would recognise: a customer's
 * name, a site's name or address, a ticket's title or description, and a
 * visit's date. Nothing here narrows by entity type — the caller asked one
 * question and gets one answer per type, which is what "grouped results by
 * entity type" in API_CONTRACTS.md section 4 means.
 */

export const searchQuerySchema = z.object({
  /**
   * At least two characters.
   *
   * One character matches almost everything, so the answer would be a slice of
   * the database rather than a search result — and the caller cannot tell the
   * difference between that and a genuine match.
   */
  q: z.string().trim().min(2, 'יש להזין לפחות שני תווים לחיפוש.').max(100, 'מונח החיפוש ארוך מדי.'),
  /** How many of each kind to return. */
  limit: z.coerce.number().int().min(1).max(25).default(10),
});

export type SearchQuery = z.infer<typeof searchQuerySchema>;
