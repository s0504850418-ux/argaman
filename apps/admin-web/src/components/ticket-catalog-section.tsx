import { getMaintenanceCatalog } from '@argaman/api-client';
import type { TicketSummary } from '@argaman/api-client';
import { TIER_QUOTA_FALLBACK_MINUTES } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  Field,
  FieldGrid,
  FormCard,
  HiddenField,
  Section,
  SelectField,
  SubmitButton,
} from '@/components/ui';
import { NavRow, NavRows } from '@/components/entity-ui';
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
  step,
}: {
  ticket: TicketSummary;
  back: string;
  /** The office, management, or the technician working the ticket. */
  mayPlan: boolean;
  /**
   * The staff ticket page's round-2c second step (its `step` query value, or
   * null when none is open). When given, the choice form waits behind a
   * NavRow that opens `?step=tier`; without it the portal renders as before
   * (a customer never plans, so no form appears there anyway).
   */
  step?: string | null;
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
      description="הזמן המשוער הוא הערכה לתכנון ולאישור מראש. על חשבון שעות המסלול נרשם הזמן בפועל."
    >
      <FieldGrid>
        <Field
          label="עבודה מהמחירון"
          value={tier === null ? 'לא נבחר' : (tier.name ?? tier.code ?? '')}
        />
        <Field
          label="זמן משוער לפי המחירון"
          value={estimate === null ? 'לא נקבע' : formatMinutes(estimate)}
        />
        <Field
          label="זמן בפועל"
          value={
            ticket.status === 'open' || ticket.status === 'assigned_to_visit' ? (
              'הטיפול טרם התחיל'
            ) : ticket.actual_minutes == null ? (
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
            label="מול שעות המסלול"
            value={
              quota.fits ? (
                `נכנסת בשעות שנשארו במסלול${quota.remaining_minutes === null ? '' : ` (יתרה ${formatMinutes(quota.remaining_minutes)})`}`
              ) : quota.approved_overage ? (
                <Badge label="מעבר לשעות המסלול — אושר זמן נוסף" tone="neutral" />
              ) : (
                <Badge
                  label={`לא נכנסת בשעות שנשארו במסלול (יתרה ${formatMinutes(Math.max(0, quota.remaining_minutes ?? 0))}) — נדרש אישור לזמן נוסף לפני תחילת העבודה`}
                  tone="danger"
                />
              )
            }
          />
        )}
      </FieldGrid>

      {catalog !== null && (
        <div className="mt-3">
          {step !== undefined && step !== 'tier' ? (
            // The round-2c second step: the form waits behind its row.
            step === null && (
              <NavRows>
                <NavRow
                  href={`${back}?step=tier`}
                  title="בחירת עבודה מהמחירון"
                  explanation="מסווג את העבודה לפי המחירון; אינו אישור לקוח."
                />
              </NavRows>
            )
          ) : (
            <>
              <FormCard
                title="בחירת עבודה מהמחירון"
                description="מסווג את העבודה; אינו אישור לקוח"
                action={setTicketTierAction}
              >
                <HiddenField name="back" value={back} />
                <HiddenField name="ticket_id" value={ticket.id} />
                <SelectField
                  name="maintenance_tier_id"
                  label="עבודה מהמחירון"
                  defaultValue={tier?.id ?? ''}
                  options={[
                    { value: '', label: 'לא נבחר' },
                    ...catalog.tiers
                      .filter((row) => row.is_active)
                      .map((row) => ({
                        value: row.id,
                        label: `${row.name} · בערך ${formatMinutes(hoursToMinutes(row.quota_hours) ?? TIER_QUOTA_FALLBACK_MINUTES)}`,
                      })),
                  ]}
                />
                <SubmitButton label="שמירת הבחירה מהמחירון" />
              </FormCard>
              {step === 'tier' && <CancelLink href={back} />}
            </>
          )}
        </div>
      )}
    </Section>
  );
}
