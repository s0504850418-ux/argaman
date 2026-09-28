import { useCallback } from 'react';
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
 * Read-only, and that is the permission matrix rather than an omission. The
 * customer half grants visits for reading and nothing else: moving or
 * cancelling one is the office's, because a cancelled slot has to be offered
 * to somebody on the waitlist rather than simply disappearing. The screen says
 * so instead of leaving a person looking for a button that was never there.
 */
export default function VisitsScreen() {
  const { api } = useSession();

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
          מוצגים ביקורים מחודש אחורה ועד שלושה חודשים קדימה. לשינוי מועד או לביטול ביקור פנו למשרד.
        </Note>
      }
      renderItem={({ item }) => (
        <Card>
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
