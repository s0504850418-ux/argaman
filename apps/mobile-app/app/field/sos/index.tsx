import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listSos } from '@argaman/api-client';
import type { SosSummary } from '@argaman/api-client';
import {
  SOS_LIVE_ONLY_MESSAGE,
  minutesToArrivalTarget,
  sosFieldQueues,
} from '@argaman/client-core';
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
  SectionTitle,
  formatInstant,
  isOffline,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { SOS_STATUS_LABELS, SOS_TEST_CALL_LABEL, labelFor } from '@argaman/shared-types';

import { useOffline } from '@/lib/offline';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The emergencies a field role should be looking at.
 *
 * Live, never cached: an emergency list read from this morning's cache would
 * show a call as waiting after somebody else took it. Without a connection the
 * screen says so rather than showing something stale.
 *
 * Sorted by `sosFieldQueues`, the same rules the detail screen's buttons come
 * from: what this person is working now, what they may take, and — for a
 * senior technician — calls raised at a site with nobody routed to them.
 */
export default function FieldSosListScreen() {
  const { api, actor } = useSession();
  const { online } = useOffline();
  const router = useRouter();

  const load = useCallback(
    (cursor: string | null) => listSos(api, { open_only: true, cursor, limit: 50 }),
    [api],
  );
  const state = usePagedList(load, [api]);

  if (state.loading) return <Loading label="טוען קריאות חירום…" />;

  if (state.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={isOffline(state.cause) ? SOS_LIVE_ONLY_MESSAGE : state.error}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const queues = sosFieldQueues(state.items, actor);
  const now = new Date();
  const open = (sos: SosSummary) => router.push(`/field/sos/${sos.id}`);
  const nothing =
    queues.mine.length + queues.toClaim.length + queues.unassigned.length + queues.others.length ===
    0;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {online ? null : <Note>{SOS_LIVE_ONLY_MESSAGE}</Note>}

      {nothing ? <Empty label="אין קריאות חירום פתוחות." /> : null}

      <Section title="בטיפולך" items={queues.mine} now={now} onOpen={open} />
      <Section title="ממתינות ללקיחה" items={queues.toClaim} now={now} onOpen={open} />
      {queues.unassigned.length === 0 ? null : (
        <>
          <Section title="ללא טכנאי משויך" items={queues.unassigned} now={now} onOpen={open} />
          <Note>
            קריאות שנפתחו בסניף ללא היסטוריית ביקורים. המשרד משייך אותן; טכנאי בכיר יכול לקחת אחת
            ישירות.
          </Note>
        </>
      )}
      <Section
        title="בטיפול אחרים או ממתינות לטכנאי בכיר"
        items={queues.others}
        now={now}
        onOpen={open}
      />

      <LoadMore state={state} />
      <Button label="רענון" tone="secondary" onPress={state.reload} />
    </ScrollView>
  );
}

function Section({
  title,
  items,
  now,
  onOpen,
}: {
  title: string;
  items: SosSummary[];
  now: Date;
  onOpen: (sos: SosSummary) => void;
}) {
  if (items.length === 0) return null;
  return (
    <>
      <SectionTitle>{title}</SectionTitle>
      {items.map((sos) => {
        const left = minutesToArrivalTarget(sos, now);
        return (
          <Card key={sos.id} onPress={() => onOpen(sos)}>
            <Text style={styles.siteName}>{sos.site_name}</Text>
            <Badge label={labelFor(SOS_STATUS_LABELS, sos.status)} />
            {sos.test_mode === true ? <Badge label={SOS_TEST_CALL_LABEL} /> : null}
            <Row label="נפתחה" value={formatInstant(sos.requested_at)} />
            <Row
              label="יעד הגעה"
              value={
                sos.technician_arrived_at !== null
                  ? 'הגעה נרשמה'
                  : left >= 0
                    ? `בעוד ${String(left)} דקות`
                    : `חלף לפני ${String(-left)} דקות`
              }
            />
            {sos.description === null ? null : (
              <Text style={styles.description} numberOfLines={2}>
                {sos.description}
              </Text>
            )}
          </Card>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  siteName: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  description: { fontSize: T.help, textAlign: 'right', opacity: 0.75 },
});
