import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { correctExpense, getExpense, listExpenseCategories } from '@argaman/api-client';
import type { ExpenseCategory, ExpenseDetail, ExpenseSummary } from '@argaman/api-client';
import {
  Badge,
  Card,
  Chip,
  Field,
  Row,
  formatInstant,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { expenseClassificationLabel } from '@argaman/shared-types';
import type { ExpenseCostClass, ExpenseFixedKind } from '@argaman/shared-types';

import { FilterRow, FormCard, Heading, Loaded, Picker } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One expense, its correction chain, and the correction form — the phone's
 * copy of the web's `/expenses/[id]` (DECISIONS.md sections 18 and 41).
 *
 * An expense is never edited and never deleted. A correction is a new row that
 * cancels the original and replaces it (or cancels it with nothing in its
 * place), with the reason, who and when; both rows stay and only the latest
 * counts. The person who recorded it corrects their own; the owner, any;
 * payroll, the owner only — the server and the database hold the same.
 */

const CHOICES: Readonly<
  Record<string, { costClass: ExpenseCostClass; fixedKind: ExpenseFixedKind | null; label: string }>
> = {
  direct: { costClass: 'direct', fixedKind: null, label: 'ישירה' },
  field_crew: { costClass: 'fixed', fixedKind: 'field_crew', label: 'קבועה · צוות שטח' },
  overhead: { costClass: 'fixed', fixedKind: 'overhead', label: 'קבועה · תקורה' },
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
  effective: 'בתוקף',
  superseded: 'הוחלפה בתיקון',
  void: 'ביטול',
};

function choiceOf(expense: ExpenseSummary): string {
  if (expense.cost_class === 'direct') return 'direct';
  return expense.fixed_kind === 'field_crew' ? 'field_crew' : 'overhead';
}

export default function ExpenseScreen() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const load = useCallback(async () => {
    const [expense, categories] = await Promise.all([
      getExpense(api, id),
      listExpenseCategories(api).catch(() => [] as ExpenseCategory[]),
    ]);
    return { expense, categories };
  }, [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="ההוצאה לא נמצאה.">
      {({ expense, categories }) => (
        <ExpenseBody key={expense.id} expense={expense} categories={categories} />
      )}
    </Loaded>
  );
}

function ExpenseBody({
  expense,
  categories,
}: {
  expense: ExpenseDetail;
  categories: ExpenseCategory[];
}) {
  const { api, actor } = useSession();
  const router = useRouter();
  const action = useAction();
  const status = expense.status ?? 'effective';
  const isOwner = actor?.actor_type === 'employee' && actor.role === 'owner_admin';
  const mayCorrect =
    status === 'effective' &&
    (isOwner || (actor !== null && actor.id === expense.recorded_by_employee_id));

  const [categoryId, setCategoryId] = useState<string | null>(expense.category_id);
  const [date, setDate] = useState(expense.date);
  const [amount, setAmount] = useState(expense.amount);
  const [description, setDescription] = useState(expense.description ?? '');
  const [choice, setChoice] = useState(choiceOf(expense));
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] = useState('');

  const submit = () => {
    const picked = CHOICES[choice] ?? CHOICES.overhead!;
    action.run(async () => {
      const row = await correctExpense(api, expense.id, {
        reason: reason.trim(),
        void: cancel,
        ...(cancel
          ? {}
          : {
              category_id: categoryId,
              date: date.trim(),
              amount: amount.replace(/,/g, '').trim(),
              description: optional(description),
              cost_class: picked.costClass,
              fixed_kind: picked.fixedKind,
              // A direct cost keeps the customer, site and visit it named.
              ...(picked.costClass === 'direct'
                ? {
                    customer_id: expense.customer_id,
                    site_id: expense.site_id,
                    visit_id: expense.visit_id,
                  }
                : {}),
            }),
      });
      router.replace(`/staff/expenses/${row.id}`);
    }, 'התיקון נרשם.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>הוצאה · {expense.category_name}</Text>
      <Badge label={STATUS_LABELS[status] ?? status} />
      <Card>
        <Row label="תאריך" value={formatIsoDate(expense.date)} />
        <Row label="סכום" value={formatMoney(expense.amount)} />
        <Row
          label="סיווג"
          value={expenseClassificationLabel(expense.cost_class, expense.fixed_kind)}
        />
        <Row label="תיאור" value={orDash(expense.description)} />
        <Row
          label="נרשם על ידי"
          value={`${expense.recorded_by_name} · ${formatInstant(expense.created_at)}`}
        />
        {expense.correction_reason == null ? null : (
          <Row label="סיבת התיקון" value={expense.correction_reason} />
        )}
      </Card>

      {(expense.history ?? []).length > 1 ? (
        <>
          <Heading title="שרשרת התיקונים" description="מהמקורית ועד השורה שבתוקף." />
          {(expense.history ?? []).map((row) => (
            <Card
              key={row.id}
              {...(row.id === expense.id
                ? {}
                : { onPress: () => router.push(`/staff/expenses/${row.id}`) })}
            >
              <Row label={row.category_name} value={formatMoney(row.amount)} />
              <Row label="מצב" value={STATUS_LABELS[row.status ?? 'effective'] ?? '—'} />
              <Row label="סיבת התיקון" value={orDash(row.correction_reason ?? null)} />
              <Row
                label="נרשם על ידי"
                value={`${row.recorded_by_name} · ${formatInstant(row.created_at)}`}
              />
            </Card>
          ))}
        </>
      ) : null}

      {mayCorrect ? (
        <FormCard
          title="שורת תיקון"
          description="הוצאה לא נערכת ולא נמחקת: התיקון הוא שורה חדשה שמבטלת את המקורית ומחליפה אותה. הסיבה חובה ונשמרת עם שתי השורות."
          action={action}
          submitLabel="רישום התיקון"
          disabled={
            reason.trim() === '' || (!cancel && (categoryId === null || amount.trim() === ''))
          }
          onSubmit={submit}
        >
          <FilterRow>
            <Chip label="החלפה בשורה מתוקנת" active={!cancel} onPress={() => setCancel(false)} />
            <Chip label="ביטול בלי שורה מחליפה" active={cancel} onPress={() => setCancel(true)} />
          </FilterRow>
          {cancel ? null : (
            <>
              <Picker
                label="קטגוריה"
                options={categories
                  .filter((category) => category.is_active)
                  .map((category) => ({ value: category.id, label: category.name }))}
                value={categoryId}
                onChange={setCategoryId}
              />
              <Field label="תאריך (YYYY-MM-DD)" value={date} onChangeText={setDate} />
              <Field
                label="סכום"
                value={amount}
                onChangeText={setAmount}
                keyboardType="decimal-pad"
              />
              <Field label="תיאור" value={description} onChangeText={setDescription} multiline />
              <FilterRow>
                {Object.entries(CHOICES).map(([value, entry]) => (
                  <Chip
                    key={value}
                    label={entry.label}
                    active={choice === value}
                    onPress={() => setChoice(value)}
                  />
                ))}
              </FilterRow>
            </>
          )}
          <Field label="סיבת התיקון (חובה)" value={reason} onChangeText={setReason} multiline />
        </FormCard>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
});
