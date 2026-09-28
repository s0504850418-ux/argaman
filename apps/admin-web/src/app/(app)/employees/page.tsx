import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  inviteEmployee,
  listEmployees,
  resetEmployeeMfa,
  sendEmployeePasswordReset,
  updateEmployee,
} from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import { EMPLOYEE_ROLES, isMfaRole } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import {
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  PageHeader,
  PhoneLink,
  QuickAction,
  Section,
  SelectField,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { asEmployee, currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { orDash } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The staff list, and the role change management alone may make.
 *
 * Adding somebody starts from the button at the top (owner instruction 7ה,
 * 2026-09-24), which opens the invitation above the list rather than leaving
 * it at the bottom of a long page.
 *
 * Two absences on this screen are deliberate and both are stated on it. A
 * member of staff cannot be created here, because the row references an auth
 * identity and issuing one is a Supabase Auth admin operation rather than an
 * insert. And nobody may change their own role or status: each is a check on
 * the person making it, and a check somebody can
 * apply to themselves is not a check. The API refuses it; the screen does not
 * offer it.
 */

function isRole(value: string | undefined): value is EmployeeRole {
  return value !== undefined && (EMPLOYEE_ROLES as readonly string[]).includes(value);
}

function employeesHref(role: EmployeeRole | undefined): string {
  return role === undefined ? '/employees' : `/employees?role=${role}`;
}

/**
 * Bringing somebody onto the staff.
 *
 * No password is chosen here and none is shown: the identity service sends an
 * invitation to the address given, and the person sets their own secret at the
 * other end. This screen never holds a credential, which is the only
 * arrangement in which it cannot leak one.
 */
async function invite(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await inviteEmployee(serverApiClient(), {
      email: textField(formData, 'email'),
      full_name: textField(formData, 'full_name'),
      role: textField(formData, 'role') as EmployeeRole,
      phone: optionalTextField(formData, 'phone'),
      territory: optionalTextField(formData, 'territory'),
    });
  });

  revalidatePath('/employees');

  if (failure !== null) redirect(withError('/employees', failure));
  redirect(withDone('/employees'));
}

/** A reset link, to the address on the record and to no other. */
async function resetPassword(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await sendEmployeePasswordReset(serverApiClient(), textField(formData, 'employee_id'));
  });

  if (failure !== null) redirect(withError('/employees', failure));
  redirect(withDone('/employees'));
}

/**
 * Removing somebody's second factor, for a member of management who has lost
 * the phone with the authenticator app and the recovery codes too (Doc 2
 * §19.2). They sign in with their password afterwards and enrol again. The API
 * requires the person doing this to have answered their own second factor,
 * and records it in the audit log.
 */
async function resetMfa(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await resetEmployeeMfa(serverApiClient(), textField(formData, 'employee_id'));
  });

  if (failure !== null) redirect(withError('/employees', failure));
  redirect(withDone('/employees'));
}

async function update(formData: FormData) {
  'use server';

  const back = textField(formData, 'back') === '' ? '/employees' : textField(formData, 'back');
  const id = textField(formData, 'employee_id');

  const failure = await runAction(async () => {
    await updateEmployee(serverApiClient(), id, {
      role: textField(formData, 'role') as EmployeeRole,
      status: textField(formData, 'status') === 'disabled' ? 'disabled' : 'active',
    });
  });

  revalidatePath('/employees');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string; error?: string; done?: string; new?: string }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const role = isRole(params.role) ? params.role : undefined;
  const actor = await currentActor();
  const self = asEmployee(actor);
  const mayManage = hasRole(actor, ['owner_admin']);

  let employees: EmployeeSummary[];

  try {
    employees = await listEmployees(serverApiClient(), { role });
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const here = employeesHref(role);

  const columns: readonly Column<EmployeeSummary>[] = [
    { header: 'שם', cell: (employee) => employee.full_name },
    {
      header: 'תפקיד',
      cell: (employee) => EMPLOYEE_ROLE_LABELS[employee.role as EmployeeRole] ?? employee.role,
    },
    { header: 'טלפון', cell: (employee) => <PhoneLink phone={employee.phone} /> },
    { header: 'אזור', cell: (employee) => orDash(employee.territory) },
    ...(mayManage
      ? [
          {
            header: 'שינוי',
            cell: (employee: EmployeeSummary) =>
              employee.id === self?.id ? (
                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                  לא ניתן לשנות את עצמך
                </span>
              ) : (
                <form action={update} className="flex flex-wrap items-end gap-2">
                  <HiddenField name="back" value={here} />
                  <HiddenField name="employee_id" value={employee.id} />
                  <label className="text-sm">
                    <span className="mb-1 block">תפקיד</span>
                    <select
                      name="role"
                      defaultValue={employee.role}
                      className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
                    >
                      {EMPLOYEE_ROLES.map((value) => (
                        <option key={value} value={value}>
                          {EMPLOYEE_ROLE_LABELS[value]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-sm">
                    <span className="mb-1 block">מצב</span>
                    <select
                      name="status"
                      defaultValue="active"
                      className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
                    >
                      <option value="active">פעיל</option>
                      <option value="disabled">מושבת</option>
                    </select>
                  </label>
                  <SubmitButton label="שמירה" />
                </form>
              ),
          },
          {
            header: 'גישה',
            cell: (employee: EmployeeSummary) => (
              <div className="flex flex-wrap gap-2">
                <QuickAction
                  action={resetPassword}
                  label="שליחת קישור לאיפוס"
                  values={{ employee_id: employee.id }}
                />
                {employee.id !== self?.id && isMfaRole(employee.role) && (
                  <QuickAction
                    action={resetMfa}
                    label="איפוס אימות דו-שלבי"
                    tone="danger"
                    values={{ employee_id: employee.id }}
                  />
                )}
              </div>
            ),
          },
        ]
      : []),
  ];

  const tabs: FilterOption[] = [
    { href: employeesHref(undefined), label: 'הכול', active: role === undefined },
    ...EMPLOYEE_ROLES.map((value) => ({
      href: employeesHref(value),
      label: EMPLOYEE_ROLE_LABELS[value],
      active: role === value,
    })),
  ];

  return (
    <>
      <PageHeader
        title="צוות ארגמן"
        description="הרשימה מציגה עובדים פעילים בלבד. עובד שהושבת נעלם ממנה."
        {...(mayManage && !adding
          ? { actions: <LinkButton href="/employees?new=1" label="הוספת עובד" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'העדכון נשמר.' : undefined} />

      {mayManage && adding && (
        <Section
          title="הוספת עובד"
          description="ההזמנה נשלחת בדוא״ל, והעובד בוחר סיסמה בעצמו. המערכת אינה מייצרת סיסמה, אינה מציגה אחת ואינה שומרת אחת."
        >
          <FormCard title="הזמנת עובד חדש" action={invite}>
            <TextField name="full_name" label="שם מלא" required />
            <TextField name="email" label="דוא״ל" type="email" required />
            <SelectField
              name="role"
              label="תפקיד"
              required
              options={EMPLOYEE_ROLES.map((value) => ({
                value,
                label: EMPLOYEE_ROLE_LABELS[value],
              }))}
            />
            <TextField name="phone" label="טלפון" />
            <TextField name="territory" label="אזור" />
            <SubmitButton label="שליחת הזמנה" />
          </FormCard>
          <p className="mt-2 text-sm">
            <a href="/employees" className="text-violet-700 hover:underline dark:text-violet-400">
              ביטול
            </a>
          </p>
        </Section>
      )}

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={employees}
        rowKey={(employee) => employee.id}
        empty="אין עובדים פעילים בתפקיד הזה."
      />
    </>
  );
}
