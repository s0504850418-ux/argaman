import { getCustomerPaymentTerms } from '@argaman/api-client';
import type { CustomerPaymentTerms } from '@argaman/api-client';
import { upcomingVersionLine, versionPeriodLabel, versionStatusLabel } from '@argaman/client-core';

import {
  DataTable,
  DateField,
  Field,
  FieldGrid,
  FormCard,
  HiddenField,
  Note,
  NumberField,
  Section,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { createCustomerPaymentTermsAction } from '@/lib/catalog-work-actions';
import { formatDate, formatMoney, orDash } from '@/lib/format';

/**
 * A customer's payment terms — management only (owner instruction,
 * 2026-09-27, "תנאי תשלום לפי חוזה").
 *
 * Billing method, the due-date rule, a late-fee percent (display only) and a
 * credit limit (flag only). A new version closes the one in force; a version
 * is never edited. A charge already issued keeps the terms it was issued
 * under. A customer with no version here is billed שוטף+30, exactly as
 * before this existed.
 */

function billingMethodText(
  terms: Pick<
    CustomerPaymentTerms,
    'billing_method' | 'invoice_day_of_month' | 'due_day_of_month' | 'due_days_after_charge'
  >,
): string {
  if (terms.billing_method === 'monthly') {
    return `חודשי — חיוב ליום ${String(terms.invoice_day_of_month)} בחודש, לתשלום עד ליום ${String(terms.due_day_of_month)} בחודש שאחריו`;
  }
  return `לפי קריאה — לתשלום ${String(terms.due_days_after_charge)} ימים ממועד כל חיוב`;
}

export async function PaymentTermsSection({
  customerId,
  back,
}: {
  customerId: string;
  back: string;
}) {
  const terms = await getCustomerPaymentTerms(serverApiClient(), customerId).catch(() => null);
  if (terms === null) return null;

  const current = terms.current;
  // The form starts from the latest version agreed — the one a new version
  // follows and closes — which is the upcoming one while one is scheduled.
  // Versions are newest first.
  const latest = terms.versions[0] ?? null;
  const columns: readonly Column<CustomerPaymentTerms>[] = [
    // The status is the server's, from the one rule (valid_from <= today <
    // valid_to); an open-ended version is not "today" until it has started.
    { header: 'מצב', cell: (version) => versionStatusLabel(version) },
    { header: 'תקופה', cell: (version) => versionPeriodLabel(version) },
    { header: 'צורת חיוב', cell: (version) => billingMethodText(version) },
    {
      header: 'קנס איחור',
      cell: (version) =>
        version.late_fee_percent === null ? 'ללא' : `${version.late_fee_percent}%`,
    },
    {
      header: 'מגבלת אשראי',
      cell: (version) =>
        version.credit_limit === null ? 'ללא' : formatMoney(version.credit_limit),
    },
    { header: 'נקבע על ידי', cell: (version) => orDash(version.created_by_name) },
    { header: 'סיבת שינוי', cell: (version) => orDash(version.change_reason) },
  ];

  return (
    <Section
      title="תנאי תשלום"
      description="צורת החיוב, מועד התשלום, קנס איחור (תצוגה בלבד) ומגבלת אשראי (דגל בלבד — אינה חוסמת). ללא גרסה: שוטף+30, כמו היום. להנהלה בלבד."
    >
      <FieldGrid>
        <Field
          label="צורת חיוב"
          value={current === null ? 'שוטף+30 (ברירת מחדל)' : billingMethodText(current)}
        />
        <Field
          label="קנס איחור"
          value={current?.late_fee_percent == null ? 'ללא' : `${current.late_fee_percent}%`}
        />
        <Field
          label="מגבלת אשראי"
          value={current?.credit_limit == null ? 'ללא' : formatMoney(current.credit_limit)}
        />
        <Field
          label="בתוקף מאז"
          value={current === null ? 'אין תנאי תשלום בתוקף' : formatDate(current.valid_from)}
        />
      </FieldGrid>
      {terms.upcoming !== null && (
        <div className="mt-3">
          <Note>{`${upcomingVersionLine(terms.upcoming, 'payment_terms')}.`}</Note>
        </div>
      )}

      {terms.versions.length > 0 && (
        <div className="mt-3">
          <DataTable
            columns={columns}
            rows={terms.versions}
            rowKey={(version) => version.id}
            empty="אין גרסאות."
          />
        </div>
      )}

      <div className="mt-3">
        <FormCard
          title="גרסה חדשה של תנאי התשלום"
          description="הגרסה האחרונה נסגרת ביום שהחדשה מתחילה. חיובים שכבר הופקו נשארים בתנאים שבהם הופקו."
          action={createCustomerPaymentTermsAction}
        >
          <HiddenField name="back" value={back} />
          <HiddenField name="customer_id" value={customerId} />
          <SelectField
            name="billing_method"
            label="צורת חיוב"
            defaultValue={latest?.billing_method ?? 'per_charge'}
            options={[
              { value: 'per_charge', label: 'לפי קריאה — ימי נטו מכל חיוב' },
              { value: 'monthly', label: 'חודשי — יום חיוב קבוע ויום תשלום קבוע' },
            ]}
            required
          />
          <Note>
            למילוי לפי צורת החיוב שנבחרה בלבד: חודשי דורש יום חיוב ויום תשלום; לפי קריאה דורש ימי
            נטו. שדות של הצורה הלא-רלוונטית יש להשאיר ריקים.
          </Note>
          <div className="grid gap-2 sm:grid-cols-2">
            <NumberField
              name="invoice_day_of_month"
              label="יום חיוב בחודש (1-28)"
              kind="integer"
              defaultValue={latest?.invoice_day_of_month?.toString() ?? ''}
              hint="חודשי בלבד."
            />
            <NumberField
              name="due_day_of_month"
              label="יום תשלום בחודש שלאחר החיוב (1-28)"
              kind="integer"
              defaultValue={latest?.due_day_of_month?.toString() ?? ''}
              hint="חודשי בלבד."
            />
          </div>
          <NumberField
            name="due_days_after_charge"
            label="ימי נטו מכל חיוב"
            kind="integer"
            defaultValue={latest?.due_days_after_charge?.toString() ?? ''}
            hint="לפי קריאה בלבד."
          />
          <NumberField
            name="late_fee_percent"
            label="קנס איחור (% מהסכום שאיחר)"
            kind="decimal"
            defaultValue={latest?.late_fee_percent ?? ''}
            hint="ריק = ללא קנס. תצוגה וחישוב בלבד — לא נוצר חיוב אוטומטי."
          />
          <NumberField
            name="credit_limit"
            label="מגבלת אשראי (₪)"
            kind="decimal"
            defaultValue={latest?.credit_limit ?? ''}
            hint="ריק = ללא מגבלה. חריגה מסומנת אצל הבעלים בלבד — אינה חוסמת עבודה."
          />
          <DateField name="valid_from" label="בתוקף מתאריך" required />
          <TextField name="change_reason" label="סיבת השינוי" />
          <TextAreaField name="notes" label="הערות" rows={2} />
          <SubmitButton label="שמירת גרסה חדשה" />
        </FormCard>
      </div>
    </Section>
  );
}
