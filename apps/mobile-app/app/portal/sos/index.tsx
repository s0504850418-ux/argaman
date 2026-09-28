import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, StyleSheet, Text, View } from 'react-native';

import { listSos } from '@argaman/api-client';
import type { SosSummary } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorPanel,
  LoadMore,
  Loading,
  Note,
  Row,
  formatInstant,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_ARRIVAL_SLA_HOURS,
  SOS_STATUS_LABELS,
  SOS_TEST_CALL_LABEL,
  labelFor,
} from '@argaman/shared-types';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * Emergency call-outs raised from this customer's sites.
 *
 * Open to both customer roles. The one thing the matrix withholds from a site
 * employee is spend, and raising an emergency is not spend: it is the person
 * standing in front of a failed freezer at eleven at night, which is exactly
 * who this is for.
 */
export default function SosListScreen() {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback((cursor: string | null) => listSos(api, { cursor, limit: 50 }), [api]);
  const state = usePagedList(load, [api]);

  if (state.loading) return <Loading />;

  if (state.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <Button
        label="פתיחת קריאת חירום"
        tone="danger"
        onPress={() => router.push('/portal/sos/new')}
      />
      <Note>
        קריאת חירום מיועדת לתקלה שאינה יכולה להמתין לביקור הבא. היעד להגעה הוא{' '}
        {String(SOS_ARRIVAL_SLA_HOURS)} שעות מתחילת ההתחייבות: מרגע הפתיחה בשעות השירות של הסניף,
        ומחוץ להן — מפתיחת חלון השירות הבא. היעד המדויק מוצג לפני שליחת הקריאה.
      </Note>

      <FlatList<SosSummary>
        data={state.items}
        keyExtractor={(sos) => sos.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Empty label="לא נפתחו קריאות חירום." />}
        ListFooterComponent={<LoadMore state={state} />}
        renderItem={({ item }) => (
          <Card onPress={() => router.push(`/portal/sos/${item.id}`)}>
            <Text style={styles.title}>{item.site_name}</Text>
            <Row label="נפתחה" value={formatInstant(item.requested_at)} />
            <Row label="יעד הגעה" value={formatInstant(item.arrival_target_at)} />
            <Badge label={labelFor(SOS_STATUS_LABELS, item.status)} />
            {item.test_mode === true ? <Badge label={SOS_TEST_CALL_LABEL} /> : null}
          </Card>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  list: { gap: 10, paddingBottom: 24, paddingTop: 6 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
});
