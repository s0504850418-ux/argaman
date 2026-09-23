import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  createExpense,
  getExpenseTotals,
  listExpenseCategories,
  listExpenses,
} from '@argaman/api-client';
import type { ExpenseCategory, ExpenseSummary, ExpenseTotals } from '@argaman/api-client';
import { isValidIsoDate } from '@argaman/business-rules';
import {
  Button,
  Card,
  Field,
  Note,
  Row,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { FormCard, Heading, Loaded, OwnerOnly, Picker } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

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
  expenses: ExpenseSummary[];
  nextCursor: string | null;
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

  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [applied, setApplied] = useState<{ from?: string | undefined; to?: string | undefined }>(
    {},
  );

  const load = useCallback(async (): Promise<ExpensesPage> => {
    const [page, totals, categories] = await Promise.all([
      listExpenses(api, { ...applied, category_id: categoryId ?? undefined, limit: 50 }),
      getExpenseTotals(api, applied),
      listExpenseCategories(api),
    ]);
    return {
      expenses: page.items,
      nextCursor: page.meta.next_cursor ?? null,
      totals,
      categories,
    };
  }, [api, applied, categoryId]);
  const state = useAsync(load, [api, applied, categoryId]);

  const apply = () => {
    setApplied({
      from: isValidIsoDate(from) ? from : undefined,
      to: isValidIsoDate(to) ? to : undefined,
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>ההוצאות התפעוליות של ארגמן. אינן משויכות לאתר או ללקוח.</Text>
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
            {page.expenses.length === 0 ? (
              <Text style={styles.hint}>אין הוצאות שעונות על הסינון הזה.</Text>
            ) : (
              page.expenses.map((expense) => (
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
            )}
            {page.nextCursor === null ? null : (
              <Note>מוצגות 50 ההוצאות האחרונות. צמצמו בסינון כדי לראות ישנות יותר.</Note>
            )}

            <RecordExpenseCard
              categories={page.categories.filter((category) => category.is_active)}
              onDone={state.reload}
            />

            <Note>ייבוא הוצאות מאקסל וניהול הקטגוריות נעשים בממשק הניהול במחשב בלבד.</Note>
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
        amount: amount.trim(),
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

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
