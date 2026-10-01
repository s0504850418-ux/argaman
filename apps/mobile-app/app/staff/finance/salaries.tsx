import { useCallback, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getSalaryHistory, listSalaries, recordSalary } from '@argaman/api-client';
import type { SalaryHistory, SalaryListItem } from '@argaman/api-client';
import { filterTeamDirectory, groupTeamDirectory } from '@argaman/client-core';
import { isValidIsoDate } from '@argaman/business-rules';
import {
  BottomSheet,
  ClosedSelect,
  DateField,
  Empty,
  ErrorPanel,
  Field,
  ListRow,
  Note,
  NumberField,
  SearchField,
  SectionTitle,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;

/**
 * Salaries (owner approval 2026-10-01, finding 19: "מאשר משכורות"): what
 * each employee costs a month — a global monthly wage, a company car and
 * its cost, benefit lines. The owner's alone, on a screen of its own under
 * כספים; grouped exactly like the employee screens (management, senior
 * technicians, office, technicians), searched with the one search field,
 * headed by the staff's monthly total — the server's figure, like every sum.
 *
 * Recording is append-only: a raise is a new record with its own effective
 * date, and the history stays on the card. Nothing here creates an expense
 * or touches a charge — display and record only.
 */

export default function StaffSalariesScreen() {
  return (
    <OwnerOnly>
      <Salaries />
    </OwnerOnly>
  );
}

/** Four free benefit lines, same capability as the web form. */
const BENEFIT_LINES = [0, 1, 2, 3] as const;

function Salaries() {
  const { api } = useSession();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<SalaryListItem | null>(null);
  const action = useAction();

  const load = useCallback(() => listSalaries(api), [api]);
  const state = useAsync(load, [api]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Loaded state={state} notFound="המשכורות לא נטענו.">
        {(list) => {
          const named = list.items.map((item) => ({ ...item, name: item.full_name }));
          const shown = filterTeamDirectory(named, q);
          const groups = groupTeamDirectory(shown);
          return (
            <>
              <Text style={styles.heading}>
                {`עלות שכר חודשית · ${formatMoney(list.monthly_total)}`}
              </Text>
              <Text style={styles.hint}>
                שכר + רכב + הטבות של הרשומות שבתוקף. עובד שטרם הוזן לו שכר אינו נספר.
              </Text>
              <SearchField value={q} onChangeText={setQ} placeholder="חיפוש עובד" />
              {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
              {groups.length === 0 ? (
                <Empty label="לא נמצאו עובדים." />
              ) : (
                groups.map((group) => (
                  <Section key={group.role} name={group.name} entries={group.entries}>
                    {group.entries.map((item) => (
                      <ListRow
                        key={item.employee_id}
                        title={item.full_name}
                        line2={
                          item.salary === null
                            ? 'טרם הוזן'
                            : `${formatMoney(item.salary.total_monthly_cost)} לחודש`
                        }
                        onPress={() => setEditing(item)}
                      />
                    ))}
                  </Section>
                ))
              )}
              {editing === null ? null : (
                <SalarySheet
                  item={editing}
                  action={action}
                  onClose={() => setEditing(null)}
                  onDone={state.reload}
                />
              )}
            </>
          );
        }}
      </Loaded>
    </ScrollView>
  );
}

function Section({
  name,
  entries,
  children,
}: {
  name: string;
  entries: readonly unknown[];
  children: ReactNode;
}) {
  return (
    <>
      <SectionTitle>{`${name} · ${hebrewCount(entries.length, 'עובד אחד', 'עובדים')}`}</SectionTitle>
      {children}
    </>
  );
}

/**
 * The salary card: the record in force, the appended history, and the form
 * that writes the next record. The employee is fixed — the card was opened
 * from their row; nobody is entered twice.
 */
function SalarySheet({
  item,
  action,
  onClose,
  onDone,
}: {
  item: SalaryListItem;
  action: ReturnType<typeof useAction>;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useSession();
  const current = item.salary;
  const [monthlySalary, setMonthlySalary] = useState(current?.monthly_salary ?? '');
  const [car, setCar] = useState<'none' | 'company'>(
    current?.car_provided === true ? 'company' : 'none',
  );
  const [carCost, setCarCost] = useState(current?.car_monthly_cost ?? '');
  const [benefits, setBenefits] = useState<{ description: string; amount: string }[]>(
    BENEFIT_LINES.map((index) => current?.benefits[index] ?? { description: '', amount: '' }),
  );
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [note, setNote] = useState('');

  const historyLoad = useCallback(
    () => getSalaryHistory(api, item.employee_id),
    [api, item.employee_id],
  );
  const history = useAsync<SalaryHistory>(historyLoad, [api, item.employee_id]);

  const filledBenefits = useMemo(
    () =>
      benefits.filter(
        (benefit) => benefit.description.trim() !== '' && benefit.amount.trim() !== '',
      ),
    [benefits],
  );

  const submit = () => {
    action.run(async () => {
      await recordSalary(api, {
        employee_id: item.employee_id,
        monthly_salary: monthlySalary,
        car_provided: car === 'company',
        car_monthly_cost: car === 'company' && carCost !== '' ? carCost : null,
        benefits: filledBenefits,
        note: note.trim() === '' ? null : note,
        effective_from: effectiveFrom,
      });
      onClose();
      onDone();
      return `נרשמה רשומת שכר ל${item.full_name} מתאריך ${formatIsoDate(effectiveFrom)}.`;
    });
  };

  return (
    <BottomSheet
      visible
      title={`שכר · ${item.full_name}`}
      explanation="שינוי שכר נרשם כרשומה חדשה עם תאריך תחילת תוקף — ההיסטוריה נשמרת ואינה נמחקת. גלובלי בלבד, בלי חישובי מס ובלי תלוש."
      submitLabel="רישום שכר"
      cancelLabel="חזרה"
      busy={action.busy}
      submitDisabled={monthlySalary.trim() === '' || !isValidIsoDate(effectiveFrom)}
      onSubmit={submit}
      onClose={onClose}
    >
      <NumberField
        label="משכורת חודשית (₪, ברוטו, גלובלי)"
        kind="decimal"
        value={monthlySalary}
        onChangeText={setMonthlySalary}
        editable={!action.busy}
      />
      <ClosedSelect
        label="רכב"
        value={car}
        onChange={(next) => setCar(next === 'company' ? 'company' : 'none')}
        options={[
          { value: 'none', label: 'אין' },
          { value: 'company', label: 'רכב חברה' },
        ]}
      />
      {car === 'company' ? (
        <NumberField
          label="עלות רכב חודשית (₪)"
          kind="decimal"
          value={carCost}
          onChangeText={setCarCost}
          editable={!action.busy}
        />
      ) : null}
      {BENEFIT_LINES.map((index) => (
        <BenefitLine
          key={index}
          index={index}
          benefit={benefits[index] ?? { description: '', amount: '' }}
          disabled={action.busy}
          onChange={(next) =>
            setBenefits((previous) => previous.map((b, i) => (i === index ? next : b)))
          }
        />
      ))}
      <DateField
        label="תאריך תחילת תוקף"
        value={effectiveFrom}
        onChange={setEffectiveFrom}
        editable={!action.busy}
      />
      <Field label="הערה" value={note} onChangeText={setNote} editable={!action.busy} multiline />
      {current === null ? (
        <Note>טרם הוזן שכר לעובד. הרשומה הראשונה נקבעת כאן.</Note>
      ) : (
        <Note>
          {`בתוקף היום: ${formatMoney(current.total_monthly_cost)} לחודש (מ־${formatIsoDate(current.effective_from)}).`}
        </Note>
      )}
      {history.data === null
        ? null
        : history.data.records.map((record) => (
            <Text key={record.id} style={styles.historyLine}>
              {`מ־${formatIsoDate(record.effective_from)}: ${formatMoney(record.total_monthly_cost)} לחודש`}
            </Text>
          ))}
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
  historyLine: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});

/** One benefit line: a short description and its monthly amount. */
function BenefitLine({
  index,
  benefit,
  disabled,
  onChange,
}: {
  index: number;
  benefit: { description: string; amount: string };
  disabled: boolean;
  onChange: (next: { description: string; amount: string }) => void;
}) {
  return (
    <>
      <Field
        label={`הטבה ${String(index + 1)} — תיאור (טלפון, ארוחות, נסיעות...)`}
        value={benefit.description}
        onChangeText={(next) => onChange({ ...benefit, description: next })}
        editable={!disabled}
      />
      {benefit.description.trim() === '' ? null : (
        <NumberField
          label={`הטבה ${String(index + 1)} — סכום חודשי (₪)`}
          kind="decimal"
          value={benefit.amount}
          onChangeText={(next) => onChange({ ...benefit, amount: next })}
          editable={!disabled}
        />
      )}
    </>
  );
}
