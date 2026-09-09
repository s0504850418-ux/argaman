import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { listTickets } from '@argaman/api-client';
import type { TicketSummary } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorPanel,
  Loading,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUSES, TICKET_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

/** Every ticket this customer user may see, newest first, filterable by status. */
export default function TicketsScreen() {
  const { api } = useSession();
  const router = useRouter();
  const [status, setStatus] = useState<TicketStatus | null>(null);

  const load = useCallback(
    () => listTickets(api, status === null ? {} : { status }),
    [api, status],
  );
  const state = useAsync(load, [api, status]);

  return (
    <View style={styles.screen}>
      <ScrollView
        horizontal
        contentContainerStyle={styles.filters}
        showsHorizontalScrollIndicator={false}
      >
        <FilterChip label="הכל" active={status === null} onPress={() => setStatus(null)} />
        {TICKET_STATUSES.map((value) => (
          <FilterChip
            key={value}
            label={TICKET_STATUS_LABELS[value]}
            active={status === value}
            onPress={() => setStatus(value)}
          />
        ))}
      </ScrollView>

      <Button label="פתיחת קריאה חדשה" onPress={() => router.push('/tickets/new')} />

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : (
        <FlatList<TicketSummary>
          data={state.data?.items ?? []}
          keyExtractor={(ticket) => ticket.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={<Empty label="אין קריאות להצגה." />}
          renderItem={({ item }) => (
            <Card onPress={() => router.push(`/tickets/${item.id}`)}>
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

function FilterChip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.chip, active ? styles.chipActive : null]}
    >
      <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  filters: { gap: 8, flexDirection: 'row-reverse', paddingBottom: 4 },
  chip: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#d8d3e0',
    backgroundColor: '#ffffff',
  },
  chipActive: { backgroundColor: '#4c1d95', borderColor: '#4c1d95' },
  chipText: { fontSize: 13, color: '#3f3a4a' },
  chipTextActive: { color: '#ffffff', fontWeight: '600' },
  list: { gap: 10, paddingBottom: 24 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  meta: { fontSize: 13, textAlign: 'right', opacity: 0.6 },
});
