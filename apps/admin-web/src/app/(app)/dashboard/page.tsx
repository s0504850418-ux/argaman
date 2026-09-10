import { listOverages, listQuotes, listSos, listTickets, listVisits } from '@argaman/api-client';
import type { ListResult, SosSummary, VisitSummary } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';

import {
  Badge,
  CardGrid,
  DataTable,
  ErrorPanel,
  PageHeader,
  RowLink,
  Section,
  Stat,
  StatusBadge,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDateLong, formatInstant, formatTime } from '@/lib/format';
import { SOS_STATUS_LABELS, VISIT_STATUS_LABELS } from '@/lib/labels';

/**
 * The landing screen: what is waiting, and the way into it.
 *
 * Every number here is the length of a list the API already returns. Nothing
 * is derived, averaged or compared with a target — no such figure is defined
 * anywhere in the system, and a dashboard that invents one is a dashboard the
 * office learns to argue with. The screen answers one question, "what needs a
 * person right now", and every card is a link to the place that answers it.
 */

export const dynamic = 'force-dynamic';

/** The largest page the list endpoints allow; a count is only as good as it. */
const PAGE_LIMIT = 200;

/** How many rows an attention table shows before it defers to its own screen. */
const TABLE_ROWS = 8;

interface SoftRead<T> {
  value: T | null;
  error: unknown;
}

/**
 * A read whose refusal costs one card rather than the whole screen.
 *
 * The dashboard is six unrelated queries and the permission matrix does not
 * hand the same six to everybody — a senior technician may read SOS calls and
 * is refused overages outright. Inside a `Promise.all` the first rejection
 * throws away the other five results, so somebody entitled to most of the
 * landing screen would be shown a refusal instead of it. A failure here
 * becomes a null, and a null simply leaves its card out.
 */
async function softRead<T>(work: () => Promise<T>): Promise<SoftRead<T>> {
  try {
    return { value: await work(), error: null };
  } catch (error) {
    return { value: null, error };
  }
}

/**
 * The number on a card.
 *
 * There is no count endpoint in the API, so this is the size of one page. It
 * asks for the biggest page the server allows and marks a full one with `+`,
 * which is the difference between claiming a total and reporting a floor.
 */
function pageCount<T>(result: ListResult<T>): string {
  const size = String(result.items.length);
  return result.meta.next_cursor == null ? size : `${size}+`;
}

const VISIT_COLUMNS: readonly Column<VisitSummary>[] = [
  { header: 'אתר', cell: (visit) => visit.site_name },
  { header: 'כתובת', cell: (visit) => visit.site_address },
  { header: 'שעה', cell: (visit) => formatTime(visit.scheduled_start_time), numeric: true },
  {
    header: 'סטטוס',
    cell: (visit) => (
      <StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />
    ),
  },
];

export default async function DashboardPage() {
  const client = serverApiClient();
  const actor = await currentActor();
  const today = businessDate(new Date());

  // Quotes are readable by the office alone. Asking on behalf of a senior
  // technician would spend a request to be told what the matrix already says,
  // and the card would be missing either way.
  const mayReadQuotes = hasRole(actor, ['owner_admin', 'office_staff']);

  const [sosRead, overagesRead, openTicketsRead, assignedTicketsRead, visitsRead, quotesRead] =
    await Promise.all([
      softRead(() => listSos(client, { open_only: true, limit: PAGE_LIMIT })),
      softRead(() => listOverages(client, { pending_only: true, limit: PAGE_LIMIT })),
      softRead(() => listTickets(client, { status: 'open', limit: PAGE_LIMIT })),
      softRead(() => listTickets(client, { status: 'assigned_to_visit', limit: PAGE_LIMIT })),
      softRead(() => listVisits(client, { from: today, to: today, limit: PAGE_LIMIT })),
      mayReadQuotes
        ? softRead(() => listQuotes(client, { pending_only: true, limit: PAGE_LIMIT }))
        : Promise.resolve(null),
    ]);

  const heading = (
    <PageHeader
      title="לוח בקרה"
      description={`מה דורש טיפול עכשיו, נכון ל${formatDateLong(today)}`}
    />
  );

  // One card missing is a permission. All of them missing is the API being
  // unreachable, and that deserves the reason rather than an empty page.
  const everyReadFailed = [
    sosRead,
    overagesRead,
    openTicketsRead,
    assignedTicketsRead,
    visitsRead,
  ].every((read) => read.value === null);

  if (everyReadFailed) {
    return (
      <>
        {heading}
        <ErrorPanel error={sosRead.error} />
      </>
    );
  }

  const openCalls = sosRead.value?.items ?? [];

  // `arrival_target_at` is an instant, so it is compared as one. The arrival
  // commitment is an hour on the clock, not a day on the calendar, and the
  // only question the office has is whether that hour has already gone by.
  const now = Date.now();
  const isOverdue = (call: SosSummary): boolean => new Date(call.arrival_target_at).getTime() < now;
  const overdueCount = openCalls.filter(isOverdue).length;

  // The list arrives newest first. Here it reads backwards on purpose: the
  // call that needs somebody is the one that has been waiting longest.
  const oldestCalls = [...openCalls]
    .sort((left, right) => left.requested_at.localeCompare(right.requested_at))
    .slice(0, TABLE_ROWS);

  const todayVisits = [...(visitsRead.value?.items ?? [])].sort((left, right) =>
    left.scheduled_start_time.localeCompare(right.scheduled_start_time),
  );

  const sosColumns: readonly Column<SosSummary>[] = [
    { header: 'אתר', cell: (call) => call.site_name },
    { header: 'נפתחה', cell: (call) => formatInstant(call.requested_at) },
    {
      header: 'יעד הגעה',
      cell: (call) => (
        <>
          {formatInstant(call.arrival_target_at)}
          {isOverdue(call) && (
            <>
              {' '}
              <Badge label="חלף היעד" tone="danger" />
            </>
          )}
        </>
      ),
    },
    {
      header: 'סטטוס',
      cell: (call) => <StatusBadge status={call.status} label={SOS_STATUS_LABELS[call.status]} />,
    },
  ];

  return (
    <>
      {heading}

      <CardGrid>
        {sosRead.value !== null && (
          <Stat
            label="קריאות חירום פתוחות"
            value={pageCount(sosRead.value)}
            hint={
              overdueCount === 0
                ? 'כל הקריאות בתוך יעד ההגעה'
                : `יעד הגעה שחלף: ${String(overdueCount)}`
            }
            href="/sos"
          />
        )}

        {overagesRead.value !== null && (
          <Stat
            label="חריגות זמן ממתינות"
            value={pageCount(overagesRead.value)}
            hint="ממתינות לאישור הלקוח או לאישור ידני"
            href="/approvals"
          />
        )}

        {openTicketsRead.value !== null && (
          <Stat
            label="קריאות פתוחות"
            value={pageCount(openTicketsRead.value)}
            hint="טרם שויכו לביקור"
            href="/tickets?status=open"
          />
        )}

        {assignedTicketsRead.value !== null && (
          <Stat
            label="קריאות משויכות לביקור"
            value={pageCount(assignedTicketsRead.value)}
            hint="ממתינות לביצוע בביקור"
            href="/tickets?status=assigned_to_visit"
          />
        )}

        {visitsRead.value !== null && (
          <Stat
            label="ביקורים היום"
            value={pageCount(visitsRead.value)}
            hint={formatDateLong(today)}
            href="/scheduling"
          />
        )}

        {quotesRead?.value != null && (
          <Stat
            label="הצעות מחיר ממתינות"
            value={pageCount(quotesRead.value)}
            hint="טרם נרשמה תוצאה"
            href="/quotes"
          />
        )}
      </CardGrid>

      {visitsRead.value !== null && (
        <Section
          title="ביקורי היום"
          description="לפי שעת ההתחלה המתוכננת."
          actions={<RowLink href="/scheduling" label="לוח הביקורים" />}
        >
          <DataTable
            columns={VISIT_COLUMNS}
            rows={todayVisits}
            rowKey={(visit) => visit.id}
            empty="ביקורים שנקבעו להיום יופיעו כאן."
          />
        </Section>
      )}

      {sosRead.value !== null && (
        <Section
          title="קריאות חירום ממתינות"
          description="הוותיקה ביותר למעלה."
          actions={<RowLink href="/sos" label="כל קריאות החירום" />}
        >
          <DataTable
            columns={sosColumns}
            rows={oldestCalls}
            rowKey={(call) => call.id}
            empty="קריאות חירום שטרם נסגרו יופיעו כאן."
          />
        </Section>
      )}
    </>
  );
}
