import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listTickets } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  Row,
  formatInstant,
  formatIsoDate,
  formatLocalTime,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  TICKET_PRIORITY_LABELS,
  TICKET_STATUSES,
  TICKET_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { FilterRow, OwnerOnly, Picker } from '@/components/staff-ui';
import { siteLabel, siteNameFrom, useSites } from '@/lib/staff';

/**
 * Every ticket in the tenant, filtered the way the office thinks about them.
 *
 * A ticket carries `site_id` and no site name, so the sites are read once and
 * joined here, as the web does. The status may arrive in the route — the home
 * screen's cards open the list already filtered.
 */
function isTicketStatus(value: string | undefined): value is TicketStatus {
  return value !== undefined && (TICKET_STATUSES as readonly string[]).includes(value);
}

export default function StaffTicketsScreen() {
  return (
    <OwnerOnly>
      <TicketsList />
    </OwnerOnly>
  );
}

function TicketsList() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ status?: string; site_id?: string }>();

  const [status, setStatus] = useState<TicketStatus | null>(
    isTicketStatus(params.status) ? params.status : null,
  );
  const [siteId, setSiteId] = useState<string | null>(
    params.site_id === undefined || params.site_id === '' ? null : params.site_id,
  );

  const sites = useSites(api);
  const load = useCallback(
    () =>
      listTickets(api, {
        status: status ?? undefined,
        site_id: siteId ?? undefined,
        limit: 50,
      }),
    [api, status, siteId],
  );
  const state = useAsync(load, [api, status, siteId]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Button label="פתיחת קריאה על שם לקוח" onPress={() => router.push('/staff/tickets/new')} />

      <FilterRow>
        <Chip label="הכול" active={status === null} onPress={() => setStatus(null)} />
        {TICKET_STATUSES.map((value) => (
          <Chip
            key={value}
            label={TICKET_STATUS_LABELS[value]}
            active={status === value}
            onPress={() => setStatus(value)}
          />
        ))}
      </FilterRow>

      <Picker
        label="סינון לפי אתר"
        emptyLabel="כל האתרים"
        options={(sites.data ?? []).map((site) => ({ value: site.id, label: siteLabel(site) }))}
        value={siteId}
        onChange={setSiteId}
      />

      {state.loading ? (
        <Loading />
      ) : state.error !== null || state.data === null ? (
        <ErrorPanel
          message={state.error ?? 'הקריאות לא נטענו.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      ) : state.data.items.length === 0 ? (
        <Empty label="אין קריאות שעונות על הסינון הזה." />
      ) : (
        <>
          {state.data.items.map((ticket) => (
            <Card key={ticket.id} onPress={() => router.push(`/staff/tickets/${ticket.id}`)}>
              <Text style={styles.title}>{ticket.title}</Text>
              <Row label="אתר" value={siteNameFrom(sites.data, ticket.site_id)} />
              <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} />
              <Row
                label="הביקור"
                value={
                  ticket.visit_scheduled_date === null
                    ? 'לא שויכה'
                    : `${formatIsoDate(ticket.visit_scheduled_date)} ${formatLocalTime(ticket.visit_scheduled_start_time ?? '')}`
                }
              />
              <Row label="נפתחה" value={formatInstant(ticket.created_at)} />
              <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
            </Card>
          ))}
          {state.data.meta.next_cursor == null ? null : (
            <Note>מוצגות 50 הקריאות האחרונות. צמצמו בסינון כדי לראות ישנות יותר.</Note>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
});
