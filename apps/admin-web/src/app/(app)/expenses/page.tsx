import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createExpense,
  createExpenseCategory,
  getExpenseTotals,
  listExpenseCategories,
  listExpenses,
  updateExpenseCategory,
} from '@argaman/api-client';
import type { ExpenseCategory, ExpenseSummary, ExpenseTotals } from '@argaman/api-client';

import {
  Badge,
  CancelLink,
  Card,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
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
import { formatDate, formatMoney, orDash } from '@/lib/format';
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

export const dynamic = 'force-dynamic';

/**
 * Argaman's own costs.
 *
 * Not a customer's anything: `expenses` is the one financial table with no
 * site, because a rent bill or a van service is a cost of the business rather
 * than of a branch. Management only, like every financial row.
 *
 * Amounts are typed as decimal strings and submitted as typed. The screen adds
 * nothing up — the totals shown are the ones the API computed.
 */

const PAGE_SIZE = 50;

type TotalRow = ExpenseTotals['by_category'][number];

function expensesHref(params: {
  categoryId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: string | undefined;
}): string {
  const query = new URLSearchParams();
  if (params.categoryId !== undefined && params.categoryId !== '') {
    query.set('category_id', params.categoryId);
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

  const failure = await runAction(async () => {
    await createExpense(serverApiClient(), {
      category_id: textField(formData, 'category_id'),
      date: textField(formData, 'date'),
      // A decimal string, exactly as typed. Never parsed into a number here.
      amount: moneyField(formData, 'amount'),
      description: optionalTextField(formData, 'description'),
    });
  });

  revalidatePath('/expenses');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

async function addCategory(formData: FormData) {
  'use server';

  const back = optionalTextField(formData, 'back') ?? '/expenses';

  const failure = await runAction(async () => {
    await createExpenseCategory(serverApiClient(), { name: textField(formData, 'name') });
  });

  revalidatePath('/expenses');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

async function editCategory(formData: FormData) {
  'use server';

  const back = optionalTextField(formData, 'back') ?? '/expenses';
  const id = textField(formData, 'category_id');

  const failure = await runAction(async () => {
    await updateExpenseCategory(serverApiClient(), id, {
      name: optionalTextField(formData, 'name'),
      // A retired category keeps its history and takes no new expenses.
      is_active: booleanField(formData, 'is_active'),
    });
  });

  revalidatePath('/expenses');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{
    category_id?: string;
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

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="הוצאות" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            רישום ההוצאות של ארגמן פתוח להנהלה בלבד.
          </p>
        </Card>
      </>
    );
  }

  const client = serverApiClient();
  let expenses: ExpenseSummary[];
  let nextCursor: string | null;
  let totals: ExpenseTotals;
  let categories: ExpenseCategory[];

  try {
    const [page, totalsData, categoryList] = await Promise.all([
      listExpenses(client, {
        category_id: params.category_id,
        from: params.from,
        to: params.to,
        cursor: params.cursor ?? null,
        limit: PAGE_SIZE,
      }),
      getExpenseTotals(client, { from: params.from, to: params.to }),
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
    from: params.from,
    to: params.to,
  });

  const activeCategories = categories.filter((category) => category.is_active);

  const columns: readonly Column<ExpenseSummary>[] = [
    { header: 'תאריך', cell: (expense) => formatDate(expense.date) },
    { header: 'קטגוריה', cell: (expense) => expense.category_name },
    { header: 'סכום', cell: (expense) => formatMoney(expense.amount), numeric: true },
    { header: 'תיאור', cell: (expense) => orDash(expense.description) },
    {
      header: 'מקור',
      cell: (expense) => labelFor(EXPENSE_SOURCE_LABELS, expense.source),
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
      header: 'מצב',
      cell: (category) =>
        category.is_active ? (
          <Badge label="פעילה" tone="positive" />
        ) : (
          <Badge label="הוצאה משימוש" tone="neutral" />
        ),
    },
    {
      header: 'עדכון',
      cell: (category) => (
        <form action={editCategory} className="flex flex-wrap items-end gap-2">
          <HiddenField name="back" value={here} />
          <HiddenField name="category_id" value={category.id} />
          <TextField name="name" label="שם חדש" defaultValue={category.name} />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="is_active" value="1" defaultChecked={category.is_active} />
            <span>פעילה</span>
          </label>
          <SubmitButton label="שמירה" />
        </form>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="הוצאות"
        description="ההוצאות התפעוליות של ארגמן. אינן משויכות לסניף או ללקוח."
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
          <FormCard title="הוצאה חדשה" action={record}>
            <HiddenField name="back" value={`${here}${here.includes('?') ? '&' : '?'}new=1`} />
            <SelectField
              name="category_id"
              label="קטגוריה"
              required
              options={[
                { value: '', label: 'בחרו קטגוריה' },
                ...activeCategories.map((category) => ({
                  value: category.id,
                  label: category.name,
                })),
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
        <SubmitButton label="סינון" />
      </form>

      <Stat
        label="סך ההוצאות בתקופה"
        value={formatMoney(totals.total)}
        hint={
          totals.from === null && totals.to === null
            ? 'כל התקופה'
            : `${formatDate(totals.from)} – ${formatDate(totals.to)}`
        }
      />

      <Section title="סיכום לפי קטגוריה">
        <DataTable
          columns={totalColumns}
          rows={totals.by_category}
          rowKey={(row) => row.category_id}
          empty="אין הוצאות בתקופה הזו."
        />
      </Section>

      <Section title="ההוצאות" actions={<RowLink href="/expenses/imports" label="ייבוא מאקסל" />}>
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
          <FormCard
            title="קטגוריה חדשה"
            description="קטגוריה שהוצאה משימוש נשארת על ההוצאות הישנות ואינה מקבלת חדשות."
            action={addCategory}
          >
            <HiddenField name="back" value={here} />
            <TextField name="name" label="שם הקטגוריה" required />
            <SubmitButton label="הוספה" />
          </FormCard>
        </div>
      </Section>

      <Section title="קטגוריות">
        <DataTable
          columns={categoryColumns}
          rows={categories}
          rowKey={(category) => category.id}
          empty="לא הוגדרו קטגוריות הוצאה."
        />
      </Section>
    </>
  );
}
