import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';

import { listTickets } from '@argaman/api-client';
import {
  Button,
  Chip,
  ListRow,
  PagedList,
  formatIsoDate,
  formatLocalTime,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUSES, TICKET_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { FilterRow, OwnerOnly, Picker } from '@/components/staff-ui';
import { PAGE_LIMIT, siteLabel, siteNameFrom, useSites } from '@/lib/staff';

import { palette } from '@argaman/design-tokens';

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
    (cursor: string | null) =>
      listTickets(api, {
        status: status ?? undefined,
        site_id: siteId ?? undefined,
        cursor,
        limit: PAGE_LIMIT,
      }),
    [api, status, siteId],
  );
  const state = usePagedList(load, [api, status, siteId]);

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
        label="סינון לפי סניף"
        emptyLabel="כל הסניפים"
        options={(sites.data ?? []).map((site) => ({ value: site.id, label: siteLabel(site) }))}
        value={siteId}
        onChange={setSiteId}
      />

      <PagedList
        state={state}
        empty="אין קריאות שעונות על הסינון הזה."
        notLoaded="הקריאות לא נטענו."
      >
        {/* The fixed three-line row (round 2b item 10ה): what broke and where
            it stands, whose branch, and when its visit is. The details wait
            on the ticket screen. */}
        {(tickets) =>
          tickets.map((ticket) => (
            <ListRow
              key={ticket.id}
              title={ticket.title}
              badge={labelFor(TICKET_STATUS_LABELS, ticket.status)}
              line2={siteNameFrom(sites.data, ticket.site_id)}
              line3={
                ticket.visit_scheduled_date === null
                  ? 'לא שויכה לביקור'
                  : `ביקור ${formatIsoDate(ticket.visit_scheduled_date)} · ${formatLocalTime(ticket.visit_scheduled_start_time ?? '')}`
              }
              onPress={() => router.push(`/staff/tickets/${ticket.id}`)}
            />
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
});
