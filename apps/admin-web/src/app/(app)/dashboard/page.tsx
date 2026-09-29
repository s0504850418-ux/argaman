import { Fragment } from 'react';
import { redirect } from 'next/navigation';

import {
  getBusinessSummary,
  getFinancialDashboard,
  getTechnicianHourCost,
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
  OwnerAttention,
  SosSummary,
  TechnicianHourCost,
  VisitSummary,
} from '@argaman/api-client';
import { businessDate, businessMonthBounds } from '@argaman/business-rules';
import {
  HOUR_COST_ENTERED_BY_HAND,
  WEB_ATTENTION_PATHS,
  hourCostDerivation,
  hourCostHeadline,
  hourCostInsufficientReasons,
  hourCostOverrideHint,
  ownerAttentionRows,
} from '@argaman/client-core';
import type { AttentionFormat, AttentionRow } from '@argaman/client-core';

import {
  Badge,
  CardGrid,
  DataTable,
  EmptyState,
  ErrorPanel,
  PageHeader,
  RowLink,
  Section,
  Stat,
  StatusBadge,
} from '@/components/ui';
import { DemoDataSwitch } from '@/components/demo-data-switch';
import { VisitChangeRequestsTable } from '@/components/visit-change-requests';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import {
  formatDate,
  formatDateLong,
  formatInstant,
  formatMinutes,
  formatMoney,
  formatMonth,
  formatTime,
} from '@/lib/format';
import { SOS_STATUS_LABELS, VISIT_STATUS_LABELS } from '@/lib/labels';
import { landingPathFor } from '@/lib/navigation';
import { softRead } from '@/lib/soft-read';

/**
 * The landing screen.
 *
 * Two screens share this address, chosen by role, because two questions are
 * asked of it. The owner gets their home (owner instruction, 2026-09-27,
 * evening), three layers from the top: what needs me now — a list of records,
 * each opening the one it names, a kind with nothing in it left out; the money
 * this month, with the cumulative position on its own row beneath; and the
 * business at a glance. The office and a senior technician ask "what needs a
 * person right now" and get the attention board they always had.
 *
 * Every number on either screen is one the API already computes or the
 * length of a list it already returns. Nothing here is derived, averaged,
 * forecast or compared with a target on the screen itself: the two figures
 * the owner defined on 2026-09-27 — the cash flow and the technician hour
 * cost — are computed by the API under the rules DECISIONS.md section 41
 * states, and shown with where they come from. A dashboard that invents a
 * figure is a dashboard people learn to argue with (section 28 has the rules
 * the owner fixed).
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

  if (hasRole(actor, ['owner_admin'])) return <OwnerHome actor={actor} />;
  return <AttentionBoard actor={actor} />;
}

// ---------------------------------------------------------------------------
// The owner's home: what needs me now, the money, the business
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

type TierGapTicket = NonNullable<BusinessSummary['tickets_tier_gap']>[number];

const TIER_GAP_COLUMNS: readonly Column<TierGapTicket>[] = [
  {
    header: 'קריאה',
    cell: (ticket) => <RowLink href={`/tickets/${ticket.id}`} label={ticket.title} />,
  },
  { header: 'סניף', cell: (ticket) => ticket.site_name },
  { header: 'עבודה מהמחירון', cell: (ticket) => ticket.tier_code },
  { header: 'זמן משוער לפי המחירון', cell: (ticket) => formatMinutes(ticket.estimate_minutes) },
  { header: 'בפועל', cell: (ticket) => formatMinutes(ticket.actual_minutes) },
];

/**
 * The rows of "what needs me now" are built in client-core
 * (`ownerAttentionRows`), once for the web and the phone; the web gives them
 * its own addresses and formatting, and shows a row's warnings as badges.
 */
const ATTENTION_FORMAT: AttentionFormat = {
  instant: formatInstant,
  money: formatMoney,
  date: formatDate,
  time: formatTime,
};

const ATTENTION_COLUMNS: readonly Column<AttentionRow>[] = [
  { header: 'מה', cell: (row) => row.what },
  { header: 'רשומה', cell: (row) => <RowLink href={row.href} label={row.label} /> },
  {
    header: 'פרטים',
    cell: (row) => (
      <>
        {row.detail}
        {row.flags.map((flag) => (
          <Fragment key={flag}>
            {' '}
            <Badge label={flag} tone="danger" />
          </Fragment>
        ))}
      </>
    ),
  },
];

async function OwnerHome({ actor }: { actor: CurrentActor | null }) {
  const client = serverApiClient();
  const now = new Date();
  const today = businessDate(now);
  // The month turns over at midnight in Jerusalem, not in UTC; the helper
  // that knows the business calendar draws the bounds.
  const month = businessMonthBounds(now);

  /*
   * Three reads, each a `softRead` (lib/soft-read.ts): one failing costs its
   * layer rather than the screen. The summary carries the first layer and the
   * counts of the third; the finance dashboard the second and the cash flow;
   * the hour cost is its own figure (DECISIONS.md §41).
   */
  const [summaryRead, financeRead, hourCostRead] = await Promise.all([
    softRead(() => getBusinessSummary(client)),
    softRead(() => getFinancialDashboard(client, { from: month.from, to: month.to })),
    softRead(() => getTechnicianHourCost(client, { month: month.from.slice(0, 7) })),
  ]);

  const heading = (
    <PageHeader
      title="לוח בקרה"
      description={`מצב העסק במבט אחד, נכון ל${formatDateLong(today)}. כל הסכומים לפני מע״מ אלא אם צוין אחרת.`}
      actions={<DemoDataSwitch actor={actor} />}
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

  return (
    <>
      {heading}

      {/* 1 — what needs me now. */}
      {summary?.attention !== undefined ? (
        <NeedsMeNow
          attention={summary.attention}
          longOpenHours={summary.sos_open.long_open_hours ?? 6}
          nowMs={now.getTime()}
        />
      ) : (
        <Section title="מה דורש אותי עכשיו">
          <ErrorPanel error={summaryRead.error} />
        </Section>
      )}

      {/* 2 — the money this month, and the position beneath it. */}
      {finance !== null ? (
        <MoneyThisMonth finance={finance} month={month} />
      ) : (
        <Section title={`הכסף החודש · ${formatMonth(month.from)}`}>
          <ErrorPanel error={financeRead.error} />
        </Section>
      )}

      {/* 3 — the business at a glance. */}
      {summary !== null ? (
        <BusinessAtAGlance summary={summary} finance={finance} today={today} />
      ) : (
        <Section title="העסק במבט">
          <ErrorPanel error={summaryRead.error} />
        </Section>
      )}

      {/*
       * Below the three layers, unchanged: the month's cash flow and the
       * technician hour cost, which DECISIONS.md §28 and §41.9 place on the
       * owner's home, and the tier gap, which §40 puts on the owner's home
       * list. The frozen documents keep them here until they say otherwise.
       */}
      {finance !== null && <CashFlowRow finance={finance} month={month} />}

      {hourCostRead.value !== null ? (
        <HourCostRow hourCost={hourCostRead.value} />
      ) : (
        <Section title="עלות שעת טכנאי">
          <ErrorPanel error={hourCostRead.error} />
        </Section>
      )}

      {summary !== null && (summary.tickets_tier_gap ?? []).length > 0 && (
        <Section
          title="פער בין הזמן המשוער לזמן בפועל"
          description="הזמן המשוער לפי המחירון הוא הערכה. פער של יותר מחצי השעה מסומן כאן לבדיקה: ההערכה או העבודה."
        >
          <DataTable
            columns={TIER_GAP_COLUMNS}
            rows={summary.tickets_tier_gap ?? []}
            rowKey={(ticket) => ticket.id}
            empty="אין."
          />
        </Section>
      )}
    </>
  );
}

/** Layer 1 — what needs me now: records, not a chart; an empty kind is left out. */
function NeedsMeNow({
  attention,
  longOpenHours,
  nowMs,
}: {
  attention: OwnerAttention;
  longOpenHours: number;
  nowMs: number;
}) {
  const rows = ownerAttentionRows(attention, {
    paths: WEB_ATTENTION_PATHS,
    format: ATTENTION_FORMAT,
    longOpenHours,
    now: new Date(nowMs),
  });
  return (
    <Section
      title="מה דורש אותי עכשיו"
      description="כל שורה פותחת את הרשומה שלה. מה שאין בו כלום לא מופיע."
    >
      {rows.length === 0 ? (
        <EmptyState label="אין כרגע דבר שממתין לך." />
      ) : (
        <DataTable
          columns={ATTENTION_COLUMNS}
          rows={rows}
          rowKey={(row) => row.key}
          empty="אין כרגע דבר שממתין לך."
        />
      )}
    </Section>
  );
}

/**
 * Layer 2 — this month: charges created, money received, expenses recorded,
 * three numbers and never one; and on its own row beneath, the position: what
 * is owed in total, and what the plans in force bill.
 */
function MoneyThisMonth({
  finance,
  month,
}: {
  finance: FinancialDashboard;
  month: { from: string; to: string };
}) {
  return (
    <>
      <Section
        title={`הכסף החודש · ${formatMonth(month.from)}`}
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

      <Section title="מצטבר וצפי">
        <CardGrid>
          {/*
           * What customers owe, without the credits some of them hold: a credit
           * at one site never reduces the debt of another, and is shown apart
           * (release-gates round, 2026-09-27).
           */}
          <Stat
            label="חובות פתוחים · מצטבר"
            value={formatMoney(finance.receivables.owed_total)}
            hint={`מצטבר, כל הזמנים — לא חודשי · ${String(finance.receivables.owed_site_count)} סניפים · כולל מע״מ, בניכוי הזיכויים של אותו סניף`}
            href="/finance#balances"
          />
          {finance.receivables.credit_site_count > 0 && (
            <Stat
              label="יתרות זכות של לקוחות"
              value={formatMoney(finance.receivables.credit_total)}
              hint={`${String(finance.receivables.credit_site_count)} סניפים שזיכוייהם עולים על מה שלא שולם · לא מקוזז מהחובות`}
              href="/finance#balances"
            />
          )}
          <Stat
            label="צפי חיובים לפי מסלולים"
            value={formatMoney(finance.expected_billing.next_period.monthly_total)}
            hint={`ל${formatMonth(finance.expected_billing.next_period.period_start)}, לפי ${String(finance.expected_billing.next_period.plan_count)} מסלולים שיהיו בתוקף בראשון לחודש · לפני מע״מ · בלי לידים והצעות`}
            href="/finance#expected"
          />
        </CardGrid>
      </Section>
    </>
  );
}

/**
 * Layer 3 — the business at a glance: active customers, sites and plans; and
 * today's visits (planned / done) and the tickets still open.
 */
function BusinessAtAGlance({
  summary,
  finance,
  today,
}: {
  summary: BusinessSummary;
  finance: FinancialDashboard | null;
  today: string;
}) {
  // A plan in force today on an active site is what the finance dashboard
  // lists for expected billing; the count is the length of that list, split
  // by the plan's own type. A frozen plan is in force and not "active".
  const plans = finance?.expected_billing.by_site ?? null;
  const activePlans = plans?.filter((plan) => plan.plan_type === 'standard').length ?? null;
  const frozenPlans = plans?.filter((plan) => plan.plan_type === 'frozen').length ?? 0;

  const visits = summary.visits_today;
  // Planned is every visit set for today that was not cancelled; done is
  // what was completed. The in-between and the cancelled are in the hint.
  const planned = visits.scheduled + visits.in_progress + visits.completed;

  const tickets = summary.tickets_open;
  const openTickets = tickets.open + tickets.assigned_to_visit + tickets.in_progress;

  return (
    <>
      <Section title="העסק במבט">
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
            href="/customers?view=sites&status=active"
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
        </CardGrid>
      </Section>
    </>
  );
}

/**
 * The month's cash flow — תזרים, never "profit" (owner instruction
 * 2026-09-27, part D.9; DECISIONS.md §41). Money in is what was received,
 * gross, with VAT; money out is the expenses as recorded. The two are not
 * the same kind of figure, and the screen says so rather than netting them
 * into something that would be read as a result.
 */
function CashFlowRow({
  finance,
  month,
}: {
  finance: FinancialDashboard;
  month: { from: string; to: string };
}) {
  const flow = finance.cash_flow;
  return (
    <Section
      title={`תזרים · ${formatMonth(month.from)}`}
      description="כסף שנכנס מול כסף שיצא בחודש. זה לא רווח: הנכנס כולל מע״מ כפי שהתקבל, והיוצא הוא ההוצאות כפי שנרשמו."
    >
      <CardGrid>
        <Stat
          label="נכנס"
          value={formatMoney(flow.money_in)}
          hint={`${String(flow.payment_count)} תשלומים · כולל מע״מ, כפי שהתקבל`}
          href={financeHref(month, 'receipts')}
        />
        <Stat
          label="יצא"
          value={formatMoney(flow.money_out)}
          hint={`${String(flow.expense_count)} הוצאות · כפי שנרשמו`}
          href={`/expenses?from=${month.from}&to=${month.to}`}
        />
        <Stat
          label="הפרש (נכנס פחות יצא)"
          value={formatMoney(flow.difference)}
          hint="תזרים, לא רווח"
        />
      </CardGrid>
    </Section>
  );
}

/**
 * The technician hour cost (DECISIONS.md §41): computed, or "אין מספיק
 * נתונים" and why; a figure typed in stands beside it, marked, never in its
 * place.
 */
function HourCostRow({ hourCost }: { hourCost: TechnicianHourCost }) {
  const computed = hourCost.computed;
  const href = `/expenses/hour-cost?month=${hourCost.month}`;
  return (
    <Section
      title={`עלות שעת טכנאי · ${formatMonth(hourCost.from)}`}
      description="עלויות צוות השטח בחודש חלקי השעות שבוצעו בפועל. לא שעות מתוכננות."
    >
      <CardGrid>
        <Stat
          label="מחושב"
          value={hourCostHeadline(computed, formatMoney)}
          hint={
            computed.status === 'computed'
              ? hourCostDerivation(hourCost.derivation, formatMoney)
              : hourCostInsufficientReasons(computed.reasons)
          }
          href={href}
        />
        {hourCost.override !== null && (
          <Stat
            label={HOUR_COST_ENTERED_BY_HAND}
            value={`${formatMoney(hourCost.override.amount)} לשעה`}
            hint={hourCostOverrideHint(hourCost.override, formatInstant)}
            href={href}
          />
        )}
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
  const [
    sosRead,
    overagesRead,
    openTicketsRead,
    assignedTicketsRead,
    visitsRead,
    quotesRead,
    changeRequestsRead,
  ] = await Promise.all([
    softRead(() => listSos(client, { open_only: true, limit: PAGE_LIMIT })),
    softRead(() => listOverages(client, { pending_only: true, limit: PAGE_LIMIT })),
    softRead(() => listTickets(client, { status: 'open', limit: PAGE_LIMIT })),
    softRead(() => listTickets(client, { status: 'assigned_to_visit', limit: PAGE_LIMIT })),
    softRead(() => listVisits(client, { from: today, to: today, limit: PAGE_LIMIT })),
    mayReadQuotes
      ? softRead(() => listQuotes(client, { pending_only: true, limit: PAGE_LIMIT }))
      : Promise.resolve(null),
    // "בקשות לשינוי מועד" (owner instruction, round 2a item 8, 2026-09-29).
    softRead(() => listVisits(client, { change_requested: true, limit: TABLE_ROWS })),
  ]);

  const heading = (
    <PageHeader
      title="לוח בקרה"
      description={`מה דורש טיפול עכשיו, נכון ל${formatDateLong(today)}`}
      actions={<DemoDataSwitch actor={actor} />}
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

      {changeRequestsRead.value !== null && changeRequestsRead.value.items.length > 0 && (
        <Section
          title="בקשות לשינוי מועד"
          description="ביקורים שהלקוח ביקש להזיז, הקרוב ראשון. הבקשה אינה מזיזה את הביקור."
          actions={<RowLink href="/scheduling/change-requests" label="כל הבקשות" />}
        >
          <VisitChangeRequestsTable
            visits={changeRequestsRead.value.items}
            empty="אין בקשות פתוחות לשינוי מועד."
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
