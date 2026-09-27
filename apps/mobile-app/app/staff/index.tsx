import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  getBusinessSummary,
  getFinancialDashboard,
  getTechnicianHourCost,
  listNotifications,
  listOverages,
  listQuotes,
  listSos,
  listVisits,
} from '@argaman/api-client';
import type {
  BusinessSummary,
  FinancialDashboard,
  ListResult,
  SosSummary,
  TechnicianHourCost,
  VisitSummary,
} from '@argaman/api-client';
import { businessDate, businessMonthBounds } from '@argaman/business-rules';
import {
  HOUR_COST_ENTERED_BY_HAND,
  hourCostDerivation,
  hourCostHeadline,
  hourCostInsufficientReasons,
  hourCostOverrideHint,
} from '@argaman/client-core';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatMinutes,
  formatIsoDateLong,
  formatLocalTime,
  formatMoney,
  formatMonth,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  EMPLOYEE_ROLE_LABELS,
  SOS_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { DemoDataSwitch } from '@/components/demo-data-switch';
import { Heading, Tile, TileRow } from '@/components/staff-ui';
import { PAGE_LIMIT, pageCount } from '@/lib/staff';

/**
 * The staff home: the owner's summary, or the office's pointer to the web.
 *
 * The owner's half is the mirror of the web landing (DECISIONS.md section
 * 18): the business, today, this month and its cash flow, the cumulative
 * position, the technician hour cost — the same tiles from the same
 * endpoints, each opening the full screen behind it. Every number is one the
 * API computes or the length of a list it returns; nothing is derived,
 * forecast or compared with a target on the phone (sections 28 and 41). Each
 * read fails on its own: one row missing is a fault in one place, and it
 * says so rather than taking the screen with it.
 *
 * The office's half: the inbox, a pointer to the web, and recording expenses,
 * which the office may do since 2026-09-27 (section 41).
 */
export default function StaffHomeScreen() {
  const { actor } = useSession();
  const employee = actor?.actor_type === 'employee' ? actor : null;

  if (employee?.role === 'owner_admin') return <OwnerHome />;
  return <OfficeHome />;
}

function useSignOutPrompt() {
  const { signOut, signOutEverywhere } = useSession();
  return () => {
    Alert.alert('יציאה', 'לצאת מהחשבון?', [
      { text: 'חזרה', style: 'cancel' },
      {
        text: 'יציאה',
        style: 'destructive',
        onPress: () => {
          void signOut();
        },
      },
      {
        // The answer to a lost phone: every session the account holds ends,
        // so a device nobody can reach stops working at its next refresh.
        text: 'יציאה מכל המכשירים',
        style: 'destructive',
        onPress: () => {
          void signOutEverywhere();
        },
      },
    ]);
  };
}

/** The office: who is signed in, the inbox, and where the rest of the work lives. */
function OfficeHome() {
  const { api, actor } = useSession();
  const router = useRouter();
  const confirmSignOut = useSignOutPrompt();
  const employee = actor?.actor_type === 'employee' ? actor : null;

  const load = useCallback(() => listNotifications(api, { limit: 1 }), [api]);
  const state = useAsync(load, [api]);
  const unread = state.data?.unread_count ?? 0;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.greeting}>שלום {actor?.full_name ?? ''}</Text>
      {employee === null ? null : (
        <Text style={styles.muted}>{EMPLOYEE_ROLE_LABELS[employee.role]}</Text>
      )}

      <Note>
        ניהול המערכת — לקוחות, ביקורים, קריאות, אישורים וכספים — נעשה בממשק הניהול במחשב. באפליקציה
        זמינים כרגע ההודעות ורישום הוצאות.
      </Note>

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : (
        <Button
          label={unread > 0 ? `הודעות (${String(unread)})` : 'הודעות'}
          onPress={() => router.push('/staff/notifications')}
        />
      )}

      {employee?.role === 'office_staff' ? (
        <Button label="הוצאות" tone="secondary" onPress={() => router.push('/staff/expenses')} />
      ) : null}

      <DemoDataSwitch onChanged={state.reload} />

      <Button label="יציאה" tone="secondary" onPress={confirmSignOut} />
    </ScrollView>
  );
}

interface SoftRead<T> {
  value: T | null;
  error: string | null;
}

async function softRead<T>(work: () => Promise<T>): Promise<SoftRead<T>> {
  try {
    return { value: await work(), error: null };
  } catch (error: unknown) {
    return { value: null, error: error instanceof Error ? error.message : 'הקריאה נכשלה.' };
  }
}

interface OwnerDashboard {
  today: string;
  month: { from: string; to: string };
  summary: SoftRead<BusinessSummary>;
  finance: SoftRead<FinancialDashboard>;
  visits: SoftRead<ListResult<VisitSummary>>;
  sos: SoftRead<ListResult<SosSummary>>;
  overages: SoftRead<ListResult<unknown>>;
  quotes: SoftRead<ListResult<unknown>>;
  hourCost: SoftRead<TechnicianHourCost>;
  unread: number;
}

function OwnerHome() {
  const { api, actor } = useSession();
  const router = useRouter();
  const confirmSignOut = useSignOutPrompt();

  const load = useCallback(async (): Promise<OwnerDashboard> => {
    const now = new Date();
    const today = businessDate(now);
    // The month turns over at midnight in Jerusalem, not in UTC.
    const month = businessMonthBounds(now);
    const [summary, finance, visits, sos, overages, quotes, inbox, hourCost] = await Promise.all([
      softRead(() => getBusinessSummary(api)),
      softRead(() => getFinancialDashboard(api, { from: month.from, to: month.to })),
      softRead(() => listVisits(api, { from: today, to: today, limit: PAGE_LIMIT })),
      softRead(() => listSos(api, { open_only: true, limit: PAGE_LIMIT })),
      softRead(() => listOverages(api, { pending_only: true, limit: PAGE_LIMIT })),
      softRead(() => listQuotes(api, { pending_only: true, limit: PAGE_LIMIT })),
      softRead(() => listNotifications(api, { limit: 1 })),
      softRead(() => getTechnicianHourCost(api, { month: month.from.slice(0, 7) })),
    ]);
    return {
      today,
      month,
      summary,
      finance,
      visits,
      sos,
      overages,
      quotes,
      hourCost,
      unread: inbox.value?.unread_count ?? 0,
    };
  }, [api]);
  const state = useAsync(load, [api]);

  if (state.loading) return <Loading label="טוען את לוח הבקרה…" />;
  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'לוח הבקרה לא נטען.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
        <Button label="יציאה" tone="secondary" onPress={confirmSignOut} />
      </View>
    );
  }

  const data = state.data;
  const summary = data.summary.value;
  const finance = data.finance.value;

  const now = Date.now();
  const isOverdue = (call: { arrival_target_at: string }): boolean =>
    new Date(call.arrival_target_at).getTime() < now;
  const oldestCalls = [...(data.sos.value?.items ?? [])]
    .sort((left, right) => left.requested_at.localeCompare(right.requested_at))
    .slice(0, 8);
  const todayVisits = [...(data.visits.value?.items ?? [])].sort((left, right) =>
    left.scheduled_start_time.localeCompare(right.scheduled_start_time),
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.greeting}>שלום {actor?.full_name ?? ''}</Text>
      <Text style={styles.muted}>
        מצב העסק במבט אחד, נכון ל{formatIsoDateLong(data.today)}. כל הסכומים לפני מע״מ אלא אם צוין
        אחרת.
      </Text>

      <Button
        label={data.unread > 0 ? `הודעות (${String(data.unread)})` : 'הודעות'}
        tone="secondary"
        onPress={() => router.push('/staff/notifications')}
      />
      <DemoDataSwitch onChanged={state.reload} />

      {summary === null && finance === null ? (
        <ErrorPanel
          message={data.summary.error ?? data.finance.error ?? 'לא ניתן לקרוא את הנתונים כרגע.'}
          onRetry={state.reload}
        />
      ) : null}

      {summary === null ? (
        data.summary.error === null ? null : (
          <Note>המספרים לא נטענו. {data.summary.error}</Note>
        )
      ) : (
        <>
          {/* Open six hours past the commitment start: on the list the same day (§39). */}
          {(summary.sos_open.long_open ?? []).length === 0 ? null : (
            <>
              <Heading
                title={`קריאות חירום פתוחות מעל ${String(summary.sos_open.long_open_hours ?? 6)} שעות`}
                description="עדיין פתוחות, שש שעות ומעלה מתחילת ההתחייבות. לבדוק עכשיו — לפני שהן נסגרות ומגיעות לחיוב."
              />
              {(summary.sos_open.long_open ?? []).map((call) => (
                <Tile
                  key={call.id}
                  label={call.site_name}
                  value={formatInstant(call.commitment_starts_at)}
                  hint={
                    call.technician_arrived_at === null
                      ? 'ההתחייבות התחילה · טרם נרשמה הגעה'
                      : `ההתחייבות התחילה · הגעה ${formatInstant(call.technician_arrived_at)}`
                  }
                  danger
                  onPress={() => router.push(`/staff/sos/${call.id}`)}
                />
              ))}
            </>
          )}
          <BusinessRow summary={summary} finance={finance} />
          <TodayRow summary={summary} today={data.today} isOverdue={isOverdue} />
        </>
      )}

      {finance === null ? (
        data.finance.error === null ? null : (
          <Note>נתוני הכספים לא נטענו. {data.finance.error}</Note>
        )
      ) : (
        <>
          <MonthRow finance={finance} month={data.month} />
          <CashFlowRow finance={finance} month={data.month} />
          <PositionRow finance={finance} />
        </>
      )}

      {data.hourCost.value === null ? (
        data.hourCost.error === null ? null : (
          <Note>עלות שעת הטכנאי לא נטענה. {data.hourCost.error}</Note>
        )
      ) : (
        <HourCostRow hourCost={data.hourCost.value} />
      )}

      {data.overages.value === null && data.quotes.value === null && summary === null ? null : (
        <>
          <SectionTitle>ממתין להחלטה</SectionTitle>
          <TileRow>
            {summary === null ? null : (
              <Tile
                label="קריאות חירום בלי חתימת יציאה"
                value={String(summary.sos_open.awaiting_billing_decision ?? 0)}
                hint="לא יחויבו עד שתקבעו מועד יציאה או תוותרו"
                danger={(summary.sos_open.awaiting_billing_decision ?? 0) > 0}
                onPress={() => router.push('/staff/sos')}
              />
            )}
            {summary === null ? null : (
              <Tile
                label="פער מעל 50% מהדרג"
                value={String((summary.tickets_tier_gap ?? []).length)}
                hint="קריאות שנסגרו החודש, רחוק מהערכת הדרג"
                onPress={() => router.push('/staff/tickets')}
              />
            )}
            {data.overages.value === null ? null : (
              <Tile
                label="חריגות זמן ממתינות"
                value={pageCount(data.overages.value.items, data.overages.value.meta.next_cursor)}
                hint="ממתינות לאישור הלקוח או לאישור ידני"
                onPress={() => router.push('/staff/approvals')}
              />
            )}
            {data.quotes.value === null ? null : (
              <Tile
                label="הצעות מחיר ממתינות"
                value={pageCount(data.quotes.value.items, data.quotes.value.meta.next_cursor)}
                hint="טרם נרשמה תוצאה"
                onPress={() => router.push('/staff/quotes')}
              />
            )}
          </TileRow>
        </>
      )}

      {summary === null || (summary.tickets_tier_gap ?? []).length === 0 ? null : (
        <>
          <Heading
            title="פער בין הדרג לזמן בפועל"
            description="הדרג הוא הערכה. פער של יותר מחצי השעה מסומן כאן לבדיקה: ההערכה או העבודה."
          />
          {(summary.tickets_tier_gap ?? []).map((ticket) => (
            <Tile
              key={ticket.id}
              label={`${ticket.title} · ${ticket.site_name}`}
              value={`${formatMinutes(ticket.actual_minutes)} בפועל`}
              hint={`דרג ${ticket.tier_code}: בערך ${formatMinutes(ticket.estimate_minutes)}`}
              onPress={() => router.push(`/staff/tickets/${ticket.id}`)}
            />
          ))}
        </>
      )}

      {data.visits.value === null ? null : (
        <>
          <Heading title="ביקורי היום" description="לפי שעת ההתחלה המתוכננת." />
          {todayVisits.length === 0 ? (
            <Text style={styles.hint}>ביקורים שנקבעו להיום יופיעו כאן.</Text>
          ) : (
            todayVisits.map((visit) => (
              <Card key={visit.id} onPress={() => router.push(`/staff/visits/${visit.id}`)}>
                <Text style={styles.title}>{visit.site_name}</Text>
                <Text style={styles.hint}>{visit.site_address}</Text>
                <Row label="שעה" value={formatLocalTime(visit.scheduled_start_time)} />
                <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
              </Card>
            ))
          )}
        </>
      )}

      {data.sos.value === null ? null : (
        <>
          <Heading title="קריאות חירום ממתינות" description="הוותיקה ביותר למעלה." />
          {oldestCalls.length === 0 ? (
            <Text style={styles.hint}>קריאות חירום שטרם נסגרו יופיעו כאן.</Text>
          ) : (
            oldestCalls.map((call) => (
              <Card key={call.id} onPress={() => router.push(`/staff/sos/${call.id}`)}>
                <Text style={styles.title}>{call.site_name}</Text>
                <Row label="נפתחה" value={formatInstant(call.requested_at)} />
                <Row label="יעד הגעה" value={formatInstant(call.arrival_target_at)} />
                {isOverdue(call) ? <Badge label="חלף היעד" /> : null}
                <Badge label={labelFor(SOS_STATUS_LABELS, call.status)} />
              </Card>
            ))
          )}
        </>
      )}

      <SectionTitle>כל האזורים</SectionTitle>
      <Button label="חיפוש" tone="secondary" onPress={() => router.push('/staff/search')} />
      <Button label="קריאות" tone="secondary" onPress={() => router.push('/staff/tickets')} />
      <Button label="לוח ביקורים" tone="secondary" onPress={() => router.push('/staff/visits')} />
      <Button label="לקוחות" tone="secondary" onPress={() => router.push('/staff/customers')} />
      <Button label="כספים" tone="secondary" onPress={() => router.push('/staff/finance')} />
      <Button label="הוצאות" tone="secondary" onPress={() => router.push('/staff/expenses')} />
      <Button label="קריאות חירום" tone="secondary" onPress={() => router.push('/staff/sos')} />
      <Button label="הצעות מחיר" tone="secondary" onPress={() => router.push('/staff/quotes')} />
      <Button
        label="אישורי חריגת זמן"
        tone="secondary"
        onPress={() => router.push('/staff/approvals')}
      />
      <Button label="לידים" tone="secondary" onPress={() => router.push('/staff/crm')} />
      <Button
        label="ייבוא לידים"
        tone="secondary"
        onPress={() => router.push('/staff/crm/import')}
      />
      <Button
        label="מחירון מסלולים"
        tone="secondary"
        onPress={() => router.push('/staff/plan-templates')}
      />
      <Button
        label="מחירון אחזקה"
        tone="secondary"
        onPress={() => router.push('/staff/maintenance-catalog')}
      />
      <Button
        label="משתמשי לקוח"
        tone="secondary"
        onPress={() => router.push('/staff/customer-users')}
      />
      <Button
        label="ייבוא הוצאות"
        tone="secondary"
        onPress={() => router.push('/staff/expenses/imports')}
      />
      <Button
        label="רשימות בדיקה"
        tone="secondary"
        onPress={() => router.push('/staff/checklists')}
      />
      <Button label="צוות" tone="secondary" onPress={() => router.push('/staff/employees')} />
      <Button label="יומן פעולות" tone="secondary" onPress={() => router.push('/staff/audit')} />
      <Button
        label="עבודה שלא סונכרנה"
        tone="secondary"
        onPress={() => router.push('/staff/reconciliation')}
      />

      <Button label="יציאה" tone="secondary" onPress={confirmSignOut} />
    </ScrollView>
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
  const router = useRouter();
  // A plan in force today on an active site is what the finance dashboard
  // lists for expected billing; the count is the length of that list, split
  // by the plan's own type. A frozen plan is in force and not "active".
  const plans = finance?.expected_billing.by_site ?? null;
  const activePlans = plans?.filter((plan) => plan.plan_type === 'standard').length ?? null;
  const frozenPlans = plans?.filter((plan) => plan.plan_type === 'frozen').length ?? 0;

  return (
    <>
      <SectionTitle>העסק</SectionTitle>
      <TileRow>
        <Tile
          label="לקוחות פעילים"
          value={String(summary.customers.active)}
          hint="לקוחות במצב פעיל"
          onPress={() => router.push('/staff/customers')}
        />
        <Tile
          label="סניפים פעילים"
          value={String(summary.sites.active)}
          hint="סניפים במצב פעיל"
          onPress={() => router.push('/staff/customers?status=active')}
        />
        {activePlans === null ? null : (
          <Tile
            label="מסלולים פעילים"
            value={String(activePlans)}
            hint={
              frozenPlans === 0
                ? 'מסלולים בתוקף היום על סניפים פעילים'
                : `ועוד ${String(frozenPlans)} מוקפאים · בתוקף היום על סניפים פעילים`
            }
            onPress={() => router.push('/staff/finance')}
          />
        )}
      </TileRow>
    </>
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
  const router = useRouter();
  const visits = summary.visits_today;
  // Planned is every visit set for today that was not cancelled; done is
  // what was completed. The in-between and the cancelled are in the hint.
  const planned = visits.scheduled + visits.in_progress + visits.completed;

  const tickets = summary.tickets_open;
  const openTickets = tickets.open + tickets.assigned_to_visit + tickets.in_progress;

  const sos = summary.sos_open;
  const oldest = sos.oldest;
  // An emergency is answered by a person: the tile opens the call that has
  // waited longest, and the list below names the rest.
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
    <>
      <SectionTitle>היום · {formatIsoDateLong(today)}</SectionTitle>
      <TileRow>
        <Tile
          label="ביקורים היום (מתוכננים / בוצעו)"
          value={`${String(planned)} / ${String(visits.completed)}`}
          hint={`${String(visits.in_progress)} בביצוע · ${String(visits.cancelled)} בוטלו`}
          onPress={() => router.push('/staff/visits')}
        />
        <Tile
          label="קריאות פתוחות"
          value={String(openTickets)}
          hint={`${String(tickets.open)} ממתינות לשיבוץ · ${String(tickets.assigned_to_visit)} משויכות לביקור · ${String(tickets.in_progress)} בביצוע`}
          onPress={() => router.push('/staff/tickets')}
        />
        <Tile
          label="קריאות חירום פתוחות"
          value={String(sos.count)}
          hint={sosHint}
          danger={sos.count > 0}
          onPress={() => router.push(oldest === null ? '/staff/sos' : `/staff/sos/${oldest.id}`)}
        />
      </TileRow>
    </>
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
  const router = useRouter();
  const financeHref = `/staff/finance?from=${month.from}&to=${month.to}`;
  return (
    <>
      <Heading
        title={`החודש · ${formatMonth(month.from)}`}
        description="גבולות החודש לפי שעון ישראל. חיובים שנוצרו ותקבולים בפועל הם שני מספרים נפרדים."
      />
      <TileRow>
        <Tile
          label="חיובים שנוצרו"
          value={formatMoney(finance.charges.net_total)}
          hint={`${String(finance.charges.charge_count)} חיובים · לפני מע״מ · מה חויב, לא מה שהתקבל`}
          onPress={() => router.push(financeHref)}
        />
        <Tile
          label="תקבולים בפועל"
          value={formatMoney(finance.receipts.net_total)}
          hint={`${String(finance.receipts.payment_count)} תשלומים · לפני מע״מ · התקבל כולל מע״מ: ${formatMoney(finance.receipts.total)}`}
          onPress={() => router.push(financeHref)}
        />
        <Tile
          label="הוצאות שנרשמו"
          value={formatMoney(finance.expenses.total)}
          hint="כפי שנרשמו, בלי הפרדת מע״מ · נרשם, לא בהכרח שולם"
          onPress={() => router.push('/staff/expenses')}
        />
      </TileRow>
    </>
  );
}

/**
 * The month's cash flow — תזרים, never "profit" (DECISIONS.md §41), as on the
 * web: money in gross as received, money out as recorded, and the difference.
 */
function CashFlowRow({
  finance,
  month,
}: {
  finance: FinancialDashboard;
  month: { from: string; to: string };
}) {
  const router = useRouter();
  const flow = finance.cash_flow;
  return (
    <>
      <Heading
        title={`תזרים · ${formatMonth(month.from)}`}
        description="כסף שנכנס מול כסף שיצא בחודש. זה לא רווח: הנכנס כולל מע״מ כפי שהתקבל, והיוצא הוא ההוצאות כפי שנרשמו."
      />
      <TileRow>
        <Tile
          label="נכנס"
          value={formatMoney(flow.money_in)}
          hint={`${String(flow.payment_count)} תשלומים · כולל מע״מ, כפי שהתקבל`}
          onPress={() => router.push(`/staff/finance?from=${month.from}&to=${month.to}`)}
        />
        <Tile
          label="יצא"
          value={formatMoney(flow.money_out)}
          hint={`${String(flow.expense_count)} הוצאות · כפי שנרשמו`}
          onPress={() => router.push('/staff/expenses')}
        />
        <Tile
          label="הפרש (נכנס פחות יצא)"
          value={formatMoney(flow.difference)}
          hint="תזרים, לא רווח"
        />
      </TileRow>
    </>
  );
}

/**
 * The technician hour cost (DECISIONS.md §41), as on the web: computed, or
 * "אין מספיק נתונים" and why; a typed-in figure beside it, marked.
 */
function HourCostRow({ hourCost }: { hourCost: TechnicianHourCost }) {
  const router = useRouter();
  const computed = hourCost.computed;
  const open = () => router.push('/staff/expenses/hour-cost');
  return (
    <>
      <Heading
        title={`עלות שעת טכנאי · ${formatMonth(hourCost.from)}`}
        description="עלויות צוות השטח בחודש חלקי השעות שבוצעו בפועל. לא שעות מתוכננות."
      />
      <TileRow>
        <Tile
          label="מחושב"
          value={hourCostHeadline(computed, formatMoney)}
          hint={
            computed.status === 'computed'
              ? hourCostDerivation(hourCost.derivation, formatMoney)
              : hourCostInsufficientReasons(computed.reasons)
          }
          onPress={open}
        />
        {hourCost.override === null ? null : (
          <Tile
            label={HOUR_COST_ENTERED_BY_HAND}
            value={`${formatMoney(hourCost.override.amount)} לשעה`}
            hint={hourCostOverrideHint(hourCost.override, formatInstant)}
            onPress={open}
          />
        )}
      </TileRow>
    </>
  );
}

/** Row 4 — the position: what is owed in total, and what the plans in force bill. */
function PositionRow({ finance }: { finance: FinancialDashboard }) {
  const router = useRouter();
  return (
    <>
      <SectionTitle>מצטבר וצפי</SectionTitle>
      <TileRow>
        <Tile
          label="יתרות פתוחות"
          value={formatMoney(finance.receivables.outstanding_balance)}
          hint="מצטבר, כל הזמנים — לא חודשי · כולל מע״מ, בניכוי זיכויים"
          onPress={() => router.push('/staff/finance')}
        />
        <Tile
          label="צפי חיובים לחודש הבא"
          value={formatMoney(finance.expected_billing.monthly_total)}
          hint={`לפי ${String(finance.expected_billing.plan_count)} מסלולים בתוקף היום · לפני מע״מ · בלי לידים והצעות`}
          onPress={() => router.push('/staff/finance')}
        />
      </TileRow>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  padded: { flex: 1, padding: 16, gap: 10 },
  greeting: { fontSize: 22, fontWeight: '700', textAlign: 'right' },
  muted: { fontSize: 14, textAlign: 'right', opacity: 0.6 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7 },
});
