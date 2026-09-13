import { listVisits } from '@argaman/api-client';
import type { VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';

import { DataTable, ErrorPanel, Note, PageHeader, Section, StatusBadge } from '@/components/ui';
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
 * Read-only, and that is the permission matrix rather than an omission. The
 * customer half grants visits for reading and nothing else: moving or
 * cancelling one is the office's, because a cancelled slot has to be offered
 * to somebody on the waitlist rather than simply disappearing. The page says
 * so instead of leaving a person looking for a button that was never there.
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
    { header: 'אתר', cell: (visit) => visit.site_name },
    { header: 'כתובת', cell: (visit) => visit.site_address },
    { header: 'מועד', cell: (visit) => formatDateLong(visit.scheduled_date) },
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
          לשינוי מועד או לביטול ביקור פנו למשרד. ביקור שבוטל מוצע לאתר אחר, ולכן אינו נמחק מכאן.
        </Note>
      </Section>
    </>
  );
}
