import { useCallback, useEffect, useState } from 'react';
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
  ActionRow,
  BottomSheet,
  Button,
  ClosedSelect,
  DateField,
  ErrorPanel,
  Field,
  FilterButton,
  FilterSheet,
  ListRow,
  Note,
  NumberField,
  Row,
  SearchField,
  SectionTitle,
  formatIsoDate,
  formatMoney,
  normaliseAmount,
  usePagedList,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { expenseClassificationLabel, hebrewCount } from '@argaman/shared-types';
import type { ExpenseCostClass, ExpenseFixedKind } from '@argaman/shared-types';

import { Heading, Loaded, PagedList } from '@/components/staff-ui';
import { ToggleRow } from '@/components/toggle-row';
import { PAGE_LIMIT, optional, orDash, siteLabel, useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Argaman's own costs, on the phone, in the round-2c language: the one
 * search box, the closed category choice, the period behind the one filter
 * button, compact rows, and every form in a sheet. What a row no longer
 * carries — the attribution, the source, who recorded it — moved to the
 * expense's own screen, not out of the app.
 *
 * Open entry, closed financial view: every office employee records an
 * expense and sees the rows. Only management sees totals, manages the
 * categories and reaches the import, and only management ever sees payroll —
 * the API leaves it out of everything the office is handed.
 */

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

function classificationKey(value: Classification): string {
  if (value.costClass === 'direct') return 'direct';
  return value.fixedKind === 'field_crew' ? 'field_crew' : 'overhead';
}

function classificationOf(key: string): Classification {
  const choice = CLASSIFICATION_CHOICES.find((candidate) => candidate.key === key);
  return choice ?? { costClass: 'fixed', fixedKind: 'overhead' };
}

function defaultOf(category: ExpenseCategory): Classification {
  return { costClass: category.default_cost_class, fixedKind: category.default_fixed_kind };
}

/** A correction row replaces the original; both stay (DECISIONS.md §41). */
function statusLine(expense: ExpenseSummary): string | null {
  if (expense.status === 'superseded') return 'הוחלפה בתיקון';
  if (expense.status === 'void') return 'ביטול';
  if (expense.corrects_expense_id != null) return `תיקון: ${expense.correction_reason ?? ''}`;
  return null;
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

  const [search, setSearch] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);

  // The box filters as typed (principle 6); the request follows a breath
  // later, answered by the server over all the expenses (round 2d item 1.3).
  useEffect(() => {
    const timer = setTimeout(() => setAppliedQ(search.trim()), 350);
    return () => clearTimeout(timer);
  }, [search]);
  const [applied, setApplied] = useState<{
    from?: string | undefined;
    to?: string | undefined;
    /** A CLASSIFICATION_CHOICES key, or null for every classification. */
    classification?: string | undefined;
  }>({});
  const [draftFrom, setDraftFrom] = useState('');
  const [draftTo, setDraftTo] = useState('');
  const [draftClassification, setDraftClassification] = useState('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const recordAction = useAction();
  const activeFilters =
    (applied.from === undefined ? 0 : 1) +
    (applied.to === undefined ? 0 : 1) +
    (applied.classification === undefined ? 0 : 1);

  const load = useCallback(async (): Promise<ExpensesPage> => {
    const [totals, categories] = await Promise.all([
      // The totals answer the period; the classification narrows the rows only.
      management
        ? getExpenseTotals(api, { from: applied.from, to: applied.to })
        : Promise.resolve(null),
      listExpenseCategories(api),
    ]);
    return { totals, categories };
  }, [api, applied.from, applied.to, management]);
  const state = useAsync(load, [api, applied.from, applied.to, management]);

  const loadExpenses = useCallback(
    (cursor: string | null) => {
      const classification =
        applied.classification === undefined ? null : classificationOf(applied.classification);
      return listExpenses(api, {
        from: applied.from,
        to: applied.to,
        cost_class: classification?.costClass,
        fixed_kind: classification?.fixedKind ?? undefined,
        category_id: categoryId ?? undefined,
        q: appliedQ === '' ? undefined : appliedQ,
        cursor,
        limit: PAGE_LIMIT,
      });
    },
    [api, applied, categoryId, appliedQ],
  );
  const expenses = usePagedList(loadExpenses, [api, applied, categoryId, appliedQ]);
  const reloadAll = () => {
    state.reload();
    expenses.reload();
  };

  const applyPeriod = () => {
    setApplied({
      from: isValidIsoDate(draftFrom) ? draftFrom : undefined,
      to: isValidIsoDate(draftTo) ? draftTo : undefined,
      classification: draftClassification === 'all' ? undefined : draftClassification,
    });
    setFilterOpen(false);
  };
  const clearPeriod = () => {
    setDraftFrom('');
    setDraftTo('');
    setDraftClassification('all');
    setApplied({});
    setFilterOpen(false);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        {management
          ? 'ההוצאות התפעוליות של ארגמן: כל שורה עם הסיווג שלה ועם מי שרשם אותה.'
          : 'רישום ההוצאות של ארגמן. המשרד רושם ורואה את השורות; סיכומים וקטגוריית שכר — להנהלה בלבד.'}
      </Text>
      {/* Recording stays a top action (owner instruction, part F); the form is a sheet. */}
      <Button label="רישום הוצאה" onPress={() => setRecording(true)} />
      {recordAction.done === null ? null : <Text style={styles.done}>{recordAction.done}</Text>}
      {recording ? (
        <RecordExpenseSheet
          categories={(state.data?.categories ?? []).filter((category) => category.is_active)}
          action={recordAction}
          onClose={() => setRecording(false)}
          onDone={reloadAll}
        />
      ) : null}

      <SearchField value={search} onChangeText={setSearch} placeholder="חיפוש בהוצאות" />
      <FilterButton activeCount={activeFilters} onPress={() => setFilterOpen(true)} />
      <FilterSheet
        visible={filterOpen}
        activeCount={activeFilters}
        onApply={applyPeriod}
        onClear={clearPeriod}
        onClose={() => setFilterOpen(false)}
      >
        <DateField
          label="מתאריך"
          value={draftFrom}
          onChange={setDraftFrom}
          placeholder="הכול"
          clearable
        />
        <DateField
          label="עד תאריך"
          value={draftTo}
          onChange={setDraftTo}
          placeholder="הכול"
          clearable
        />
        {/* There is no supplier in the model; the classification is the second axis. */}
        <ClosedSelect
          label="סיווג עלות"
          value={draftClassification}
          onChange={setDraftClassification}
          options={[
            { value: 'all', label: 'כל הסיווגים' },
            ...CLASSIFICATION_CHOICES.map((choice) => ({
              value: choice.key,
              label: choice.label,
            })),
          ]}
        />
      </FilterSheet>

      <Loaded state={state} notFound="ההוצאות לא נטענו.">
        {(page) => (
          <>
            <ClosedSelect
              label="קטגוריה"
              value={categoryId ?? 'all'}
              onChange={(next) => setCategoryId(next === 'all' ? null : next)}
              options={[
                { value: 'all', label: 'כל הקטגוריות' },
                ...page.categories.map((category) => ({
                  value: category.id,
                  label: category.name,
                })),
              ]}
            />

            {page.totals === null ? null : (
              <>
                <Row label="סך ההוצאות בתקופה" value={formatMoney(page.totals.total)} />
                <Text style={styles.hint}>
                  {page.totals.from === null && page.totals.to === null
                    ? 'כל התקופה'
                    : `${formatIsoDate(page.totals.from ?? '')} – ${formatIsoDate(page.totals.to ?? '')}`}
                </Text>

                <Heading title="סיכום לפי קטגוריה" />
                {page.totals.by_category.length === 0 ? (
                  <Text style={styles.hint}>אין הוצאות בתקופה הזו.</Text>
                ) : (
                  page.totals.by_category.map((row) => (
                    <ListRow
                      key={row.category_id}
                      title={row.category_name}
                      line2={`${formatMoney(row.total)} · ${hebrewCount(row.expense_count, 'הוצאה אחת', 'הוצאות')}`}
                      onPress={() => setCategoryId(row.category_id)}
                    />
                  ))
                )}
                <ActionRow
                  title="עלות שעת טכנאי"
                  explanation="מחושבת מעלויות צוות השטח והשעות שבוצעו בפועל, חודש אחר חודש"
                  onPress={() => router.push('/staff/expenses/hour-cost')}
                />
              </>
            )}

            <SectionTitle>ההוצאות</SectionTitle>
            <PagedList
              state={expenses}
              empty="אין הוצאות שעונות על הסינון הזה."
              notLoaded="ההוצאות לא נטענו."
            >
              {(items) =>
                items.map((expense) => {
                  const status = statusLine(expense);
                  return (
                    <ListRow
                      key={expense.id}
                      title={orDash(expense.description)}
                      badge={expense.category_name}
                      line2={`${formatIsoDate(expense.date)} · ${formatMoney(expense.amount)}`}
                      {...(status === null ? {} : { line3: status })}
                      onPress={() => router.push(`/staff/expenses/${expense.id}`)}
                    />
                  );
                })
              }
            </PagedList>

            {management ? (
              <>
                <CategoriesSection categories={page.categories} onDone={reloadAll} />
                <ActionRow
                  title="ייבוא הוצאות מאקסל"
                  explanation="העלאה, בדיקה, תצוגה מקדימה ואישור — שלב אחר שלב, ובאמצע אדם"
                  onPress={() => router.push('/staff/expenses/imports')}
                />
              </>
            ) : null}
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

/** The whole entry form, in the one sheet the top action opens. */
function RecordExpenseSheet({
  categories,
  action,
  onClose,
  onDone,
}: {
  categories: ExpenseCategory[];
  action: ReturnType<typeof useAction>;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useSession();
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

  const chooseCategory = (next: string) => {
    setCategoryId(next);
    // The category's default is preselected; the person may change it below.
    const category = categories.find((candidate) => candidate.id === next);
    setClassification(category === undefined ? null : defaultOf(category));
  };

  const chooseClassification = (key: string) => {
    const next = classificationOf(key);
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
      onClose();
      onDone();
    }, 'ההוצאה נשמרה.');
  };

  return (
    <BottomSheet
      visible
      title="רישום הוצאה"
      explanation="הסיווג נבחר מראש לפי הקטגוריה וניתן לשנותו."
      submitLabel="שמירת ההוצאה"
      cancelLabel="חזרה להוצאות"
      busy={action.busy}
      submitDisabled={!canSubmit}
      onSubmit={submit}
      onClose={onClose}
    >
      <ScrollView
        style={styles.sheetScroll}
        contentContainerStyle={styles.sheetScrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <ClosedSelect
          label="קטגוריה"
          value={categoryId}
          onChange={chooseCategory}
          options={categories.map((category) => ({
            value: category.id,
            label: category.name,
            detail: expenseClassificationLabel(
              category.default_cost_class,
              category.default_fixed_kind,
            ),
          }))}
          disabled={action.busy}
        />
        <ClosedSelect
          label="סיווג עלות"
          value={classification === null ? null : classificationKey(classification)}
          onChange={chooseClassification}
          options={CLASSIFICATION_CHOICES.map((choice) => ({
            value: choice.key,
            label: choice.label,
          }))}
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
              שיוך הוצאה ישירה — לא חובה. בוחרים קודם לקוח (עסק); שדה הסניף מוצג כשנבחר לקוח, וביקור
              ממלא את הסניף והלקוח.
            </Text>
            <ClosedSelect
              label="לקוח (עסק)"
              value={customerId ?? 'none'}
              onChange={(next) => {
                setCustomerId(next === 'none' ? null : next);
                setSiteId(null);
                setVisitId(null);
              }}
              options={[
                { value: 'none', label: 'ללא שיוך' },
                ...(customers.data ?? []).map((customer) => ({
                  value: customer.id,
                  label: customer.name,
                })),
              ]}
              searchable
              disabled={action.busy}
            />
            {customerId === null ? null : (
              <ClosedSelect
                label="סניף"
                value={siteId ?? 'none'}
                onChange={(next) => {
                  setSiteId(next === 'none' ? null : next);
                  setVisitId(null);
                }}
                options={[
                  { value: 'none', label: 'שיוך ברמת הלקוח — ללא סניף' },
                  ...(sites.data ?? [])
                    .filter((site) => site.customer_id === customerId)
                    .map((site) => ({ value: site.id, label: site.name })),
                ]}
                disabled={action.busy}
              />
            )}
            {siteId === null ? null : (
              <ClosedSelect
                label={`ביקור שהושלם (${String(VISIT_PICKER_DAYS)} הימים האחרונים)`}
                value={visitId ?? 'none'}
                onChange={(next) => setVisitId(next === 'none' ? null : next)}
                options={[
                  { value: 'none', label: 'ללא שיוך' },
                  ...(visits.data ?? []).map((visit) => ({
                    value: visit.id,
                    label: formatIsoDate(visit.scheduled_date),
                  })),
                ]}
                disabled={action.busy}
              />
            )}
          </>
        ) : null}
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
      </ScrollView>
    </BottomSheet>
  );
}

/**
 * The categories, managed by the owner here as on the web (DECISIONS.md §16):
 * compact rows, each opening its sheet. A retired category keeps its history
 * and takes no new expenses; a payroll category is closed to the office, for
 * good.
 */
function CategoriesSection({
  categories,
  onDone,
}: {
  categories: ExpenseCategory[];
  onDone: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ExpenseCategory | null>(null);

  return (
    <>
      <Heading title="קטגוריות" />
      {categories.length === 0 ? (
        <Text style={styles.hint}>לא הוגדרו קטגוריות הוצאה.</Text>
      ) : (
        categories.map((category) => (
          <ListRow
            key={category.id}
            title={category.name}
            {...(category.is_active ? {} : { badge: 'הוצאה משימוש' })}
            line2={`${expenseClassificationLabel(category.default_cost_class, category.default_fixed_kind)}${category.is_payroll ? ' · שכר — חסום למשרד' : ''}`}
            onPress={() => setEditing(category)}
          />
        ))
      )}
      <ActionRow
        title="קטגוריה חדשה"
        explanation="קטגוריה שהוצאה משימוש נשארת על ההוצאות הישנות ואינה מקבלת חדשות"
        onPress={() => setAdding(true)}
      />
      {adding ? (
        <NewCategorySheet
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            onDone();
          }}
        />
      ) : null}
      {editing === null ? null : (
        <EditCategorySheet
          category={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            onDone();
          }}
        />
      )}
    </>
  );
}

function NewCategorySheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState('');
  const [classification, setClassification] = useState<Classification>({
    costClass: 'fixed',
    fixedKind: 'overhead',
  });
  const [payroll, setPayroll] = useState(false);

  const submit = () => {
    action.run(async () => {
      await createExpenseCategory(api, {
        name: name.trim(),
        default_cost_class: classification.costClass,
        default_fixed_kind: classification.fixedKind,
        is_payroll: payroll,
      });
      onDone();
    }, 'הקטגוריה נשמרה.');
  };

  return (
    <BottomSheet
      visible
      title="קטגוריה חדשה"
      explanation="קטגוריית שכר חסומה למשרד ונשארת כזו."
      submitLabel="הוספת הקטגוריה"
      cancelLabel="חזרה להוצאות"
      busy={action.busy}
      submitDisabled={name.trim() === ''}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field label="שם הקטגוריה" value={name} onChangeText={setName} editable={!action.busy} />
      <ClosedSelect
        label="סיווג ברירת מחדל"
        value={classificationKey(classification)}
        onChange={(key) => setClassification(classificationOf(key))}
        options={CLASSIFICATION_CHOICES.map((choice) => ({
          value: choice.key,
          label: choice.label,
        }))}
        disabled={action.busy}
      />
      <ToggleRow
        label="שכר (חסום למשרד, לצמיתות)"
        value={payroll}
        onChange={setPayroll}
        disabled={action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

function EditCategorySheet({
  category,
  onClose,
  onDone,
}: {
  category: ExpenseCategory;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState(category.name);
  const [active, setActive] = useState(category.is_active);
  const [classification, setClassification] = useState<Classification>(defaultOf(category));
  const [payroll, setPayroll] = useState(category.is_payroll);

  const submit = () => {
    action.run(async () => {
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
    }, 'הקטגוריה נשמרה.');
  };

  return (
    <BottomSheet
      visible
      title={category.name}
      explanation="קטגוריה שהוצאה משימוש נשארת על ההוצאות הישנות ואינה מקבלת חדשות."
      submitLabel="שמירת הקטגוריה"
      cancelLabel="חזרה להוצאות"
      busy={action.busy}
      submitDisabled={name.trim() === ''}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field label="שם חדש" value={name} onChangeText={setName} editable={!action.busy} />
      <ClosedSelect
        label="סיווג ברירת מחדל"
        value={classificationKey(classification)}
        onChange={(key) => setClassification(classificationOf(key))}
        options={CLASSIFICATION_CHOICES.map((choice) => ({
          value: choice.key,
          label: choice.label,
        }))}
        disabled={action.busy}
      />
      <ToggleRow label="פעילה" value={active} onChange={setActive} disabled={action.busy} />
      {category.is_payroll ? (
        <Text style={styles.hint}>קטגוריית שכר — חסומה למשרד, לצמיתות.</Text>
      ) : (
        <ToggleRow
          label="שכר (חסום למשרד, לצמיתות)"
          value={payroll}
          onChange={setPayroll}
          disabled={action.busy}
        />
      )}
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  /* The one long form a sheet holds scrolls inside it rather than past the screen. */
  sheetScroll: { maxHeight: 420 },
  sheetScrollContent: { gap: 10 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
