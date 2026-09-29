import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  createExpense,
  createExpenseCategory,
  getExpenseTotals,
  listCustomers,
  listExpenseCategories,
  listExpenses,
  listVisits,
  updateExpenseCategory,
} from '@argaman/api-client';
import type {
  CustomerSummary,
  ExpenseCategory,
  ExpenseSummary,
  ExpenseTotals,
} from '@argaman/api-client';
import { addDaysToIsoDate, businessDate, isValidIsoDate } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  Chip,
  DateField,
  Field,
  Note,
  NumberField,
  PagedList,
  Row,
  formatInstant,
  formatIsoDate,
  formatMoney,
  normaliseAmount,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { expenseClassificationLabel } from '@argaman/shared-types';
import type { ExpenseCostClass, ExpenseFixedKind } from '@argaman/shared-types';

import { FilterRow, FormCard, Heading, Loaded, Picker } from '@/components/staff-ui';
import { PAGE_LIMIT, optional, orDash, siteLabel, useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Argaman's own costs, on the phone — the web's screen in the owner's and the
 * office's hands (DECISIONS.md §18 mirror rule; §41 for what changed on
 * 2026-09-27).
 *
 * Open entry, closed financial view: every office employee records an
 * expense and sees the rows, each with who recorded it and when. Only
 * management sees totals, manages the categories and reaches the import, and
 * only management ever sees payroll — the API leaves it out of everything the
 * office is handed.
 *
 * The classification is preselected from the category and may be changed; a
 * direct cost may name a customer, a site or a visit. Amounts are typed as
 * decimal strings and submitted as typed.
 */
const EXPENSE_SOURCE_LABELS: Readonly<Record<string, string>> = {
  manual: 'הוזן ידנית',
  excel_import: 'יובא מאקסל',
};

/** How far back the visit picker reaches. A cost is recorded soon after the work. */
const VISIT_PICKER_DAYS = 45;

interface Classification {
  costClass: ExpenseCostClass;
  fixedKind: ExpenseFixedKind | null;
}

const CLASSIFICATION_CHOICES: readonly (Classification & { key: string; label: string })[] = [
  { key: 'direct', costClass: 'direct', fixedKind: null, label: 'ישירה' },
  { key: 'field_crew', costClass: 'fixed', fixedKind: 'field_crew', label: 'קבועה · צוות שטח' },
  { key: 'overhead', costClass: 'fixed', fixedKind: 'overhead', label: 'קבועה · תקורה' },
];

function sameClassification(left: Classification, right: Classification): boolean {
  return left.costClass === right.costClass && left.fixedKind === right.fixedKind;
}

function defaultOf(category: ExpenseCategory): Classification {
  return { costClass: category.default_cost_class, fixedKind: category.default_fixed_kind };
}

function attributionOf(expense: ExpenseSummary): string {
  const parts = [
    expense.customer_name,
    expense.site_name,
    expense.visit_date === null ? null : `ביקור ${formatIsoDate(expense.visit_date)}`,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? '—' : parts.join(' · ');
}

interface ExpensesPage {
  /** Management only: the office is never handed a total. */
  totals: ExpenseTotals | null;
  categories: ExpenseCategory[];
}

export default function StaffExpensesScreen() {
  const { actor } = useSession();
  const role = actor?.actor_type === 'employee' ? actor.role : null;
  if (role === 'owner_admin' || role === 'office_staff') {
    return <Expenses management={role === 'owner_admin'} />;
  }
  return (
    <View style={styles.content}>
      <Note>רישום ההוצאות פתוח למשרד ולהנהלה.</Note>
    </View>
  );
}

function Expenses({ management }: { management: boolean }) {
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
      management ? getExpenseTotals(api, applied) : Promise.resolve(null),
      listExpenseCategories(api),
    ]);
    return { totals, categories };
  }, [api, applied, management]);
  const state = useAsync(load, [api, applied, management]);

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
      <Text style={styles.hint}>
        {management
          ? 'ההוצאות התפעוליות של ארגמן: כל שורה עם הסיווג שלה ועם מי שרשם אותה.'
          : 'רישום ההוצאות של ארגמן. המשרד רושם ורואה את השורות; סיכומים וקטגוריית שכר — להנהלה בלבד.'}
      </Text>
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
      {/* Picked from the calendar, never typed (owner instruction, round 2a item 5,
          2026-09-29); an empty date still means every date, so each can be cleared. */}
      <DateField label="מתאריך" value={from} onChange={setFrom} placeholder="הכול" clearable />
      <DateField label="עד תאריך" value={to} onChange={setTo} placeholder="הכול" clearable />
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

            {page.totals === null ? null : (
              <>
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
                <Button
                  label="עלות שעת טכנאי"
                  tone="secondary"
                  onPress={() => router.push('/staff/expenses/hour-cost')}
                />
              </>
            )}

            <Heading title="ההוצאות" />
            <PagedList
              state={expenses}
              empty="אין הוצאות שעונות על הסינון הזה."
              notLoaded="ההוצאות לא נטענו."
            >
              {(items) =>
                items.map((expense) => (
                  <Card
                    key={expense.id}
                    onPress={() => router.push(`/staff/expenses/${expense.id}`)}
                  >
                    <Row label={expense.category_name} value={formatMoney(expense.amount)} />
                    {/* A correction row replaces the original; both stay (DECISIONS.md §41). */}
                    {expense.status === 'superseded' ? (
                      <Row label="מצב" value="הוחלפה בתיקון" />
                    ) : expense.status === 'void' ? (
                      <Row label="מצב" value="ביטול" />
                    ) : expense.corrects_expense_id != null ? (
                      <Row label="מצב" value={`תיקון: ${expense.correction_reason ?? ''}`} />
                    ) : null}
                    <Row label="תאריך" value={formatIsoDate(expense.date)} />
                    <Row
                      label="סיווג"
                      value={expenseClassificationLabel(expense.cost_class, expense.fixed_kind)}
                    />
                    <Row label="שיוך" value={attributionOf(expense)} />
                    <Row label="תיאור" value={orDash(expense.description)} />
                    <Row
                      label="מקור"
                      value={EXPENSE_SOURCE_LABELS[expense.source] ?? expense.source}
                    />
                    {/* On the row itself, not only in the audit log (owner instruction D.2). */}
                    <Row
                      label="נרשם על ידי"
                      value={`${expense.recorded_by_name} · ${formatInstant(expense.created_at)}`}
                    />
                  </Card>
                ))
              }
            </PagedList>

            {management ? (
              <>
                <CategoriesSection categories={page.categories} onDone={reloadAll} />

                <Button
                  label="ייבוא הוצאות מאקסל"
                  tone="secondary"
                  onPress={() => router.push('/staff/expenses/imports')}
                />
                <Note>ההעלאה של קובץ האקסל עצמה נעשית מהמחשב; כל מה שאחריה — כאן.</Note>
              </>
            ) : null}
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

function ClassificationChips({
  value,
  onChange,
  disabled,
}: {
  value: Classification | null;
  onChange: (next: Classification) => void;
  disabled: boolean;
}) {
  return (
    <FilterRow>
      {CLASSIFICATION_CHOICES.map((choice) => (
        <Chip
          key={choice.key}
          label={choice.label}
          active={value !== null && sameClassification(value, choice)}
          disabled={disabled}
          onPress={() => onChange({ costClass: choice.costClass, fixedKind: choice.fixedKind })}
        />
      ))}
    </FilterRow>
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
  const sites = useSites(api);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [classification, setClassification] = useState<Classification | null>(null);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [siteId, setSiteId] = useState<string | null>(null);
  const [visitId, setVisitId] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');

  const direct = classification?.costClass === 'direct';

  const loadCustomers = useCallback(
    (): Promise<CustomerSummary[]> =>
      listCustomers(api, { limit: PAGE_LIMIT }).then((page) => page.items),
    [api],
  );
  const customers = useAsync(loadCustomers, [api]);

  // The completed visits of the chosen site, recent enough to be what the cost was for.
  const loadVisits = useCallback(async () => {
    if (siteId === null) return [];
    const today = businessDate(new Date());
    const page = await listVisits(api, {
      site_id: siteId,
      status: 'completed',
      from: addDaysToIsoDate(today, -VISIT_PICKER_DAYS),
      to: today,
      limit: PAGE_LIMIT,
    });
    return page.items;
  }, [api, siteId]);
  const visits = useAsync(loadVisits, [api, siteId]);

  const chooseCategory = (next: string | null) => {
    setCategoryId(next);
    // The category's default is preselected; the person may change it below.
    const category = categories.find((candidate) => candidate.id === next);
    setClassification(category === undefined ? null : defaultOf(category));
  };

  const chooseClassification = (next: Classification) => {
    setClassification(next);
    if (next.costClass !== 'direct') {
      // An attribution belongs to a direct cost only.
      setCustomerId(null);
      setSiteId(null);
      setVisitId(null);
    }
  };

  const canSubmit =
    categoryId !== null && classification !== null && isValidIsoDate(date) && amount.trim() !== '';

  const submit = () => {
    if (categoryId === null || classification === null) return;
    action.run(async () => {
      await createExpense(api, {
        category_id: categoryId,
        date,
        // A decimal string, exactly as typed. Never parsed into a number here.
        amount: normaliseAmount(amount),
        description: optional(description),
        cost_class: classification.costClass,
        fixed_kind: classification.fixedKind,
        customer_id: direct ? customerId : null,
        site_id: direct ? siteId : null,
        visit_id: direct ? visitId : null,
      });
      setAmount('');
      setDescription('');
      setVisitId(null);
      onDone();
    }, 'ההוצאה נשמרה.');
  };

  return (
    <FormCard
      title="הוצאה חדשה"
      description="הסיווג נבחר מראש לפי הקטגוריה וניתן לשנותו."
      action={action}
      submitLabel="שמירת ההוצאה"
      onSubmit={submit}
      disabled={!canSubmit}
    >
      <Picker
        label="קטגוריה"
        options={categories.map((category) => ({
          value: category.id,
          label: `${category.name} · ${expenseClassificationLabel(category.default_cost_class, category.default_fixed_kind)}`,
        }))}
        value={categoryId}
        onChange={chooseCategory}
        disabled={action.busy}
      />
      <Text style={styles.fieldLabel}>סיווג עלות</Text>
      <ClassificationChips
        value={classification}
        onChange={chooseClassification}
        disabled={action.busy || categoryId === null}
      />
      <DateField label="תאריך" value={date} onChange={setDate} editable={!action.busy} />
      <NumberField
        label="סכום (מספר עשרוני בשקלים, למשל 1250.40)"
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

      {direct ? (
        <>
          <Text style={styles.hint}>
            שיוך הוצאה ישירה — לא חובה. ביקור ממלא את הסניף והלקוח; סניף ממלא את הלקוח.
          </Text>
          <Picker
            label="לקוח"
            emptyLabel="ללא שיוך"
            options={(customers.data ?? []).map((customer) => ({
              value: customer.id,
              label: customer.name,
            }))}
            value={customerId}
            onChange={setCustomerId}
            disabled={action.busy}
          />
          <Picker
            label="סניף"
            emptyLabel="ללא שיוך"
            options={(sites.data ?? []).map((site) => ({ value: site.id, label: siteLabel(site) }))}
            value={siteId}
            onChange={(next) => {
              setSiteId(next);
              setVisitId(null);
            }}
            disabled={action.busy}
          />
          {siteId === null ? null : (
            <Picker
              label={`ביקור שהושלם (${String(VISIT_PICKER_DAYS)} הימים האחרונים)`}
              emptyLabel="ללא שיוך"
              options={(visits.data ?? []).map((visit) => ({
                value: visit.id,
                label: formatIsoDate(visit.scheduled_date),
              }))}
              value={visitId}
              onChange={setVisitId}
              disabled={action.busy}
            />
          )}
        </>
      ) : null}
    </FormCard>
  );
}

/**
 * The categories, managed by the owner here as on the web (DECISIONS.md §16):
 * a name, the classification an expense in it starts with, and whether it is
 * payroll — closed to the office, for good. A retired category keeps its
 * history and takes no new expenses.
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
  const [classification, setClassification] = useState<Classification>({
    costClass: 'fixed',
    fixedKind: 'overhead',
  });
  const [payroll, setPayroll] = useState(false);

  return (
    <>
      <FormCard
        title="קטגוריה חדשה"
        description="קטגוריה שהוצאה משימוש נשארת על ההוצאות הישנות ואינה מקבלת חדשות. קטגוריית שכר חסומה למשרד ונשארת כזו."
        action={add}
        submitLabel="הוספה"
        disabled={name.trim() === ''}
        onSubmit={() => {
          add.run(async () => {
            await createExpenseCategory(api, {
              name: name.trim(),
              default_cost_class: classification.costClass,
              default_fixed_kind: classification.fixedKind,
              is_payroll: payroll,
            });
            setName('');
            setPayroll(false);
            onDone();
            return 'הפעולה נשמרה.';
          });
        }}
      >
        <Field label="שם הקטגוריה" value={name} onChangeText={setName} editable={!add.busy} />
        <Text style={styles.fieldLabel}>סיווג ברירת מחדל</Text>
        <ClassificationChips
          value={classification}
          onChange={setClassification}
          disabled={add.busy}
        />
        <Chip
          label="שכר (חסום למשרד, לצמיתות)"
          active={payroll}
          disabled={add.busy}
          onPress={() => setPayroll(!payroll)}
        />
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
  const [classification, setClassification] = useState<Classification>(defaultOf(category));
  const [payroll, setPayroll] = useState(category.is_payroll);

  return (
    <FormCard
      title={category.name}
      action={edit}
      submitLabel="שמירת הקטגוריה"
      disabled={name.trim() === ''}
      onSubmit={() => {
        edit.run(async () => {
          await updateExpenseCategory(api, category.id, {
            name: optional(name),
            // A retired category keeps its history and takes no new expenses.
            is_active: active,
            default_cost_class: classification.costClass,
            default_fixed_kind: classification.fixedKind,
            // Only ever turned on: a payroll category stays payroll.
            is_payroll: payroll && !category.is_payroll ? true : null,
          });
          onDone();
          return 'הפעולה נשמרה.';
        });
      }}
    >
      {category.is_active ? null : <Badge label="הוצאה משימוש" />}
      {category.is_payroll ? <Badge label="שכר — חסום למשרד" /> : null}
      <Field label="שם חדש" value={name} onChangeText={setName} editable={!edit.busy} />
      <Text style={styles.fieldLabel}>סיווג ברירת מחדל</Text>
      <ClassificationChips
        value={classification}
        onChange={setClassification}
        disabled={edit.busy}
      />
      <Chip label="פעילה" active={active} disabled={edit.busy} onPress={() => setActive(!active)} />
      {category.is_payroll ? null : (
        <Chip
          label="שכר (חסום למשרד, לצמיתות)"
          active={payroll}
          disabled={edit.busy}
          onPress={() => setPayroll(!payroll)}
        />
      )}
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  fieldLabel: { fontSize: T.help, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
});
