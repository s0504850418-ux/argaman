import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getVisit } from '@argaman/api-client';
import { visitAnswerSummary, visitResolutionSummary } from '@argaman/client-core';
import {
  Badge,
  Card,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatIsoDate,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;

/**
 * One visit, read-only: the visit report a document opens (owner
 * instruction, round 2a item 8b, 2026-09-29) — when it was, when the work
 * began and ended, and the tickets handled on it, each opening its own
 * screen with the technician's photographs.
 *
 * `GET /visits/:id` carries the tickets and is scoped to the sites this
 * customer user reaches, so another customer's visit is refused by the API.
 */
export default function PortalVisitScreen() {
  const { api } = useSession();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const load = useCallback(() => getVisit(api, id), [api, id]);
  const state = useAsync(load, [api, id]);

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'הביקור לא נמצא.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const visit = state.data;
  const response = visit.customer_response ?? null;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>
        {visit.status === 'completed' ? 'דוח ביקור' : 'ביקור'} — {visit.site_name}
      </Text>
      <Text style={styles.hint}>{visit.site_address}</Text>
      <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />

      <Card>
        <Row label="מועד" value={formatIsoDateLong(visit.scheduled_date)} />
        <Row label="שעה מתוכננת" value={formatLocalTime(visit.scheduled_start_time)} />
        <Row label="משך מתוכנן" value={formatMinutes(visit.planned_duration_minutes)} />
        <Row label="התחלה בפועל" value={formatInstant(visit.actual_start_at)} />
        <Row label="סיום בפועל" value={formatInstant(visit.actual_end_at)} />
        {response === null ? null : (
          <Row
            label="התשובה שלכם"
            value={visitAnswerSummary(response, 'customer', formatIsoDate)}
          />
        )}
        {/* "המשרד טיפל בבקשה" — the office marked the request handled (round 2b item 8). */}
        {response?.resolution == null ? null : (
          <Row label="מצב הבקשה" value={visitResolutionSummary(response.resolution, 'customer')} />
        )}
      </Card>

      <SectionTitle>הקריאות שטופלו בביקור</SectionTitle>
      {visit.tickets.length === 0 ? (
        <Note>לא היו קריאות משויכות לביקור הזה.</Note>
      ) : (
        visit.tickets.map((ticket) => (
          <Card key={ticket.id} onPress={() => router.push(`/portal/tickets/${ticket.id}`)}>
            <Text style={styles.title}>{ticket.title}</Text>
            <Row label="תמונת סיום" value={ticket.has_after_photo ? 'יש' : 'אין'} />
            <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
          </Card>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  padded: { flex: 1, padding: 16 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: {
    fontSize: T.help,
    fontFamily: nativeFonts.body.regular,
    textAlign: 'right',
    opacity: 0.7,
  },
});
