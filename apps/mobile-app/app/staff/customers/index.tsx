import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createSite, listCustomers, listSites } from '@argaman/api-client';
import type { CustomerSummary } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Field,
  PagedList,
  Row,
  formatInstant,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { SITE_STATUSES, SITE_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { SiteStatus } from '@argaman/shared-types';

import { ServiceAreaPicker } from '@/components/service-area-picker';
import { FilterRow, FormCard, OwnerOnly, Picker } from '@/components/staff-ui';
import { PAGE_LIMIT, optional, orDash, useAction } from '@/lib/staff';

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
 * Adding a customer who never was a lead happens here, through the same
 * set-up conversion performs (`POST /sites`, DECISIONS.md section 26). Both
 * ways in are buttons at the top, above either view (owner instruction, part
 * F, 2026-09-27): "לקוח חדש" opens the form for a new customer and its first
 * site, "הוספת סניף" the form for one more site of an existing customer. The
 * customer card's own "הוספת סניף" arrives here with `new=site` and the
 * customer.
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

type NewMode = 'customer' | 'site';

type ListView = 'customers' | 'sites' | 'archived';

function newMode(value: string | undefined): NewMode | null {
  return value === 'customer' || value === 'site' ? value : null;
}

function isSiteStatus(value: string | undefined): value is SiteStatus {
  return value !== undefined && (SITE_STATUSES as readonly string[]).includes(value);
}

/** The site list for `view=sites` or any `status`; the archive for `view=archived`. */
function listView(params: { view?: string; status?: string }): ListView {
  if (params.view === 'sites' || params.status !== undefined) return 'sites';
  return params.view === 'archived' ? 'archived' : 'customers';
}

function CustomersScreen() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{
    view?: string;
    status?: string;
    new?: string;
    customer_id?: string;
  }>();
  const [view, setView] = useState<ListView>(listView(params));
  // Held here rather than in the site list, so the filter survives a look at
  // the customers and back.
  const [status, setStatus] = useState<SiteStatus | null>(
    isSiteStatus(params.status) ? params.status : null,
  );
  const [adding, setAdding] = useState<NewMode | null>(newMode(params.new));
  // Counts the sites set up here: the list on screen reads again from its
  // first page after each, as the site list's reload did.
  const [created, setCreated] = useState(0);

  const customersLoad = useCallback(
    () => listCustomers(api, { limit: PAGE_LIMIT }).then((page) => page.items),
    [api],
  );
  const customers = useAsync(customersLoad, [api]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {adding === null ? (
        <>
          <Button label="לקוח חדש" onPress={() => setAdding('customer')} />
          <Button label="הוספת סניף" onPress={() => setAdding('site')} />
        </>
      ) : (
        <>
          <Button label="ביטול" tone="secondary" onPress={() => setAdding(null)} />
          <CreateSiteCard
            key={adding}
            mode={adding}
            initialCustomerId={params.customer_id ?? null}
            customers={customers.data ?? []}
            onCreated={(siteId) => {
              setAdding(null);
              setCreated((count) => count + 1);
              customers.reload();
              router.push(`/staff/customers/${siteId}`);
            }}
          />
        </>
      )}

      <FilterRow>
        <Chip label="לקוחות" active={view === 'customers'} onPress={() => setView('customers')} />
        <Chip label="סניפים" active={view === 'sites'} onPress={() => setView('sites')} />
        <Chip label="בארכיון" active={view === 'archived'} onPress={() => setView('archived')} />
      </FilterRow>

      {view === 'customers' ? (
        <CustomersList created={created} />
      ) : view === 'archived' ? (
        <ArchivedList />
      ) : (
        <SitesList status={status} onStatus={setStatus} created={created} />
      )}
    </ScrollView>
  );
}

/** Every customer, page by page; each opens the customer card and its sites. */
function CustomersList({ created }: { created: number }) {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback(
    (cursor: string | null) => listCustomers(api, { cursor, limit: PAGE_LIMIT }),
    [api],
  );
  const state = usePagedList(load, [api, created]);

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
  created,
}: {
  status: SiteStatus | null;
  onStatus: (next: SiteStatus | null) => void;
  created: number;
}) {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback(
    (cursor: string | null) =>
      listSites(api, { status: status ?? undefined, cursor, limit: PAGE_LIMIT }),
    [api, status],
  );
  const state = usePagedList(load, [api, status, created]);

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

/**
 * A new customer and its first site (`customer`), or one more site for an
 * existing customer (`site`). One form at a time, the one the button named.
 */
function CreateSiteCard({
  mode,
  initialCustomerId,
  customers,
  onCreated,
}: {
  mode: NewMode;
  initialCustomerId: string | null;
  customers: CustomerSummary[];
  onCreated: (siteId: string) => void;
}) {
  const { api } = useSession();
  const action = useAction();

  const [customerId, setCustomerId] = useState<string | null>(
    mode === 'site' ? initialCustomerId : null,
  );
  const [customerName, setCustomerName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [serviceArea, setServiceArea] = useState('');

  const canSubmit =
    name.trim() !== '' &&
    address.trim() !== '' &&
    (mode === 'site' ? customerId !== null : customerName.trim() !== '');

  const submit = () => {
    action.run(async () => {
      const created = await createSite(api, {
        customer_id: mode === 'site' ? customerId : null,
        customer_name: mode === 'customer' ? optional(customerName) : null,
        legal_name: mode === 'customer' ? optional(legalName) : null,
        name: name.trim(),
        address: address.trim(),
        service_area: optional(serviceArea),
      });
      onCreated(created.id);
    }, 'הסניף הוקם.');
  };

  return (
    <FormCard
      title={mode === 'customer' ? 'לקוח חדש' : 'הוספת סניף'}
      description={
        mode === 'customer'
          ? 'לקוח שלא הגיע דרך ליד, והסניף הראשון שלו. אותה הקמה בדיוק כמו בהמרת ליד.'
          : 'סניף נוסף ללקוח קיים.'
      }
      action={action}
      submitLabel={mode === 'customer' ? 'הקמה' : 'הוספת הסניף'}
      onSubmit={submit}
      disabled={!canSubmit}
    >
      {mode === 'site' ? (
        <Picker
          label="לקוח"
          options={customers.map((customer) => ({ value: customer.id, label: customer.name }))}
          value={customerId}
          onChange={setCustomerId}
          disabled={action.busy}
        />
      ) : (
        <>
          <Field
            label="שם הלקוח"
            value={customerName}
            onChangeText={setCustomerName}
            editable={!action.busy}
          />
          <Field
            label="שם משפטי (לא חובה)"
            value={legalName}
            onChangeText={setLegalName}
            editable={!action.busy}
          />
          <Text style={styles.hint}>זה השם שיופיע על החשבונית.</Text>
        </>
      )}
      <Field label="שם הסניף" value={name} onChangeText={setName} editable={!action.busy} />
      <Field label="כתובת" value={address} onChangeText={setAddress} editable={!action.busy} />
      <ServiceAreaPicker value={serviceArea} onChange={setServiceArea} disabled={action.busy} />
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
