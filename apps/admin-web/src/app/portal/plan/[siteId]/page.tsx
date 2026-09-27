import { getSitePlan } from '@argaman/api-client';
import type { RecurringPattern, SitePlan } from '@argaman/api-client';
import {
  ACCOUNT_OWNER_ONLY,
  hoursToMinutes,
  isAccountOwner,
  upcomingVersionLine,
  versionPeriodLabel,
  versionStatusLabel,
  weekdayName,
} from '@argaman/client-core';
import { PLAN_TYPE_LABELS } from '@argaman/shared-types';

import {
  Badge,
  Card,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  Note,
  PageHeader,
  Section,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { QuotaSection } from '@/components/quota-section';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatMinutes, formatMoney, formatTime, orDash } from '@/lib/format';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * The plan in force, the weekly rhythm it produces, and what came before it.
 *
 * Read-only, and that is the frozen scope rather than a shortcut: changing a
 * plan is upgrade-only, needs thirty days' notice, and is written as a new
 * version rather than an edit — decisions the office makes with the customer,
 * not a control on a page. The history is shown because it explains an old
 * invoice: a charge froze its terms when it was issued, so a figure that no
 * longer matches the current plan is usually a version that has since closed.
 */

/** `1.50` hours read back as `שעה וחצי`, rather than as a decimal string. */
function visitLength(hoursPerVisit: string): string {
  const minutes = hoursToMinutes(hoursPerVisit);
  return minutes === null ? `${hoursPerVisit} שעות` : formatMinutes(minutes);
}

export default async function PortalPlanPage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  const customer = await currentCustomer();

  if (!isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="מסלול הסניף" backHref="/portal/plan" backLabel="חזרה לסניפים" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  try {
    const { current, upcoming, history, patterns } = await getSitePlan(serverApiClient(), siteId);
    // Versions that have ended, by the server's status — never "every row but
    // the open-ended one", which listed next month's plan as a previous one.
    const earlier = history.filter((version) => version.status === 'ended');

    const patternColumns: readonly Column<RecurringPattern>[] = [
      { header: 'יום', cell: (pattern) => `יום ${weekdayName(pattern.day_of_week)}` },
      { header: 'שעה', cell: (pattern) => formatTime(pattern.start_time_local) },
      { header: 'משך', cell: (pattern) => formatMinutes(pattern.duration_minutes) },
    ];

    const historyColumns: readonly Column<SitePlan>[] = [
      { header: 'תקופה', cell: (version) => versionPeriodLabel(version) },
      { header: 'מצב', cell: (version) => versionStatusLabel(version) },
      {
        header: 'ביקורים בחודש',
        cell: (version) => String(version.visits_per_month),
        numeric: true,
      },
      {
        header: 'מחיר חודשי',
        cell: (version) => formatMoney(version.monthly_price),
        numeric: true,
      },
      { header: 'סיבת השינוי', cell: (version) => orDash(version.change_reason) },
    ];

    return (
      <>
        <PageHeader title="מסלול הסניף" backHref="/portal/plan" backLabel="חזרה לסניפים" />

        <Section title="המסלול הנוכחי">
          {current === null ? (
            <Note>
              {upcoming === null
                ? 'לא הוגדר מסלול לסניף זה. פנו למשרד.'
                : 'אין לסניף מסלול בתוקף היום.'}
            </Note>
          ) : (
            <Card>
              <div className="mb-3">
                <Badge label={PLAN_TYPE_LABELS[current.plan_type]} tone="info" />
              </div>
              <FieldGrid>
                <Field label="ביקורים בחודש" value={String(current.visits_per_month)} />
                <Field label="משך ביקור" value={visitLength(current.hours_per_visit)} />
                <Field label="מחיר חודשי" value={formatMoney(current.monthly_price)} />
                {current.min_visits_guaranteed !== null && (
                  <Field label="מינימום מובטח" value={String(current.min_visits_guaranteed)} />
                )}
                <Field label="בתוקף מ־" value={formatDate(current.valid_from)} />
                <Field label="מצב" value={versionStatusLabel(current)} />
              </FieldGrid>
              {current.discount_notes !== null && current.discount_notes !== '' && (
                <p className="mt-4 text-sm whitespace-pre-wrap">{current.discount_notes}</p>
              )}
            </Card>
          )}
          {upcoming !== null && (
            <div className="mt-3">
              <Note>
                {`${upcomingVersionLine(upcoming, 'plan')}: ${String(upcoming.visits_per_month)} ביקורים בחודש, משך ביקור ${visitLength(upcoming.hours_per_visit)}, ${formatMoney(upcoming.monthly_price)} לחודש.`}
              </Note>
            </div>
          )}
        </Section>

        {/* What is left of this month's hours: the actual time of completed visits (§40). */}
        <QuotaSection siteId={siteId} />

        <Section title="מועדי הביקורים הקבועים">
          <DataTable
            columns={patternColumns}
            rows={patterns}
            rowKey={(pattern) => pattern.id}
            empty="לא הוגדרו מועדים קבועים. הביקורים נקבעים מול המשרד."
          />
        </Section>

        {earlier.length > 0 && (
          <Section title="מסלולים קודמים">
            <DataTable
              columns={historyColumns}
              rows={earlier}
              rowKey={(version) => version.id}
              empty=""
            />
          </Section>
        )}

        <Section>
          <Note>
            שינוי מסלול הוא שדרוג בלבד ובהודעה מראש, והקפאה נקבעת מול המשרד. שתי הפעולות נרשמות
            כגרסה חדשה; חיוב שכבר יצא לא ישתנה.
          </Note>
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
