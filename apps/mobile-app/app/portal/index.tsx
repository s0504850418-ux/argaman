import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import { listNotifications, listOverages, listTickets, listVisits } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  formatIsoDateLong,
  formatLocalTime,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { asCustomer, isAccountOwner } from '@argaman/client-core';

/**
 * The customer's home screen: what is coming, what is open, what is waiting.
 *
 * Every read is scoped server-side to the sites this customer user may reach,
 * so nothing here filters by site: asking for "my tickets" and receiving only
 * mine is a property of the API, not of this screen.
 *
 * The counts are read together and fail independently. A site employee has no
 * approval queue at all, and an account owner whose approvals request fails
 * should still see their visits — one refused read must not blank the page.
 */
export default function HomeScreen() {
  const { api, actor, actorError, reloadActor, signOut, signOutEverywhere } = useSession();
  const router = useRouter();

  const customer = asCustomer(actor);
  const mayApprove = isAccountOwner(actor);

  const today = businessDate(new Date());
  const horizon = addDaysToIsoDate(today, 30);

  const load = useCallback(
    async () => {
      const [visits, tickets, inbox, approvals] = await Promise.all([
        listVisits(api, { from: today, to: horizon, status: 'scheduled', limit: 5 }),
        listTickets(api, { limit: 5 }),
        listNotifications(api, { limit: 1 }).catch(() => null),
        mayApprove
          ? listOverages(api, { status: 'pending_customer_approval', limit: 50 }).catch(() => null)
          : Promise.resolve(null),
      ]);

      return {
        visits: visits.items,
        tickets: tickets.items,
        unread: inbox?.unread_count ?? 0,
        waiting: approvals?.items.length ?? 0,
      };
    },
    // The dates are derived from today and change only when the day does.
    [api, today, horizon, mayApprove],
  );

  const state = useAsync(load, [api, today, mayApprove]);

  if (actorError !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={actorError} onRetry={reloadActor} />
      </View>
    );
  }

  const confirmSignOut = () => {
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
        // The answer to a lost phone. It revokes every session the account
        // holds, so a device nobody can reach stops working at its next
        // refresh rather than at its own expiry.
        text: 'יציאה מכל המכשירים',
        style: 'destructive',
        onPress: () => {
          void signOutEverywhere();
        },
      },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.greeting}>שלום {actor?.full_name ?? ''}</Text>
      {customer?.customer_name == null ? null : (
        <Text style={styles.muted}>{customer.customer_name}</Text>
      )}

      <Button label="פתיחת קריאה חדשה" onPress={() => router.push('/portal/tickets/new')} />
      <Button label="קריאת חירום" tone="danger" onPress={() => router.push('/portal/sos/new')} />

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : (
        <>
          {state.data !== null && state.data.waiting > 0 ? (
            <Card onPress={() => router.push('/portal/approvals')}>
              <Text style={styles.cardTitle}>ממתין לאישורכם</Text>
              <Row label="בקשות לתוספת זמן" value={String(state.data.waiting)} />
            </Card>
          ) : null}

          <SectionTitle>הביקורים הקרובים</SectionTitle>
          {state.data === null || state.data.visits.length === 0 ? (
            <Note>אין ביקורים מתוכננים בחודש הקרוב.</Note>
          ) : (
            state.data.visits.map((visit) => (
              <Card key={visit.id}>
                <Text style={styles.cardTitle}>{visit.site_name}</Text>
                <Row label="מועד" value={formatIsoDateLong(visit.scheduled_date)} />
                <Row label="שעה" value={formatLocalTime(visit.scheduled_start_time)} />
                <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
              </Card>
            ))
          )}
          <Button
            label="כל הביקורים"
            tone="secondary"
            onPress={() => router.push('/portal/visits')}
          />

          <SectionTitle>הקריאות האחרונות</SectionTitle>
          {state.data === null || state.data.tickets.length === 0 ? (
            <Note>עדיין לא נפתחו קריאות.</Note>
          ) : (
            state.data.tickets.map((ticket) => (
              <Card key={ticket.id} onPress={() => router.push(`/portal/tickets/${ticket.id}`)}>
                <Text style={styles.cardTitle}>{ticket.title}</Text>
                <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
              </Card>
            ))
          )}
          <Button
            label="כל הקריאות"
            tone="secondary"
            onPress={() => router.push('/portal/tickets')}
          />

          <SectionTitle>עוד באזור האישי</SectionTitle>
          <Button
            label={
              state.data !== null && state.data.unread > 0
                ? `הודעות (${String(state.data.unread)})`
                : 'הודעות'
            }
            tone="secondary"
            onPress={() => router.push('/portal/notifications')}
          />
          <Button
            label="קריאות חירום"
            tone="secondary"
            onPress={() => router.push('/portal/sos')}
          />
          {mayApprove ? (
            <>
              <Button
                label="אישורי תוספת זמן"
                tone="secondary"
                onPress={() => router.push('/portal/approvals')}
              />
              <Button
                label="חיובים ויתרה"
                tone="secondary"
                onPress={() => router.push('/portal/finance')}
              />
              <Button
                label="המסלול שלי"
                tone="secondary"
                onPress={() => router.push('/portal/plan')}
              />
              <Button
                label="משתמשים והרשאות"
                tone="secondary"
                onPress={() => router.push('/portal/team')}
              />
            </>
          ) : (
            <Note>חיובים, מסלול ואישור תוספות זמן פתוחים לבעל החשבון הראשי בארגון שלכם.</Note>
          )}
        </>
      )}

      <Button label="יציאה" tone="secondary" onPress={confirmSignOut} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  greeting: { fontSize: 22, fontWeight: '700', textAlign: 'right' },
  muted: { fontSize: 14, textAlign: 'right', opacity: 0.6 },
  cardTitle: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
});
