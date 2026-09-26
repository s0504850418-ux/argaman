import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createSite, listCustomers, listSites } from '@argaman/api-client';
import type { CustomerSummary } from '@argaman/api-client';
import {
  Badge,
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
 */
export default function StaffCustomersScreen() {
  return (
    <OwnerOnly>
      <SitesList />
    </OwnerOnly>
  );
}

function isSiteStatus(value: string | undefined): value is SiteStatus {
  return value !== undefined && (SITE_STATUSES as readonly string[]).includes(value);
}

function SitesList() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ status?: string }>();
  const [status, setStatus] = useState<SiteStatus | null>(
    isSiteStatus(params.status) ? params.status : null,
  );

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

      <CreateSiteCard
        customers={customers.data ?? []}
        onCreated={(siteId) => {
          state.reload();
          customers.reload();
          router.push(`/staff/customers/${siteId}`);
        }}
      />
    </ScrollView>
  );
}

/** A customer and its first site, or one more site for an existing customer. */
function CreateSiteCard({
  customers,
  onCreated,
}: {
  customers: CustomerSummary[];
  onCreated: (siteId: string) => void;
}) {
  const { api } = useSession();
  const action = useAction();

  const [customerId, setCustomerId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [serviceArea, setServiceArea] = useState('');

  const canSubmit =
    name.trim() !== '' &&
    address.trim() !== '' &&
    (customerId !== null || customerName.trim() !== '');

  const submit = () => {
    action.run(async () => {
      const created = await createSite(api, {
        customer_id: customerId,
        customer_name: customerId === null ? optional(customerName) : null,
        legal_name: customerId === null ? optional(legalName) : null,
        name: name.trim(),
        address: address.trim(),
        service_area: optional(serviceArea),
      });
      onCreated(created.id);
    }, 'הסניף הוקם.');
  };

  return (
    <FormCard
      title="הוספת לקוח וסניף"
      description="לקוח שלא הגיע דרך ליד. בוחרים לקוח קיים או מזינים שם לקוח חדש, ומוסיפים את הסניף הראשון שלו. אותה הקמה בדיוק כמו בהמרת ליד."
      action={action}
      submitLabel="הקמה"
      onSubmit={submit}
      disabled={!canSubmit}
    >
      <Picker
        label="לקוח קיים"
        emptyLabel="לקוח חדש — לפי השם שלמטה"
        options={customers.map((customer) => ({ value: customer.id, label: customer.name }))}
        value={customerId}
        onChange={setCustomerId}
        disabled={action.busy}
      />
      {customerId === null ? (
        <>
          <Field
            label="שם הלקוח (ללקוח חדש)"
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
      ) : null}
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
