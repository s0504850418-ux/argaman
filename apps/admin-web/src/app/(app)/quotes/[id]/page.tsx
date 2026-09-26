import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { approveQuote, getQuote, recordQuoteOutcome } from '@argaman/api-client';

import {
  Badge,
  Card,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMoney } from '@/lib/format';
import {
  optionalMoneyField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { QUOTE_OUTCOME_LABELS, QUOTE_SOURCE_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One quote: the price, who sanctioned it, and what the customer said.
 *
 * The two acts are kept apart because the people are different. The office may
 * write a price that is not on the price list and may not sanction it;
 * management sanctions it and does not usually take the telephone call. That
 * separation is the reason a non-standard quote cannot be closed until an
 * approval exists, and the API refuses the attempt in so many words.
 */

function quoteHref(id: string): string {
  return `/quotes/${id}`;
}

async function approve(formData: FormData) {
  'use server';

  const id = textField(formData, 'quote_id');

  const failure = await runAction(async () => {
    await approveQuote(serverApiClient(), id, { note: optionalTextField(formData, 'note') });
  });

  revalidatePath(quoteHref(id));

  if (failure !== null) redirect(withError(quoteHref(id), failure));
  redirect(withDone(quoteHref(id)));
}

async function recordOutcome(formData: FormData) {
  'use server';

  const id = textField(formData, 'quote_id');

  const failure = await runAction(async () => {
    await recordQuoteOutcome(serverApiClient(), id, {
      outcome: textField(formData, 'outcome') === 'declined' ? 'declined' : 'accepted',
      // Left empty, the price already on the quote stands. Submitted as the
      // decimal string it was typed as.
      agreed_price: optionalMoneyField(formData, 'agreed_price'),
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(quoteHref(id));

  if (failure !== null) redirect(withError(quoteHref(id), failure));
  redirect(withDone(quoteHref(id)));
}

export default async function QuotePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const { id } = await params;
  const { error, done } = await searchParams;
  const actor = await currentActor();
  const mayApprove = hasRole(actor, ['owner_admin']);
  const mayRecord = hasRole(actor, ['owner_admin', 'office_staff']);

  try {
    const quote = await getQuote(serverApiClient(), id);

    const needsApproval = !quote.is_standard && quote.management_approved_at === null;
    const stillOpen = quote.outcome === 'pending';

    return (
      <>
        <PageHeader
          // A lead quote has no site yet: name the lead, as the list does.
          title={`הצעת מחיר · ${quote.site_name ?? quote.lead_business_name ?? 'ללא שיוך'}`}
          backHref="/quotes"
          backLabel="חזרה להצעות המחיר"
          actions={
            <StatusBadge status={quote.outcome} label={QUOTE_OUTCOME_LABELS[quote.outcome]} />
          }
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'הפעולה נרשמה.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="מקור" value={QUOTE_SOURCE_LABELS[quote.source]} />
            <Field
              label="תמחור"
              value={
                quote.is_standard ? (
                  <Badge label="לפי מחירון" tone="neutral" />
                ) : (
                  <Badge label="מחיר מיוחד" tone="warning" />
                )
              }
            />
            <Field label="הסכום שסוכם" value={formatMoney(quote.agreed_price)} />
            <Field label="אישור הנהלה" value={formatInstant(quote.management_approved_at)} />
            <Field label="נסגרה" value={formatInstant(quote.closed_at)} />
            <Field label="נפתחה" value={formatInstant(quote.created_at)} />
            {/*
              A quote belongs to a site or to a lead that is not a customer
              yet, and the link has to follow whichever it has. Reading
              `site_id` unconditionally produced `/customers/null` on every
              lead quote — a dead link on the whole pre-conversion life of a
              deal, which is the entire reason the column was made nullable.

              After conversion a lead quote carries both, and the site is the
              right destination: that is where the work and the billing live.
            */}
            {quote.site_id !== null ? (
              <Field
                label="הסניף"
                value={<RowLink href={`/customers/${quote.site_id}`} label="כרטיס הסניף" />}
              />
            ) : quote.lead_id !== null ? (
              <Field
                label="הליד"
                value={
                  <RowLink
                    href={`/crm/leads/${quote.lead_id}`}
                    label={quote.lead_business_name ?? 'כרטיס הליד'}
                  />
                }
              />
            ) : null}
          </FieldGrid>

          <p className="mt-4 text-sm whitespace-pre-wrap">{quote.description}</p>

          <p className="mt-4 text-sm text-neutral-600 dark:text-neutral-400">
            העסקה נסגרת מחוץ למערכת. אין כאן שליחה ללקוח ואין קישור אישור — רק רישום של מה שסוכם,
            ומי רשם אותו.
          </p>
        </Card>

        <Section title="פעולות">
          <div className="grid gap-3 lg:grid-cols-2">
            {mayApprove && needsApproval && stillOpen && (
              <FormCard
                title="אישור הנהלה למחיר מיוחד"
                description="המשרד רושם את המחיר; ההנהלה מאשרת אותו. בלי האישור לא ניתן לרשום את תוצאת ההצעה."
                action={approve}
              >
                <HiddenField name="quote_id" value={quote.id} />
                <TextAreaField name="note" label="הערה" rows={2} />
                <SubmitButton label="אישור המחיר" />
              </FormCard>
            )}

            {mayRecord && stillOpen && (
              <FormCard
                title="רישום תוצאת ההצעה"
                description="מה השיב הלקוח בטלפון או בוואטסאפ. הצעה שהתקבלה חייבת סכום, אחרת לא ניתן יהיה להנפיק ממנה חיוב."
                action={recordOutcome}
              >
                <HiddenField name="quote_id" value={quote.id} />
                <SelectField
                  name="outcome"
                  label="התוצאה"
                  required
                  options={[
                    { value: 'accepted', label: 'הלקוח אישר' },
                    { value: 'declined', label: 'הלקוח דחה' },
                  ]}
                />
                <TextField
                  name="agreed_price"
                  label="הסכום שסוכם"
                  defaultValue={quote.agreed_price ?? ''}
                  hint="ריק = הסכום שכבר רשום על ההצעה"
                />
                <TextAreaField name="note" label="הערה" rows={2} />
                <SubmitButton label="רישום התוצאה" />
              </FormCard>
            )}
          </div>

          {!stillOpen && (
            <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">
              תוצאת ההצעה כבר נרשמה ואינה ניתנת לשינוי. הצעה שהתקבלה תיהפך לחיוב בהרצת החיובים הבאה.
            </p>
          )}

          {stillOpen && needsApproval && !mayApprove && (
            <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">
              ההצעה ממתינה לאישור הנהלה למחיר שאינו לפי מחירון. עד שיינתן האישור לא ניתן לרשום את
              תוצאתה.
            </p>
          )}
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
