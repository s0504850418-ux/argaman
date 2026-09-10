import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { listEmployees, updateEmployee } from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import { EMPLOYEE_ROLES } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import {
  BlockedNotice,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormError,
  FormSuccess,
  HiddenField,
  PageHeader,
  Section,
  SubmitButton,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { asEmployee, currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { orDash } from '@/lib/format';
import { booleanField, runAction, textField, withDone, withError } from '@/lib/forms';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The staff list, and the role change management alone may make.
 *
 * Two absences on this screen are deliberate and both are stated on it. A
 * member of staff cannot be created here, because the row references an auth
 * identity and issuing one is a Supabase Auth admin operation rather than an
 * insert. And nobody may change their own role, status or override flag: each
 * of the three is a check on the person making it, and a check somebody can
 * apply to themselves is not a check. The API refuses it; the screen does not
 * offer it.
 */

function isRole(value: string | undefined): value is EmployeeRole {
  return value !== undefined && (EMPLOYEE_ROLES as readonly string[]).includes(value);
}

function employeesHref(role: EmployeeRole | undefined): string {
  return role === undefined ? '/employees' : `/employees?role=${role}`;
}

async function update(formData: FormData) {
  'use server';

  const back = textField(formData, 'back') === '' ? '/employees' : textField(formData, 'back');
  const id = textField(formData, 'employee_id');

  const failure = await runAction(async () => {
    await updateEmployee(serverApiClient(), id, {
      role: textField(formData, 'role') as EmployeeRole,
      status: textField(formData, 'status') === 'disabled' ? 'disabled' : 'active',
      // Only submitted from a row that already holds the management role; the
      // table refuses the flag for anybody else, and so does the route.
      tenant_boundary_override_enabled: formData.has('override_present')
        ? booleanField(formData, 'tenant_boundary_override_enabled')
        : null,
    });
  });

  revalidatePath('/employees');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string; error?: string; done?: string }>;
}) {
  const params = await searchParams;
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
    { header: 'טלפון', cell: (employee) => orDash(employee.phone) },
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
                  {employee.role === 'owner_admin' && (
                    <>
                      <HiddenField name="override_present" value="1" />
                      <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" name="tenant_boundary_override_enabled" value="1" />
                        <span>עקיפת גבול לקוח</span>
                      </label>
                    </>
                  )}
                  <SubmitButton label="שמירה" />
                </form>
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
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'העדכון נשמר.' : undefined} />

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={employees}
        rowKey={(employee) => employee.id}
        empty="אין עובדים פעילים בתפקיד הזה."
      />

      {mayManage && (
        <Section title="עקיפת גבול הלקוח">
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            ההרשאה שמאפשרת לחצות את גבול הלקוח שמורה לתפקיד ההנהלה בלבד, כבויה כברירת מחדל, וכל
            שינוי שלה נרשם ביומן הפעולות — וכך גם כל שימוש בה. אין להשאיר אותה דלוקה מעבר למה שנדרש.
          </p>
        </Section>
      )}

      <Section title="הוספת עובד">
        <BlockedNotice
          title="לא ניתן להוסיף עובד מהמסך הזה"
          detail="רשומת עובד מצביעה על זהות בשירות ההזדהות, והנפקת זהות היא פעולת ניהול של Supabase Auth ולא הוספת שורה. גם איפוס סיסמה אינו אפשרי כאן. עד שתיפתח פעולה כזו, יצירת עובד נעשית בכלי הניהול של שירות ההזדהות."
        />
      </Section>
    </>
  );
}
