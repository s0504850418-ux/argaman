import { getSos } from '@argaman/api-client';
import { missedArrivalTarget, sosTimeline } from '@argaman/client-core';
import { SOS_ARRIVAL_SLA_HOURS } from '@argaman/shared-types';

import {
  Card,
  ErrorPanel,
  Field,
  FieldGrid,
  Note,
  PageHeader,
  Section,
  StatusBadge,
} from '@/components/ui';
import { SosTestCallNotice } from '@/components/sos-test-call-notice';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { SOS_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One emergency, and where it has got to.
 *
 * The timeline is built from the request's own timestamps rather than from the
 * escalation journal. That journal records internal handling — who a call was
 * passed to and why — and no customer-side policy grants it, so the API does
 * not return one here. What is shown is what the customer asked: has somebody
 * taken it, are they on the way, have they arrived.
 *
 * Nothing on this page is an action. A customer does not claim, escalate or
 * resolve an emergency; those belong to the technician working it.
 */
export default async function PortalSosDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  try {
    const sos = await getSos(serverApiClient(), id);
    const steps = sosTimeline(sos);

    return (
      <>
        <PageHeader
          title={sos.site_name}
          backHref="/portal/sos"
          backLabel="חזרה לקריאות החירום"
          actions={<StatusBadge status={sos.status} label={SOS_STATUS_LABELS[sos.status]} />}
        />

        <SosTestCallNotice testMode={sos.test_mode} />

        <Card>
          <FieldGrid>
            <Field label="נפתחה" value={formatInstant(sos.requested_at)} />
            {sos.commitment_starts_at !== undefined &&
              sos.commitment_starts_at !== sos.requested_at && (
                <Field
                  label="תחילת ההתחייבות"
                  value={`${formatInstant(sos.commitment_starts_at)} — פתיחת חלון השירות של הסניף`}
                />
              )}
            <Field label="יעד הגעה" value={formatInstant(sos.arrival_target_at)} />
          </FieldGrid>
        </Card>

        {sos.description !== null && sos.description !== '' && (
          <Section title="מה נמסר">
            <Card>
              <p className="text-sm whitespace-pre-wrap">{sos.description}</p>
            </Card>
          </Section>
        )}

        <Section title="מצב הקריאה">
          <Card>
            <FieldGrid>
              {steps.map((step) => (
                <Field
                  key={step.key}
                  label={step.label}
                  value={step.at === null ? 'טרם' : formatInstant(step.at)}
                />
              ))}
            </FieldGrid>
          </Card>
        </Section>

        <Section>
          {missedArrivalTarget(sos) && (
            <Note>
              ההגעה חרגה מיעד {String(SOS_ARRIVAL_SLA_HOURS)} השעות. החריגה נרשמה ודווחה להנהלה.
            </Note>
          )}
          <Note>עדכון מצב הקריאה נעשה על ידי הטכנאי שמטפל בה. לשינוי או לביטול פנו למשרד.</Note>
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
