import Link from 'next/link';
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
import { expenseClassificationLabel, hebrewCount } from '@argaman/shared-types';
import type { ExpenseCostClass, ExpenseFixedKind } from '@argaman/shared-types';

import { FilterPanel, NavRow, NavRows, SearchForm } from '@/components/entity-ui';
import {
  Badge,
  CancelLink,
  Card,
  CheckboxField,
  DateField,
  EmptyState,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  NumberField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  Stat,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMoney } from '@/lib/format';
import {
  booleanField,
  moneyField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { softRead } from '@/lib/soft-read';

export const dynamic = 'force-dynamic';

/**
 * Argaman's own costs.
 *
 * Open entry, closed financial view (owner instruction 2026-09-27, part D;
 * DECISIONS.md §41). Every office employee records an expense and sees the
 * rows, each with who recorded it and when — the recorder stays on the row
 * itself (D.2), which is why the compact row keeps a second line. Only
 * management sees totals, manages the category list and imports a workbook,
 * and only management ever sees payroll — the API leaves it out of everything
 * the office is handed.
 *
 * Round 2c: one search box, one "סינון" panel (period, category,
 * classification), the per-category totals as rows that narrow the list, and
 * the category upkeep behind steps (`?newcat=1`, `?category=<id>`) rather
 * than as forms standing open inside a table.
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
  q?: string | undefined;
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
  if (params.q !== undefined && params.q !== '') query.set('q', params.q);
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
  return parts.length === 0 ? '' : parts.join(' · ');
}

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{
    category_id?: string;
    classification?: string;
    from?: string;
    to?: string;
    q?: string;
    cursor?: string;
    error?: string;
    done?: string;
    new?: string;
    newcat?: string;
    category?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const term = (params.q ?? '').trim();
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin', 'office_staff'])) {
    return (
      <>
        <PageHeader title="הוצאות" />
        <Card>
          <p className="text-sm text-muted">רישום ההוצאות של ארגמן פתוח למשרד ולהנהלה.</p>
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

  const filters = {
    categoryId: params.category_id,
    classification: params.classification,
    from: params.from,
    to: params.to,
    q: term === '' ? undefined : term,
  };
  const here = expensesHref(filters);

  const activeCategories = categories.filter((category) => category.is_active);
  const categoryLabel = (category: ExpenseCategory) =>
    `${category.name} · ${expenseClassificationLabel(category.default_cost_class, category.default_fixed_kind)}${category.is_payroll ? ' · שכר' : ''}`;

  // The search narrows the loaded page on the server render: the expenses
  // endpoint has no free-text filter. The line under the list says so.
  const shown =
    term === ''
      ? expenses
      : expenses.filter((expense) =>
          [
            expense.description ?? '',
            expense.category_name,
            attributionOf(expense),
            expense.recorded_by_name,
          ].some((field) => field.toLowerCase().includes(term.toLowerCase())),
        );

  const customers = customersRead.value?.items ?? [];
  const sites = sitesRead.value?.items ?? [];
  const visits = [...(visitsRead.value?.items ?? [])].sort((left, right) =>
    right.scheduled_date.localeCompare(left.scheduled_date),
  );

  const editingCategory =
    isManagement && params.category !== undefined
      ? categories.find((category) => category.id === params.category)
      : undefined;

  const activeFilterCount = [
    params.category_id,
    params.classification,
    params.from ?? params.to,
  ].filter((value) => value !== undefined && value !== '').length;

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
            <DateField name="date" label="תאריך" required />
            <NumberField
              name="amount"
              label="סכום"
              kind="decimal"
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

      <div className="mb-4 space-y-3">
        <SearchForm
          action="/expenses"
          defaultValue={term}
          placeholder="חיפוש בתיאור, בקטגוריה או בשיוך"
          hidden={Object.fromEntries(
            Object.entries({
              category_id: params.category_id,
              classification: params.classification,
              from: params.from,
              to: params.to,
            }).filter((entry): entry is [string, string] => (entry[1] ?? '') !== ''),
          )}
        />

        <FilterPanel
          action="/expenses"
          activeCount={activeFilterCount}
          clearHref={expensesHref({ q: term === '' ? undefined : term })}
          {...(term === '' ? {} : { hidden: { q: term } })}
        >
          <DateField name="from" label="מתאריך" defaultValue={params.from ?? ''} />
          <DateField name="to" label="עד תאריך" defaultValue={params.to ?? ''} />
          <SelectField
            name="category_id"
            label="קטגוריה"
            defaultValue={params.category_id ?? ''}
            options={[
              { value: '', label: 'כל הקטגוריות' },
              ...categories.map((category) => ({ value: category.id, label: category.name })),
            ]}
          />
          <SelectField
            name="classification"
            label="סיווג"
            defaultValue={params.classification ?? ''}
            options={[{ value: '', label: 'כל הסיווגים' }, ...CLASSIFICATION_OPTIONS]}
          />
        </FilterPanel>
      </div>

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
            description="לחיצה על קטגוריה מציגה את ההוצאות שלה בלבד."
          >
            {totals.by_category.length === 0 ? (
              <EmptyState label="אין הוצאות בתקופה הזו." />
            ) : (
              <div className="space-y-2">
                {totals.by_category.map((row: TotalRow) => (
                  <Link
                    key={row.category_id}
                    href={expensesHref({ ...filters, categoryId: row.category_id })}
                    className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-1.5 hover:bg-base"
                  >
                    <span className="font-heading text-sm font-bold text-ink">
                      {row.category_name}
                    </span>
                    <span className="text-sm tabular-nums">
                      {formatMoney(row.total)}
                      <span className="ms-2 text-xs text-muted">
                        {hebrewCount(row.expense_count, 'הוצאה אחת', 'הוצאות')}
                      </span>
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </Section>
        </>
      )}

      {isManagement && (
        <Section>
          <NavRows>
            <NavRow
              href="/expenses/hour-cost"
              title="עלות שעת טכנאי"
              explanation="החישוב מהוצאות צוות השטח ושעות העבודה בפועל, וההזנה הידנית."
            />
            <NavRow
              href="/expenses/imports"
              title="ייבוא הוצאות מאקסל"
              explanation="העלאה, בדיקה, תצוגה מקדימה, אישור — וכל הייבואים הקודמים."
            />
          </NavRows>
        </Section>
      )}

      <Section title="ההוצאות">
        {shown.length === 0 ? (
          <EmptyState label="אין הוצאות שעונות על הסינון הזה." />
        ) : (
          <div className="space-y-2">
            {shown.map((expense) => (
              <Link
                key={expense.id}
                href={`/expenses/${expense.id}`}
                className="flex min-h-[52px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-2 hover:bg-base"
              >
                <span className="min-w-0">
                  <span className="block font-heading text-sm font-bold text-ink">
                    {(expense.description ?? '') === ''
                      ? expense.category_name
                      : expense.description}{' '}
                    · {formatDate(expense.date)}
                  </span>
                  {/* The recorder stays on the row itself (DECISIONS.md §41, D.2). */}
                  <span className="block text-xs text-placeholder">
                    {`נרשם על ידי ${expense.recorded_by_name} · ${formatInstant(expense.created_at)}`}
                    {attributionOf(expense) === '' ? '' : ` · ${attributionOf(expense)}`}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {expense.status === 'superseded' ? (
                    <Badge label="הוחלפה בתיקון" tone="neutral" />
                  ) : expense.status === 'void' ? (
                    <Badge label="ביטול" tone="warning" />
                  ) : expense.corrects_expense_id != null ? (
                    <Badge label="תיקון" tone="positive" />
                  ) : null}
                  <Badge label={expense.category_name} tone="info" />
                  <span className="text-sm font-semibold tabular-nums">
                    {formatMoney(expense.amount)}
                  </span>
                </span>
              </Link>
            ))}
          </div>
        )}

        {term !== '' && (
          <p className="mt-2 text-xs text-muted">החיפוש מצמצם את ההוצאות שבעמוד הנוכחי בלבד.</p>
        )}

        {(nextCursor !== null || params.cursor !== undefined) && (
          <div className="mt-3 flex gap-3 text-sm">
            {params.cursor !== undefined && <RowLink href={here} label="חזרה לחדשות" />}
            {nextCursor !== null && (
              <RowLink
                href={expensesHref({ ...filters, cursor: nextCursor })}
                label="להוצאות ישנות יותר"
              />
            )}
          </div>
        )}
      </Section>

      {isManagement && (
        <Section
          title="קטגוריות"
          description="קטגוריה שהוצאה משימוש נשארת על ההוצאות הישנות ואינה מקבלת חדשות."
          {...(params.newcat === '1'
            ? {}
            : {
                actions: (
                  <LinkButton
                    href={`${here}${here.includes('?') ? '&' : '?'}newcat=1`}
                    label="קטגוריה חדשה"
                    tone="secondary"
                    size="sm"
                  />
                ),
              })}
        >
          {params.newcat === '1' && (
            <div className="mb-3">
              <FormCard
                title="קטגוריה חדשה"
                description="קטגוריית שכר חסומה למשרד ונשארת כזו."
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
              <CancelLink href={here} />
            </div>
          )}

          {editingCategory !== undefined && (
            <div className="mb-3">
              <FormCard
                title={`עדכון הקטגוריה — ${editingCategory.name}`}
                description="שינוי השם או הסיווג אינו משנה הוצאות שכבר נרשמו."
                action={editCategory}
              >
                <HiddenField name="back" value={here} />
                <HiddenField name="category_id" value={editingCategory.id} />
                <TextField name="name" label="שם חדש" defaultValue={editingCategory.name} />
                <SelectField
                  name="classification"
                  label="סיווג ברירת מחדל"
                  defaultValue={categoryDefaultChoice(editingCategory)}
                  options={CLASSIFICATION_OPTIONS}
                />
                <CheckboxField
                  name="is_active"
                  value="1"
                  label="פעילה"
                  defaultChecked={editingCategory.is_active}
                />
                {editingCategory.is_payroll ? (
                  <HiddenField name="is_payroll" value="1" />
                ) : (
                  <CheckboxField name="is_payroll" value="1" label="שכר (חסום למשרד, לצמיתות)" />
                )}
                <SubmitButton label="שמירת הקטגוריה" />
              </FormCard>
              <CancelLink href={here} />
            </div>
          )}

          <div className="space-y-2">
            {categories.map((category) => (
              <Link
                key={category.id}
                href={`${here}${here.includes('?') ? '&' : '?'}category=${category.id}`}
                className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-1.5 hover:bg-base"
              >
                <span className="min-w-0">
                  <span className="block font-heading text-sm font-bold text-ink">
                    {category.name}
                  </span>
                  <span className="block text-xs text-placeholder">
                    {expenseClassificationLabel(
                      category.default_cost_class,
                      category.default_fixed_kind,
                    )}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {category.is_payroll && <Badge label="שכר — חסום למשרד" tone="warning" />}
                  {category.is_active ? (
                    <Badge label="פעילה" tone="positive" />
                  ) : (
                    <Badge label="הוצאה משימוש" tone="neutral" />
                  )}
                </span>
              </Link>
            ))}
          </div>
        </Section>
      )}
    </>
  );
}
