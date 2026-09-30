import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { listEmployees, listTickets } from '@argaman/api-client';
import type { EmployeeSummary, SiteSummary, TicketSummary } from '@argaman/api-client';
import { groupRowsBySite } from '@argaman/client-core';
import {
  ClosedSelect,
  DateField,
  FilterButton,
  FilterSheet,
  GroupedList,
  ListRow,
  PagedList,
  SearchField,
  formatInstant,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUSES, TICKET_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { TicketPriority, TicketStatus } from '@argaman/shared-types';
import type { ChipTone } from '@argaman/design-tokens';

import { OwnerOnly } from '@/components/staff-ui';
import {
  customerOptions,
  serviceAreaOptions,
  siteRowRefFrom,
  siteSelectGroups,
  technicianOptions,
} from '@/lib/filters';
import { PAGE_LIMIT, useSites } from '@/lib/staff';

import { palette } from '@argaman/design-tokens';

/**
 * Every ticket in the tenant, as one grouped board (round 2c principle 9):
 * business, then site, then the tickets — open and urgent first. One search
 * box, one filter button (principle 6); the sheet's fields narrow the same
 * list the server filters where it can (status, site) and the screen filters
 * the rest from the site list it already reads.
 *
 * Opening a ticket for a customer moved to the site card; the form screen
 * (`/staff/tickets/new`) stays reachable from there.
 */
function isTicketStatus(value: string | undefined): value is TicketStatus {
  return value !== undefined && (TICKET_STATUSES as readonly string[]).includes(value);
}

/** The filter sheet's fields; '' means "not narrowing". */
interface TicketFilters {
  status: string;
  customerId: string;
  siteId: string;
  serviceArea: string;
  technicianId: string;
  from: string;
  to: string;
}

const NO_FILTERS: TicketFilters = {
  status: '',
  customerId: '',
  siteId: '',
  serviceArea: '',
  technicianId: '',
  from: '',
  to: '',
};

function countActive(filters: TicketFilters): number {
  return Object.values(filters).filter((value) => value !== '').length;
}

/** Open before closed; the urgent first within the open; newest first after. */
const STATUS_RANK: Readonly<Record<TicketStatus, number>> = {
  open: 0,
  assigned_to_visit: 0,
  in_progress: 0,
  incomplete: 0,
  done: 1,
  cancelled: 1,
};

const PRIORITY_RANK: Readonly<Record<TicketPriority, number>> = {
  sos: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const STATUS_TONE: Readonly<Record<TicketStatus, ChipTone>> = {
  open: 'planned',
  assigned_to_visit: 'planned',
  in_progress: 'inProgress',
  incomplete: 'inProgress',
  done: 'done',
  cancelled: 'cancelled',
};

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

  const fromRoute: TicketFilters = {
    ...NO_FILTERS,
    status: isTicketStatus(params.status) ? params.status : '',
    siteId: params.site_id ?? '',
  };
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState<TicketFilters>(fromRoute);
  const [draft, setDraft] = useState<TicketFilters>(fromRoute);
  const [sheetOpen, setSheetOpen] = useState(false);

  const sites = useSites(api);
  const employeesLoad = useCallback(
    () => listEmployees(api).catch(() => [] as EmployeeSummary[]),
    [api],
  );
  const employees = useAsync(employeesLoad, [api]);

  const status = isTicketStatus(applied.status) ? applied.status : undefined;
  const siteId = applied.siteId === '' ? undefined : applied.siteId;
  // The technician filter is the server's own (round 2d item 1.2): only
  // tickets riding a visit the chosen employee is actually assigned to.
  const technicianId = applied.technicianId === '' ? undefined : applied.technicianId;
  const load = useCallback(
    (cursor: string | null) =>
      listTickets(api, {
        status,
        site_id: siteId,
        technician_id: technicianId,
        cursor,
        limit: PAGE_LIMIT,
      }),
    [api, status, siteId, technicianId],
  );
  const state = usePagedList(load, [api, status, siteId, technicianId]);

  const edit = (change: Partial<TicketFilters>) =>
    setDraft((current) => ({ ...current, ...change }));

  const apply = () => {
    setApplied(draft);
    setSheetOpen(false);
  };
  const clear = () => {
    setDraft(NO_FILTERS);
    setApplied(NO_FILTERS);
    setSheetOpen(false);
  };

  const shown = (tickets: TicketSummary[]): TicketSummary[] => {
    const needle = q.trim();
    return tickets
      .filter((ticket) => {
        const site = (sites.data ?? []).find((candidate) => candidate.id === ticket.site_id);
        if (applied.customerId !== '' && site?.customer_id !== applied.customerId) return false;
        if (applied.serviceArea !== '' && site?.service_area !== applied.serviceArea) return false;
        const opened = ticket.created_at.slice(0, 10);
        if (applied.from !== '' && opened < applied.from) return false;
        if (applied.to !== '' && opened > applied.to) return false;
        if (needle === '') return true;
        return (
          ticket.title.includes(needle) ||
          (ticket.description ?? '').includes(needle) ||
          (site !== undefined &&
            (site.name.includes(needle) || site.customer_name.includes(needle)))
        );
      })
      .sort((left, right) => {
        const byOpen = STATUS_RANK[left.status] - STATUS_RANK[right.status];
        if (byOpen !== 0) return byOpen;
        const byPriority = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
        if (byPriority !== 0) return byPriority;
        return right.created_at.localeCompare(left.created_at);
      });
  };

  const siteList: SiteSummary[] = sites.data ?? [];

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.topRow}>
        <View style={styles.search}>
          <SearchField value={q} onChangeText={setQ} placeholder="חיפוש קריאה, סניף או לקוח" />
        </View>
        <FilterButton activeCount={countActive(applied)} onPress={() => setSheetOpen(true)} />
      </View>

      <FilterSheet
        visible={sheetOpen}
        activeCount={countActive(applied)}
        onApply={apply}
        onClear={clear}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="סטטוס"
          options={[
            { value: '', label: 'הכול' },
            ...TICKET_STATUSES.map((value) => ({
              value,
              label: TICKET_STATUS_LABELS[value],
            })),
          ]}
          value={draft.status}
          onChange={(next) => edit({ status: next })}
          placeholder="הכול"
        />
        <ClosedSelect
          label="לקוח"
          options={[{ value: '', label: 'כל הלקוחות' }, ...customerOptions(siteList)]}
          value={draft.customerId}
          onChange={(next) => edit({ customerId: next })}
          placeholder="כל הלקוחות"
        />
        <ClosedSelect
          label="סניף"
          groups={[
            { label: '', options: [{ value: '', label: 'כל הסניפים' }] },
            ...siteSelectGroups(siteList),
          ]}
          value={draft.siteId}
          onChange={(next) => edit({ siteId: next })}
          placeholder="כל הסניפים"
          searchable
        />
        <ClosedSelect
          label="אזור שירות"
          options={[{ value: '', label: 'כל האזורים' }, ...serviceAreaOptions(siteList)]}
          value={draft.serviceArea}
          onChange={(next) => edit({ serviceArea: next })}
          placeholder="כל האזורים"
        />
        <ClosedSelect
          label="טכנאי"
          options={[{ value: '', label: 'כל הטכנאים' }, ...technicianOptions(employees.data ?? [])]}
          value={draft.technicianId}
          onChange={(next) => edit({ technicianId: next })}
          placeholder="כל הטכנאים"
        />
        <DateField
          label="נפתחה מתאריך"
          value={draft.from}
          onChange={(next) => edit({ from: next })}
          clearable
        />
        <DateField
          label="נפתחה עד תאריך"
          value={draft.to}
          onChange={(next) => edit({ to: next })}
          clearable
        />
      </FilterSheet>

      <PagedList
        state={state}
        empty="אין קריאות שעונות על הסינון הזה."
        notLoaded="הקריאות לא נטענו."
      >
        {(tickets) => (
          <GroupedList
            groups={groupRowsBySite(shown(tickets), (ticket) =>
              siteRowRefFrom(sites.data, ticket.site_id),
            )}
            empty="אין קריאות שעונות על הסינון הזה."
            renderItem={(ticket) => (
              <ListRow
                key={ticket.id}
                title={ticket.title}
                badge={labelFor(TICKET_STATUS_LABELS, ticket.status)}
                badgeTone={STATUS_TONE[ticket.status]}
                line2={`נפתחה ${formatInstant(ticket.created_at)}`}
                onPress={() => router.push(`/staff/tickets/${ticket.id}`)}
              />
            )}
          />
        )}
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  topRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10 },
  search: { flexGrow: 1, flexShrink: 1 },
});
