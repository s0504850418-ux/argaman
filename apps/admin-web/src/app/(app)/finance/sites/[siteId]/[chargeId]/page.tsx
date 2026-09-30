import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createCreditNote, getSiteCharge, recordChargePayment } from '@argaman/api-client';
import type { ChargeCreditNote, ChargePayment } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import { isChargeOverdue } from '@argaman/client-core';
import { PAYMENT_METHOD_OPTIONS, paymentMethodLabel } from '@argaman/shared-types';

import { NavRow, NavRows } from '@/components/entity-ui';
import {
  Badge,
  CancelLink,
  Card,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  NumberField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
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
 * step exists and why there is no third.
 *
 * Round 2c: the two money acts are navigation rows that open as query-param
 * second steps — reading a charge never puts a live money form on the page.
 * The payment method is entered from the closed Hebrew list
 * (PAYMENT_METHOD_OPTIONS); "אחר" opens a text detail. What is submitted stays
 * one plain string, so nothing changes for the server or the column.
 *
 * The amount is a decimal string from the field to the API. Nothing on this
 * screen adds, subtracts or rounds money.
 */

function chargeHref(siteId: string, chargeId: string): string {
  return `/finance/sites/${siteId}/${chargeId}`;
}

/**
 * The convention every payment-method form on the web follows from round 2c:
 * `method_choice` is one of the closed options, and `method_other` carries the
 * wording when "אחר" was chosen. What leaves here is one plain string.
 */
function paymentMethodField(formData: FormData): string {
  const choice = textField(formData, 'method_choice');
  if (choice !== 'אחר') return choice;
  return optionalTextField(formData, 'method_other') ?? 'אחר';
}

async function pay(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');
  const chargeId = textField(formData, 'charge_id');

  const failure = await runAction(async () => {
    await recordChargePayment(serverApiClient(), chargeId, {
      amount: moneyField(formData, 'amount'),
      method: paymentMethodField(formData),
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(chargeHref(siteId, chargeId));

  // A refusal reopens the step, so the reason is read beside the form.
  if (failure !== null) redirect(withError(`${chargeHref(siteId, chargeId)}?step=pay`, failure));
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
    });
  });

  revalidatePath(chargeHref(siteId, chargeId));

  if (failure !== null) {
    redirect(withError(`${chargeHref(siteId, chargeId)}?step=credit`, failure));
  }
  redirect(withDone(chargeHref(siteId, chargeId)));
}

export default async function ChargePage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string; chargeId: string }>;
  searchParams: Promise<{ error?: string; done?: string; step?: string }>;
}) {
  const { siteId, chargeId } = await params;
  const { error, done, step } = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="חיוב" backHref={`/finance/sites/${siteId}`} backLabel="חזרה לחיובים" />
        <Card>
          <p className="text-sm text-muted">נתוני חיובים ותשלומים פתוחים להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  try {
    const charge = await getSiteCharge(serverApiClient(), siteId, chargeId);
    const here = chargeHref(siteId, charge.id);

    const paymentColumns: readonly Column<ChargePayment>[] = [
      { header: 'סכום', cell: (payment) => formatMoney(payment.amount), numeric: true },
      { header: 'אמצעי', cell: (payment) => paymentMethodLabel(payment.method) },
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
          backLabel="חזרה לחיובי הסניף"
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
            {/* Round 2d part 3, item ד: the due date, tagged when it passed. */}
            <Field
              label="מועד לתשלום"
              value={
                charge.due_date == null ? (
                  '—'
                ) : (
                  <span className="inline-flex items-center gap-2">
                    {formatDate(charge.due_date)}
                    {isChargeOverdue(charge, businessDate(new Date())) && (
                      <Badge label="באיחור" tone="danger" />
                    )}
                  </span>
                )
              }
            />
            <Field label="שולם" value={formatInstant(charge.paid_at)} />
            <Field label="אמצעי תשלום" value={paymentMethodLabel(charge.payment_method)} />
            <Field
              label="הסניף"
              value={<RowLink href={`/customers/${siteId}`} label="כרטיס הסניף" />}
            />
          </FieldGrid>

          <p className="mt-4 text-sm text-muted">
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
            <p className="mb-2 rounded-md bg-err-bg p-2 text-sm text-err-text">
              <Badge label="הזיכויים גדולים מהחיוב" tone="danger" /> סך הזיכויים כנגד החיוב הזה גדול
              מהחיוב עצמו. מאז 24.09.2026 זיכוי כזה נדחה תמיד. הזיכוי הזה נשמר כמקרה בדיקה ואינו
              נמחק.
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
          {step !== 'pay' && step !== 'credit' && (
            <NavRows>
              {charge.status === 'unpaid' && (
                <NavRow
                  href={`${here}?step=pay`}
                  title="רישום תשלום"
                  explanation="תשלום מלא בלבד, בסכום הכולל של החיוב. אמצעי התשלום נבחר מרשימה."
                />
              )}
              <NavRow
                href={`${here}?step=credit`}
                title="הנפקת זיכוי"
                explanation="חיוב אינו נערך ואינו נמחק. טעות או מחווה ללקוח נרשמות כזיכוי שמקטין את היתרה."
              />
            </NavRows>
          )}

          {step === 'pay' && charge.status === 'unpaid' && (
            <FormCard
              title="רישום תשלום"
              description="הסכום חייב להיות זהה לסכום הכולל של החיוב. תשלום חלקי אינו נתמך במערכת."
              action={pay}
            >
              <HiddenField name="site_id" value={siteId} />
              <HiddenField name="charge_id" value={charge.id} />
              <NumberField
                name="amount"
                label="סכום"
                kind="decimal"
                required
                defaultValue={formatAmount(charge.total)}
                hint={`הסכום המדויק לתשלום: ${formatAmount(charge.total)}`}
              />
              <SelectField
                name="method_choice"
                label="אמצעי תשלום"
                required
                defaultValue={PAYMENT_METHOD_OPTIONS[0]}
                options={PAYMENT_METHOD_OPTIONS.map((option) => ({
                  value: option,
                  label: option,
                }))}
              />
              <TextField
                name="method_other"
                label="פירוט האמצעי"
                hint='רק כשנבחר "אחר" — מה שנכתב כאן יירשם כאמצעי התשלום.'
              />
              <TextAreaField name="note" label="הערה" rows={2} />
              <SubmitButton label="רישום התשלום" />
              <CancelLink href={here} />
            </FormCard>
          )}

          {step === 'credit' && (
            <FormCard
              title="הנפקת זיכוי"
              description="חיוב אינו נערך ואינו נמחק. טעות או מחווה ללקוח נרשמות כזיכוי, והן מקטינות את היתרה."
              action={credit}
            >
              <HiddenField name="site_id" value={siteId} />
              <HiddenField name="charge_id" value={charge.id} />
              <NumberField
                name="amount"
                label="סכום הזיכוי"
                kind="decimal"
                required
                hint="מספר חיובי בשקלים, למשל 250. מקטין את היתרה; לא יותר ממה שנשאר מהחיוב (כולל מע״מ), ולא יותר מהיתרה הפתוחה של הלקוח."
              />
              <TextAreaField name="reason" label="סיבת הזיכוי" required rows={2} />
              <SubmitButton label="הנפקת זיכוי" />
              <CancelLink href={here} />
            </FormCard>
          )}
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
