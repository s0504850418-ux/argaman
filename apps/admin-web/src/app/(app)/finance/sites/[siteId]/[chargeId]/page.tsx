import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createCreditNote, getSiteCharge, recordChargePayment } from '@argaman/api-client';
import type { ChargeCreditNote, ChargePayment } from '@argaman/api-client';

import {
  Badge,
  Card,
  CheckboxField,
  DataTable,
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
  StatusBadge,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatAmount, formatDate, formatInstant, formatMoney, orDash } from '@/lib/format';
import {
  booleanField,
  moneyField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { CHARGE_STATUS_LABELS, CHARGE_TYPE_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One charge, its payment, and any credit issued against it.
 *
 * Two rules shape the whole screen. A charge is settled in full or not at all,
 * so there is one payment row at most and the amount field is prefilled with
 * the exact total the API will insist on. And a charge is never edited: a
 * mistake or a goodwill gesture becomes a credit note, which is why the second
 * form exists and why there is no third.
 *
 * The amount is a decimal string from the field to the API. Nothing on this
 * screen adds, subtracts or rounds money.
 */

function chargeHref(siteId: string, chargeId: string): string {
  return `/finance/sites/${siteId}/${chargeId}`;
}

async function pay(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');
  const chargeId = textField(formData, 'charge_id');

  const failure = await runAction(async () => {
    await recordChargePayment(serverApiClient(), chargeId, {
      amount: moneyField(formData, 'amount'),
      method: textField(formData, 'method'),
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(chargeHref(siteId, chargeId));

  if (failure !== null) redirect(withError(chargeHref(siteId, chargeId), failure));
  redirect(withDone(chargeHref(siteId, chargeId)));
}

async function credit(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');
  const chargeId = textField(formData, 'charge_id');

  const failure = await runAction(async () => {
    await createCreditNote(serverApiClient(), {
      site_id: siteId,
      related_charge_id: chargeId,
      amount: moneyField(formData, 'amount'),
      reason: textField(formData, 'reason'),
      exceeds_charge_approved: booleanField(formData, 'exceeds_charge_approved'),
    });
  });

  revalidatePath(chargeHref(siteId, chargeId));

  if (failure !== null) redirect(withError(chargeHref(siteId, chargeId), failure));
  redirect(withDone(chargeHref(siteId, chargeId)));
}

export default async function ChargePage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string; chargeId: string }>;
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const { siteId, chargeId } = await params;
  const { error, done } = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="חיוב" backHref={`/finance/sites/${siteId}`} backLabel="חזרה לחיובים" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            נתוני חיובים ותשלומים פתוחים להנהלה בלבד.
          </p>
        </Card>
      </>
    );
  }

  try {
    const charge = await getSiteCharge(serverApiClient(), siteId, chargeId);

    const paymentColumns: readonly Column<ChargePayment>[] = [
      { header: 'סכום', cell: (payment) => formatMoney(payment.amount), numeric: true },
      { header: 'אמצעי', cell: (payment) => payment.method },
      { header: 'מתי', cell: (payment) => formatInstant(payment.paid_at) },
      { header: 'הערה', cell: (payment) => orDash(payment.note) },
    ];

    const creditColumns: readonly Column<ChargeCreditNote>[] = [
      { header: 'סכום', cell: (note) => formatMoney(note.amount), numeric: true },
      { header: 'הסיבה', cell: (note) => note.reason },
      { header: 'מתי', cell: (note) => formatInstant(note.issued_at) },
    ];

    return (
      <>
        <PageHeader
          title={labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
          backHref={`/finance/sites/${siteId}`}
          backLabel="חזרה לחיובי האתר"
          actions={
            <StatusBadge status={charge.status} label={CHARGE_STATUS_LABELS[charge.status]} />
          }
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'הפעולה נרשמה.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="לפני מע״מ" value={formatMoney(charge.amount)} />
            <Field label="מע״מ" value={formatMoney(charge.vat_amount)} />
            <Field label="סה״כ לתשלום" value={formatMoney(charge.total)} />
            <Field label="תיאור" value={orDash(charge.description)} />
            <Field
              label="תקופת חיוב"
              value={
                charge.billing_period_start === null
                  ? '—'
                  : `${formatDate(charge.billing_period_start)} – ${formatDate(charge.billing_period_end)}`
              }
            />
            <Field label="הונפק" value={formatInstant(charge.created_at)} />
            <Field label="שולם" value={formatInstant(charge.paid_at)} />
            <Field label="אמצעי תשלום" value={orDash(charge.payment_method)} />
            <Field
              label="האתר"
              value={<RowLink href={`/customers/${siteId}`} label="כרטיס האתר" />}
            />
          </FieldGrid>

          <p className="mt-4 text-sm text-neutral-600 dark:text-neutral-400">
            תנאי החיוב הוקפאו ברגע ההנפקה. שינוי מסלול מאוחר יותר אינו משנה חיוב שכבר יצא.
          </p>
        </Card>

        <Section
          title="תשלום"
          description="חיוב משולם במלואו או לא משולם. לכן יש לכל היותר תשלום אחד."
        >
          <DataTable
            columns={paymentColumns}
            rows={charge.payments}
            rowKey={(payment) => payment.paid_at}
            empty="טרם נרשם תשלום לחיוב הזה."
          />
        </Section>

        <Section
          title="זיכויים כנגד החיוב"
          {...(charge.credited_total === undefined
            ? {}
            : {
                description: `סה״כ זוכה: ${formatMoney(charge.credited_total)} מתוך ${formatMoney(charge.total)}`,
              })}
        >
          {charge.credits_exceed_charge === true && (
            <p className="mb-2 rounded-md bg-red-50 p-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-300">
              <Badge label="הזיכויים גדולים מהחיוב" tone="danger" /> סך הזיכויים כנגד החיוב הזה גדול
              מהחיוב עצמו. מאז 24.09.2026 זיכוי כזה נדחה, אלא אם בעל העסק אישר את החריגה במפורש.
            </p>
          )}
          <DataTable
            columns={creditColumns}
            rows={charge.credit_notes}
            rowKey={(note) => note.issued_at}
            empty="לא הונפקו זיכויים כנגד החיוב הזה."
          />
        </Section>

        <Section title="פעולות">
          <div className="grid gap-3 lg:grid-cols-2">
            {charge.status === 'unpaid' && (
              <FormCard
                title="רישום תשלום"
                description="הסכום חייב להיות זהה לסכום הכולל של החיוב. תשלום חלקי אינו נתמך במערכת."
                action={pay}
              >
                <HiddenField name="site_id" value={siteId} />
                <HiddenField name="charge_id" value={charge.id} />
                <TextField
                  name="amount"
                  label="סכום"
                  required
                  defaultValue={formatAmount(charge.total)}
                  hint={`הסכום המדויק לתשלום: ${formatAmount(charge.total)}`}
                />
                <TextField name="method" label="אמצעי תשלום" required placeholder="העברה בנקאית" />
                <TextAreaField name="note" label="הערה" rows={2} />
                <SubmitButton label="רישום התשלום" />
              </FormCard>
            )}

            <FormCard
              title="הנפקת זיכוי"
              description="חיוב אינו נערך ואינו נמחק. טעות או מחווה ללקוח נרשמות כזיכוי, והן מקטינות את היתרה."
              action={credit}
            >
              <HiddenField name="site_id" value={siteId} />
              <HiddenField name="charge_id" value={charge.id} />
              <TextField
                name="amount"
                label="סכום הזיכוי"
                required
                hint="מספר חיובי בשקלים, למשל 250. הוא תמיד מקטין את היתרה, ואינו יכול להיות גדול מהחיוב."
              />
              <TextAreaField name="reason" label="סיבת הזיכוי" required rows={2} />
              <CheckboxField
                name="exceeds_charge_approved"
                value="1"
                label="אני, בעל העסק, מאשר זיכוי גדול מהחיוב"
              />
              <SubmitButton label="הנפקת זיכוי" />
            </FormCard>
          </div>
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
