import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { getSalaryHistory, listSalaries, recordSalary } from '@argaman/api-client';
import type { SalaryListItem } from '@argaman/api-client';
import { filterTeamDirectory, groupTeamDirectory } from '@argaman/client-core';

import {
  CancelLink,
  DataTable,
  DateField,
  EmptyState,
  FormCard,
  FormError,
  FormSuccess,
  LinkButton,
  NumberField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  Stat,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import {
  moneyField,
  optionalMoneyField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { formatDate, formatMoney } from '@/lib/format';
import { serverApiClient } from '@/lib/api';

/**
 * Salaries (owner approval 2026-10-01, finding 19: "מאשר משכורות"): what
 * each employee costs a month — a global monthly wage, a company car and
 * its cost, free benefit lines. The owner's alone: the menu offers it to
 * nobody else, this page refuses every other role, and the API and RLS do
 * the same beneath it. Grouped like the employee screens, searched with the
 * one search field, headed by the server's monthly total.
 *
 * Recording is append-only — a raise is a new record with its own effective
 * date — and touches no other money: no expense, no hour cost, no charge.
 */

export const dynamic = 'force-dynamic';

const PAGE_PATH = '/finance/salaries';

/** Four free benefit lines, same capability as the phone's card. */
const BENEFIT_LINES = [1, 2, 3, 4] as const;

async function saveSalary(formData: FormData) {
  'use server';

  const employeeId = textField(formData, 'employee_id');
  const benefits = BENEFIT_LINES.map((index) => ({
    description: textField(formData, `benefit_description_${String(index)}`).trim(),
    amount: moneyField(formData, `benefit_amount_${String(index)}`),
  })).filter((benefit) => benefit.description !== '' && benefit.amount !== '');

  const failure = await runAction(async () => {
    await recordSalary(serverApiClient(), {
      employee_id: employeeId,
      monthly_salary: moneyField(formData, 'monthly_salary'),
      car_provided: textField(formData, 'car') === 'company',
      car_monthly_cost:
        textField(formData, 'car') === 'company'
          ? optionalMoneyField(formData, 'car_monthly_cost')
          : null,
      benefits,
      note: optionalTextField(formData, 'note'),
      effective_from: textField(formData, 'effective_from'),
    });
  });

  revalidatePath(PAGE_PATH);
  if (failure !== null) redirect(withError(`${PAGE_PATH}?employee=${employeeId}`, failure));
  redirect(withDone(PAGE_PATH));
}

export default async function SalariesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; employee?: string; error?: string; done?: string }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="משכורות" />
        <EmptyState label="המסך הזה שמור לבעלים." />
      </>
    );
  }

  const list = await listSalaries(serverApiClient());
  const q = params.q ?? '';
  const named = list.items.map((item) => ({ ...item, name: item.full_name }));
  const groups = groupTeamDirectory(filterTeamDirectory(named, q));

  const editing =
    params.employee === undefined
      ? null
      : (list.items.find((item) => item.employee_id === params.employee) ?? null);
  const history =
    editing === null
      ? null
      : await getSalaryHistory(serverApiClient(), editing.employee_id).catch(() => null);

  const columns: readonly Column<SalaryListItem & { name: string }>[] = [
    {
      header: 'עובד',
      cell: (row) => (
        <RowLink href={`${PAGE_PATH}?employee=${row.employee_id}`} label={row.full_name} />
      ),
    },
    {
      header: 'עלות חודשית',
      cell: (row) =>
        row.salary === null ? 'טרם הוזן' : formatMoney(row.salary.total_monthly_cost),
      numeric: true,
    },
    {
      header: 'בתוקף מ־',
      cell: (row) => (row.salary === null ? '—' : formatDate(row.salary.effective_from)),
    },
  ];

  return (
    <>
      <PageHeader
        title="משכורות"
        description="שכר חודשי גלובלי לעובד, רכב והטבות — רישום ותצוגה בלבד, בלי קשר להוצאות ולחיובים. שינוי שכר נרשם כרשומה חדשה עם תאריך תוקף."
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'רשומת השכר נרשמה.' : undefined} />

      <Stat
        label="עלות שכר חודשית"
        value={formatMoney(list.monthly_total)}
        hint="שכר + רכב + הטבות של הרשומות שבתוקף. עובד שטרם הוזן אינו נספר."
      />

      {/* The one search field, as a form: no script, the address carries it. */}
      <form method="get" action={PAGE_PATH} className="my-4 flex items-end gap-2">
        <TextField name="q" label="חיפוש עובד" defaultValue={q} />
        <SubmitButton label="חיפוש" />
      </form>

      {editing !== null && (
        <Section title={`שכר · ${editing.full_name}`}>
          <FormCard
            title="רישום רשומת שכר חדשה"
            description="הרשומה נוספת להיסטוריה מתאריך התוקף; שום רשומה קודמת אינה נמחקת. גלובלי בלבד — בלי חישובי מס ובלי תלוש."
            action={saveSalary}
          >
            <input type="hidden" name="employee_id" value={editing.employee_id} />
            <NumberField
              name="monthly_salary"
              label="משכורת חודשית (₪, ברוטו, גלובלי)"
              kind="decimal"
              required
              {...(editing.salary === null ? {} : { defaultValue: editing.salary.monthly_salary })}
            />
            <SelectField
              name="car"
              label="רכב"
              defaultValue={editing.salary?.car_provided === true ? 'company' : 'none'}
              options={[
                { value: 'none', label: 'אין' },
                { value: 'company', label: 'רכב חברה' },
              ]}
            />
            <NumberField
              name="car_monthly_cost"
              label="עלות רכב חודשית (₪)"
              kind="decimal"
              hint="נרשמת רק כשנבחר רכב חברה."
              {...(editing.salary?.car_monthly_cost == null
                ? {}
                : { defaultValue: editing.salary.car_monthly_cost })}
            />
            {BENEFIT_LINES.map((index) => (
              <div key={index} className="grid grid-cols-2 gap-2">
                <TextField
                  name={`benefit_description_${String(index)}`}
                  label={`הטבה ${String(index)} — תיאור`}
                  {...(editing.salary?.benefits[index - 1] === undefined
                    ? {}
                    : { defaultValue: editing.salary.benefits[index - 1]!.description })}
                />
                <NumberField
                  name={`benefit_amount_${String(index)}`}
                  label="סכום חודשי (₪)"
                  kind="decimal"
                  {...(editing.salary?.benefits[index - 1] === undefined
                    ? {}
                    : { defaultValue: editing.salary.benefits[index - 1]!.amount })}
                />
              </div>
            ))}
            <DateField name="effective_from" label="תאריך תחילת תוקף" required />
            <TextField name="note" label="הערה" />
            <SubmitButton label="רישום שכר" />
          </FormCard>
          {history !== null && history.records.length > 0 && (
            <div className="mt-3 space-y-1 text-sm text-muted">
              {history.records.map((record) => (
                <p key={record.id}>
                  {`מ־${formatDate(record.effective_from)}: ${formatMoney(record.total_monthly_cost)} לחודש`}
                </p>
              ))}
            </div>
          )}
          <CancelLink href={PAGE_PATH} />
        </Section>
      )}

      {groups.length === 0 ? (
        <EmptyState label="לא נמצאו עובדים." />
      ) : (
        groups.map((group) => (
          <Section key={group.role} title={`${group.name} · ${String(group.entries.length)}`}>
            <DataTable
              columns={columns}
              rows={group.entries}
              rowKey={(row) => row.employee_id}
              empty="אין עובדים בקטגוריה."
            />
          </Section>
        ))
      )}

      {editing === null && params.employee !== undefined && <EmptyState label="העובד לא נמצא." />}
      {q !== '' && <LinkButton href={PAGE_PATH} label="ניקוי החיפוש" />}
    </>
  );
}
