import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, StyleSheet, Text, View } from 'react-native';

import {
  listNotifications,
  markNotificationRead,
  markNotificationsRead,
} from '@argaman/api-client';
import type { NotificationSummary } from '@argaman/api-client';
import {
  Button,
  Chip,
  Empty,
  ErrorPanel,
  ListRow,
  LoadMore,
  Loading,
  formatInstant,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The in-app inbox, shared by every surface that has one.
 *
 * Only the in-app channel appears. A WhatsApp message is read in WhatsApp, and
 * listing it here would invite somebody to mark as read something they never
 * saw. What the other channels did is a delivery question, answered by the
 * server rather than by this screen.
 *
 * Opening a row marks it read and then goes where the event points. Where that
 * is depends on the surface — a ticket opens in the portal for a customer and
 * has no screen on the staff surface yet — so the caller supplies the
 * translation, and null means the row is read and stays put.
 *
 * "בחירה" switches the list into choosing (owner instruction 7ד, 2026-09-24):
 * a tap ticks a row instead of opening it, and one request marks the ticked
 * rows — or every unread one — read.
 */
export function InboxList({
  destinationFor,
}: {
  destinationFor: (notification: NotificationSummary) => string | null;
}) {
  const { api } = useSession();
  const router = useRouter();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(
    (cursor: string | null) =>
      listNotifications(api, {
        cursor,
        limit: 50,
        // Sent only when true: the server coerces any non-empty value, `false`
        // included, to true.
        ...(unreadOnly ? { unread_only: true as const } : {}),
      }),
    [api, unreadOnly],
  );

  const state = usePagedList(load, [api, unreadOnly]);

  const toggle = (id: string) => {
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const markMany = (body: { ids: string[] } | { all_unread: true }) => {
    setBusy(true);
    setProblem(null);
    markNotificationsRead(api, body)
      .then(() => {
        setChosen(new Set());
        setChoosing(false);
        state.reload();
      })
      .catch(() => {
        setProblem('הסימון לא נשמר. נסו שוב.');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const open = (notification: NotificationSummary) => {
    if (choosing) {
      if (notification.read_at === null) toggle(notification.id);
      return;
    }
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

  // The unread count is the inbox's, not the page's; the first page carries it.
  const unread = state.first?.unread_count ?? 0;

  return (
    <View style={styles.screen}>
      <View style={styles.filters}>
        <Chip label="הכל" active={!unreadOnly} onPress={() => setUnreadOnly(false)} />
        <Chip
          label={`שלא נקראו (${String(unread)})`}
          active={unreadOnly}
          onPress={() => setUnreadOnly(true)}
        />
        {unread > 0 ? (
          <Chip
            label="בחירה"
            active={choosing}
            onPress={() => {
              setChoosing((value) => !value);
              setChosen(new Set());
            }}
          />
        ) : null}
      </View>

      {choosing ? (
        <View style={styles.actions}>
          <Text style={styles.meta}>הקישו על התראות שלא נקראו כדי לבחור אותן.</Text>
          <Button
            label={`סימון הנבחרות כנקראו (${String(chosen.size)})`}
            onPress={() => markMany({ ids: [...chosen] })}
            disabled={busy || chosen.size === 0}
          />
          <Button
            label={`סימון כל ${String(unread)} שלא נקראו כנקראו`}
            tone="secondary"
            onPress={() => markMany({ all_unread: true })}
            disabled={busy}
          />
          {problem === null ? null : <Text style={styles.problem}>{problem}</Text>}
        </View>
      ) : null}

      <FlatList<NotificationSummary>
        data={state.items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Empty label="אין הודעות להצגה." />}
        renderItem={({ item }) => (
          /* The fixed row (round 2b item 10ה): title, the message itself as
             the context, the time — under a thin separator line. The body is
             the one context that keeps two lines: it is the content. */
          <ListRow
            title={item.title}
            line2={item.body}
            contextLines={2}
            line3={formatInstant(item.created_at)}
            {...(item.read_at === null
              ? { badge: choosing && chosen.has(item.id) ? 'נבחרה' : 'חדש' }
              : {})}
            onPress={() => open(item)}
          />
        )}
        ListFooterComponent={<LoadMore state={state} />}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  filters: { flexDirection: 'row-reverse', gap: 8 },
  list: { gap: 2, paddingBottom: 24, paddingTop: 6 },
  meta: { fontSize: T.caption, textAlign: 'right', opacity: 0.6 },
  actions: { gap: 8 },
  problem: { fontSize: T.help, textAlign: 'right', color: palette.errText },
});
