import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { correctExpense, getExpense, listExpenseCategories } from '@argaman/api-client';
import type { ExpenseCategory, ExpenseDetail, ExpenseSummary } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  ClosedSelect,
  DateField,
  ErrorPanel,
  FactsCard,
  Field,
  ListRow,
  NumberField,
  Row,
  SectionTitle,
  formatInstant,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { expenseClassificationLabel } from '@argaman/shared-types';
import type { ExpenseCostClass, ExpenseFixedKind } from '@argaman/shared-types';

import { Heading, Loaded } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One expense, its correction chain, and the correction — now a row opening
 * one sheet (round 2c), with the same rule as ever: an expense is never
 * edited and never deleted. A correction is a new row that cancels the
 * original and replaces it (or cancels it with nothing in its place), with
 * the reason, who and when; both rows stay and only the latest counts.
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

/** Where the expense came from, in words — the list screen no longer says it. */
const EXPENSE_SOURCE_LABELS: Readonly<Record<string, string>> = {
  manual: 'הוזן ידנית',
  excel_import: 'יובא מאקסל',
};

function choiceOf(expense: ExpenseSummary): string {
  if (expense.cost_class === 'direct') return 'direct';
  return expense.fixed_kind === 'field_crew' ? 'field_crew' : 'overhead';
}

function attributionOf(expense: ExpenseSummary): string {
  const parts = [
    expense.customer_name,
    expense.site_name,
    expense.visit_date === null ? null : `ביקור ${formatIsoDate(expense.visit_date)}`,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? '—' : parts.join(' · ');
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
  const { actor } = useSession();
  const router = useRouter();
  const status = expense.status ?? 'effective';
  const isOwner = actor?.actor_type === 'employee' && actor.role === 'owner_admin';
  const mayCorrect =
    status === 'effective' &&
    (isOwner || (actor !== null && actor.id === expense.recorded_by_employee_id));
  const [correcting, setCorrecting] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>הוצאה · {expense.category_name}</Text>
      <Badge label={STATUS_LABELS[status] ?? status} />
      <FactsCard>
        <Row label="תאריך" value={formatIsoDate(expense.date)} />
        <Row label="סכום" value={formatMoney(expense.amount)} />
        <Row
          label="סיווג"
          value={expenseClassificationLabel(expense.cost_class, expense.fixed_kind)}
        />
        <Row label="תיאור" value={orDash(expense.description)} />
        <Row label="שיוך" value={attributionOf(expense)} />
        <Row label="מקור" value={EXPENSE_SOURCE_LABELS[expense.source] ?? expense.source} />
        {/* On the record itself, not only in the audit log (owner instruction D.2). */}
        <Row
          label="נרשם על ידי"
          value={`${expense.recorded_by_name} · ${formatInstant(expense.created_at)}`}
        />
        {expense.correction_reason == null ? null : (
          <Row label="סיבת התיקון" value={expense.correction_reason} />
        )}
      </FactsCard>

      {(expense.history ?? []).length > 1 ? (
        <>
          <Heading title="שרשרת התיקונים" description="מהמקורית ועד השורה שבתוקף." />
          {(expense.history ?? []).map((row) => (
            <ListRow
              key={row.id}
              title={row.category_name}
              badge={STATUS_LABELS[row.status ?? 'effective'] ?? '—'}
              line2={`${formatMoney(row.amount)} · ${row.recorded_by_name} · ${formatInstant(row.created_at)}`}
              {...(row.correction_reason == null
                ? {}
                : { line3: `הסיבה: ${row.correction_reason}` })}
              {...(row.id === expense.id
                ? {}
                : { onPress: () => router.push(`/staff/expenses/${row.id}`) })}
            />
          ))}
        </>
      ) : null}

      {mayCorrect ? (
        <>
          <SectionTitle>עוד פעולות</SectionTitle>
          <ActionRow
            title="שורת תיקון"
            explanation="שורה חדשה שמבטלת את המקורית ומחליפה אותה; הסיבה חובה ונשמרת עם שתיהן"
            onPress={() => setCorrecting(true)}
          />
        </>
      ) : null}
      {correcting ? (
        <CorrectionSheet
          expense={expense}
          categories={categories}
          onClose={() => setCorrecting(false)}
        />
      ) : null}
    </ScrollView>
  );
}

/** The correction, in its sheet: replace with a corrected row, or cancel. */
function CorrectionSheet({
  expense,
  categories,
  onClose,
}: {
  expense: ExpenseDetail;
  categories: ExpenseCategory[];
  onClose: () => void;
}) {
  const { api } = useSession();
  const router = useRouter();
  const action = useAction();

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
    <BottomSheet
      visible
      title="שורת תיקון"
      explanation="הוצאה לא נערכת ולא נמחקת: התיקון הוא שורה חדשה שמבטלת את המקורית ומחליפה אותה."
      submitLabel="רישום התיקון"
      cancelLabel="חזרה להוצאה"
      busy={action.busy}
      submitDisabled={
        reason.trim() === '' || (!cancel && (categoryId === null || amount.trim() === ''))
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <ScrollView
        style={styles.sheetScroll}
        contentContainerStyle={styles.sheetScrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <ClosedSelect
          label="סוג התיקון"
          value={cancel ? 'void' : 'replace'}
          onChange={(next) => setCancel(next === 'void')}
          options={[
            { value: 'replace', label: 'החלפה בשורה מתוקנת' },
            { value: 'void', label: 'ביטול בלי שורה מחליפה' },
          ]}
          disabled={action.busy}
        />
        {cancel ? null : (
          <>
            <ClosedSelect
              label="קטגוריה"
              value={categoryId}
              onChange={setCategoryId}
              options={categories
                .filter((category) => category.is_active)
                .map((category) => ({ value: category.id, label: category.name }))}
              disabled={action.busy}
            />
            <DateField label="תאריך" value={date} onChange={setDate} editable={!action.busy} />
            <NumberField
              label="סכום"
              kind="decimal"
              value={amount}
              onChangeText={setAmount}
              editable={!action.busy}
            />
            <Field
              label="תיאור"
              value={description}
              onChangeText={setDescription}
              multiline
              editable={!action.busy}
            />
            <ClosedSelect
              label="סיווג עלות"
              value={choice}
              onChange={setChoice}
              options={Object.entries(CHOICES).map(([value, entry]) => ({
                value,
                label: entry.label,
              }))}
              disabled={action.busy}
            />
          </>
        )}
        <Field
          label="סיבת התיקון (חובה)"
          value={reason}
          onChangeText={setReason}
          multiline
          editable={!action.busy}
        />
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  sheetScroll: { maxHeight: 420 },
  sheetScrollContent: { gap: 10 },
});
