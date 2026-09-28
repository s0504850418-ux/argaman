import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listCustomers, listSites } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  PagedList,
  Row,
  formatInstant,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { SITE_STATUSES, SITE_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { SiteStatus } from '@argaman/shared-types';

import { FilterRow, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Customers: the customers first, and their sites as a second view.
 *
 * "לקוחות" lists the customers, as on the web (owner instruction,
 * 2026-09-27, evening): each opens the customer card, which shows that
 * customer's sites. The list of sites — the work is organised by site, since
 * a plan, a schedule, a balance and a technician all belong to a branch — is
 * the second view, as it was: its status filter, its rows, and each row's way
 * to the customer card. `view=sites` opens it, and so does any `status`, which
 * only the site list reads: the owner's home links to the active sites that
 * way. Both lists are read page by page, as every phone list is
 * (tests/integration/performance-budgets.test.ts).
 *
 * Adding a customer, or one more branch of an existing one, starts from the
 * two buttons at the top and goes through the set-up wizard
 * (`/staff/customers/new`, owner instruction, round 2a item 9): customer and
 * branch, the plan it may not finish without, and the regular technician.
 * The form that made a customer with no plan is gone.
 *
 * "בארכיון" (`view=archived`) is the third view (owner instruction, round 2a
 * item 4, 2026-09-29): the customers management archived, with when and why;
 * each opens its card, where "החזרה מהארכיון" is. The customer view leaves
 * them out, so it lists the customers being served.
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
      <Button label="הוספת סניף" onPress={() => router.push('/staff/customers/new?existing=1')} />

      <FilterRow>
        <Chip label="לקוחות" active={view === 'customers'} onPress={() => setView('customers')} />
        <Chip label="סניפים" active={view === 'sites'} onPress={() => setView('sites')} />
        <Chip label="בארכיון" active={view === 'archived'} onPress={() => setView('archived')} />
      </FilterRow>

      {view === 'customers' ? (
        <CustomersList />
      ) : view === 'archived' ? (
        <ArchivedList />
      ) : (
        <SitesList status={status} onStatus={setStatus} />
      )}
    </ScrollView>
  );
}

/** Every customer, page by page; each opens the customer card and its sites. */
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
            <Card
              key={customer.id}
              onPress={() => router.push(`/staff/customers/c/${customer.id}`)}
            >
              <Text style={styles.title}>{customer.name}</Text>
              <Row label="שם משפטי" value={orDash(customer.legal_name)} />
              <Row label="סניפים" value={String(customer.site_count)} />
              <Badge label={labelFor(SITE_STATUS_LABELS, customer.status)} />
            </Card>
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
          <Card key={customer.id} onPress={() => router.push(`/staff/customers/c/${customer.id}`)}>
            <Text style={styles.title}>{customer.name}</Text>
            <Row label="סניפים" value={String(customer.site_count)} />
            <Row label="בארכיון מאז" value={formatInstant(customer.archived_at ?? null)} />
            <Row label="סיבה" value={orDash(customer.archived_reason)} />
            <Row label="הועבר על ידי" value={orDash(customer.archived_by_name)} />
            <Badge label="בארכיון" tone="cancelled" />
          </Card>
        ))
      }
    </PagedList>
  );
}

/** The sites, by status, as the screen listed them before it listed customers. */
function SitesList({
  status,
  onStatus,
}: {
  status: SiteStatus | null;
  onStatus: (next: SiteStatus | null) => void;
}) {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback(
    (cursor: string | null) =>
      listSites(api, { status: status ?? undefined, cursor, limit: PAGE_LIMIT }),
    [api, status],
  );
  const state = usePagedList(load, [api, status]);

  return (
    <>
      <FilterRow>
        <Chip label="הכול" active={status === null} onPress={() => onStatus(null)} />
        {SITE_STATUSES.map((value) => (
          <Chip
            key={value}
            label={SITE_STATUS_LABELS[value]}
            active={status === value}
            onPress={() => onStatus(value)}
          />
        ))}
      </FilterRow>

      <PagedList
        state={state}
        empty="אין סניפים שעונים על הסינון הזה."
        notLoaded="הסניפים לא נטענו."
      >
        {(items) =>
          items.map((site) => (
            <Card key={site.id} onPress={() => router.push(`/staff/customers/${site.id}`)}>
              <Text style={styles.title}>{site.name}</Text>
              <Row label="לקוח" value={site.customer_name} />
              <Row label="כתובת" value={site.address} />
              <Row label="אזור שירות" value={orDash(site.service_area)} />
              <Badge label={labelFor(SITE_STATUS_LABELS, site.status)} />
              <Chip
                label="כרטיס הלקוח"
                active={false}
                role="button"
                onPress={() => router.push(`/staff/customers/c/${site.customer_id}`)}
              />
            </Card>
          ))
        }
      </PagedList>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
});
