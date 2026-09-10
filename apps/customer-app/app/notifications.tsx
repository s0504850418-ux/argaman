import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, StyleSheet, Text, View } from 'react-native';

import { listNotifications, markNotificationRead } from '@argaman/api-client';
import type { NotificationSummary } from '@argaman/api-client';
import {
  Badge,
  Card,
  Chip,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { destinationFor } from '@/lib/inbox';

/**
 * The in-app inbox.
 *
 * Only the in-app channel appears. A WhatsApp message is read in WhatsApp, and
 * listing it here would invite somebody to mark as read something they never
 * saw. What the other channels did is a delivery question, answered by the
 * server rather than by this screen.
 *
 * Opening a row marks it read and then goes where the event points. Marking
 * happens on open rather than on scroll, because "read" here means a person
 * looked at it, and that is the only moment this app can honestly claim it.
 */
export default function NotificationsScreen() {
  const { api } = useSession();
  const router = useRouter();
  const [unreadOnly, setUnreadOnly] = useState(false);

  const load = useCallback(
    () =>
      listNotifications(api, {
        limit: 50,
        // Sent only when true: the server coerces any non-empty value, `false`
        // included, to true.
        ...(unreadOnly ? { unread_only: true as const } : {}),
      }),
    [api, unreadOnly],
  );

  const state = useAsync(load, [api, unreadOnly]);

  const open = (notification: NotificationSummary) => {
    const destination = destinationFor(notification);

    if (notification.read_at === null) {
      // Failing to mark it read must not stop the person reaching what the
      // message is about, so the result is deliberately not awaited.
      markNotificationRead(api, notification.id)
        .then(() => {
          state.reload();
        })
        .catch(() => {
          // Nothing to say: the row stays unread and the next open retries.
        });
    }

    if (destination !== null) router.push(destination);
  };

  if (state.loading) return <Loading />;

  if (state.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      </View>
    );
  }

  const inbox = state.data;

  return (
    <View style={styles.screen}>
      <View style={styles.filters}>
        <Chip label="הכל" active={!unreadOnly} onPress={() => setUnreadOnly(false)} />
        <Chip
          label={`שלא נקראו (${String(inbox?.unread_count ?? 0)})`}
          active={unreadOnly}
          onPress={() => setUnreadOnly(true)}
        />
      </View>

      <FlatList<NotificationSummary>
        data={inbox?.items ?? []}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Empty label="אין הודעות להצגה." />}
        renderItem={({ item }) => (
          <Card onPress={() => open(item)}>
            <Text style={styles.title}>{item.title}</Text>
            <Text style={styles.body}>{item.body}</Text>
            <Text style={styles.meta}>{formatInstant(item.created_at)}</Text>
            {item.read_at === null ? <Badge label="חדש" /> : null}
          </Card>
        )}
        ListFooterComponent={
          inbox !== null && inbox.next_cursor !== null ? (
            <Note>מוצגות ההודעות האחרונות.</Note>
          ) : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  filters: { flexDirection: 'row-reverse', gap: 8 },
  list: { gap: 10, paddingBottom: 24, paddingTop: 6 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  body: { fontSize: 14, textAlign: 'right', lineHeight: 21 },
  meta: { fontSize: 12, textAlign: 'right', opacity: 0.6 },
});
