import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { useLocalSearchParams } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import { cancelTicket, getTicket } from '@argaman/api-client';
import { canCustomerCancelTicket } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Row,
  SectionTitle,
  displayMessage,
  errorReference,
  formatInstant,
  formatIsoDateLong,
  formatLocalTime,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

/**
 * One ticket, and the only action a customer has on it.
 *
 * The cancellation window is evaluated here with the same shared rule the
 * server enforces, so the button disappears once it has closed rather than
 * being offered and then refused. The server remains the authority — a device
 * clock is not something a business rule may depend on — so a refusal is still
 * displayed if one comes back.
 */
export default function TicketDetailScreen() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const ticketId = params.id;

  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelReference, setCancelReference] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => getTicket(api, ticketId), [api, ticketId]);
  const state = useAsync(load, [api, ticketId]);

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'הקריאה לא נמצאה.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const ticket = state.data;

  const cancellationWindow = canCustomerCancelTicket({
    visitDate: ticket.visit_scheduled_date as IsoDate | null,
    now: new Date(),
  });
  const isTerminal =
    ticket.status === 'done' || ticket.status === 'cancelled' || ticket.status === 'incomplete';
  const canCancel = !isTerminal && cancellationWindow.ok;

  const doCancel = () => {
    if (busy) return;
    setBusy(true);
    setCancelError(null);
    setCancelReference(null);

    cancelTicket(api, ticket.id, { client_change_id: newClientChangeId() })
      .then(() => {
        state.reload();
      })
      .catch((thrown: unknown) => {
        setCancelError(displayMessage(thrown));
        setCancelReference(errorReference(thrown));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const confirmCancel = () => {
    Alert.alert('ביטול הקריאה', 'לבטל את הקריאה?', [
      { text: 'חזרה', style: 'cancel' },
      { text: 'ביטול הקריאה', style: 'destructive', onPress: doCancel },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.title}>{ticket.title}</Text>
      <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />

      <Card>
        <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} />
        <Row label="נפתחה" value={formatInstant(ticket.created_at)} />
        {ticket.incomplete_reason === null ? null : (
          <Row label="סיבה" value={ticket.incomplete_reason} />
        )}
      </Card>

      {ticket.description === null || ticket.description === '' ? null : (
        <>
          <SectionTitle>פירוט</SectionTitle>
          <Card>
            <Text style={styles.body}>{ticket.description}</Text>
          </Card>
        </>
      )}

      <SectionTitle>הביקור המשויך</SectionTitle>
      {ticket.visit_scheduled_date === null ? (
        <Text style={styles.muted}>
          הקריאה עדיין לא שויכה לביקור. המשרד ישבץ אותה לביקור הקרוב.
        </Text>
      ) : (
        <Card>
          <Row label="מועד" value={formatIsoDateLong(ticket.visit_scheduled_date)} />
          {ticket.visit_scheduled_start_time === null ? null : (
            <Row label="שעה" value={formatLocalTime(ticket.visit_scheduled_start_time)} />
          )}
        </Card>
      )}

      {cancelError === null ? null : (
        <ErrorPanel message={cancelError} reference={cancelReference} />
      )}

      {canCancel ? (
        <Button
          label={busy ? 'מבטל…' : 'ביטול הקריאה'}
          tone="danger"
          onPress={confirmCancel}
          disabled={busy}
        />
      ) : isTerminal || cancellationWindow.ok ? null : (
        // The window has closed. Saying so, with the reason, is more useful
        // than a button that refuses.
        <Text style={styles.muted}>{cancellationWindow.message}</Text>
      )}

      <Button label="חזרה לרשימה" tone="secondary" onPress={() => router.push('/tickets')} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  title: { fontSize: 20, fontWeight: '700', textAlign: 'right' },
  body: { fontSize: 15, textAlign: 'right', lineHeight: 22 },
  muted: { fontSize: 14, textAlign: 'right', opacity: 0.7 },
});
