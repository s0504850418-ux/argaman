import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listTickets, listVisits } from '@argaman/api-client';
import { businessDate, addDaysToIsoDate } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Row,
  SectionTitle,
  formatIsoDateLong,
  formatLocalTime,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';

/**
 * The customer's home screen: what is coming, and what is still open.
 *
 * Both reads are scoped server-side to the sites this customer user may reach,
 * so nothing here filters by site: asking for "my tickets" and receiving only
 * mine is a property of the API, not of this screen.
 */
export default function HomeScreen() {
  const { api, actor, actorError, reloadActor } = useSession();
  const router = useRouter();

  const today = businessDate(new Date());
  const horizon = addDaysToIsoDate(today, 30);

  const load = useCallback(
    async () => {
      const [visits, tickets] = await Promise.all([
        listVisits(api, { from: today, to: horizon, status: 'scheduled', limit: 5 }),
        listTickets(api, { limit: 5 }),
      ]);
      return { visits: visits.items, tickets: tickets.items };
    },
    // The dates are derived from today and change only when the day does.
    [api, today, horizon],
  );

  const state = useAsync(load, [api, today]);

  if (actorError !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={actorError} onRetry={reloadActor} />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.greeting}>שלום {actor?.full_name ?? ''}</Text>
      {actor?.customer_name == null ? null : (
        <Text style={styles.muted}>{actor.customer_name}</Text>
      )}

      <Button label="פתיחת קריאה חדשה" onPress={() => router.push('/tickets/new')} />

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : (
        <>
          <SectionTitle>הביקורים הקרובים</SectionTitle>
          {state.data === null || state.data.visits.length === 0 ? (
            <Text style={styles.muted}>אין ביקורים מתוכננים בחודש הקרוב.</Text>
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
          <Button label="כל הביקורים" tone="secondary" onPress={() => router.push('/visits')} />

          <SectionTitle>הקריאות האחרונות</SectionTitle>
          {state.data === null || state.data.tickets.length === 0 ? (
            <Text style={styles.muted}>עדיין לא נפתחו קריאות.</Text>
          ) : (
            state.data.tickets.map((ticket) => (
              <Card key={ticket.id} onPress={() => router.push(`/tickets/${ticket.id}`)}>
                <Text style={styles.cardTitle}>{ticket.title}</Text>
                <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
              </Card>
            ))
          )}
          <Button label="כל הקריאות" tone="secondary" onPress={() => router.push('/tickets')} />
        </>
      )}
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
