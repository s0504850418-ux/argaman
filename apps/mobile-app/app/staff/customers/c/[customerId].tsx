import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getCustomer, getSite, updateCustomer } from '@argaman/api-client';
import { OWNER_CONTACT_LABEL, contactToShow } from '@argaman/client-core';
import type { CustomerDetail, SiteSummary } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  Card,
  ConfirmDialog,
  ErrorPanel,
  FactsCard,
  Field,
  ListRow,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatIsoDate,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { SITE_STATUS_LABELS, hebrewCount, labelFor } from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The customer card, in the entity-screen template (round 2b item 10א,
 * reshaped round 2c item 2): one customer, one card of facts, and the sites
 * as compact rows — each the way into its own card. "+ סניף" sits beside the
 * title; there is no other primary act here.
 *
 * A customer with ONE site is flattened (principle 9): no list of one — the
 * customer's details stay, and beneath them the branch's own facts card with
 * "תקלה חדשה" and "הביקורים של הסניף", so the everyday acts are one tap
 * from the name. From the second site on, the screen becomes the site list.
 *
 * "העברה לארכיון" (the round's word — nothing is ever deleted) takes its
 * reason in a sheet and is the last, red row; "החזרה מהארכיון" stays on the
 * archived notice with its own confirmation. The screen reads again after
 * either, so the confirmation is held above the reload.
 */
interface CustomerPage {
  customer: CustomerDetail;
  /** The one branch's full card, read only when there is exactly one. */
  onlySite: SiteSummary | null;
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
    // The flattening reads the one branch's card; a refused read costs the
    // embedded facts, never the customer.
    const only = customer.sites.length === 1 ? customer.sites[0] : undefined;
    const onlySite = only === undefined ? null : await getSite(api, only.id).catch(() => null);
    return { customer, onlySite };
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

type Sheet = 'edit' | 'archive' | null;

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
  const { customer, onlySite } = page;
  const archived = customer.archived_at != null;

  const archiveAction = useAction();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [restoring, setRestoring] = useState(false);
  const [reason, setReason] = useState('');

  const confirmArchive = () => {
    archiveAction.run(async () => {
      const result = await updateCustomer(api, customer.id, {
        archived: true,
        archive_reason: reason.trim(),
      });
      setSheet(null);
      onNotice(
        `הלקוח הועבר לארכיון. ${String(result.visits_cancelled ?? 0)} ביקורים עתידיים בוטלו.`,
      );
      reload();
    });
  };

  const confirmRestore = () => {
    archiveAction.run(async () => {
      const result = await updateCustomer(api, customer.id, { archived: false });
      setRestoring(false);
      onNotice(
        `הלקוח הוחזר מהארכיון. ${String(result.visits_created ?? 0)} ביקורים נוצרו מחדש לפי המסלול.`,
      );
      reload();
    });
  };

  const edit = useAction();
  const [name, setName] = useState(customer.name);
  const [legalName, setLegalName] = useState(customer.legal_name ?? '');
  const [ownerName, setOwnerName] = useState(customer.owner_contact_name ?? '');
  const [ownerPhone, setOwnerPhone] = useState(customer.owner_contact_phone ?? '');
  const [notes, setNotes] = useState(customer.notes ?? '');

  const save = () => {
    edit.run(async () => {
      await updateCustomer(api, customer.id, {
        name: optional(name),
        legal_name: optional(legalName),
        owner_contact_name: optional(ownerName),
        owner_contact_phone: optional(ownerPhone),
        notes: optional(notes),
      });
      setSheet(null);
      reload();
    }, 'פרטי הלקוח נשמרו.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {/* 1. What it is — with "+ סניף" beside the title, the one way a
          customer grows (the set-up wizard, round 2a item 9); an archived
          customer takes no new branch until restored. */}
      <View style={styles.titleRow}>
        <Text style={styles.heading}>{customer.name}</Text>
        {archived ? null : (
          <Button
            label="+ סניף"
            size="sm"
            tone="secondary"
            onPress={() =>
              router.push(`/staff/customers/new?existing=1&customer_id=${customer.id}`)
            }
          />
        )}
      </View>
      <Badge
        label={archived ? 'בארכיון' : labelFor(SITE_STATUS_LABELS, customer.status)}
        {...(archived ? { tone: 'cancelled' as const } : {})}
      />
      <Text style={styles.hint}>{hebrewCount(customer.site_count, 'סניף אחד', 'סניפים')}</Text>
      {notice === null ? null : <Text style={styles.done}>{notice}</Text>}
      {edit.done === null ? null : <Text style={styles.done}>{edit.done}</Text>}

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
              setRestoring(true);
            }}
          />
        </Card>
      ) : null}

      {/* 2. One card of facts — the customer's details, whatever the
          number of branches. */}
      <FactsCard>
        <Row label="שם" value={customer.name} />
        <Row label="שם משפטי" value={orDash(customer.legal_name)} />
        <Row label="בעל העסק" value={orDash(customer.owner_contact_name)} />
        <Row
          label="טלפון בעל העסק"
          value={<PhoneLink phone={customer.owner_contact_phone ?? null} />}
        />
        <Row label="לקוח מאז" value={formatIsoDate(customer.created_at.slice(0, 10))} />
        <Row label="הערות" value={orDash(customer.notes)} />
      </FactsCard>

      {/* 3. The central content: one branch embedded, or the site list. */}
      {customer.sites.length === 1 ? (
        <OnlySiteSection
          summary={customer.sites[0] ?? null}
          site={onlySite}
          onOpen={(siteId) => router.push(`/staff/customers/${siteId}`)}
          onNewTicket={(siteId) => router.push(`/staff/tickets/new?site_id=${siteId}`)}
          onVisits={(siteId) => router.push(`/staff/visits?site_id=${siteId}`)}
        />
      ) : (
        <>
          <SectionTitle>הסניפים של הלקוח</SectionTitle>
          {customer.sites.length === 0 ? (
            <Text style={styles.hint}>ללקוח זה אין סניפים עדיין.</Text>
          ) : (
            customer.sites.map((site) => (
              <ListRow
                key={site.id}
                title={site.name}
                dot={site.has_open_sos === true}
                badge={labelFor(SITE_STATUS_LABELS, site.status)}
                line2={site.address}
                line3={`${String(site.open_tickets)} תקלות פתוחות · הביקור הבא ${
                  site.next_visit_date === null ? '—' : formatIsoDate(site.next_visit_date)
                }`}
                onPress={() => router.push(`/staff/customers/${site.id}`)}
              />
            ))
          )}
        </>
      )}

      {/* 5. The changes: rows, each opening one sheet. Danger last. */}
      <SectionTitle>עוד פעולות</SectionTitle>
      <ActionRow
        title="עריכת פרטי הלקוח"
        explanation="שם, שם משפטי והערות · שדה ריק נשאר כפי שהוא"
        onPress={() => {
          edit.clear();
          setSheet('edit');
        }}
      />
      {archived ? null : (
        <ActionRow
          title="העברה לארכיון"
          explanation="הרשומה וההיסטוריה נשמרות · סיבה חובה"
          danger
          onPress={() => {
            archiveAction.clear();
            setReason('');
            setSheet('archive');
          }}
        />
      )}

      <BottomSheet
        visible={sheet === 'archive'}
        title={`העברת ${customer.name} לארכיון`}
        explanation="הלקוח וסניפיו עוברים לארכיון והביקורים העתידיים מבוטלים עם הסיבה; דבר אינו נמחק, ואפשר להחזיר מהארכיון."
        tone="danger"
        submitLabel="העברה לארכיון"
        cancelLabel="חזרה לכרטיס"
        busy={archiveAction.busy}
        submitDisabled={reason.trim() === ''}
        onSubmit={confirmArchive}
        onClose={() => setSheet(null)}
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
      </BottomSheet>

      <ConfirmDialog
        visible={restoring}
        title={`החזרת ${customer.name} מהארכיון`}
        message="הלקוח והסניפים שלו יחזרו לפעילות, והביקורים ייווצרו מחדש לפי המסלול מהיום והלאה. ביקורים שבוטלו בארכוב נשארים מבוטלים."
        confirmLabel="החזרה מהארכיון"
        busy={archiveAction.busy}
        onConfirm={confirmRestore}
        onCancel={() => setRestoring(false)}
      >
        {archiveAction.error === null ? null : (
          <ErrorPanel message={archiveAction.error} reference={archiveAction.reference} />
        )}
      </ConfirmDialog>

      <BottomSheet
        visible={sheet === 'edit'}
        title="עריכת פרטי הלקוח"
        explanation="שדה ריק נשאר כפי שהוא. שינוי שם אינו נוגע בסניפים, במסלולים או בחיובים."
        submitLabel="שמירת הפרטים"
        cancelLabel="חזרה לכרטיס"
        busy={edit.busy}
        onSubmit={save}
        onClose={() => setSheet(null)}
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
          label="בעל העסק — שם"
          value={ownerName}
          onChangeText={setOwnerName}
          editable={!edit.busy}
        />
        <Field
          label="טלפון בעל העסק"
          value={ownerPhone}
          onChangeText={setOwnerPhone}
          editable={!edit.busy}
        />
        <Field
          label="הערות"
          value={notes}
          onChangeText={setNotes}
          multiline
          editable={!edit.busy}
        />
        {edit.error === null ? null : (
          <ErrorPanel message={edit.error} reference={edit.reference} />
        )}
      </BottomSheet>
    </ScrollView>
  );
}

/**
 * The one branch, embedded (principle 9): its facts card — pressing it opens
 * the full site card — and the branch's everyday ways in. The customer's
 * own details stay above; nothing of them disappears in the flattening.
 */
function OnlySiteSection({
  summary,
  site,
  onOpen,
  onNewTicket,
  onVisits,
}: {
  summary: CustomerDetail['sites'][number] | null;
  site: SiteSummary | null;
  onOpen: (siteId: string) => void;
  onNewTicket: (siteId: string) => void;
  onVisits: (siteId: string) => void;
}) {
  if (summary === null) return null;
  const siteId = summary.id;

  return (
    <>
      <SectionTitle>{`הסניף · ${summary.name}`}</SectionTitle>
      {site === null ? (
        <ListRow
          title={summary.name}
          dot={summary.has_open_sos === true}
          badge={labelFor(SITE_STATUS_LABELS, summary.status)}
          line2={summary.address}
          onPress={() => onOpen(siteId)}
        />
      ) : (
        <FactsCard onPress={() => onOpen(siteId)}>
          <Row label="כתובת" value={site.address} />
          <Row label="אזור שירות" value={orDash(site.service_area)} />
          {contactToShow(site)?.isOwner === true ? (
            <>
              <Row label={OWNER_CONTACT_LABEL} value={orDash(site.owner_contact_name)} />
              <Row
                label={`טלפון ${OWNER_CONTACT_LABEL}`}
                value={<PhoneLink phone={site.owner_contact_phone ?? null} />}
              />
            </>
          ) : (
            <>
              <Row label="איש קשר בסניף" value={orDash(site.contact_name)} />
              <Row
                label="טלפון איש הקשר"
                value={<PhoneLink phone={site.contact_phone ?? null} />}
              />
            </>
          )}
          <Row label="טכנאי קבוע" value={site.default_technician_name ?? 'לא נקבע'} />
        </FactsCard>
      )}
      <ActionRow
        title="תקלה חדשה"
        explanation="פתיחת תקלה לסניף הזה"
        onPress={() => onNewTicket(siteId)}
      />
      <ActionRow
        title="הביקורים של הסניף"
        explanation="לוח הביקורים, מסונן לסניף הזה"
        onPress={() => onVisits(siteId)}
      />
      <ActionRow
        title="כרטיס הסניף"
        explanation="המסלול, ההערות, הכספים וכל שאר הפרטים"
        onPress={() => onOpen(siteId)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  titleRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  heading: {
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    textAlign: 'right',
    flexShrink: 1,
  },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
