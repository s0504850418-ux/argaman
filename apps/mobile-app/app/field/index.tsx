import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { getTechnicianDay } from '@argaman/api-client';
import type { TechnicianDay } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import {
  Badge,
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
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { CategoryMenu } from '@/components/category-menu';
import { SyncBanner } from '@/components/sync-banner';
import { fieldMenu } from '@/lib/navigation';
import { useOffline } from '@/lib/offline';

/**
 * "העבודה שלי": today, tomorrow, and later (owner instruction, 2026-09-24).
 *
 * One request per day, returning the visits and the tickets on each of them,
 * because a device about to lose connectivity should need one round trip
 * rather than one per visit.
 *
 * Today and tomorrow are inside the window OFFLINE_SYNC_SPEC.md section 2
 * keeps on the phone, so they open with no signal. "Later" is the five days
 * after tomorrow, read from the server; with no signal it shows only the days
 * already on the phone, and says so, rather than promising what the offline
 * layer does not keep.
 */

type Tab = 'today' | 'tomorrow' | 'later';

const TABS: readonly Tab[] = ['today', 'tomorrow', 'later'];

const TAB_LABELS: Readonly<Record<Tab, string>> = {
  today: 'היום',
  tomorrow: 'מחר',
  later: 'בהמשך',
};

/** How many days "later" reaches, after tomorrow. */
const LATER_DAYS = 5;

interface LoadedDays {
  days: { date: string; day: TechnicianDay }[];
  /** Days that could not be read with no signal and are not on the phone. */
  missing: number;
}

export default function DayViewScreen() {
  const { api, actor, actorError, reloadActor } = useSession();
  const { store } = useOffline();
  const router = useRouter();

  const today = businessDate(new Date());
  const [tab, setTab] = useState<Tab>('today');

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
  const readDay = useCallback(
    async (date: string): Promise<TechnicianDay | null> => {
      if (employeeId === null) return null;
      try {
        return await getTechnicianDay(api, employeeId, date);
      } catch (thrown: unknown) {
        if (!isOffline(thrown) || store === null) throw thrown;
        const cached = await store.getDay(date);
        if (cached === null) throw thrown;
        return cached.payload as TechnicianDay;
      }
    },
    [api, employeeId, store],
  );

  const load = useCallback(async (): Promise<LoadedDays> => {
    if (tab !== 'later') {
      const date = tab === 'today' ? today : addDaysToIsoDate(today, 1);
      const day = await readDay(date);
      return { days: day === null ? [] : [{ date, day }], missing: 0 };
    }

    const dates = Array.from({ length: LATER_DAYS }, (_, offset) =>
      addDaysToIsoDate(today, offset + 2),
    );
    const results = await Promise.allSettled(dates.map((date) => readDay(date)));
    const days: LoadedDays['days'] = [];
    let missing = 0;
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        if (result.value !== null) days.push({ date: dates[index]!, day: result.value });
      } else if (isOffline(result.reason)) {
        missing += 1;
      } else {
        throw result.reason;
      }
    });
    return { days, missing };
  }, [readDay, tab, today]);

  const state = useAsync(load, [load]);

  if (actorError !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={actorError} onRetry={reloadActor} />
      </View>
    );
  }

  const visits = (state.data?.days ?? []).flatMap((entry) =>
    entry.day.visits.map((visit) => ({ date: entry.date, visit })),
  );

  return (
    <View style={styles.screen}>
      <SyncBanner />

      <View style={styles.dayTabs}>
        {TABS.map((value) => (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityState={{ selected: value === tab }}
            onPress={() => setTab(value)}
            style={[styles.dayTab, value === tab ? styles.dayTabActive : null]}
          >
            <Text style={[styles.dayTabText, value === tab ? styles.dayTabTextActive : null]}>
              {TAB_LABELS[value]}
            </Text>
          </Pressable>
        ))}
      </View>

      {state.data !== null && state.data.missing > 0 ? (
        <Text style={styles.hint}>
          אין קליטה: מוצגים רק הימים שכבר שמורים בטלפון. השאר יופיעו כשתחזור הקליטה.
        </Text>
      ) : null}

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : visits.length === 0 ? (
        <Empty
          label={
            tab === 'later' ? 'אין ביקורים משובצים בימים הקרובים.' : 'אין ביקורים משובצים ליום זה.'
          }
        />
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {visits.map(({ date, visit }, index) => {
            const open = visit.tickets.filter(
              (ticket) => ticket.status !== 'done' && ticket.status !== 'incomplete',
            ).length;
            const firstOfDay = tab === 'later' && (index === 0 || visits[index - 1]!.date !== date);

            return (
              <View key={visit.id} style={styles.item}>
                {firstOfDay ? (
                  <Text style={styles.dayHeading}>{formatIsoDateLong(date)}</Text>
                ) : null}
                <Card onPress={() => router.push(`/field/visits/${visit.id}`)}>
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
              </View>
            );
          })}
        </ScrollView>
      )}

      {/* The three buttons the day screen had, under their categories (owner
          instruction, 2026-09-27, evening): emergencies under "עבודה", the
          catalog under "כספים", the sync state under "מערכת". */}
      <CategoryMenu surface="field" sections={fieldMenu()} />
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
  item: { gap: 6 },
  dayHeading: { fontSize: 15, fontWeight: '700', textAlign: 'right', marginTop: 6 },
  siteName: { fontSize: 17, fontWeight: '700', textAlign: 'right' },
  address: { fontSize: 13, textAlign: 'right', opacity: 0.6 },
  ticketLine: { fontSize: 13, textAlign: 'right', opacity: 0.75 },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7 },
});
