import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listSites, listTickets } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import { foldedLineLabel, groupTicketsForPortal } from '@argaman/client-core';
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
  formatIsoDate,
  formatLocalTime,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { TICKET_STATUS_LABELS, TICKET_STATUSES, labelFor } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;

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
  // The branch names for the headings (findings 10-11). A refusal costs the
  // names, never the list.
  const sitesLoad = useCallback(
    () =>
      listSites(api, { limit: 200 })
        .then((page) => page.items)
        .catch(() => []),
    [api],
  );
  const sites = useAsync(sitesLoad, [api]);
  const [openGroups, setOpenGroups] = useState<readonly string[]>([]);

  const siteNames = new Map((sites.data ?? []).map((site) => [site.id, site.name]));
  const multiSite = (sites.data ?? []).length > 1;
  const sections = groupTicketsForPortal(state.items, siteNames, businessDate(new Date()));

  return (
    <View style={styles.screen}>
      {/* The primary action comes first, before the filters and the list (owner instruction, part F). */}
      <Button label="פתיחת תקלה חדשה" onPress={() => router.push('/portal/tickets/new')} />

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
        <ScrollView contentContainerStyle={styles.list}>
          {/* Findings 10-11 (fix run 2026-10-01): split by branch for a
              multi-branch customer, and defects of the same upcoming visit
              fold into one "ביקור קרוב" item; opening it shows each defect
              on its own. Each defect stays its own record. */}
          {sections.length === 0 ? (
            <Empty label="אין תקלות להצגה." />
          ) : (
            sections.map((section) => (
              <View key={section.siteId} style={styles.section}>
                {multiSite ? (
                  <Text style={styles.siteHeading} accessibilityRole="header">
                    {section.siteName === '' ? 'סניף' : section.siteName}
                  </Text>
                ) : null}
                {section.upcoming.map((group) => {
                  const open = openGroups.includes(group.visitId);
                  return (
                    <View key={group.visitId} style={{ gap: 8 }}>
                      <ListRow
                        title={`ביקור קרוב · ${formatIsoDate(group.date)}${
                          group.startTime === null ? '' : ` ${formatLocalTime(group.startTime)}`
                        }`}
                        badge={open ? 'סגירת הפירוט' : 'מה כלול'}
                        line2={group.lines.map(foldedLineLabel).join(' · ')}
                        onPress={() => {
                          setOpenGroups((current) =>
                            current.includes(group.visitId)
                              ? current.filter((it) => it !== group.visitId)
                              : [...current, group.visitId],
                          );
                        }}
                      />
                      {open
                        ? group.tickets.map((ticket) => (
                            <ListRow
                              key={ticket.id}
                              title={ticket.title}
                              badge={labelFor(TICKET_STATUS_LABELS, ticket.status)}
                              line2={`נפתחה ${formatInstant(ticket.created_at)}`}
                              onPress={() => router.push(`/portal/tickets/${ticket.id}`)}
                            />
                          ))
                        : null}
                    </View>
                  );
                })}
                {section.rest.map((ticket) => (
                  <ListRow
                    key={ticket.id}
                    title={ticket.title}
                    badge={labelFor(TICKET_STATUS_LABELS, ticket.status)}
                    line2={`נפתחה ${formatInstant(ticket.created_at)}`}
                    onPress={() => router.push(`/portal/tickets/${ticket.id}`)}
                  />
                ))}
              </View>
            ))
          )}
          <LoadMore state={state} />
        </ScrollView>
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
          label="מצב התקלה"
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
  section: { gap: 8, marginBottom: 10 },
  siteHeading: {
    fontSize: T.body,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
    marginTop: 4,
  },
  screen: { flex: 1, padding: 16, gap: 10, backgroundColor: palette.base },
  list: { gap: 2, paddingBottom: 24 },
});
