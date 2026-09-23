import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  getFinancialDashboard,
  listNotifications,
  listOverages,
  listQuotes,
  listSos,
  listTickets,
  listVisits,
} from '@argaman/api-client';
import type { FinancialDashboard, ListResult, SosSummary, VisitSummary } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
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
  formatIsoDateLong,
  formatLocalTime,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  EMPLOYEE_ROLE_LABELS,
  SOS_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { PAGE_LIMIT, pageCount } from '@/lib/staff';

/**
 * The staff home: the owner's dashboard, or the office's pointer to the web.
 *
 * The owner's half mirrors the web landing page — every number is the length
 * of a list the API already returns, nothing is derived — plus the four money
 * figures the finance dashboard defines. Each read fails on its own: one card
 * missing is a permission or a fault in one place, and it says so rather than
 * taking the screen with it.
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
        זמינות כרגע ההודעות בלבד.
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
  sos: SoftRead<ListResult<SosSummary>>;
  overages: SoftRead<ListResult<unknown>>;
  openTickets: SoftRead<ListResult<unknown>>;
  assignedTickets: SoftRead<ListResult<unknown>>;
  visits: SoftRead<ListResult<VisitSummary>>;
  quotes: SoftRead<ListResult<unknown>>;
  finance: SoftRead<FinancialDashboard>;
  unread: number;
}

function OwnerHome() {
  const { api, actor } = useSession();
  const router = useRouter();
  const confirmSignOut = useSignOutPrompt();

  const load = useCallback(async (): Promise<OwnerDashboard> => {
    const today = businessDate(new Date());
    const [sos, overages, openTickets, assignedTickets, visits, quotes, finance, inbox] =
      await Promise.all([
        softRead(() => listSos(api, { open_only: true, limit: PAGE_LIMIT })),
        softRead(() => listOverages(api, { pending_only: true, limit: PAGE_LIMIT })),
        softRead(() => listTickets(api, { status: 'open', limit: PAGE_LIMIT })),
        softRead(() => listTickets(api, { status: 'assigned_to_visit', limit: PAGE_LIMIT })),
        softRead(() => listVisits(api, { from: today, to: today, limit: PAGE_LIMIT })),
        softRead(() => listQuotes(api, { pending_only: true, limit: PAGE_LIMIT })),
        softRead(() => getFinancialDashboard(api)),
        softRead(() => listNotifications(api, { limit: 1 })),
      ]);
    return {
      today,
      sos,
      overages,
      openTickets,
      assignedTickets,
      visits,
      quotes,
      finance,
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
  const reads = [data.sos, data.overages, data.openTickets, data.assignedTickets, data.visits];
  const everyReadFailed = reads.every((read) => read.value === null);

  const now = Date.now();
  const openCalls = data.sos.value?.items ?? [];
  const overdue = openCalls.filter((call) => new Date(call.arrival_target_at).getTime() < now);
  const oldestCalls = [...openCalls]
    .sort((left, right) => left.requested_at.localeCompare(right.requested_at))
    .slice(0, 8);
  const todayVisits = [...(data.visits.value?.items ?? [])].sort((left, right) =>
    left.scheduled_start_time.localeCompare(right.scheduled_start_time),
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.greeting}>שלום {actor?.full_name ?? ''}</Text>
      <Text style={styles.muted}>מה דורש טיפול עכשיו, נכון ל{formatIsoDateLong(data.today)}</Text>

      <Button
        label={data.unread > 0 ? `הודעות (${String(data.unread)})` : 'הודעות'}
        tone="secondary"
        onPress={() => router.push('/staff/notifications')}
      />

      {everyReadFailed ? (
        <ErrorPanel
          message={data.sos.error ?? 'לא ניתן לקרוא את הנתונים כרגע.'}
          onRetry={state.reload}
        />
      ) : null}

      <SectionTitle>מה ממתין</SectionTitle>
      {data.sos.value === null ? null : (
        <Card onPress={() => router.push('/staff/sos')}>
          <Row
            label="קריאות חירום פתוחות"
            value={pageCount(data.sos.value.items, data.sos.value.meta.next_cursor)}
          />
          <Text style={styles.hint}>
            {overdue.length === 0
              ? 'כל הקריאות בתוך יעד ההגעה'
              : `יעד הגעה שחלף: ${String(overdue.length)}`}
          </Text>
        </Card>
      )}
      {data.overages.value === null ? null : (
        <Card onPress={() => router.push('/staff/approvals')}>
          <Row
            label="חריגות זמן ממתינות"
            value={pageCount(data.overages.value.items, data.overages.value.meta.next_cursor)}
          />
          <Text style={styles.hint}>ממתינות לאישור הלקוח או לאישור ידני</Text>
        </Card>
      )}
      {data.openTickets.value === null ? null : (
        <Card onPress={() => router.push('/staff/tickets?status=open')}>
          <Row
            label="קריאות פתוחות"
            value={pageCount(data.openTickets.value.items, data.openTickets.value.meta.next_cursor)}
          />
          <Text style={styles.hint}>טרם שויכו לביקור</Text>
        </Card>
      )}
      {data.assignedTickets.value === null ? null : (
        <Card onPress={() => router.push('/staff/tickets?status=assigned_to_visit')}>
          <Row
            label="קריאות משויכות לביקור"
            value={pageCount(
              data.assignedTickets.value.items,
              data.assignedTickets.value.meta.next_cursor,
            )}
          />
          <Text style={styles.hint}>ממתינות לביצוע בביקור</Text>
        </Card>
      )}
      {data.visits.value === null ? null : (
        <Card onPress={() => router.push('/staff/visits')}>
          <Row
            label="ביקורים היום"
            value={pageCount(data.visits.value.items, data.visits.value.meta.next_cursor)}
          />
          <Text style={styles.hint}>{formatIsoDateLong(data.today)}</Text>
        </Card>
      )}
      {data.quotes.value === null ? null : (
        <Card onPress={() => router.push('/staff/quotes')}>
          <Row
            label="הצעות מחיר ממתינות"
            value={pageCount(data.quotes.value.items, data.quotes.value.meta.next_cursor)}
          />
          <Text style={styles.hint}>טרם נרשמה תוצאה</Text>
        </Card>
      )}

      <SectionTitle>כספים</SectionTitle>
      {data.finance.value === null ? (
        <Note>נתוני הכספים לא נטענו כרגע. {data.finance.error ?? ''}</Note>
      ) : (
        <Card onPress={() => router.push('/staff/finance')}>
          <Row
            label="חובות פתוחים"
            value={formatMoney(data.finance.value.receivables.outstanding_balance)}
          />
          <Row label="תקבולים" value={formatMoney(data.finance.value.receipts.total)} />
          <Row
            label="צפי חיובים חודשי"
            value={formatMoney(data.finance.value.expected_billing.monthly_total)}
          />
          <Row label="הוצאות שנרשמו" value={formatMoney(data.finance.value.expenses.total)} />
          <Text style={styles.hint}>כל התקופה. לחלון תאריכים — מסך הכספים.</Text>
        </Card>
      )}

      {data.visits.value === null ? null : (
        <>
          <SectionTitle>ביקורי היום</SectionTitle>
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
          <SectionTitle>קריאות חירום ממתינות</SectionTitle>
          {oldestCalls.length === 0 ? (
            <Text style={styles.hint}>קריאות חירום שטרם נסגרו יופיעו כאן.</Text>
          ) : (
            oldestCalls.map((call) => (
              <Card key={call.id} onPress={() => router.push(`/staff/sos/${call.id}`)}>
                <Text style={styles.title}>{call.site_name}</Text>
                <Row label="נפתחה" value={formatInstant(call.requested_at)} />
                <Row label="יעד הגעה" value={formatInstant(call.arrival_target_at)} />
                {new Date(call.arrival_target_at).getTime() < now ? (
                  <Badge label="חלף היעד" />
                ) : null}
                <Badge label={labelFor(SOS_STATUS_LABELS, call.status)} />
              </Card>
            ))
          )}
        </>
      )}

      <SectionTitle>כל האזורים</SectionTitle>
      <Button label="קריאות" tone="secondary" onPress={() => router.push('/staff/tickets')} />
      <Button label="לוח ביקורים" tone="secondary" onPress={() => router.push('/staff/visits')} />
      <Button
        label="לקוחות ואתרים"
        tone="secondary"
        onPress={() => router.push('/staff/customers')}
      />
      <Button label="כספים" tone="secondary" onPress={() => router.push('/staff/finance')} />
      <Button label="הוצאות" tone="secondary" onPress={() => router.push('/staff/expenses')} />
      <Button label="קריאות חירום" tone="secondary" onPress={() => router.push('/staff/sos')} />
      <Button label="הצעות מחיר" tone="secondary" onPress={() => router.push('/staff/quotes')} />
      <Button
        label="אישורי חריגת זמן"
        tone="secondary"
        onPress={() => router.push('/staff/approvals')}
      />

      <Button label="יציאה" tone="secondary" onPress={confirmSignOut} />
    </ScrollView>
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
