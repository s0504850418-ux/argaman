import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, StyleSheet, View } from 'react-native';

import { listTickets } from '@argaman/api-client';
import type { TicketSummary } from '@argaman/api-client';
import {
  Button,
  ClosedSelect,
  Empty,
  ErrorPanel,
  FilterButton,
  FilterSheet,
  ListRow,
  LoadMore,
  Loading,
  formatInstant,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUS_LABELS, TICKET_STATUSES, labelFor } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { palette } from '@argaman/design-tokens';

/**
 * Every ticket this customer user may see, newest first (round 2c part ד.13):
 * compact rows, and one filter button with its count instead of an open row
 * of status chips — the status is a closed choice inside the filter sheet.
 */
export default function TicketsScreen() {
  const { api } = useSession();
  const router = useRouter();
  const [status, setStatus] = useState<TicketStatus | null>(null);
  const [filtering, setFiltering] = useState(false);
  // The sheet edits a draft; only "הצגת התוצאות" commits it.
  const [statusDraft, setStatusDraft] = useState<TicketStatus | null>(null);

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

      <FilterButton
        activeCount={status === null ? 0 : 1}
        onPress={() => {
          setStatusDraft(status);
          setFiltering(true);
        }}
      />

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
            <ListRow
              title={item.title}
              badge={labelFor(TICKET_STATUS_LABELS, item.status)}
              line2={`נפתחה ${formatInstant(item.created_at)}`}
              onPress={() => router.push(`/portal/tickets/${item.id}`)}
            />
          )}
        />
      )}

      <FilterSheet
        visible={filtering}
        activeCount={statusDraft === null ? 0 : 1}
        onApply={() => {
          setStatus(statusDraft);
          setFiltering(false);
        }}
        onClear={() => {
          setStatusDraft(null);
        }}
        onClose={() => {
          setFiltering(false);
        }}
      >
        <ClosedSelect
          label="מצב הקריאה"
          value={statusDraft}
          onChange={(next) => {
            setStatusDraft(next as TicketStatus);
          }}
          options={TICKET_STATUSES.map((value) => ({
            value,
            label: TICKET_STATUS_LABELS[value],
          }))}
          placeholder="כל המצבים"
        />
      </FilterSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: palette.base },
  list: { gap: 2, paddingBottom: 24 },
});
