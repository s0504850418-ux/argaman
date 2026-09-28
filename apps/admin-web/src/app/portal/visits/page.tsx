import { listVisits } from '@argaman/api-client';
import type { VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';

import {
  DataTable,
  ErrorPanel,
  Note,
  PageHeader,
  RowLink,
  Section,
  StatusBadge,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDateLong, formatMinutes, formatTime } from '@/lib/format';
import { VISIT_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The customer's visit calendar, from a month back to three months ahead.
 *
 * Bounded rather than unbounded: a site on a weekly plan accumulates hundreds
 * of visits, and a list that loads all of them to show the next one is slow.
 *
 * Moving or cancelling a visit is the office's, because a cancelled slot has
 * to be offered to somebody on the waitlist rather than simply disappearing.
 * Since round 2a item 8 (owner instruction, 2026-09-29) the customer may
 * confirm their next visit or ask to move it, from the home page's "הביקור
 * הבא" card — a request, never a move. The page says where, instead of
 * leaving a person looking for a button here. Each date opens the visit.
 */
export default async function PortalVisitsPage() {
  const today = businessDate(new Date());
  const from = addDaysToIsoDate(today, -30);
  const to = addDaysToIsoDate(today, 90);

  let visits: VisitSummary[];
  try {
    visits = (await listVisits(serverApiClient(), { from, to, limit: 100 })).items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<VisitSummary>[] = [
    { header: 'סניף', cell: (visit) => visit.site_name },
    { header: 'כתובת', cell: (visit) => visit.site_address },
    {
      header: 'מועד',
      cell: (visit) => (
        <RowLink href={`/portal/visits/${visit.id}`} label={formatDateLong(visit.scheduled_date)} />
      ),
    },
    { header: 'שעה', cell: (visit) => formatTime(visit.scheduled_start_time) },
    { header: 'משך מתוכנן', cell: (visit) => formatMinutes(visit.planned_duration_minutes) },
    {
      header: 'סטטוס',
      cell: (visit) => (
        <StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />
      ),
    },
  ];

  return (
    <>
      <PageHeader title="ביקורים" description="מחודש אחורה ועד שלושה חודשים קדימה, לפי מועד." />

      <DataTable
        columns={columns}
        rows={visits}
        rowKey={(visit) => visit.id}
        empty="אין ביקורים בטווח התאריכים."
      />

      <Section>
        <Note>
          לאישור הביקור הבא או לבקשת שינוי מועד — בכרטיס „הביקור הבא” בעמוד הראשי, עד שבוע לפני
          הביקור. לביטול ביקור, או לשינוי בפחות משבוע, פנו למשרד.
        </Note>
      </Section>
    </>
  );
}
