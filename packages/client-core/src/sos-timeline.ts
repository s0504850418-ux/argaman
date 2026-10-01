import type { SosSummary } from '@argaman/api-client';

/**
 * What happened to an emergency call, as the customer who raised it sees it.
 *
 * Built from the request's own timestamps rather than from the escalation
 * journal. The journal is Argaman's internal record — who a call was handed to
 * and why — and no customer-side policy grants it, so the API does not return
 * one to a customer either. These six moments are what the person waiting in a
 * kitchen actually asked about: was it received, has somebody taken it, are
 * they on the way, have they arrived, is it over.
 *
 * A step with no time has not happened yet. It is still listed, so the screen
 * shows the shape of what is coming instead of a list that grows one line at a
 * time with no indication of what is missing.
 */

export interface TimelineStep {
  key: string;
  label: string;
  /** ISO instant, or null when the step has not happened. */
  at: string | null;
}

export function sosTimeline(sos: SosSummary): TimelineStep[] {
  return [
    { key: 'requested', label: 'הקריאה נפתחה', at: sos.requested_at },
    { key: 'claimed', label: 'טכנאי לקח את הקריאה', at: sos.claimed_at },
    { key: 'en_route', label: 'הטכנאי בדרך', at: sos.en_route_at },
    { key: 'escalated', label: 'הקריאה הועברה לטכנאי בכיר', at: sos.escalated_at },
    { key: 'arrived', label: 'הטכנאי הגיע', at: sos.technician_arrived_at },
    /*
     * The treatment stage (finding 4, 2026-10-01): "הקריאה טופלה" reads from
     * the DOCUMENTED treatment, between the arrival and the departure — the
     * owner's flow — and no longer sits as "not yet" after the technician
     * left. An incomplete treatment keeps the step pending: the record says
     * why, on the staff screens.
     */
    {
      key: 'treated',
      label: 'הקריאה טופלה',
      at: sos.treatment_completed === true ? (sos.treated_at ?? null) : null,
    },
    // The departure is what the call is billed to (DECISIONS.md section 39).
    { key: 'departed', label: 'הטכנאי יצא מהסניף', at: sos.technician_departed_at ?? null },
    sos.status === 'closed_without_service'
      ? {
          // Not "handled": nobody did the work (DECISIONS.md section 33).
          key: 'closed_without_service',
          label: 'הקריאה נסגרה מנהלית ללא ביצוע',
          at: sos.closed_at ?? null,
        }
      : { key: 'resolved', label: 'הקריאה נסגרה', at: sos.resolved_at },
  ].filter(
    // Escalation is shown only when it happened: listing it as a pending step
    // on every call would read as something that is expected to occur.
    (step) => step.key !== 'escalated' || step.at !== null,
  );
}

/**
 * Whether the three-hour arrival commitment has passed unmet.
 *
 * `compensation_due` is the server's own flag and is used as-is: it is set from
 * the shared rule against the arrival time, so recomputing it here against a
 * device clock could disagree with the record. What it is *worth* is not shown,
 * because nobody has priced it — the amount is an owner_admin judgement per
 * incident, recorded afterwards as a credit note.
 */
export function missedArrivalTarget(sos: SosSummary): boolean {
  // A call closed without service keeps its breach on the record
  // (DECISIONS.md section 33) — shown, never compensated automatically.
  return sos.compensation_due || sos.arrival_target_missed === true;
}
