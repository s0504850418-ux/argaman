import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createHourCostOverride, getTechnicianHourCost } from '@argaman/api-client';
import type { HourCostOverride, TechnicianHourCost } from '@argaman/api-client';
import { addMonthsToIsoDate, businessMonthBounds } from '@argaman/business-rules';
import {
  HOUR_COST_ENTERED_BY_HAND,
  HOUR_COST_NOT_ENOUGH_DATA,
  hourCostDerivation,
  hourCostHeadline,
  hourCostInsufficientReasons,
  hourCostOverrideHint,
} from '@argaman/client-core';
import { asBranded } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

import {
  Card,
  CardGrid,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  Note,
  NumberField,
  PageHeader,
  RowLink,
  Section,
  Stat,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMoney, formatMonth } from '@/lib/format';
import { moneyField, runAction, textField, withDone, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * The technician hour cost, month by month (owner instruction 2026-09-27,
 * part D.6; DECISIONS.md §41).
 *
 * Computed, never typed: field-crew costs in the month divided by the hours
 * actually worked — completed visits and attended emergencies, never the
 * plan. A month under either floor says "אין מספיק נתונים" and why, instead of
 * a number that looks reliable and rests on two rows.
 *
 * The owner may type a figure in for a month, with a reason. It is shown
 * beside the computed one and marked "הוזן ידנית", never in its place, and
 * every figure ever entered stays listed with who entered it and when.
 */

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthHref(month: string): string {
  return `/expenses/hour-cost?month=${month}`;
}

async function enterFigure(formData: FormData) {
  'use server';

  const month = textField(formData, 'month');
  const back = monthHref(month);

  const failure = await runAction(async () => {
    await createHourCostOverride(serverApiClient(), {
      month,
      // A decimal string, exactly as typed. Never parsed into a number here.
      amount: moneyField(formData, 'amount'),
      reason: textField(formData, 'reason'),
    });
  });

  revalidatePath('/expenses/hour-cost');
  revalidatePath('/dashboard');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

const OVERRIDE_COLUMNS: readonly Column<HourCostOverride>[] = [
  { header: 'סכום לשעה', cell: (row) => formatMoney(row.amount), numeric: true },
  { header: 'סיבה', cell: (row) => row.reason },
  { header: 'הוזן על ידי', cell: (row) => row.set_by_name },
  { header: 'מתי', cell: (row) => formatInstant(row.set_at) },
];

export default async function HourCostPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; error?: string; done?: string }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="עלות שעת טכנאי" />
        <Card>
          <p className="text-sm text-muted">עלות שעת טכנאי היא נתון כספי ופתוחה להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  // The current month turns over at midnight in Jerusalem, not in UTC.
  const month =
    params.month !== undefined && MONTH_PATTERN.test(params.month)
      ? params.month
      : businessMonthBounds(new Date()).from.slice(0, 7);
  const first = asBranded<IsoDate>(`${month}-01`);
  const previous = addMonthsToIsoDate(first, -1).slice(0, 7);
  const next = addMonthsToIsoDate(first, 1).slice(0, 7);

  let data: TechnicianHourCost;
  try {
    data = await getTechnicianHourCost(serverApiClient(), { month });
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const computed = data.computed;

  return (
    <>
      <PageHeader
        title={`עלות שעת טכנאי · ${formatMonth(data.from)}`}
        description="מחושבת, לא מוזנת: עלויות צוות השטח בחודש חלקי השעות שבוצעו בפועל — ביקורים שהסתיימו וקריאות חירום עם הגעה ועזיבה. לא שעות מתוכננות."
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הנתון נשמר.' : undefined} />

      <div className="mb-4 flex gap-3 text-sm">
        <RowLink href={monthHref(previous)} label="לחודש הקודם" />
        <RowLink href={monthHref(next)} label="לחודש הבא" />
        <RowLink href="/dashboard" label="ללוח הבקרה" />
      </div>

      <CardGrid>
        <Stat
          label="מחושב"
          value={hourCostHeadline(computed, formatMoney)}
          hint={
            computed.status === 'computed'
              ? hourCostDerivation(data.derivation, formatMoney)
              : hourCostInsufficientReasons(computed.reasons)
          }
        />
        {data.override !== null && (
          <Stat
            label={HOUR_COST_ENTERED_BY_HAND}
            value={`${formatMoney(data.override.amount)} לשעה`}
            hint={hourCostOverrideHint(data.override, formatInstant)}
          />
        )}
      </CardGrid>

      <Section title="מאיפה המספר">
        <Card>
          <ul className="space-y-1 text-sm">
            <li>
              עלויות צוות שטח בחודש: {formatMoney(data.derivation.field_crew_total)} ב-
              {String(data.derivation.field_crew_expense_count)} שורות (סיווג &quot;קבועה · צוות
              שטח&quot;, לפי תאריך ההוצאה)
            </li>
            <li>
              שעות מביקורים שהסתיימו: {data.derivation.visit_hours} ב-
              {String(data.derivation.visit_count)} ביקורים (מתחילה ועד סיום בפועל)
            </li>
            <li>
              שעות מקריאות חירום: {data.derivation.sos_hours} ב-{String(data.derivation.sos_count)}{' '}
              קריאות (מהגעה ועד עזיבה)
            </li>
            <li>סך השעות בפועל: {data.derivation.worked_hours}</li>
          </ul>
        </Card>
        <Note>
          {`כדי שיוצג מספר נדרשות לפחות ${String(data.thresholds.min_field_crew_expenses)} הוצאות צוות שטח ולפחות ${String(data.thresholds.min_worked_hours)} שעות עבודה בפועל בחודש. מתחת לזה — ${HOUR_COST_NOT_ENOUGH_DATA}.`}
        </Note>
      </Section>

      <Section title="הזנה ידנית">
        <FormCard
          title={`נתון ל${formatMonth(data.from)}`}
          description="מוצג ליד המספר המחושב ומסומן כהזנה, לעולם לא במקומו. נתון חדש נוסף לרשימה; הקודמים נשמרים."
          action={enterFigure}
        >
          <HiddenField name="month" value={month} />
          <NumberField
            name="amount"
            label="סכום לשעה"
            kind="decimal"
            required
            hint="מספר עשרוני בשקלים"
          />
          <TextAreaField name="reason" label="סיבה" required rows={2} />
          <SubmitButton label="שמירת הנתון" />
        </FormCard>
      </Section>

      <Section title="כל מה שהוזן לחודש הזה">
        <DataTable
          columns={OVERRIDE_COLUMNS}
          rows={data.overrides}
          rowKey={(row) => row.id}
          empty="לא הוזן נתון ידני לחודש הזה."
        />
      </Section>
    </>
  );
}
