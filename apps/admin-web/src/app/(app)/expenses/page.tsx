import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createExpense,
  createExpenseCategory,
  getExpenseTotals,
  listCustomers,
  listExpenseCategories,
  listExpenses,
  listSites,
  listVisits,
  updateExpenseCategory,
} from '@argaman/api-client';
import type { ExpenseCategory, ExpenseSummary, ExpenseTotals } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import { expenseClassificationLabel } from '@argaman/shared-types';
import type { ExpenseCostClass, ExpenseFixedKind } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  Card,
  CheckboxField,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  Stat,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMoney, orDash } from '@/lib/format';
import {
  booleanField,
  moneyField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { EXPENSE_SOURCE_LABELS, labelFor } from '@/lib/labels';
import { softRead } from '@/lib/soft-read';

export const dynamic = 'force-dynamic';

/**
 * Argaman's own costs.
 *
 * Open entry, closed financial view (owner instruction 2026-09-27, part D;
 * DECISIONS.md §41). Every office employee records an expense and sees the
 * rows, each with who recorded it and when. Only management sees totals,
 * manages the category list and imports a workbook, and only management ever
 * sees payroll — the API leaves it out of everything the office is handed.
 *
 * Every expense carries a cost classification. The form preselects the
 * category's default ("כמו הקטגוריה"), and the person may change it. A direct
 * cost may name the customer, the site or the visit it was spent for.
 *
 * Amounts are typed as decimal strings and submitted as typed. The screen adds
 * nothing up — the totals shown are the ones the API computed.
 */

const PAGE_SIZE = 50;

/** How far back the visit picker reaches. A cost is recorded soon after the work. */
const VISIT_PICKER_DAYS = 45;

type TotalRow = ExpenseTotals['by_category'][number];

/**
 * The classification a form sends, as one choice. The empty value keeps the
 * category's default: the API applies it, so "כמו הקטגוריה" is exactly that.
 */
const CLASSIFICATION_CHOICES: Readonly<
  Record<string, { costClass: ExpenseCostClass; fixedKind: ExpenseFixedKind | null }>
> = {
  direct: { costClass: 'direct', fixedKind: null },
  field_crew: { costClass: 'fixed', fixedKind: 'field_crew' },
  overhead: { costClass: 'fixed', fixedKind: 'overhead' },
};

const CLASSIFICATION_OPTIONS = [
  { value: 'direct', label: 'ישירה — שייכת לעבודה (חלקים, קבלן משנה)' },
  { value: 'field_crew', label: 'קבועה · צוות שטח (שכר טכנאים, רכב, דלק, ציוד)' },
  { value: 'overhead', label: 'קבועה · תקורה (שכר משרד, שכירות, תקשורת)' },
] as const;

function classificationOf(value: string | null): (typeof CLASSIFICATION_CHOICES)[string] | null {
  return value === null ? null : (CLASSIFICATION_CHOICES[value] ?? null);
}

function expensesHref(params: {
  categoryId?: string | undefined;
  classification?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: string | undefined;
}): string {
  const query = new URLSearchParams();
  if (params.categoryId !== undefined && params.categoryId !== '') {
    query.set('category_id', params.categoryId);
  }
  if (params.classification !== undefined && params.classification !== '') {
    query.set('classification', params.classification);
  }
  if (params.from !== undefined && params.from !== '') query.set('from', params.from);
  if (params.to !== undefined && params.to !== '') query.set('to', params.to);
  if (params.cursor !== undefined) query.set('cursor', params.cursor);
  const text = query.toString();
  return text === '' ? '/expenses' : `/expenses?${text}`;
}

async function record(formData: FormData) {
  'use server';

  const back = optionalTextField(formData, 'back') ?? '/expenses';
  const classification = classificationOf(optionalTextField(formData, 'classification'));

  const failure = await runAction(async () => {
    await createExpense(serverApiClient(), {
      category_id: textField(formData, 'category_id'),
      date: textField(formData, 'date'),
      // A decimal string, exactly as typed. Never parsed into a number here.
      amount: moneyField(formData, 'amount'),
      description: optionalTextField(formData, 'description'),
      // Nothing chosen keeps the category's default, which the API applies.
      ...(classification === null
        ? {}
        : { cost_class: classification.costClass, fixed_kind: classification.fixedKind }),
      customer_id: optionalTextField(formData, 'customer_id'),
      site_id: optionalTextField(formData, 'site_id'),
      visit_id: optionalTextField(formData, 'visit_id'),
    });
  });

  revalidatePath('/expenses');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

async function addCategory(formData: FormData) {
  'use server';

  const back = optionalTextField(formData, 'back') ?? '/expenses';
  const classification = classificationOf(optionalTextField(formData, 'classification'));

  const failure = await runAction(async () => {
    await createExpenseCategory(serverApiClient(), {
      name: textField(formData, 'name'),
      default_cost_class: classification?.costClass ?? null,
      default_fixed_kind: classification?.fixedKind ?? null,
      is_payroll: booleanField(formData, 'is_payroll'),
    });
  });

  revalidatePath('/expenses');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

async function editCategory(formData: FormData) {
  'use server';

  const back = optionalTextField(formData, 'back') ?? '/expenses';
  const id = textField(formData, 'category_id');
  const classification = classificationOf(optionalTextField(formData, 'classification'));
  // A payroll category stays payroll; the box only ever turns it on.
  const payroll = booleanField(formData, 'is_payroll');

  const failure = await runAction(async () => {
    await updateExpenseCategory(serverApiClient(), id, {
      name: optionalTextField(formData, 'name'),
      // A retired category keeps its history and takes no new expenses.
      is_active: booleanField(formData, 'is_active'),
      default_cost_class: classification?.costClass ?? null,
      default_fixed_kind: classification?.fixedKind ?? null,
      is_payroll: payroll ? true : null,
    });
  });

  revalidatePath('/expenses');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

function categoryDefaultChoice(category: ExpenseCategory): string {
  return category.default_cost_class === 'direct' ? 'direct' : (category.default_fixed_kind ?? '');
}

function attributionOf(expense: ExpenseSummary): string {
  const parts = [
    expense.customer_name,
    expense.site_name,
    expense.visit_date === null ? null : `ביקור ${formatDate(expense.visit_date)}`,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? '—' : parts.join(' · ');
}

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{
    category_id?: string;
    classification?: string;
    from?: string;
    to?: string;
    cursor?: string;
    error?: string;
    done?: string;
    new?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin', 'office_staff'])) {
    return (
      <>
        <PageHeader title="הוצאות" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            רישום ההוצאות של ארגמן פתוח למשרד ולהנהלה.
          </p>
        </Card>
      </>
    );
  }

  // Management sees the financial picture: totals, the category list, the
  // import. The office records and reads rows, and nothing adds them up.
  const isManagement = hasRole(actor, ['owner_admin']);
  const filterClass = classificationOf(params.classification ?? null);

  const client = serverApiClient();
  const today = businessDate(new Date());
  let expenses: ExpenseSummary[];
  let nextCursor: string | null;
  let totals: ExpenseTotals | null;
  let categories: ExpenseCategory[];

  const [customersRead, sitesRead, visitsRead] = await Promise.all([
    softRead(() => listCustomers(client, { limit: 200 })),
    softRead(() => listSites(client, { limit: 200 })),
    softRead(() =>
      listVisits(client, {
        status: 'completed',
        from: addDaysToIsoDate(today, -VISIT_PICKER_DAYS),
        to: today,
        limit: 200,
      }),
    ),
  ]);

  try {
    const [page, totalsData, categoryList] = await Promise.all([
      listExpenses(client, {
        category_id: params.category_id,
        cost_class: filterClass?.costClass,
        fixed_kind: filterClass?.fixedKind ?? undefined,
        from: params.from,
        to: params.to,
        cursor: params.cursor ?? null,
        limit: PAGE_SIZE,
      }),
      isManagement
        ? getExpenseTotals(client, { from: params.from, to: params.to })
        : Promise.resolve(null),
      listExpenseCategories(client),
    ]);
    expenses = page.items;
    nextCursor = page.meta.next_cursor ?? null;
    totals = totalsData;
    categories = categoryList;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const here = expensesHref({
    categoryId: params.category_id,
    classification: params.classification,
    from: params.from,
    to: params.to,
  });

  const activeCategories = categories.filter((category) => category.is_active);
  const categoryLabel = (category: ExpenseCategory) =>
    `${category.name} · ${expenseClassificationLabel(category.default_cost_class, category.default_fixed_kind)}${category.is_payroll ? ' · שכר' : ''}`;

  const columns: readonly Column<ExpenseSummary>[] = [
    { header: 'תאריך', cell: (expense) => formatDate(expense.date) },
    { header: 'קטגוריה', cell: (expense) => expense.category_name },
    { header: 'סכום', cell: (expense) => formatMoney(expense.amount), numeric: true },
    {
      // A correction row replaces the original; both stay (DECISIONS.md §41).
      header: 'מצב',
      cell: (expense) => (
        <>
          {expense.status === 'superseded' ? (
            <Badge label="הוחלפה בתיקון" tone="neutral" />
          ) : expense.status === 'void' ? (
            <Badge label="ביטול" tone="warning" />
          ) : expense.corrects_expense_id != null ? (
            <Badge label="תיקון" tone="positive" />
          ) : null}{' '}
          <RowLink href={`/expenses/${expense.id}`} label="פרטים ותיקון" />
        </>
      ),
    },
    {
      header: 'סיווג',
      cell: (expense) => expenseClassificationLabel(expense.cost_class, expense.fixed_kind),
    },
    { header: 'שיוך', cell: attributionOf },
    { header: 'תיאור', cell: (expense) => orDash(expense.description) },
    {
      header: 'מקור',
      cell: (expense) => labelFor(EXPENSE_SOURCE_LABELS, expense.source),
    },
    {
      // On the row itself, not only in the audit log (owner instruction D.2).
      header: 'נרשם על ידי',
      cell: (expense) => `${expense.recorded_by_name} · ${formatInstant(expense.created_at)}`,
    },
  ];

  const totalColumns: readonly Column<TotalRow>[] = [
    { header: 'קטגוריה', cell: (row) => row.category_name },
    { header: 'כמות', cell: (row) => String(row.expense_count), numeric: true },
    { header: 'סכום', cell: (row) => formatMoney(row.total), numeric: true },
  ];

  const categoryColumns: readonly Column<ExpenseCategory>[] = [
    { header: 'שם', cell: (category) => category.name },
    {
      header: 'סיווג ברירת מחדל',
      cell: (category) =>
        expenseClassificationLabel(category.default_cost_class, category.default_fixed_kind),
    },
    {
      header: 'מצב',
      cell: (category) => (
        <>
          {category.is_active ? (
            <Badge label="פעילה" tone="positive" />
          ) : (
            <Badge label="הוצאה משימוש" tone="neutral" />
          )}
          {category.is_payroll && (
            <>
              {' '}
              <Badge label="שכר — חסום למשרד" tone="warning" />
            </>
          )}
        </>
      ),
    },
    {
      header: 'עדכון',
      cell: (category) => (
        <form action={editCategory} className="flex flex-wrap items-end gap-2">
          <HiddenField name="back" value={here} />
          <HiddenField name="category_id" value={category.id} />
          <TextField name="name" label="שם חדש" defaultValue={category.name} />
          <SelectField
            name="classification"
            label="סיווג ברירת מחדל"
            defaultValue={categoryDefaultChoice(category)}
            options={CLASSIFICATION_OPTIONS}
          />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="is_active" value="1" defaultChecked={category.is_active} />
            <span>פעילה</span>
          </label>
          {category.is_payroll ? (
            <HiddenField name="is_payroll" value="1" />
          ) : (
            <CheckboxField name="is_payroll" value="1" label="שכר (חסום למשרד, לצמיתות)" />
          )}
          <SubmitButton label="שמירה" />
        </form>
      ),
    },
  ];

  const customers = customersRead.value?.items ?? [];
  const sites = sitesRead.value?.items ?? [];
  const visits = [...(visitsRead.value?.items ?? [])].sort((left, right) =>
    right.scheduled_date.localeCompare(left.scheduled_date),
  );

  return (
    <>
      <PageHeader
        title="הוצאות"
        description={
          isManagement
            ? 'ההוצאות התפעוליות של ארגמן: כל שורה עם הסיווג שלה ועם מי שרשם אותה.'
            : 'רישום ההוצאות של ארגמן. המשרד רושם ורואה את השורות; סיכומים וקטגוריית שכר — להנהלה בלבד.'
        }
        {...(!adding
          ? {
              actions: (
                <LinkButton
                  href={`${here}${here.includes('?') ? '&' : '?'}new=1`}
                  label="רישום הוצאה"
                />
              ),
            }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הפעולה נשמרה.' : undefined} />

      {/* Opened from the button at the top (owner instruction, part F), and kept open for the next one. */}
      {adding && (
        <Section title="רישום הוצאה">
          <FormCard
            title="הוצאה חדשה"
            description="הסיווג נבחר מראש לפי הקטגוריה וניתן לשנותו. שיוך ללקוח, לסניף או לביקור — להוצאה ישירה בלבד, ולא חובה."
            action={record}
          >
            <HiddenField name="back" value={`${here}${here.includes('?') ? '&' : '?'}new=1`} />
            <SelectField
              name="category_id"
              label="קטגוריה"
              required
              options={[
                { value: '', label: 'בחרו קטגוריה' },
                ...activeCategories.map((category) => ({
                  value: category.id,
                  label: categoryLabel(category),
                })),
              ]}
            />
            <SelectField
              name="classification"
              label="סיווג עלות"
              defaultValue=""
              options={[
                { value: '', label: 'כמו הקטגוריה (מוצג ליד שמה)' },
                ...CLASSIFICATION_OPTIONS,
              ]}
            />
            <TextField name="date" label="תאריך" type="date" required />
            <TextField
              name="amount"
              label="סכום"
              required
              hint="מספר עשרוני בשקלים, למשל 1250.40"
            />
            <TextAreaField name="description" label="תיאור" rows={2} />
            <SelectField
              name="customer_id"
              label="שיוך ללקוח (הוצאה ישירה)"
              defaultValue=""
              options={[
                { value: '', label: 'ללא שיוך' },
                ...customers.map((customer) => ({ value: customer.id, label: customer.name })),
              ]}
            />
            <SelectField
              name="site_id"
              label="שיוך לסניף (הוצאה ישירה)"
              defaultValue=""
              options={[
                { value: '', label: 'ללא שיוך' },
                ...sites.map((site) => ({
                  value: site.id,
                  label: `${site.customer_name} · ${site.name}`,
                })),
              ]}
            />
            <SelectField
              name="visit_id"
              label={`שיוך לביקור שהושלם (${String(VISIT_PICKER_DAYS)} הימים האחרונים)`}
              defaultValue=""
              options={[
                { value: '', label: 'ללא שיוך' },
                ...visits.map((visit) => ({
                  value: visit.id,
                  label: `${formatDate(visit.scheduled_date)} · ${visit.site_name}`,
                })),
              ]}
            />
            <Note>ביקור ממלא את הסניף והלקוח; סניף ממלא את הלקוח.</Note>
            <SubmitButton label="שמירת ההוצאה" />
          </FormCard>
          <CancelLink href={here} />
        </Section>
      )}

      <form className="mb-4 flex flex-wrap items-end gap-3">
        <TextField name="from" label="מתאריך" type="date" defaultValue={params.from ?? ''} />
        <TextField name="to" label="עד תאריך" type="date" defaultValue={params.to ?? ''} />
        <div className="min-w-56">
          <SelectField
            name="category_id"
            label="קטגוריה"
            defaultValue={params.category_id ?? ''}
            options={[
              { value: '', label: 'כל הקטגוריות' },
              ...categories.map((category) => ({ value: category.id, label: category.name })),
            ]}
          />
        </div>
        <div className="min-w-56">
          <SelectField
            name="classification"
            label="סיווג"
            defaultValue={params.classification ?? ''}
            options={[{ value: '', label: 'כל הסיווגים' }, ...CLASSIFICATION_OPTIONS]}
          />
        </div>
        <SubmitButton label="סינון" />
      </form>

      {totals !== null && (
        <>
          <Stat
            label="סך ההוצאות בתקופה"
            value={formatMoney(totals.total)}
            hint={
              totals.from === null && totals.to === null
                ? 'כל התקופה'
                : `${formatDate(totals.from)} – ${formatDate(totals.to)}`
            }
          />

          <Section
            title="סיכום לפי קטגוריה"
            actions={<RowLink href="/expenses/hour-cost" label="עלות שעת טכנאי" />}
          >
            <DataTable
              columns={totalColumns}
              rows={totals.by_category}
              rowKey={(row) => row.category_id}
              empty="אין הוצאות בתקופה הזו."
            />
          </Section>
        </>
      )}

      <Section
        title="ההוצאות"
        actions={
          isManagement ? <RowLink href="/expenses/imports" label="ייבוא מאקסל" /> : undefined
        }
      >
        <DataTable
          columns={columns}
          rows={expenses}
          rowKey={(expense) => expense.id}
          empty="אין הוצאות שעונות על הסינון הזה."
        />

        {(nextCursor !== null || params.cursor !== undefined) && (
          <div className="mt-3 flex gap-3 text-sm">
            {params.cursor !== undefined && (
              <RowLink
                href={expensesHref({
                  categoryId: params.category_id,
                  classification: params.classification,
                  from: params.from,
                  to: params.to,
                })}
                label="חזרה לחדשות"
              />
            )}
            {nextCursor !== null && (
              <RowLink
                href={expensesHref({
                  categoryId: params.category_id,
                  classification: params.classification,
                  from: params.from,
                  to: params.to,
                  cursor: nextCursor,
                })}
                label="להוצאות ישנות יותר"
              />
            )}
          </div>
        )}
      </Section>

      <Section>
        <div className="grid gap-3 lg:grid-cols-2">
          {isManagement && (
            <FormCard
              title="קטגוריה חדשה"
              description="קטגוריה שהוצאה משימוש נשארת על ההוצאות הישנות ואינה מקבלת חדשות. קטגוריית שכר חסומה למשרד ונשארת כזו."
              action={addCategory}
            >
              <HiddenField name="back" value={here} />
              <TextField name="name" label="שם הקטגוריה" required />
              <SelectField
                name="classification"
                label="סיווג ברירת מחדל"
                defaultValue="overhead"
                options={CLASSIFICATION_OPTIONS}
              />
              <CheckboxField name="is_payroll" value="1" label="שכר (חסום למשרד, לצמיתות)" />
              <SubmitButton label="הוספה" />
            </FormCard>
          )}
        </div>
      </Section>

      {isManagement && (
        <Section title="קטגוריות">
          <DataTable
            columns={categoryColumns}
            rows={categories}
            rowKey={(category) => category.id}
            empty="לא הוגדרו קטגוריות הוצאה."
          />
        </Section>
      )}
    </>
  );
}
