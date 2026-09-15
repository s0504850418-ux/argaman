import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { getTechnicianDay } from '@argaman/api-client';
import type { TechnicianDay } from '@argaman/api-client';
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
  isOffline,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  OFFLINE_ROLLING_WINDOW_DAYS,
  TICKET_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { SyncBanner } from '@/components/sync-banner';
import { useOffline } from '@/lib/offline';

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
  const { store } = useOffline();
  const router = useRouter();

  const today = businessDate(new Date());
  const [date, setDate] = useState<string>(today);

  const employeeId = actor?.id ?? null;

  /**
   * The server when it can be reached, the cache when it cannot.
   *
   * OFFLINE_SYNC_SPEC.md §1 requires the already-loaded day to be viewable with
   * zero connectivity — the addresses, the tickets, the notes. A technician
   * standing outside a locked kitchen needs the phone number, and an error
   * screen is not an acceptable answer when the answer is already on the
   * device.
   */
  const load = useCallback(async (): Promise<TechnicianDay | null> => {
    if (employeeId === null) return null;
    try {
      return await getTechnicianDay(api, employeeId, date);
    } catch (thrown: unknown) {
      if (!isOffline(thrown) || store === null) throw thrown;
      const cached = await store.getDay(date);
      if (cached === null) throw thrown;
      return cached.payload as TechnicianDay;
    }
  }, [api, employeeId, date, store]);

  const state = useAsync(load, [api, employeeId, date, store]);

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
      <SyncBanner />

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
              <Card key={visit.id} onPress={() => router.push(`/field/visits/${visit.id}`)}>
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

      <Button label="קריאות חירום" tone="danger" onPress={() => router.push('/field/sos')} />
      <Button label="מצב סנכרון" tone="secondary" onPress={() => router.push('/field/sync')} />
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
