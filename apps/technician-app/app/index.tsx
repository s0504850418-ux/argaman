import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { getTechnicianDay } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorPanel,
  Loading,
  Row,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  OFFLINE_ROLLING_WINDOW_DAYS,
  TICKET_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';

/**
 * The technician's day.
 *
 * One request per day, returning the visits and the tickets on each of them,
 * because a device about to lose connectivity should need one round trip
 * rather than one per visit.
 *
 * The reachable days are today plus the next two, which is the window
 * OFFLINE_SYNC_SPEC.md section 2 defines for the cache. Offering more here
 * would promise something the offline layer will not be able to keep.
 */
export default function DayViewScreen() {
  const { api, actor, actorError, reloadActor } = useSession();
  const router = useRouter();

  const today = businessDate(new Date());
  const [date, setDate] = useState<string>(today);

  const employeeId = actor?.id ?? null;

  const load = useCallback(async () => {
    if (employeeId === null) return null;
    return getTechnicianDay(api, employeeId, date);
  }, [api, employeeId, date]);

  const state = useAsync(load, [api, employeeId, date]);

  if (actorError !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={actorError} onRetry={reloadActor} />
      </View>
    );
  }

  // The offline window is today plus the next two days, so three tabs.
  const days = Array.from({ length: OFFLINE_ROLLING_WINDOW_DAYS }, (_, offset) =>
    addDaysToIsoDate(today, offset),
  );

  return (
    <View style={styles.screen}>
      <View style={styles.dayTabs}>
        {days.map((value, index) => (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityState={{ selected: value === date }}
            onPress={() => setDate(value)}
            style={[styles.dayTab, value === date ? styles.dayTabActive : null]}
          >
            <Text style={[styles.dayTabText, value === date ? styles.dayTabTextActive : null]}>
              {index === 0 ? 'היום' : formatIsoDateLong(value)}
            </Text>
          </Pressable>
        ))}
      </View>

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : state.data === null || state.data.visits.length === 0 ? (
        <Empty label="אין ביקורים משובצים ליום זה." />
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {state.data.visits.map((visit) => {
            const open = visit.tickets.filter(
              (ticket) => ticket.status !== 'done' && ticket.status !== 'incomplete',
            ).length;

            return (
              <Card key={visit.id} onPress={() => router.push(`/visits/${visit.id}`)}>
                <Text style={styles.siteName}>{visit.site_name}</Text>
                <Text style={styles.address}>{visit.site_address}</Text>
                <Row label="שעה" value={formatLocalTime(visit.scheduled_start_time)} />
                <Row label="משך מתוכנן" value={formatMinutes(visit.planned_duration_minutes)} />
                <Row
                  label="קריאות"
                  value={`${String(open)} פתוחות מתוך ${String(visit.tickets.length)}`}
                />
                <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
                {visit.tickets.slice(0, 3).map((ticket) => (
                  <Text key={ticket.id} style={styles.ticketLine}>
                    · {ticket.title} — {labelFor(TICKET_STATUS_LABELS, ticket.status)}
                  </Text>
                ))}
              </Card>
            );
          })}
        </ScrollView>
      )}

      <Button label="מצב סנכרון" tone="secondary" onPress={() => router.push('/sync')} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  dayTabs: { flexDirection: 'row-reverse', gap: 8 },
  dayTab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#d8d3e0',
    backgroundColor: '#ffffff',
    alignItems: 'center',
  },
  dayTabActive: { backgroundColor: '#4c1d95', borderColor: '#4c1d95' },
  dayTabText: { fontSize: 13, color: '#3f3a4a' },
  dayTabTextActive: { color: '#ffffff', fontWeight: '600' },
  list: { gap: 10, paddingBottom: 12 },
  siteName: { fontSize: 17, fontWeight: '700', textAlign: 'right' },
  address: { fontSize: 13, textAlign: 'right', opacity: 0.6 },
  ticketLine: { fontSize: 13, textAlign: 'right', opacity: 0.75 },
});
