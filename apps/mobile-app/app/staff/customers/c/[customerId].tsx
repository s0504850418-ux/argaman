import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getCustomer, getSitePlan, updateCustomer } from '@argaman/api-client';
import type { CustomerDetail, SitePlanHistory } from '@argaman/api-client';
import { upcomingVersionLine } from '@argaman/client-core';
import {
  Badge,
  Button,
  Card,
  Field,
  Row,
  SectionTitle,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { PLAN_TYPE_LABELS, SITE_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { FormCard, Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The customer card: one customer, every site of theirs, and the way into
 * each site's card. The plan summaries are read softly: a site with no plan
 * shows a dash rather than an error.
 */
interface CustomerPage {
  customer: CustomerDetail;
  plans: (SitePlanHistory | null)[];
}

export default function StaffCustomerScreen() {
  return (
    <OwnerOnly>
      <CustomerCard />
    </OwnerOnly>
  );
}

function CustomerCard() {
  const { api } = useSession();
  const { customerId } = useLocalSearchParams<{ customerId: string }>();

  const load = useCallback(async (): Promise<CustomerPage> => {
    const customer = await getCustomer(api, customerId);
    const plans = await Promise.all(
      customer.sites.map((site) => getSitePlan(api, site.id).catch(() => null)),
    );
    return { customer, plans };
  }, [api, customerId]);
  const state = useAsync(load, [api, customerId]);

  return (
    <Loaded state={state} notFound="הלקוח לא נמצא.">
      {(page) => <CustomerBody page={page} reload={state.reload} />}
    </Loaded>
  );
}

function CustomerBody({ page, reload }: { page: CustomerPage; reload: () => void }) {
  const { api } = useSession();
  const router = useRouter();
  const { customer, plans } = page;

  const edit = useAction();
  const [name, setName] = useState(customer.name);
  const [legalName, setLegalName] = useState(customer.legal_name ?? '');
  const [notes, setNotes] = useState(customer.notes ?? '');

  const save = () => {
    edit.run(async () => {
      await updateCustomer(api, customer.id, {
        name: optional(name),
        legal_name: optional(legalName),
        notes: optional(notes),
      });
      reload();
    }, 'פרטי הלקוח נשמרו.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{customer.name}</Text>
      <Text style={styles.hint}>
        {customer.legal_name === null || customer.legal_name === customer.name
          ? `${String(customer.site_count)} סניפים`
          : `${customer.legal_name} · ${String(customer.site_count)} סניפים`}
      </Text>
      <Badge label={labelFor(SITE_STATUS_LABELS, customer.status)} />

      {/* The site form opens at the top of the customers screen, with this customer chosen. */}
      <Button
        label="הוספת סניף"
        onPress={() => router.push(`/staff/customers/new?existing=1&customer_id=${customer.id}`)}
      />

      <Card>
        <Row label="שם" value={customer.name} />
        <Row label="שם משפטי" value={orDash(customer.legal_name)} />
        <Row label="לקוח מאז" value={formatIsoDate(customer.created_at.slice(0, 10))} />
        <Row label="הערות" value={orDash(customer.notes)} />
      </Card>

      <SectionTitle>הסניפים של הלקוח</SectionTitle>
      {customer.sites.length === 0 ? (
        <Text style={styles.hint}>ללקוח זה אין סניפים עדיין.</Text>
      ) : (
        customer.sites.map((site, index) => {
          const plan = plans[index] ?? null;
          return (
            <Card key={site.id} onPress={() => router.push(`/staff/customers/${site.id}`)}>
              <Text style={styles.title}>{site.name}</Text>
              <Row label="כתובת" value={site.address} />
              <Row
                label="מסלול בתוקף"
                value={
                  plan?.current
                    ? `${labelFor(PLAN_TYPE_LABELS, plan.current.plan_type)} · ${formatMoney(plan.current.monthly_price)} לחודש`
                    : plan?.upcoming
                      ? 'אין מסלול בתוקף היום'
                      : '—'
                }
              />
              {/* The next version, decided by the server's rule — never the open-ended row. */}
              {plan?.upcoming ? (
                <Text style={styles.hint}>
                  {`${upcomingVersionLine(plan.upcoming, 'plan')} (${formatMoney(plan.upcoming.monthly_price)} לחודש)`}
                </Text>
              ) : null}
              <Row label="קריאות פתוחות" value={String(site.open_tickets)} />
              <Row
                label="הביקור הבא"
                value={site.next_visit_date === null ? '—' : formatIsoDate(site.next_visit_date)}
              />
              <Badge label={labelFor(SITE_STATUS_LABELS, site.status)} />
            </Card>
          );
        })
      )}
      <FormCard
        title="עריכת פרטי הלקוח"
        description="שדה ריק נשאר כפי שהוא. שינוי שם אינו נוגע בסניפים, במסלולים או בחיובים."
        action={edit}
        submitLabel="שמירה"
        onSubmit={save}
      >
        <Field label="שם הלקוח" value={name} onChangeText={setName} editable={!edit.busy} />
        <Field
          label="שם משפטי"
          value={legalName}
          onChangeText={setLegalName}
          editable={!edit.busy}
        />
        <Text style={styles.hint}>זה השם שיופיע על החשבונית.</Text>
        <Field
          label="הערות"
          value={notes}
          onChangeText={setNotes}
          multiline
          editable={!edit.busy}
        />
      </FormCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
