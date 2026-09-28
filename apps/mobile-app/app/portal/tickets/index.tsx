import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, ScrollView, StyleSheet, Text, View } from 'react-native';

import { listTickets } from '@argaman/api-client';
import type { TicketSummary } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Empty,
  ErrorPanel,
  LoadMore,
  Loading,
  formatInstant,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUS_LABELS, TICKET_STATUSES, labelFor } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/** Every ticket this customer user may see, newest first, filterable by status. */
export default function TicketsScreen() {
  const { api } = useSession();
  const router = useRouter();
  const [status, setStatus] = useState<TicketStatus | null>(null);

  const load = useCallback(
    (cursor: string | null) =>
      listTickets(api, { ...(status === null ? {} : { status }), cursor, limit: 50 }),
    [api, status],
  );
  const state = usePagedList(load, [api, status]);

  return (
    <View style={styles.screen}>
      {/* The primary action comes first, before the filters and the list (owner instruction, part F). */}
      <Button label="פתיחת קריאה חדשה" onPress={() => router.push('/portal/tickets/new')} />

      <ScrollView
        horizontal
        contentContainerStyle={styles.filters}
        showsHorizontalScrollIndicator={false}
      >
        <Chip label="הכל" active={status === null} onPress={() => setStatus(null)} />
        {TICKET_STATUSES.map((value) => (
          <Chip
            key={value}
            label={TICKET_STATUS_LABELS[value]}
            active={status === value}
            onPress={() => setStatus(value)}
          />
        ))}
      </ScrollView>

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : (
        <FlatList<TicketSummary>
          data={state.items}
          keyExtractor={(ticket) => ticket.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={<Empty label="אין קריאות להצגה." />}
          ListFooterComponent={<LoadMore state={state} />}
          renderItem={({ item }) => (
            <Card onPress={() => router.push(`/portal/tickets/${item.id}`)}>
              <Text style={styles.title}>{item.title}</Text>
              <Text style={styles.meta}>נפתחה {formatInstant(item.created_at)}</Text>
              <Badge label={labelFor(TICKET_STATUS_LABELS, item.status)} />
            </Card>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: palette.base },
  filters: { gap: 8, flexDirection: 'row-reverse', paddingBottom: 4 },
  list: { gap: 10, paddingBottom: 24 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  meta: { fontSize: T.help, textAlign: 'right', opacity: 0.6 },
});
