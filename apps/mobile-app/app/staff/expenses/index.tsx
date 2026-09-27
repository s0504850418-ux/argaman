import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  createExpense,
  createExpenseCategory,
  getExpenseTotals,
  listExpenseCategories,
  listExpenses,
  updateExpenseCategory,
} from '@argaman/api-client';
import type { ExpenseCategory, ExpenseTotals } from '@argaman/api-client';
import { isValidIsoDate } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  Chip,
  Field,
  Note,
  PagedList,
  Row,
  formatIsoDate,
  formatMoney,
  normaliseAmount,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';

import { FormCard, Heading, Loaded, OwnerOnly, Picker } from '@/components/staff-ui';
import { PAGE_LIMIT, optional, orDash, useAction } from '@/lib/staff';

/**
 * Argaman's own costs: the one financial table with no site, because a rent
 * bill or a van service is a cost of the business rather than of a branch.
 * Amounts are typed as decimal strings and submitted as typed; the totals
 * shown are the ones the API computed. The Excel import stays on the web.
 */
const EXPENSE_SOURCE_LABELS: Readonly<Record<string, string>> = {
  manual: 'הוזן ידנית',
  excel_import: 'יובא מאקסל',
};

interface ExpensesPage {
  totals: ExpenseTotals;
  categories: ExpenseCategory[];
}

export default function StaffExpensesScreen() {
  return (
    <OwnerOnly>
      <Expenses />
    </OwnerOnly>
  );
}

function Expenses() {
  const { api } = useSession();
  const router = useRouter();

  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [applied, setApplied] = useState<{ from?: string | undefined; to?: string | undefined }>(
    {},
  );
  const [adding, setAdding] = useState(false);

  const load = useCallback(async (): Promise<ExpensesPage> => {
    const [totals, categories] = await Promise.all([
      getExpenseTotals(api, applied),
      listExpenseCategories(api),
    ]);
    return { totals, categories };
  }, [api, applied]);
  const state = useAsync(load, [api, applied]);

  const loadExpenses = useCallback(
    (cursor: string | null) =>
      listExpenses(api, {
        ...applied,
        category_id: categoryId ?? undefined,
        cursor,
        limit: PAGE_LIMIT,
      }),
    [api, applied, categoryId],
  );
  const expenses = usePagedList(loadExpenses, [api, applied, categoryId]);
  const reloadAll = () => {
    state.reload();
    expenses.reload();
  };

  const apply = () => {
    setApplied({
      from: isValidIsoDate(from) ? from : undefined,
      to: isValidIsoDate(to) ? to : undefined,
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>ההוצאות התפעוליות של ארגמן. אינן משויכות לסניף או ללקוח.</Text>
      {/* Opens at the top of the screen (owner instruction, part F); stays open for the next one. */}
      <Button
        label={adding ? 'סגירה' : 'רישום הוצאה'}
        tone={adding ? 'secondary' : 'primary'}
        onPress={() => setAdding((value) => !value)}
      />
      {adding ? (
        <RecordExpenseCard
          categories={(state.data?.categories ?? []).filter((category) => category.is_active)}
          onDone={reloadAll}
        />
      ) : null}
      <Field label="מתאריך (YYYY-MM-DD, ריק = הכול)" value={from} onChangeText={setFrom} />
      <Field label="עד תאריך (YYYY-MM-DD, ריק = הכול)" value={to} onChangeText={setTo} />
      <Button label="סינון" tone="secondary" onPress={apply} />

      <Loaded state={state} notFound="ההוצאות לא נטענו.">
        {(page) => (
          <>
            <Picker
              label="קטגוריה"
              emptyLabel="כל הקטגוריות"
              options={page.categories.map((category) => ({
                value: category.id,
                label: category.name,
              }))}
              value={categoryId}
              onChange={setCategoryId}
            />

            <Card>
              <Row label="סך ההוצאות בתקופה" value={formatMoney(page.totals.total)} />
              <Text style={styles.hint}>
                {page.totals.from === null && page.totals.to === null
                  ? 'כל התקופה'
                  : `${formatIsoDate(page.totals.from ?? '')} – ${formatIsoDate(page.totals.to ?? '')}`}
              </Text>
            </Card>

            <Heading title="סיכום לפי קטגוריה" />
            {page.totals.by_category.length === 0 ? (
              <Text style={styles.hint}>אין הוצאות בתקופה הזו.</Text>
            ) : (
              page.totals.by_category.map((row) => (
                <Card key={row.category_id}>
                  <Row label={row.category_name} value={formatMoney(row.total)} />
                  <Text style={styles.hint}>{String(row.expense_count)} הוצאות</Text>
                </Card>
              ))
            )}

            <Heading title="ההוצאות" />
            <PagedList
              state={expenses}
              empty="אין הוצאות שעונות על הסינון הזה."
              notLoaded="ההוצאות לא נטענו."
            >
              {(items) =>
                items.map((expense) => (
                  <Card key={expense.id}>
                    <Row label={expense.category_name} value={formatMoney(expense.amount)} />
                    <Row label="תאריך" value={formatIsoDate(expense.date)} />
                    <Row label="תיאור" value={orDash(expense.description)} />
                    <Row
                      label="מקור"
                      value={EXPENSE_SOURCE_LABELS[expense.source] ?? expense.source}
                    />
                  </Card>
                ))
              }
            </PagedList>

            <CategoriesSection categories={page.categories} onDone={reloadAll} />

            <Button
              label="ייבוא הוצאות מאקסל"
              tone="secondary"
              onPress={() => router.push('/staff/expenses/imports')}
            />
            <Note>ההעלאה של קובץ האקסל עצמה נעשית מהמחשב; כל מה שאחריה — כאן.</Note>
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

function RecordExpenseCard({
  categories,
  onDone,
}: {
  categories: ExpenseCategory[];
  onDone: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');

  const canSubmit = categoryId !== null && isValidIsoDate(date) && amount.trim() !== '';

  const submit = () => {
    if (categoryId === null) return;
    action.run(async () => {
      await createExpense(api, {
        category_id: categoryId,
        date,
        // A decimal string, exactly as typed. Never parsed into a number here.
        amount: normaliseAmount(amount),
        description: optional(description),
      });
      setAmount('');
      setDescription('');
      onDone();
    }, 'ההוצאה נשמרה.');
  };

  return (
    <FormCard
      title="הוצאה חדשה"
      action={action}
      submitLabel="שמירת ההוצאה"
      onSubmit={submit}
      disabled={!canSubmit}
    >
      <Picker
        label="קטגוריה"
        options={categories.map((category) => ({ value: category.id, label: category.name }))}
        value={categoryId}
        onChange={setCategoryId}
        disabled={action.busy}
      />
      <Field
        label="תאריך (YYYY-MM-DD)"
        value={date}
        onChangeText={setDate}
        editable={!action.busy}
      />
      <Field
        label="סכום (מספר עשרוני בשקלים, למשל 1250.40)"
        value={amount}
        onChangeText={setAmount}
        keyboardType="decimal-pad"
        editable={!action.busy}
      />
      <Field
        label="תיאור"
        value={description}
        onChangeText={setDescription}
        multiline
        editable={!action.busy}
      />
    </FormCard>
  );
}

/**
 * The categories, managed here as on the web (DECISIONS.md section 16: an
 * owner-managed closed list). A retired category keeps its history and
 * takes no new expenses.
 */
function CategoriesSection({
  categories,
  onDone,
}: {
  categories: ExpenseCategory[];
  onDone: () => void;
}) {
  const { api } = useSession();
  const add = useAction();
  const [name, setName] = useState('');

  return (
    <>
      <FormCard
        title="קטגוריה חדשה"
        description="קטגוריה שהוצאה משימוש נשארת על ההוצאות הישנות ואינה מקבלת חדשות."
        action={add}
        submitLabel="הוספה"
        disabled={name.trim() === ''}
        onSubmit={() => {
          add.run(async () => {
            await createExpenseCategory(api, { name: name.trim() });
            setName('');
            onDone();
            return 'הפעולה נשמרה.';
          });
        }}
      >
        <Field label="שם הקטגוריה" value={name} onChangeText={setName} editable={!add.busy} />
      </FormCard>

      <Heading title="קטגוריות" />
      {categories.length === 0 ? (
        <Text style={styles.hint}>לא הוגדרו קטגוריות הוצאה.</Text>
      ) : (
        categories.map((category) => (
          <CategoryRow key={category.id} category={category} onDone={onDone} />
        ))
      )}
    </>
  );
}

function CategoryRow({ category, onDone }: { category: ExpenseCategory; onDone: () => void }) {
  const { api } = useSession();
  const edit = useAction();
  const [name, setName] = useState(category.name);
  const [active, setActive] = useState(category.is_active);

  return (
    <FormCard
      title={category.name}
      action={edit}
      submitLabel="שמירה"
      disabled={name.trim() === ''}
      onSubmit={() => {
        edit.run(async () => {
          await updateExpenseCategory(api, category.id, {
            name: optional(name),
            // A retired category keeps its history and takes no new expenses.
            is_active: active,
          });
          onDone();
          return 'הפעולה נשמרה.';
        });
      }}
    >
      {category.is_active ? null : <Badge label="הוצאה משימוש" />}
      <Field label="שם חדש" value={name} onChangeText={setName} editable={!edit.busy} />
      <Chip label="פעילה" active={active} disabled={edit.busy} onPress={() => setActive(!active)} />
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
