import { redirect } from 'next/navigation';

import {
  getBusinessSummary,
  getFinancialDashboard,
  listOverages,
  listQuotes,
  listSos,
  listTickets,
  listVisits,
} from '@argaman/api-client';
import type {
  BusinessSummary,
  CurrentActor,
  FinancialDashboard,
  ListResult,
  SosSummary,
  VisitSummary,
} from '@argaman/api-client';
import { businessDate, businessMonthBounds } from '@argaman/business-rules';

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
import { formatDateLong, formatInstant, formatMoney, formatMonth, formatTime } from '@/lib/format';
import { SOS_STATUS_LABELS, VISIT_STATUS_LABELS } from '@/lib/labels';
import { landingPathFor } from '@/lib/navigation';
import { softRead } from '@/lib/soft-read';

/**
 * The landing screen.
 *
 * Two screens share this address, chosen by role, because two questions are
 * asked of it. The owner asks "how is the business" and gets a summary
 * (owner instruction, 2026-09-23): the business, today, this month, and the
 * cumulative position, as tiles that each open the full screen behind them.
 * The office and a senior technician ask "what needs a person right now" and
 * get the attention board they always had.
 *
 * Every number on either screen is one the API already computes or the
 * length of a list it already returns. Nothing here is derived, averaged,
 * forecast or compared with a target: no such figure is defined anywhere in
 * the system, and a dashboard that invents one is a dashboard people learn
 * to argue with (DECISIONS.md section 28 has the rules the owner fixed).
 */

export const dynamic = 'force-dynamic';

/** The largest page the list endpoints allow; a count is only as good as it. */
const PAGE_LIMIT = 200;

/** How many rows an attention table shows before it defers to its own screen. */
const TABLE_ROWS = 8;

export default async function DashboardPage() {
  const actor = await currentActor();

  // The landing screen for the roles it belongs to, and nobody else's. A
  // technician's navigation does not offer the dashboard, so rather than
  // spend six requests to be refused, they go where their work is.
  const landing = landingPathFor(actor);
  if (landing !== '/dashboard') redirect(landing);

  if (hasRole(actor, ['owner_admin'])) return <OwnerHome />;
  return <AttentionBoard actor={actor} />;
}

// ---------------------------------------------------------------------------
// The owner's home: how is the business
// ---------------------------------------------------------------------------

/**
 * The number on a card that comes from a list.
 *
 * There is no count endpoint for these, so this is the size of one page. It
 * asks for the biggest page the server allows and marks a full one with `+`,
 * which is the difference between claiming a total and reporting a floor.
 */
function pageCount<T>(result: ListResult<T>): string {
  const size = String(result.items.length);
  return result.meta.next_cursor == null ? size : `${size}+`;
}

const VISIT_COLUMNS: readonly Column<VisitSummary>[] = [
  { header: 'סניף', cell: (visit) => visit.site_name },
  { header: 'כתובת', cell: (visit) => visit.site_address },
  { header: 'שעה', cell: (visit) => formatTime(visit.scheduled_start_time), numeric: true },
  {
    header: 'סטטוס',
    cell: (visit) => (
      <StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />
    ),
  },
];

function financeHref(month: { from: string; to: string }, anchor?: string): string {
  const base = `/finance?from=${month.from}&to=${month.to}`;
  return anchor === undefined ? base : `${base}#${anchor}`;
}

async function OwnerHome() {
  const client = serverApiClient();
  const now = new Date();
  const today = businessDate(now);
  // The month turns over at midnight in Jerusalem, not in UTC; the helper
  // that knows the business calendar draws the bounds.
  const month = businessMonthBounds(now);

  /*
   * Six reads, each a `softRead` (lib/soft-read.ts): one failing costs its
   * row rather than the screen. The summary and the finance dashboard carry
   * the tiles; the lists carry the two tables and the two waiting queues.
   */
  const [summaryRead, financeRead, visitsRead, sosRead, overagesRead, quotesRead] =
    await Promise.all([
      softRead(() => getBusinessSummary(client)),
      softRead(() => getFinancialDashboard(client, { from: month.from, to: month.to })),
      softRead(() => listVisits(client, { from: today, to: today, limit: PAGE_LIMIT })),
      softRead(() => listSos(client, { open_only: true, limit: PAGE_LIMIT })),
      softRead(() => listOverages(client, { pending_only: true, limit: PAGE_LIMIT })),
      softRead(() => listQuotes(client, { pending_only: true, limit: PAGE_LIMIT })),
    ]);

  const heading = (
    <PageHeader
      title="לוח בקרה"
      description={`מצב העסק במבט אחד, נכון ל${formatDateLong(today)}. כל הסכומים לפני מע״מ אלא אם צוין אחרת.`}
    />
  );

  if (summaryRead.value === null && financeRead.value === null) {
    return (
      <>
        {heading}
        <ErrorPanel error={summaryRead.error ?? financeRead.error} />
      </>
    );
  }

  const summary = summaryRead.value;
  const finance = financeRead.value;
  const nowMs = now.getTime();
  const isOverdue = (call: { arrival_target_at: string }): boolean =>
    new Date(call.arrival_target_at).getTime() < nowMs;

  // The list arrives newest first. Here it reads backwards on purpose: the
  // call that needs somebody is the one that has been waiting longest.
  const oldestCalls = [...(sosRead.value?.items ?? [])]
    .sort((left, right) => left.requested_at.localeCompare(right.requested_at))
    .slice(0, TABLE_ROWS);

  const todayVisits = [...(visitsRead.value?.items ?? [])].sort((left, right) =>
    left.scheduled_start_time.localeCompare(right.scheduled_start_time),
  );

  const sosColumns: readonly Column<SosSummary>[] = [
    {
      header: 'סניף',
      cell: (call) => <RowLink href={`/sos/${call.id}`} label={call.site_name} />,
    },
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

      {summary !== null ? (
        <BusinessRow summary={summary} finance={finance} />
      ) : (
        <ErrorPanel error={summaryRead.error} />
      )}

      {summary !== null && <TodayRow summary={summary} today={today} isOverdue={isOverdue} />}

      {finance !== null ? (
        <>
          <MonthRow finance={finance} month={month} />
          <PositionRow finance={finance} />
        </>
      ) : (
        <Section title={`החודש · ${formatMonth(month.from)}`}>
          <ErrorPanel error={financeRead.error} />
        </Section>
      )}

      {(overagesRead.value !== null || quotesRead.value !== null) && (
        <Section title="ממתין להחלטה">
          <CardGrid>
            {overagesRead.value !== null && (
              <Stat
                label="חריגות זמן ממתינות"
                value={pageCount(overagesRead.value)}
                hint="ממתינות לאישור הלקוח או לאישור ידני"
                href="/approvals"
              />
            )}
            {quotesRead.value !== null && (
              <Stat
                label="הצעות מחיר ממתינות"
                value={pageCount(quotesRead.value)}
                hint="טרם נרשמה תוצאה"
                href="/quotes"
              />
            )}
          </CardGrid>
        </Section>
      )}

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
          actions={<RowLink href="/sos?open=1" label="כל קריאות החירום" />}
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

/** Row 1 — the business: active customers, sites and plans. */
function BusinessRow({
  summary,
  finance,
}: {
  summary: BusinessSummary;
  finance: FinancialDashboard | null;
}) {
  // A plan in force today on an active site is what the finance dashboard
  // lists for expected billing; the count is the length of that list, split
  // by the plan's own type. A frozen plan is in force and not "active".
  const plans = finance?.expected_billing.by_site ?? null;
  const activePlans = plans?.filter((plan) => plan.plan_type === 'standard').length ?? null;
  const frozenPlans = plans?.filter((plan) => plan.plan_type === 'frozen').length ?? 0;

  return (
    <Section title="העסק">
      <CardGrid>
        <Stat
          label="לקוחות פעילים"
          value={String(summary.customers.active)}
          hint="לקוחות במצב פעיל"
          href="/customers"
        />
        <Stat
          label="סניפים פעילים"
          value={String(summary.sites.active)}
          hint="סניפים במצב פעיל"
          href="/customers?status=active"
        />
        {activePlans !== null && (
          <Stat
            label="מסלולים פעילים"
            value={String(activePlans)}
            hint={
              frozenPlans === 0
                ? 'מסלולים בתוקף היום על סניפים פעילים'
                : `ועוד ${String(frozenPlans)} מוקפאים · בתוקף היום על סניפים פעילים`
            }
            href="/finance#expected"
          />
        )}
      </CardGrid>
    </Section>
  );
}

/** Row 2 — today: visits, open tickets, open emergencies. */
function TodayRow({
  summary,
  today,
  isOverdue,
}: {
  summary: BusinessSummary;
  today: string;
  isOverdue: (call: { arrival_target_at: string }) => boolean;
}) {
  const visits = summary.visits_today;
  // Planned is every visit set for today that was not cancelled; done is
  // what was completed. The in-between and the cancelled are in the hint.
  const planned = visits.scheduled + visits.in_progress + visits.completed;

  const tickets = summary.tickets_open;
  const openTickets = tickets.open + tickets.assigned_to_visit + tickets.in_progress;

  const sos = summary.sos_open;
  const oldest = sos.oldest;
  // An emergency is answered by a person: the tile opens the call that has
  // waited longest, and the table below lists the rest.
  const sosHref = oldest === null ? '/sos' : `/sos/${oldest.id}`;
  const sosHint =
    oldest === null
      ? 'אין קריאות חירום פתוחות'
      : [
          `${oldest.site_name} · נפתחה ${formatInstant(oldest.requested_at)}`,
          isOverdue(oldest) ? 'חלף יעד ההגעה' : null,
          sos.count > 1 ? `ועוד ${String(sos.count - 1)} פתוחות` : null,
        ]
          .filter((part) => part !== null)
          .join(' · ');

  return (
    <Section title={`היום · ${formatDateLong(today)}`}>
      <CardGrid>
        <Stat
          label="ביקורים היום (מתוכננים / בוצעו)"
          value={`${String(planned)} / ${String(visits.completed)}`}
          hint={`${String(visits.in_progress)} בביצוע · ${String(visits.cancelled)} בוטלו`}
          href={`/scheduling?from=${today}&to=${today}`}
        />
        <Stat
          label="קריאות פתוחות"
          value={String(openTickets)}
          hint={`${String(tickets.open)} ממתינות לשיבוץ · ${String(tickets.assigned_to_visit)} משויכות לביקור · ${String(tickets.in_progress)} בביצוע`}
          href="/tickets"
        />
        <Stat
          label="קריאות חירום פתוחות"
          value={String(sos.count)}
          hint={sosHint}
          href={sosHref}
          tone={sos.count > 0 ? 'danger' : 'neutral'}
        />
      </CardGrid>
    </Section>
  );
}

/** Row 3 — this month: charges created, money received, expenses recorded. Three numbers, never one. */
function MonthRow({
  finance,
  month,
}: {
  finance: FinancialDashboard;
  month: { from: string; to: string };
}) {
  return (
    <Section
      title={`החודש · ${formatMonth(month.from)}`}
      description="גבולות החודש לפי שעון ישראל. חיובים שנוצרו ותקבולים בפועל הם שני מספרים נפרדים."
    >
      <CardGrid>
        <Stat
          label="חיובים שנוצרו"
          value={formatMoney(finance.charges.net_total)}
          hint={`${String(finance.charges.charge_count)} חיובים · לפני מע״מ · מה חויב, לא מה שהתקבל`}
          href={financeHref(month)}
        />
        <Stat
          label="תקבולים בפועל"
          value={formatMoney(finance.receipts.net_total)}
          hint={`${String(finance.receipts.payment_count)} תשלומים · לפני מע״מ · התקבל כולל מע״מ: ${formatMoney(finance.receipts.total)}`}
          href={financeHref(month, 'receipts')}
        />
        <Stat
          label="הוצאות שנרשמו"
          value={formatMoney(finance.expenses.total)}
          hint="כפי שנרשמו, בלי הפרדת מע״מ · נרשם, לא בהכרח שולם"
          href={`/expenses?from=${month.from}&to=${month.to}`}
        />
      </CardGrid>
    </Section>
  );
}

/** Row 4 — the position: what is owed in total, and what the plans in force bill. */
function PositionRow({ finance }: { finance: FinancialDashboard }) {
  return (
    <Section title="מצטבר וצפי">
      <CardGrid>
        <Stat
          label="יתרות פתוחות"
          value={formatMoney(finance.receivables.outstanding_balance)}
          hint="מצטבר, כל הזמנים — לא חודשי · כולל מע״מ, בניכוי זיכויים"
          href="/finance#balances"
        />
        <Stat
          label="צפי חיובים לחודש הבא"
          value={formatMoney(finance.expected_billing.monthly_total)}
          hint={`לפי ${String(finance.expected_billing.plan_count)} מסלולים בתוקף היום · לפני מע״מ · בלי לידים והצעות`}
          href="/finance#expected"
        />
      </CardGrid>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// The attention board: what needs a person right now
// ---------------------------------------------------------------------------

async function AttentionBoard({ actor }: { actor: CurrentActor | null }) {
  const client = serverApiClient();
  const today = businessDate(new Date());

  // Quotes are readable by the office alone. Asking on behalf of a senior
  // technician would spend a request to be told what the matrix already says,
  // and the card would be missing either way.
  const mayReadQuotes = hasRole(actor, ['owner_admin', 'office_staff']);

  // Every read is a `softRead`: the board is six unrelated queries and the
  // permission matrix does not hand the same six to everybody, so a refusal
  // costs one card rather than the whole screen.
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

  const oldestCalls = [...openCalls]
    .sort((left, right) => left.requested_at.localeCompare(right.requested_at))
    .slice(0, TABLE_ROWS);

  const todayVisits = [...(visitsRead.value?.items ?? [])].sort((left, right) =>
    left.scheduled_start_time.localeCompare(right.scheduled_start_time),
  );

  const sosColumns: readonly Column<SosSummary>[] = [
    { header: 'סניף', cell: (call) => call.site_name },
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
