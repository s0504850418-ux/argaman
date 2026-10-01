import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { generateVisits, listCustomers, listSites } from '@argaman/api-client';
import {
  Button,
  Chip,
  ConfirmDialog,
  ClosedSelect,
  ErrorPanel,
  FilterButton,
  FilterSheet,
  ListRow,
  PagedList,
  SectionTitle,
  formatInstant,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import type { ChipTone } from '@argaman/design-tokens';
import { SITE_STATUSES, SITE_STATUS_LABELS, hebrewCount, labelFor } from '@argaman/shared-types';
import type { SiteStatus } from '@argaman/shared-types';

import { OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Customers: the customers first, and their sites as a second view.
 *
 * "לקוחות" lists the customers as compact rows (round 2c principle 8): the
 * name, how many branches, the state — never the legal name, which belongs
 * to the customer card. Each row opens the card, which shows that customer's
 * sites and carries "+ סניף": adding a branch happens in the customer's
 * context (principle 10), not from this list's top, which keeps one act —
 * "לקוח חדש", the set-up wizard (`/staff/customers/new`).
 *
 * "סניפים" (`view=sites`, or any `status`, which only the site list reads)
 * is the second view: compact site rows, one filter button for the status.
 * "בארכיון" (`view=archived`) is the third: the customers management
 * archived, each opening its card, where "החזרה מהארכיון" is. The three
 * views are the screen's one allowed tab row. Both lists are read page by
 * page, as every phone list is.
 *
 * At the end, the bulk act the web's scheduling page has: "יצירת ביקורים
 * לכל הסניפים" — the rolling six-month window, for every active site with a
 * plan in force — behind its own confirmation. Per-site generation lives on
 * the site's plan screen.
 */
export default function StaffCustomersScreen() {
  return (
    <OwnerOnly>
      <CustomersScreen />
    </OwnerOnly>
  );
}

type ListView = 'customers' | 'sites' | 'archived';

function isSiteStatus(value: string | undefined): value is SiteStatus {
  return value !== undefined && (SITE_STATUSES as readonly string[]).includes(value);
}

/** The site list for `view=sites` or any `status`; the archive for `view=archived`. */
function listView(params: { view?: string; status?: string }): ListView {
  if (params.view === 'sites' || params.status !== undefined) return 'sites';
  return params.view === 'archived' ? 'archived' : 'customers';
}

/** The row's state, in the tones the chips define. */
function statusTone(status: string): ChipTone {
  if (status === 'active') return 'done';
  if (status === 'frozen') return 'inProgress';
  return 'cancelled';
}

function CustomersScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ view?: string; status?: string }>();
  const [view, setView] = useState<ListView>(listView(params));
  // Held here rather than in the site list, so the filter survives a look at
  // the customers and back.
  const [status, setStatus] = useState<SiteStatus | null>(
    isSiteStatus(params.status) ? params.status : null,
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Button label="לקוח חדש" onPress={() => router.push('/staff/customers/new')} />

      {/* The three views — the screen's one allowed tab row. */}
      <View style={styles.tabs}>
        <Chip label="לקוחות" active={view === 'customers'} onPress={() => setView('customers')} />
        <Chip label="סניפים" active={view === 'sites'} onPress={() => setView('sites')} />
        <Chip label="בארכיון" active={view === 'archived'} onPress={() => setView('archived')} />
      </View>

      {view === 'customers' ? (
        <CustomersList />
      ) : view === 'archived' ? (
        <ArchivedList />
      ) : (
        <SitesList status={status} onStatus={setStatus} />
      )}

      <GenerateAllRow />
    </ScrollView>
  );
}

/** Every customer, page by page, as compact rows; each opens the customer card. */
function CustomersList() {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback(
    (cursor: string | null) => listCustomers(api, { cursor, limit: PAGE_LIMIT }),
    [api],
  );
  const state = usePagedList(load, [api]);

  return (
    <PagedList state={state} empty="אין לקוחות עדיין." notLoaded="הלקוחות לא נטענו.">
      {(items) =>
        // An archived customer is listed under "בארכיון", not among those served.
        items
          .filter((customer) => customer.status !== 'cancelled')
          .map((customer) => (
            <ListRow
              key={customer.id}
              title={customer.name}
              badge={labelFor(SITE_STATUS_LABELS, customer.status)}
              badgeTone={statusTone(customer.status)}
              line2={hebrewCount(customer.site_count, 'סניף אחד', 'סניפים')}
              onPress={() => router.push(`/staff/customers/c/${customer.id}`)}
            />
          ))
      }
    </PagedList>
  );
}

/** "בארכיון": the archived customers, page by page, each opening its card. */
function ArchivedList() {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback(
    (cursor: string | null) =>
      listCustomers(api, { status: 'cancelled', cursor, limit: PAGE_LIMIT }),
    [api],
  );
  const state = usePagedList(load, [api]);

  return (
    <PagedList state={state} empty="אין לקוחות בארכיון." notLoaded="הארכיון לא נטען.">
      {(items) =>
        items.map((customer) => (
          <ListRow
            key={customer.id}
            title={customer.name}
            badge="בארכיון"
            badgeTone="cancelled"
            line2={`בארכיון מאז ${formatInstant(customer.archived_at ?? null)}`}
            line3={`סיבה: ${orDash(customer.archived_reason)}`}
            onPress={() => router.push(`/staff/customers/c/${customer.id}`)}
          />
        ))
      }
    </PagedList>
  );
}

/** The sites as compact rows, with the one filter button over the status. */
function SitesList({
  status,
  onStatus,
}: {
  status: SiteStatus | null;
  onStatus: (next: SiteStatus | null) => void;
}) {
  const { api } = useSession();
  const router = useRouter();
  const [filtering, setFiltering] = useState(false);
  const [draft, setDraft] = useState<string | null>(status);

  const load = useCallback(
    (cursor: string | null) =>
      listSites(api, { status: status ?? undefined, cursor, limit: PAGE_LIMIT }),
    [api, status],
  );
  const state = usePagedList(load, [api, status]);

  return (
    <>
      <FilterButton
        activeCount={status === null ? 0 : 1}
        onPress={() => {
          setDraft(status);
          setFiltering(true);
        }}
      />
      <FilterSheet
        visible={filtering}
        activeCount={status === null ? 0 : 1}
        onApply={() => {
          onStatus(draft !== null && isSiteStatus(draft) ? draft : null);
          setFiltering(false);
        }}
        onClear={() => {
          setDraft(null);
          onStatus(null);
          setFiltering(false);
        }}
        onClose={() => setFiltering(false)}
      >
        <ClosedSelect
          label="מצב הסניף"
          value={draft}
          onChange={setDraft}
          placeholder="כל המצבים"
          options={SITE_STATUSES.map((value) => ({
            value,
            label: SITE_STATUS_LABELS[value],
          }))}
        />
      </FilterSheet>

      <PagedList
        state={state}
        empty="אין סניפים שעונים על הסינון הזה."
        notLoaded="הסניפים לא נטענו."
      >
        {(items) =>
          items.map((site) => (
            <ListRow
              key={site.id}
              dot={site.has_open_sos === true}
              title={site.name}
              badge={labelFor(SITE_STATUS_LABELS, site.status)}
              badgeTone={statusTone(site.status)}
              line2={`${site.customer_name} · ${site.address}`}
              onPress={() => router.push(`/staff/customers/${site.id}`)}
            />
          ))
        }
      </PagedList>
    </>
  );
}

/**
 * The bulk generation (DECISIONS.md §24): the rolling six-month window, for
 * every active site with a plan in force. Safe to run twice — the generator
 * is deterministic and a second run creates nothing — but it still asks
 * first, because it touches every branch at once.
 */
function GenerateAllRow() {
  const { api } = useSession();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);

  const run = () => {
    action.run(async () => {
      const result = await generateVisits(api, {});
      setConfirming(false);
      return `נוצרו ${String(result.visits_created)} ביקורים.`;
    });
  };

  return (
    <>
      <SectionTitle>עוד פעולות</SectionTitle>
      {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
      <Button
        label="יצירת ביקורים לכל הסניפים"
        tone="secondary"
        onPress={() => {
          action.clear();
          setConfirming(true);
        }}
      />
      <ConfirmDialog
        visible={confirming}
        title="יצירת ביקורים לכל הסניפים"
        message="הביקורים ייווצרו מהיום ועד 6 חודשים קדימה, לכל הסניפים הפעילים עם מסלול בתוקף. הרצה חוזרת אינה יוצרת כפילויות."
        confirmLabel="יצירת הביקורים"
        cancelLabel="חזרה לרשימה"
        busy={action.busy}
        onConfirm={run}
        onCancel={() => setConfirming(false)}
      >
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
      </ConfirmDialog>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  tabs: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
