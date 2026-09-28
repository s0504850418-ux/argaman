import { getMaintenanceCatalog } from '@argaman/api-client';
import type { TicketSummary } from '@argaman/api-client';
import { TIER_QUOTA_FALLBACK_MINUTES } from '@argaman/shared-types';

import {
  Badge,
  Field,
  FieldGrid,
  FormCard,
  HiddenField,
  Section,
  SelectField,
  SubmitButton,
} from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { setTicketTierAction } from '@/lib/catalog-work-actions';
import { formatMinutes } from '@/lib/format';

/**
 * The ticket against the maintenance catalog (DECISIONS.md section 40).
 *
 * The tier is an estimate — "about an hour" — for planning and pre-approval;
 * what leaves the quota is the actual time. Both are on the card. A gap of
 * more than half the hour is flagged to management (staff see it; a
 * customer does not). Work that does not fit what is left of the month waits
 * for an approved overage.
 */

function hoursToMinutes(hours: string | null): number | null {
  if (hours === null) return null;
  const [whole, fraction = '0'] = hours.split('.');
  return Math.round(
    ((Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2))) * 60) / 100,
  );
}

export async function TicketCatalogSection({
  ticket,
  back,
  mayPlan,
}: {
  ticket: TicketSummary;
  back: string;
  /** The office, management, or the technician working the ticket. */
  mayPlan: boolean;
}) {
  const closed = ['done', 'incomplete', 'cancelled'].includes(ticket.status);
  const catalog =
    mayPlan && !closed ? await getMaintenanceCatalog(serverApiClient()).catch(() => null) : null;
  const tier = ticket.maintenance_tier ?? null;
  const estimate = hoursToMinutes(tier?.quota_hours ?? null);
  const quota = ticket.quota ?? null;

  if (tier === null && !mayPlan) return null;

  return (
    <Section
      title="לפי מחירון האחזקה"
      description="הדרג הוא הערכה לתכנון ולאישור מראש. מהמכסה נגרע הזמן בפועל."
    >
      <FieldGrid>
        <Field
          label="דרג (הערכה)"
          value={
            tier === null
              ? 'לא שויך דרג'
              : `${tier.name ?? tier.code ?? ''}${estimate === null ? '' : ` · בערך ${formatMinutes(estimate)}`}`
          }
        />
        <Field
          label="זמן בפועל"
          value={
            ticket.actual_minutes == null ? (
              'טרם הסתיימה'
            ) : (
              <>
                {formatMinutes(ticket.actual_minutes)}
                {ticket.tier_gap_flagged === true && (
                  <>
                    {' '}
                    <Badge
                      label={`פער של ${String(Math.abs(ticket.tier_gap_percent ?? 0))}% מההערכה — מסומן להנהלה`}
                      tone="warning"
                    />
                  </>
                )}
              </>
            )
          }
        />
        {quota !== null && (
          <Field
            label="מול המכסה"
            value={
              quota.fits ? (
                `נכנסת במכסה שנשארה${quota.remaining_minutes === null ? '' : ` (יתרה ${formatMinutes(quota.remaining_minutes)})`}`
              ) : quota.approved_overage ? (
                <Badge label="חורגת מהמכסה — חריגה אושרה" tone="neutral" />
              ) : (
                <Badge
                  label={`לא נכנסת במכסה שנשארה (יתרה ${formatMinutes(Math.max(0, quota.remaining_minutes ?? 0))}) — נדרש אישור חריגה לפני תחילת העבודה`}
                  tone="danger"
                />
              )
            }
          />
        )}
      </FieldGrid>

      {catalog !== null && (
        <div className="mt-3">
          <FormCard title="שיוך לדרג במחירון" action={setTicketTierAction}>
            <HiddenField name="back" value={back} />
            <HiddenField name="ticket_id" value={ticket.id} />
            <SelectField
              name="maintenance_tier_id"
              label="דרג"
              defaultValue={tier?.id ?? ''}
              options={[
                { value: '', label: 'ללא דרג' },
                ...catalog.tiers
                  .filter((row) => row.is_active)
                  .map((row) => ({
                    value: row.id,
                    label: `${row.name} · בערך ${formatMinutes(hoursToMinutes(row.quota_hours) ?? TIER_QUOTA_FALLBACK_MINUTES)}`,
                  })),
              ]}
            />
            <SubmitButton label="שמירה" />
          </FormCard>
        </div>
      )}
    </Section>
  );
}
