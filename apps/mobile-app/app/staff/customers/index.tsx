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
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { SITE_STATUSES, SITE_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { SiteStatus } from '@argaman/shared-types';

import { ServiceAreaPicker } from '@/components/service-area-picker';
import { FilterRow, FormCard, OwnerOnly, Picker } from '@/components/staff-ui';
import { PAGE_LIMIT, optional, orDash, useAction } from '@/lib/staff';

/**
 * Customers, seen through their sites.
 *
 * The work is organised by site — a plan, a schedule, a balance and a
 * technician all belong to a branch — so the list is of sites, each naming its
 * customer; the customer's name opens the customer card. Adding a customer who
 * never was a lead happens here, through the same set-up conversion performs
 * (`POST /sites`, DECISIONS.md section 26).
 *
 * Both ways in are buttons at the top (owner instruction, part F, 2026-09-27):
 * "לקוח חדש" opens the form for a new customer and its first site, "הוספת
 * סניף" the form for one more site of an existing customer. The customer
 * card's own "הוספת סניף" arrives here with `new=site` and the customer.
 */
export default function StaffCustomersScreen() {
  return (
    <OwnerOnly>
      <SitesList />
    </OwnerOnly>
  );
}

type NewMode = 'customer' | 'site';

function newMode(value: string | undefined): NewMode | null {
  return value === 'customer' || value === 'site' ? value : null;
}

function isSiteStatus(value: string | undefined): value is SiteStatus {
  return value !== undefined && (SITE_STATUSES as readonly string[]).includes(value);
}

function SitesList() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ status?: string; new?: string; customer_id?: string }>();
  const [status, setStatus] = useState<SiteStatus | null>(
    isSiteStatus(params.status) ? params.status : null,
  );
  const [adding, setAdding] = useState<NewMode | null>(newMode(params.new));

  const load = useCallback(
    (cursor: string | null) =>
      listSites(api, { status: status ?? undefined, cursor, limit: PAGE_LIMIT }),
    [api, status],
  );
  const state = usePagedList(load, [api, status]);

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
              state.reload();
              customers.reload();
              router.push(`/staff/customers/${siteId}`);
            }}
          />
        </>
      )}

      <FilterRow>
        <Chip label="הכול" active={status === null} onPress={() => setStatus(null)} />
        {SITE_STATUSES.map((value) => (
          <Chip
            key={value}
            label={SITE_STATUS_LABELS[value]}
            active={status === value}
            onPress={() => setStatus(value)}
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
    </ScrollView>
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
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7 },
});
