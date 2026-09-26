import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { convertLead, getLead, listServiceAreas, listSites } from '@argaman/api-client';
import type { LeadDetail, SiteSummary } from '@argaman/api-client';

import {
  BlockedNotice,
  Card,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  ServiceAreaField,
  SubmitButton,
  TextField,
} from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { optionalTextField, runAction, serviceAreaField, textField, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * Turning a won lead into a customer.
 *
 * A screen of its own, and that is the design rather than an accident.
 * Conversion creates operational records that the whole rest of the system
 * then hangs off — a customer, a site, and the quotes that become billable
 * with it — so it is not a button beside four others that somebody presses by
 * reflex on the way to setting a follow-up.
 *
 * What it shows first is what the lead already knows, so the person
 * converting is correcting details rather than typing them again. The site
 * address is the one field that must be right and cannot be guessed: a lead
 * often carries a rough area rather than a street, and a site with a wrong
 * address is a technician at the wrong door.
 *
 * The customer-side account is deliberately not here. It is a Supabase Auth
 * operation with its own invitation, and doing it inside this transaction
 * would make the conversion neither atomic nor safe to retry. The details are
 * carried forward so the invitation screen is one click away with the boxes
 * already filled.
 */

function leadHref(id: string): string {
  return `/crm/leads/${id}`;
}

async function convert(formData: FormData) {
  'use server';

  const id = textField(formData, 'lead_id');
  let siteId: string | null = null;

  const failure = await runAction(async () => {
    const result = await convertLead(serverApiClient(), id, {
      customer_id: optionalTextField(formData, 'customer_id'),
      customer_name: optionalTextField(formData, 'customer_name'),
      legal_name: optionalTextField(formData, 'legal_name'),
      site_name: optionalTextField(formData, 'site_name'),
      site_address: textField(formData, 'site_address'),
      service_area: serviceAreaField(formData, 'service_area'),
      contact_full_name: optionalTextField(formData, 'contact_full_name'),
      contact_phone: optionalTextField(formData, 'contact_phone'),
      contact_email: optionalTextField(formData, 'contact_email'),
    });
    siteId = result.site_id;
  });

  revalidatePath(leadHref(id));
  revalidatePath('/customers');

  if (failure !== null) redirect(withError(`${leadHref(id)}/convert`, failure));
  // Straight to the site that now exists. The next thing anybody does with a
  // new customer is set up their plan, and that lives on the site card.
  redirect(siteId === null ? leadHref(id) : `/customers/${String(siteId)}`);
}

export default async function ConvertLeadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id } = await params;
  const { error } = await searchParams;

  const client = serverApiClient();

  let lead: LeadDetail;
  let sites: SiteSummary[] = [];
  let areas: string[] = [];

  try {
    const [detail, sitePage, areaList] = await Promise.all([
      getLead(client, id),
      listSites(client, { limit: 200 }).catch(() => null),
      listServiceAreas(client).catch(() => []),
    ]);
    lead = detail;
    sites = sitePage?.items ?? [];
    areas = areaList;
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }

  if (lead.converted_at !== null) {
    return (
      <>
        <PageHeader
          title={`המרה ללקוח · ${lead.business_name}`}
          backHref={leadHref(lead.id)}
          backLabel="חזרה לליד"
        />
        <BlockedNotice
          title="הליד הזה כבר הומר ללקוח"
          detail={`ההמרה בוצעה ב־${formatInstant(lead.converted_at)}. לחיצה חוזרת לא תיצור לקוח או סניף נוספים.`}
        />
        <Section title="הרשומות שנוצרו">
          <Card>
            <RowLink href={`/customers/${lead.converted_site_id ?? ''}`} label="כרטיס הסניף" />
          </Card>
        </Section>
      </>
    );
  }

  if (lead.stage !== 'won') {
    return (
      <>
        <PageHeader
          title={`המרה ללקוח · ${lead.business_name}`}
          backHref={leadHref(lead.id)}
          backLabel="חזרה לליד"
        />
        <BlockedNotice
          title="הליד עדיין לא נסגר בהצלחה"
          detail="המרה ללקוח אפשרית רק אחרי שהליד סומן כנסגר בהצלחה. סימון הזכייה עצמו אינו יוצר דבר — הוא רק רושם שהעסקה סוכמה."
        />
      </>
    );
  }

  /** Customers already on the books, deduplicated out of the site list. */
  const customers = [
    ...new Map(sites.map((site) => [site.customer_id, site.customer_name])).entries(),
  ];

  return (
    <>
      <PageHeader
        title={`המרה ללקוח · ${lead.business_name}`}
        backHref={leadHref(lead.id)}
        backLabel="חזרה לליד"
        description="בדקו את הפרטים לפני האישור. הפעולה יוצרת לקוח וסניף תפעוליים, והצעות מחיר שאושרו יהפכו לניתנות לחיוב."
      />

      <FormError code={error} />

      <Section title="מה שהליד יודע היום">
        <Card>
          <FieldGrid>
            <Field label="שם העסק" value={lead.business_name} />
            <Field label="איש קשר" value={lead.contact_name ?? '—'} />
            <Field label="טלפון" value={lead.phone ?? '—'} />
            <Field label="דוא״ל" value={lead.email ?? '—'} />
            <Field label="כתובת" value={lead.address ?? '—'} />
            <Field label="אזור" value={lead.service_area ?? '—'} />
          </FieldGrid>
          {lead.quotes.length === 0 ? null : (
            <p className="mt-4 text-sm text-neutral-600 dark:text-neutral-400">
              לליד הזה {String(lead.quotes.length)} הצעות מחיר. הן ישויכו לסניף שייווצר, ומה שאושר
              ייכנס להרצת החיובים הבאה.
            </p>
          )}
        </Card>
      </Section>

      <Section title="הרשומות שייווצרו">
        <FormCard
          title="אישור ההמרה"
          description="ברירת המחדל לשם הלקוח ולשם הסניף היא שם העסק שבליד. כתובת הסניף היא השדה שחייב להיות מדויק — טכנאי מגיע לפיה."
          action={convert}
        >
          <input type="hidden" name="lead_id" value={lead.id} />

          <SelectField
            name="customer_id"
            label="לקוח"
            options={[
              { value: '', label: 'יצירת לקוח חדש' },
              ...customers.map(([value, label]) => ({
                value,
                label: `סניף נוסף אצל ${label}`,
              })),
            ]}
          />
          <TextField
            name="customer_name"
            label="שם הלקוח"
            defaultValue={lead.business_name}
            hint="רלוונטי רק ליצירת לקוח חדש."
          />
          <TextField name="legal_name" label="שם משפטי" hint="זה השם שיופיע על החשבונית." />

          <TextField name="site_name" label="שם הסניף" defaultValue={lead.business_name} />
          <TextField name="site_address" label="כתובת" required defaultValue={lead.address ?? ''} />
          <ServiceAreaField name="service_area" areas={areas} current={lead.service_area} />

          <TextField
            name="contact_full_name"
            label="איש הקשר אצל הלקוח"
            defaultValue={lead.contact_name ?? ''}
            hint="נשמר להמשך. חשבון המשתמש נוצר בנפרד, במסך ההזמנה."
          />
          <TextField name="contact_phone" label="טלפון" defaultValue={lead.phone ?? ''} />
          <TextField name="contact_email" label="דוא״ל" defaultValue={lead.email ?? ''} />

          <SubmitButton label="המרה ללקוח" />
        </FormCard>
      </Section>

      <Section title="מה לא קורה כאן">
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            ההמרה אינה קובעת מסלול ואינה מייצרת ביקורים. מסלול נקבע בזרימה הייעודית שלו, עם כללי
            הגרסאות וההודעה מראש — מחיר שנקבע בטעות במסך שנבנה למשהו אחר הוא מחיר שאיש לא בחר.
          </p>
          <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
            ההמרה גם אינה יוצרת חשבון משתמש ללקוח. יצירת חשבון היא פעולה מול שירות הזהויות, עם הזמנה
            בדוא״ל, והיא נעשית ממסך משתמשי הלקוח.
          </p>
        </Card>
      </Section>
    </>
  );
}
