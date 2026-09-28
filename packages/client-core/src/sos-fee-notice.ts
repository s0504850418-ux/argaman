/**
 * The warning before an emergency call is sent: it costs money (owner
 * instruction, round 2a item 2, 2026-09-29 — "היום — קריאת חירום" goes to the
 * SOS flow "with the call-out fee warning according to the site's plan").
 *
 * What is priced is DECISIONS.md §32: the site's rate is the call-out fee,
 * which includes the first hour of work, and the price of every hour beyond
 * it, by the actual time. The rate is the contract's agreed one when the
 * site's contract sets one (§37), otherwise the plan's.
 *
 * Who is told the figure follows the matrix, not the screen:
 *
 *   - management reads the contract and the plan, so it sees the rate that
 *     will actually be billed;
 *   - the office and the account owner read the plan (`site_plans` (R)) but
 *     not the contract (`site_contract_terms` (R) is management's), so they
 *     see the plan's rate and are told a contract rate would come first;
 *   - a site employee reads neither — `site_plans` (R) is the account
 *     owner's — so they are told a fee applies, without a figure.
 *
 * `GET /sos/arrival-commitment` stays rate-free (API_CONTRACTS.md): each
 * figure here comes from a read the caller already holds.
 */

export interface SosFeeNoticeInput {
  /**
   * The plan's SOS rate in force today. `undefined`: the caller may not read
   * the plan. `null`: the plan in force sets no rate, or none is in force.
   */
  planRate?: string | null | undefined;
  /**
   * The contract's agreed rate in force today. `undefined`: the caller may
   * not read contract terms. `null`: the contract sets none.
   */
  contractRate?: string | null | undefined;
  /** How the screen writes an amount (the web's and the phone's `formatMoney`). */
  formatMoney: (value: string) => string;
}

export interface SosFeeNotice {
  title: string;
  lines: string[];
}

export const SOS_FEE_TERMS =
  'התעריף הוא דמי הקריאה, הכוללים את שעת העבודה הראשונה, וגם המחיר של כל שעה נוספת — לפי הזמן בפועל.';

export function sosFeeNotice(input: SosFeeNoticeInput): SosFeeNotice {
  const lines: string[] = [];
  if (typeof input.contractRate === 'string') {
    lines.push(`לפי תנאי החוזה של הסניף: ${input.formatMoney(input.contractRate)} לפני מע״מ.`);
  } else if (typeof input.planRate === 'string') {
    lines.push(
      `לפי המסלול של הסניף: ${input.formatMoney(input.planRate)} לפני מע״מ.` +
        (input.contractRate === undefined ? ' תעריף מוסכם בחוזה הסניף, אם נקבע, קודם לו.' : ''),
    );
  } else if (input.planRate === null) {
    lines.push('למסלול של הסניף לא נקבע תעריף קריאת חירום; המשרד יקבע את החיוב.');
  } else {
    lines.push('בתשלום לפי המסלול של הסניף.');
  }
  lines.push(SOS_FEE_TERMS);
  return { title: 'קריאת חירום היא בתשלום', lines };
}

/**
 * The line beside the "מתי" field of every ticket form (round 2a item 2), in
 * the owner's words.
 */
export const TICKET_WHEN_EXPLANATION =
  'קריאה רגילה מטופלת בביקור הבא. לתקלה דחופה — קריאת חירום (בתשלום לפי המסלול).';

export const TICKET_WHEN_OPTIONS = [
  { value: 'next_visit', label: 'בביקור הקרוב' },
  { value: 'emergency', label: 'היום — קריאת חירום' },
] as const;

export type TicketWhen = (typeof TICKET_WHEN_OPTIONS)[number]['value'];

/** The default, and the only choice that opens a regular ticket. */
export const DEFAULT_TICKET_WHEN: TicketWhen = 'next_visit';

/**
 * The description an emergency call starts with when it came from the ticket
 * form: what was already typed, so nobody types it twice. The call itself
 * has no title field, so the title leads.
 */
export function sosDescriptionFromTicket(title: string, description: string): string {
  const parts = [title.trim(), description.trim()].filter((part) => part !== '');
  return parts.join(' — ');
}
