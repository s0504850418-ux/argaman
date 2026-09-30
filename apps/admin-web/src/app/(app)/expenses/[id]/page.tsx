import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { correctExpense, getExpense, listExpenseCategories } from '@argaman/api-client';
import type { ExpenseSummary } from '@argaman/api-client';
import { expenseClassificationLabel } from '@argaman/shared-types';
import type { ExpenseCostClass, ExpenseFixedKind } from '@argaman/shared-types';

import { NavRow, NavRows } from '@/components/entity-ui';
import {
  Badge,
  CancelLink,
  Card,
  CheckboxField,
  DataTable,
  DateField,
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
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMoney, orDash } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';
import { EXPENSE_SOURCE_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One expense, its correction chain, and the correction form
 * (DECISIONS.md section 41).
 *
 * An expense is never edited and never deleted. A correction is a new row that
 * cancels the original and replaces it — or cancels it with nothing in its
 * place — with the reason, who and when; both rows stay, and only the latest
 * counts. The person who recorded an expense corrects their own; the owner,
 * any; payroll, the owner only (the server and the database hold the same).
 */

const CHOICES: Readonly<
  Record<string, { costClass: ExpenseCostClass; fixedKind: ExpenseFixedKind | null }>
> = {
  direct: { costClass: 'direct', fixedKind: null },
  field_crew: { costClass: 'fixed', fixedKind: 'field_crew' },
  overhead: { costClass: 'fixed', fixedKind: 'overhead' },
};

function choiceOf(expense: ExpenseSummary): string {
  if (expense.cost_class === 'direct') return 'direct';
  return expense.fixed_kind === 'field_crew' ? 'field_crew' : 'overhead';
}

function expenseHref(id: string): string {
  return `/expenses/${id}`;
}

async function correct(formData: FormData) {
  'use server';

  const id = textField(formData, 'expense_id');
  const back = expenseHref(id);
  const isVoid = formData.get('void') === '1';
  const choice = CHOICES[textField(formData, 'classification')] ?? CHOICES['overhead']!;
  let correctedId: string | null = null;

  const failure = await runAction(async () => {
    const row = await correctExpense(serverApiClient(), id, {
      reason: textField(formData, 'reason'),
      void: isVoid,
      ...(isVoid
        ? {}
        : {
            category_id: textField(formData, 'category_id'),
            date: textField(formData, 'date'),
            amount: textField(formData, 'amount').replace(/,/g, ''),
            description: optionalTextField(formData, 'description'),
            cost_class: choice.costClass,
            fixed_kind: choice.fixedKind,
            // A direct cost keeps the customer, site and visit it named.
            ...(choice.costClass === 'direct'
              ? {
                  customer_id: optionalTextField(formData, 'customer_id'),
                  site_id: optionalTextField(formData, 'site_id'),
                  visit_id: optionalTextField(formData, 'visit_id'),
                }
              : {}),
          }),
    });
    correctedId = row.id;
  });

  revalidatePath('/expenses');
  // A refusal reopens the correction step, so the reason is read beside it.
  if (failure !== null || correctedId === null)
    redirect(withError(`${back}?step=correct`, failure ?? 'INTERNAL_ERROR'));
  redirect(withDone(expenseHref(correctedId)));
}

const STATUS: Readonly<
  Record<string, { label: string; tone: 'neutral' | 'warning' | 'positive' }>
> = {
  effective: { label: 'בתוקף', tone: 'positive' },
  superseded: { label: 'הוחלפה בתיקון', tone: 'neutral' },
  void: { label: 'ביטול', tone: 'warning' },
};

export default async function ExpensePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string; step?: string }>;
}) {
  const { id } = await params;
  const { error, done, step } = await searchParams;
  const client = serverApiClient();

  try {
    const [expense, categories, actor] = await Promise.all([
      getExpense(client, id),
      listExpenseCategories(client).catch(() => []),
      currentActor(),
    ]);
    const status = expense.status ?? 'effective';
    const mayCorrect =
      status === 'effective' &&
      (hasRole(actor, ['owner_admin']) ||
        (actor !== null && actor.id === expense.recorded_by_employee_id));

    const historyColumns: readonly Column<ExpenseSummary>[] = [
      {
        header: 'שורה',
        cell: (row) =>
          row.id === expense.id ? (
            'השורה הזו'
          ) : (
            <RowLink href={expenseHref(row.id)} label="פתיחה" />
          ),
      },
      { header: 'תאריך', cell: (row) => formatDate(row.date) },
      { header: 'קטגוריה', cell: (row) => row.category_name },
      { header: 'סכום', cell: (row) => formatMoney(row.amount), numeric: true },
      {
        header: 'מצב',
        cell: (row) => {
          const entry = STATUS[row.status ?? 'effective'] ?? STATUS['effective']!;
          return <Badge label={entry.label} tone={entry.tone} />;
        },
      },
      { header: 'סיבת התיקון', cell: (row) => orDash(row.correction_reason ?? null) },
      {
        header: 'נרשם על ידי',
        cell: (row) => `${row.recorded_by_name} · ${formatInstant(row.created_at)}`,
      },
    ];

    const active = categories.filter((category) => category.is_active);

    return (
      <>
        <PageHeader
          title={`הוצאה · ${expense.category_name}`}
          description="הוצאה לא נערכת ולא נמחקת. תיקון הוא שורה חדשה שמבטלת את המקורית ומחליפה אותה; שתי השורות נשמרות, ורק האחרונה נספרת."
          backHref="/expenses"
          backLabel="חזרה להוצאות"
        />
        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'התיקון נרשם. זו השורה שבתוקף עכשיו.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="תאריך" value={formatDate(expense.date)} />
            <Field label="סכום" value={formatMoney(expense.amount)} />
            <Field
              label="סיווג"
              value={expenseClassificationLabel(expense.cost_class, expense.fixed_kind)}
            />
            <Field label="תיאור" value={orDash(expense.description)} />
            <Field
              label="נרשם על ידי"
              value={`${expense.recorded_by_name} · ${formatInstant(expense.created_at)}`}
            />
            <Field label="מקור" value={labelFor(EXPENSE_SOURCE_LABELS, expense.source)} />
            <Field
              label="שיוך"
              value={orDash(
                [
                  expense.customer_name,
                  expense.site_name,
                  expense.visit_date === null ? null : `ביקור ${formatDate(expense.visit_date)}`,
                ]
                  .filter((part): part is string => part !== null)
                  .join(' · '),
              )}
            />
            <Field
              label="מצב"
              value={
                <Badge
                  label={(STATUS[status] ?? STATUS['effective']!).label}
                  tone={(STATUS[status] ?? STATUS['effective']!).tone}
                />
              }
            />
            {expense.correction_reason != null && (
              <Field label="סיבת התיקון" value={expense.correction_reason} />
            )}
          </FieldGrid>
        </Card>

        {(expense.history ?? []).length > 1 && (
          <Section title="שרשרת התיקונים" description="מהמקורית ועד השורה שבתוקף.">
            <DataTable
              columns={historyColumns}
              rows={expense.history ?? []}
              rowKey={(row) => row.id}
              empty="אין."
            />
          </Section>
        )}

        {mayCorrect && step !== 'correct' && (
          <Section title="תיקון ההוצאה">
            {/*
             * The correction opens as a query-param second step (round 2c):
             * reading an expense never puts a live money form on the page.
             */}
            <NavRows>
              <NavRow
                href={`${expenseHref(expense.id)}?step=correct`}
                title="תיקון ההוצאה"
                explanation="שורה חדשה שמבטלת את המקורית ומחליפה אותה — או מבטלת בלבד. הסיבה חובה."
              />
            </NavRows>
          </Section>
        )}

        {mayCorrect && step === 'correct' && (
          <Section title="תיקון ההוצאה">
            <FormCard
              title="שורת תיקון"
              description="השדות מולאו מהשורה הנוכחית. הסיבה חובה ונשמרת עם שתי השורות. לסימון 'ביטול' — ההוצאה מתבטלת בלי שורה מחליפה."
              action={correct}
            >
              <HiddenField name="expense_id" value={expense.id} />
              <HiddenField name="customer_id" value={expense.customer_id ?? ''} />
              <HiddenField name="site_id" value={expense.site_id ?? ''} />
              <HiddenField name="visit_id" value={expense.visit_id ?? ''} />
              <SelectField
                name="category_id"
                label="קטגוריה"
                defaultValue={expense.category_id}
                options={active.map((category) => ({ value: category.id, label: category.name }))}
              />
              <DateField name="date" label="תאריך" defaultValue={expense.date} />
              <NumberField
                name="amount"
                label="סכום"
                kind="decimal"
                defaultValue={expense.amount}
              />
              <TextAreaField
                name="description"
                label="תיאור"
                rows={2}
                defaultValue={expense.description ?? ''}
              />
              <SelectField
                name="classification"
                label="סיווג עלות"
                defaultValue={choiceOf(expense)}
                options={[
                  { value: 'direct', label: 'ישירה — שייכת לעבודה' },
                  { value: 'field_crew', label: 'קבועה · צוות שטח' },
                  { value: 'overhead', label: 'קבועה · תקורה' },
                ]}
              />
              <CheckboxField
                name="void"
                value="1"
                label="ביטול ההוצאה, בלי שורה מחליפה (למשל: נרשמה פעמיים)"
              />
              <TextAreaField name="reason" label="סיבת התיקון" required rows={2} />
              <SubmitButton label="רישום התיקון" />
              <CancelLink href={expenseHref(expense.id)} />
            </FormCard>
          </Section>
        )}
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
