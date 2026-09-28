import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, StyleSheet, Text, View } from 'react-native';

import { listVisits } from '@argaman/api-client';
import type { VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import {
  Badge,
  Card,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  Row,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * The customer's visit calendar, from a month back to three months ahead.
 *
 * Bounded rather than unbounded: a site on a weekly plan accumulates hundreds
 * of visits, and a list that loads all of them to show the next one is slow
 * exactly where connectivity is worst.
 *
 * Moving or cancelling a visit is the office's, because a cancelled slot has
 * to be offered to somebody on the waitlist rather than simply disappearing.
 * Since round 2a item 8 (owner instruction, 2026-09-29) the customer may
 * confirm their next visit or ask to move it, from the home screen's next-visit
 * card — a request, never a move. The screen says where. A visit opens its own
 * read-only screen.
 */
export default function VisitsScreen() {
  const { api } = useSession();
  const router = useRouter();

  const today = businessDate(new Date());
  const from = addDaysToIsoDate(today, -30);
  const to = addDaysToIsoDate(today, 90);

  const load = useCallback(() => listVisits(api, { from, to, limit: 100 }), [api, from, to]);
  const state = useAsync(load, [api, from, to]);

  if (state.loading) return <Loading />;

  if (state.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      </View>
    );
  }

  return (
    <FlatList<VisitSummary>
      data={state.data?.items ?? []}
      keyExtractor={(visit) => visit.id}
      contentContainerStyle={styles.list}
      ListEmptyComponent={<Empty label="אין ביקורים בטווח התאריכים." />}
      ListFooterComponent={
        <Note>
          מוצגים ביקורים מחודש אחורה ועד שלושה חודשים קדימה. לאישור הביקור הבא או לבקשת שינוי מועד —
          בכרטיס הביקור הבא במסך הראשי, עד שבוע לפני הביקור. לביטול ביקור, או לשינוי בפחות משבוע,
          פנו למשרד.
        </Note>
      }
      renderItem={({ item }) => (
        <Card onPress={() => router.push(`/portal/visits/${item.id}`)}>
          <Text style={styles.title}>{item.site_name}</Text>
          <Text style={styles.meta}>{item.site_address}</Text>
          <Row label="מועד" value={formatIsoDateLong(item.scheduled_date)} />
          <Row label="שעה" value={formatLocalTime(item.scheduled_start_time)} />
          <Row label="משך מתוכנן" value={formatMinutes(item.planned_duration_minutes)} />
          <Badge label={labelFor(VISIT_STATUS_LABELS, item.status)} />
        </Card>
      )}
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  meta: { fontSize: T.help, textAlign: 'right', opacity: 0.6 },
});
