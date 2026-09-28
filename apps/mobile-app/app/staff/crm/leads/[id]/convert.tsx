import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { convertLead, getLead } from '@argaman/api-client';
import type { LeadDetail, SiteSummary } from '@argaman/api-client';
import {
  Button,
  Card,
  Field,
  Row,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { ServiceAreaPicker } from '@/components/service-area-picker';
import { FormCard, Heading, Loaded, OwnerOnly, Picker } from '@/components/staff-ui';
import { optional, useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Turning a won lead into a customer — the web's `/crm/leads/[id]/convert`
 * on the owner's phone (DECISIONS.md section 18).
 *
 * A screen of its own, and that is the design rather than an accident.
 * Conversion creates operational records that the whole rest of the system
 * then hangs off — a customer, a site, and the quotes that become billable
 * with it (section 6) — so it is not a chip beside four others that somebody
 * taps by reflex on the way to setting a follow-up. Winning created nothing;
 * this does, once, and calling it twice returns the same records (section 5).
 *
 * What it shows first is what the lead already knows, so the person
 * converting is correcting details rather than typing them again. The site
 * address is the one field that must be right and cannot be guessed: a lead
 * often carries a rough area rather than a street, and a site with a wrong
 * address is a technician at the wrong door.
 *
 * The customer-side account is deliberately not here. It is a Supabase Auth
 * operation with its own invitation, and doing it inside this transaction
 * would make the conversion neither atomic nor safe to retry.
 */
export default function ConvertLeadScreen() {
  return (
    <OwnerOnly>
      <ConvertLoader />
    </OwnerOnly>
  );
}

function ConvertLoader() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const load = useCallback(() => getLead(api, id), [api, id]);
  const state = useAsync(load, [api, id]);
  // Customers already on the books, for "one more branch". A refused site
  // list leaves the picker empty; the conversion itself does not depend on it.
  const sites = useSites(api);

  return (
    <Loaded state={state} notFound="הליד לא נמצא.">
      {(lead) => <ConvertBody lead={lead} sites={sites.data ?? []} />}
    </Loaded>
  );
}

/** The web's `BlockedNotice`: a title and the reason this screen stops here. */
function Blocked({ title, detail }: { title: string; detail: string }) {
  return (
    <Card>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.hint}>{detail}</Text>
    </Card>
  );
}

function ConvertBody({ lead, sites }: { lead: LeadDetail; sites: SiteSummary[] }) {
  const router = useRouter();
  const back = (
    <Button
      label="חזרה לליד"
      tone="secondary"
      onPress={() => router.push(`/staff/crm/leads/${lead.id}`)}
    />
  );

  if (lead.converted_at !== null) {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.heading}>המרה ללקוח · {lead.business_name}</Text>
        <Blocked
          title="הליד הזה כבר הומר ללקוח"
          detail={`ההמרה בוצעה ב־${formatInstant(lead.converted_at)}. לחיצה חוזרת לא תיצור לקוח או סניף נוספים.`}
        />
        <Heading title="הרשומות שנוצרו" />
        <Button
          label="כרטיס הסניף"
          onPress={() => router.push(`/staff/customers/${lead.converted_site_id ?? ''}`)}
        />
        {back}
      </ScrollView>
    );
  }

  if (lead.stage !== 'won') {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.heading}>המרה ללקוח · {lead.business_name}</Text>
        <Blocked
          title="הליד עדיין לא נסגר בהצלחה"
          detail="המרה ללקוח אפשרית רק אחרי שהליד סומן כנסגר בהצלחה. סימון הזכייה עצמו אינו יוצר דבר — הוא רק רושם שהעסקה סוכמה."
        />
        {back}
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>המרה ללקוח · {lead.business_name}</Text>
      <Text style={styles.hint}>
        בדקו את הפרטים לפני האישור. הפעולה יוצרת לקוח וסניף תפעוליים, והצעות מחיר שאושרו יהפכו
        לניתנות לחיוב.
      </Text>

      <Heading title="מה שהליד יודע היום" />
      <Card>
        <Row label="שם העסק" value={lead.business_name} />
        <Row label="איש קשר" value={lead.contact_name ?? '—'} />
        <Row label="טלפון" value={lead.phone ?? '—'} />
        <Row label="דוא״ל" value={lead.email ?? '—'} />
        <Row label="כתובת" value={lead.address ?? '—'} />
        <Row label="אזור" value={lead.service_area ?? '—'} />
        {lead.quotes.length === 0 ? null : (
          <Text style={styles.hint}>
            לליד הזה {String(lead.quotes.length)} הצעות מחיר. הן ישויכו לסניף שייווצר, ומה שאושר
            ייכנס להרצת החיובים הבאה.
          </Text>
        )}
      </Card>

      <Heading title="הרשומות שייווצרו" />
      <ConvertForm lead={lead} sites={sites} />

      <Heading title="מה לא קורה כאן" />
      <Card>
        <Text style={styles.hint}>
          ההמרה אינה קובעת מסלול ואינה מייצרת ביקורים. מסלול נקבע בזרימה הייעודית שלו, עם כללי
          הגרסאות וההודעה מראש — מחיר שנקבע בטעות במסך שנבנה למשהו אחר הוא מחיר שאיש לא בחר.
        </Text>
        <Text style={styles.hint}>
          ההמרה גם אינה יוצרת חשבון משתמש ללקוח. יצירת חשבון היא פעולה מול שירות הזהויות, עם הזמנה
          בדוא״ל, והיא נעשית ממסך משתמשי הלקוח.
        </Text>
      </Card>

      {back}
    </ScrollView>
  );
}

function ConvertForm({ lead, sites }: { lead: LeadDetail; sites: SiteSummary[] }) {
  const { api } = useSession();
  const router = useRouter();
  const action = useAction();

  const [customerId, setCustomerId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState(lead.business_name);
  const [legalName, setLegalName] = useState('');
  const [siteName, setSiteName] = useState(lead.business_name);
  const [siteAddress, setSiteAddress] = useState(lead.address ?? '');
  const [serviceArea, setServiceArea] = useState(lead.service_area ?? '');
  const [contactName, setContactName] = useState(lead.contact_name ?? '');
  const [contactPhone, setContactPhone] = useState(lead.phone ?? '');
  const [contactEmail, setContactEmail] = useState(lead.email ?? '');

  /** Customers already on the books, deduplicated out of the site list. */
  const customers = [
    ...new Map(sites.map((site) => [site.customer_id, site.customer_name])).entries(),
  ];

  const submit = () => {
    action.run(async () => {
      const result = await convertLead(api, lead.id, {
        customer_id: customerId,
        customer_name: optional(customerName),
        legal_name: optional(legalName),
        site_name: optional(siteName),
        site_address: siteAddress.trim(),
        service_area: optional(serviceArea),
        contact_full_name: optional(contactName),
        contact_phone: optional(contactPhone),
        contact_email: optional(contactEmail),
      });
      // Straight to the site that now exists. The next thing anybody does
      // with a new customer is set up their plan, and that lives on the site
      // card.
      if (result.site_id === null) router.replace(`/staff/crm/leads/${lead.id}`);
      else router.replace(`/staff/customers/${result.site_id}`);
    }, 'ההמרה בוצעה.');
  };

  return (
    <FormCard
      title="אישור ההמרה"
      description="ברירת המחדל לשם הלקוח ולשם הסניף היא שם העסק שבליד. כתובת הסניף היא השדה שחייב להיות מדויק — טכנאי מגיע לפיה."
      action={action}
      submitLabel="המרה ללקוח"
      onSubmit={submit}
      disabled={siteAddress.trim() === ''}
    >
      <Picker
        label="לקוח"
        emptyLabel="יצירת לקוח חדש"
        options={customers.map(([value, label]) => ({ value, label: `סניף נוסף אצל ${label}` }))}
        value={customerId}
        onChange={setCustomerId}
        disabled={action.busy}
      />
      <Field
        label="שם הלקוח (רלוונטי רק ליצירת לקוח חדש)"
        value={customerName}
        onChangeText={setCustomerName}
        editable={!action.busy}
      />
      <Field
        label="שם משפטי"
        value={legalName}
        onChangeText={setLegalName}
        editable={!action.busy}
      />
      <Text style={styles.hint}>זה השם שיופיע על החשבונית.</Text>
      <Field label="שם הסניף" value={siteName} onChangeText={setSiteName} editable={!action.busy} />
      <Field
        label="כתובת"
        value={siteAddress}
        onChangeText={setSiteAddress}
        editable={!action.busy}
      />
      <ServiceAreaPicker value={serviceArea} onChange={setServiceArea} disabled={action.busy} />
      <Field
        label="איש הקשר אצל הלקוח (נשמר להמשך. חשבון המשתמש נוצר בנפרד, במסך ההזמנה.)"
        value={contactName}
        onChangeText={setContactName}
        editable={!action.busy}
      />
      <Field
        label="טלפון"
        value={contactPhone}
        onChangeText={setContactPhone}
        editable={!action.busy}
      />
      <Field
        label="דוא״ל"
        value={contactEmail}
        onChangeText={setContactEmail}
        keyboardType="email-address"
        editable={!action.busy}
      />
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
