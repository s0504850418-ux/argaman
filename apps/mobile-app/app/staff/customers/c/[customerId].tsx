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
  ConfirmDialog,
  ErrorPanel,
  Field,
  Note,
  Row,
  SectionTitle,
  formatInstant,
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
 *
 * "ארכוב לקוח" and "החזרה מהארכיון" (owner instruction, round 2a item 4,
 * 2026-09-29) each ask first in the app's own window; archiving takes a
 * reason there. Nothing is deleted. The screen reads again after either, so
 * the confirmation is held above the reload.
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
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <Loaded state={state} notFound="הלקוח לא נמצא.">
      {(page) => (
        <CustomerBody page={page} reload={state.reload} notice={notice} onNotice={setNotice} />
      )}
    </Loaded>
  );
}

function CustomerBody({
  page,
  reload,
  notice,
  onNotice,
}: {
  page: CustomerPage;
  reload: () => void;
  notice: string | null;
  onNotice: (message: string | null) => void;
}) {
  const { api } = useSession();
  const router = useRouter();
  const { customer, plans } = page;
  const archived = customer.archived_at != null;

  const archiveAction = useAction();
  const [confirming, setConfirming] = useState<'archive' | 'restore' | null>(null);
  const [reason, setReason] = useState('');

  const confirmArchive = () => {
    archiveAction.run(async () => {
      const result = await updateCustomer(api, customer.id, {
        archived: true,
        archive_reason: reason.trim(),
      });
      setConfirming(null);
      onNotice(
        `הלקוח הועבר לארכיון. ${String(result.visits_cancelled ?? 0)} ביקורים עתידיים בוטלו.`,
      );
      reload();
    });
  };

  const confirmRestore = () => {
    archiveAction.run(async () => {
      const result = await updateCustomer(api, customer.id, { archived: false });
      setConfirming(null);
      onNotice(
        `הלקוח הוחזר מהארכיון. ${String(result.visits_created ?? 0)} ביקורים נוצרו מחדש לפי המסלול.`,
      );
      reload();
    });
  };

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
      <Badge
        label={archived ? 'בארכיון' : labelFor(SITE_STATUS_LABELS, customer.status)}
        {...(archived ? { tone: 'cancelled' as const } : {})}
      />
      {notice === null ? null : <Text style={styles.done}>{notice}</Text>}

      {archived ? (
        <Card>
          <Text style={styles.title}>הלקוח בארכיון</Text>
          <Row label="בארכיון מאז" value={formatInstant(customer.archived_at ?? null)} />
          <Row label="סיבה" value={orDash(customer.archived_reason)} />
          <Row label="הועבר על ידי" value={orDash(customer.archived_by_name)} />
          <Note>
            הביקורים העתידיים בוטלו והסניפים אינם מחויבים בחודש חדש. החיובים, התשלומים וההיסטוריה
            נשמרו כפי שהם.
          </Note>
          <Button
            label="החזרה מהארכיון"
            onPress={() => {
              archiveAction.clear();
              setConfirming('restore');
            }}
          />
        </Card>
      ) : null}

      {/* The set-up wizard (round 2a item 9), with this customer chosen; an archived
          customer takes no new branch until restored. */}
      {customer.archived_at != null ? null : (
        <Button
          label="הוספת סניף"
          onPress={() => router.push(`/staff/customers/new?existing=1&customer_id=${customer.id}`)}
        />
      )}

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
      {archived ? null : (
        <Button
          label="ארכוב לקוח"
          tone="danger"
          onPress={() => {
            archiveAction.clear();
            setReason('');
            setConfirming('archive');
          }}
        />
      )}

      <ConfirmDialog
        visible={confirming === 'archive'}
        title={`העברת ${customer.name} לארכיון`}
        message="הלקוח וכל הסניפים שלו יעברו לארכיון, והביקורים העתידיים שלהם יבוטלו עם הסיבה. דבר אינו נמחק: החיובים, התשלומים, הקריאות וההיסטוריה נשמרים, ואפשר להחזיר את הלקוח מהארכיון."
        confirmLabel="העברה לארכיון"
        tone="danger"
        busy={archiveAction.busy}
        confirmDisabled={reason.trim() === ''}
        onConfirm={confirmArchive}
        onCancel={() => setConfirming(null)}
      >
        <Field
          label="סיבת הארכוב"
          value={reason}
          onChangeText={setReason}
          multiline
          editable={!archiveAction.busy}
        />
        {archiveAction.error === null ? null : (
          <ErrorPanel message={archiveAction.error} reference={archiveAction.reference} />
        )}
      </ConfirmDialog>

      <ConfirmDialog
        visible={confirming === 'restore'}
        title={`החזרת ${customer.name} מהארכיון`}
        message="הלקוח והסניפים שלו יחזרו לפעילות, והביקורים ייווצרו מחדש לפי המסלול מהיום והלאה. ביקורים שבוטלו בארכוב נשארים מבוטלים."
        confirmLabel="החזרה מהארכיון"
        busy={archiveAction.busy}
        onConfirm={confirmRestore}
        onCancel={() => setConfirming(null)}
      >
        {archiveAction.error === null ? null : (
          <ErrorPanel message={archiveAction.error} reference={archiveAction.reference} />
        )}
      </ConfirmDialog>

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
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
