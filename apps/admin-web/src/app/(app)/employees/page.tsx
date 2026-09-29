import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import {
  inviteEmployee,
  listEmployees,
  listServiceAreas,
  resetEmployeeInitialPassword,
  resetEmployeeMfa,
  sendEmployeePasswordReset,
  updateEmployee,
} from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import { EMPLOYEE_ROLES, isMfaRole } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import {
  ActionRow,
  CancelLink,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  PageHeader,
  PhoneLink,
  QuickAction,
  RadioGroupField,
  Section,
  SelectField,
  ServiceAreaField,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { asEmployee, currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { orDash } from '@/lib/format';
import {
  optionalTextField,
  runAction,
  serviceAreaField,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';
import {
  EMPLOYEES_PATH,
  INITIAL_PASSWORD_COOKIE,
  INITIAL_PASSWORD_DOMAIN,
  initialPasswordCookieOptions,
  parseIssuedPassword,
  serializeIssuedPassword,
  usernameFor,
  usernameLocalPart,
} from '@/lib/initial-password';

export const dynamic = 'force-dynamic';

/**
 * The staff list, and the changes management alone may make.
 *
 * Adding somebody starts from the button at the top (owner instruction 7ה,
 * 2026-09-24), which opens the form above the list rather than leaving it at
 * the bottom of a long page. Since round 2b (DECISIONS.md §8) it offers two
 * ways in: the e-mailed invitation, and a server-generated initial password
 * shown once — see `invite` below for how the password travels without ever
 * touching a URL.
 *
 * Each employee has "עריכה" — name, telephone, role and service area — and
 * "השבתת עובד", a deliberate second step with a required reason (owner
 * instruction, round 2a item 4, 2026-09-29). A disabled employee is never
 * deleted: they move to "מושבתים" under the list, with "הפעלה מחדש". Both
 * steps are `?edit=` and `?disable=` states of this page, because nothing on
 * this interface runs in the browser.
 *
 * Two absences on this screen are deliberate and both are stated on it. A
 * member of staff cannot be created here, because the row references an auth
 * identity and issuing one is a Supabase Auth admin operation rather than an
 * insert. And nobody may change their own role or status: each is a check on
 * the person making it, and a check somebody can apply to themselves is not a
 * check. The API refuses it; the screen does not offer it. One's own name,
 * telephone and service area are details, and may be corrected.
 */

function isRole(value: string | undefined): value is EmployeeRole {
  return value !== undefined && (EMPLOYEE_ROLES as readonly string[]).includes(value);
}

function employeesHref(role: EmployeeRole | undefined, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams(role === undefined ? {} : { role });
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  const search = query.toString();
  return search === '' ? '/employees' : `/employees?${search}`;
}

/**
 * Bringing somebody onto the staff, one of two ways (DECISIONS.md §8).
 *
 * "הזמנה במייל": no password is chosen here and none is shown — the identity
 * service sends an invitation to the address given, and the person sets their
 * own secret at the other end.
 *
 * "סיסמה ראשונית": the server generates the password and answers it exactly
 * once. It must never ride a URL — request logs, history and the proxy's
 * access log all keep URLs — so it travels to the one render that shows it in
 * a short-lived httpOnly cookie (`lib/initial-password.ts` says why in full),
 * and the redirect itself carries only `done=initial_password`.
 */
async function invite(formData: FormData) {
  'use server';

  const withInitialPassword = textField(formData, 'mode') === 'password';
  const fullName = textField(formData, 'full_name');

  let email: string;
  if (withInitialPassword) {
    // The username `<first-name-in-english>@argaman-business.co.il` — an
    // identifier, not a mailbox; nothing is ever sent to it.
    const localPart = usernameLocalPart(textField(formData, 'username'));
    if (localPart === null) redirect(withError('/employees?new=1', 'VALIDATION_FAILED'));
    email = usernameFor(localPart);
  } else {
    email = textField(formData, 'email');
    if (email === '') redirect(withError('/employees?new=1', 'VALIDATION_FAILED'));
  }

  let issuedPassword: string | null = null;
  const failure = await runAction(async () => {
    const result = await inviteEmployee(serverApiClient(), {
      email,
      full_name: fullName,
      role: textField(formData, 'role') as EmployeeRole,
      phone: optionalTextField(formData, 'phone'),
      territory: optionalTextField(formData, 'territory'),
      ...(withInitialPassword ? { initial_password: true as const } : {}),
    });
    issuedPassword = result.initial_password ?? null;
  });

  revalidatePath('/employees');

  if (failure !== null) redirect(withError('/employees?new=1', failure));

  if (issuedPassword !== null) {
    (await cookies()).set(
      INITIAL_PASSWORD_COOKIE,
      serializeIssuedPassword({ fullName, username: email, password: issuedPassword }),
      initialPasswordCookieOptions(process.env.NODE_ENV === 'production'),
    );
    redirect('/employees?done=initial_password');
  }
  redirect(withDone('/employees'));
}

/**
 * "איפוס סיסמה ראשונית" (owner only, DECISIONS.md §8): the same one-time
 * display as the invitation — the password reaches the next render in the
 * short-lived httpOnly cookie and never a URL.
 */
async function resetInitialPassword(formData: FormData) {
  'use server';

  const fullName = textField(formData, 'full_name');
  let issuedPassword: string | null = null;
  const failure = await runAction(async () => {
    const result = await resetEmployeeInitialPassword(
      serverApiClient(),
      textField(formData, 'employee_id'),
    );
    issuedPassword = result.initial_password ?? null;
  });

  if (failure !== null) redirect(withError('/employees', failure));
  if (issuedPassword !== null) {
    // The employee signs in with the address they always had; the list holds
    // no address column, so the card shows the name and the password alone.
    (await cookies()).set(
      INITIAL_PASSWORD_COOKIE,
      serializeIssuedPassword({ fullName, username: '', password: issuedPassword }),
      initialPasswordCookieOptions(process.env.NODE_ENV === 'production'),
    );
  }
  redirect('/employees?done=initial_password');
}

/** "העברתי את הסיסמה לעובד": the cookie goes, and with it the last copy. */
async function passwordDelivered() {
  'use server';

  (await cookies()).delete({ name: INITIAL_PASSWORD_COOKIE, path: EMPLOYEES_PATH });
  redirect('/employees');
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

/**
 * "עריכה": the name, the telephone, the service area and — for anyone but
 * oneself — the role. An empty name stays as it was; an empty telephone and
 * "ללא אזור" clear theirs.
 */
async function saveDetails(formData: FormData) {
  'use server';

  const back = textField(formData, 'back') === '' ? '/employees' : textField(formData, 'back');
  const id = textField(formData, 'employee_id');
  const role = textField(formData, 'role');

  const failure = await runAction(async () => {
    await updateEmployee(serverApiClient(), id, {
      full_name: optionalTextField(formData, 'full_name'),
      phone: optionalTextField(formData, 'phone'),
      territory: serviceAreaField(formData, 'territory'),
      // The role select is not offered on one's own record.
      ...(isRole(role) ? { role } : {}),
    });
  });

  revalidatePath('/employees');

  if (failure !== null) {
    redirect(withError(employeesHrefFrom(back, { edit: id }), failure));
  }
  redirect(withDone(back));
}

/**
 * "השבתת עובד", with its reason: every session and device ends, and the
 * person's future scheduled visits go back to "ממתין לשיבוץ". The reason is
 * required here even though the API would take a disablement without one.
 */
async function disable(formData: FormData) {
  'use server';

  const back = textField(formData, 'back') === '' ? '/employees' : textField(formData, 'back');
  const id = textField(formData, 'employee_id');
  const reason = textField(formData, 'status_reason');
  if (reason === '')
    redirect(withError(employeesHrefFrom(back, { disable: id }), 'VALIDATION_FAILED'));

  let unassigned = 0;
  const failure = await runAction(async () => {
    const updated = await updateEmployee(serverApiClient(), id, {
      status: 'disabled',
      status_reason: reason,
    });
    unassigned = updated.visits_unassigned ?? 0;
  });

  revalidatePath('/employees');

  if (failure !== null) redirect(withError(employeesHrefFrom(back, { disable: id }), failure));
  redirect(employeesHrefFrom(back, { done: 'disabled', visits: String(unassigned) }));
}

/** "הפעלה מחדש": back to active; their regular sites' open visits return to them. */
async function reactivate(formData: FormData) {
  'use server';

  const back = textField(formData, 'back') === '' ? '/employees' : textField(formData, 'back');
  const id = textField(formData, 'employee_id');

  let assigned = 0;
  const failure = await runAction(async () => {
    const updated = await updateEmployee(serverApiClient(), id, { status: 'active' });
    assigned = updated.visits_assigned ?? 0;
  });

  revalidatePath('/employees');

  if (failure !== null) redirect(withError(back, failure));
  redirect(employeesHrefFrom(back, { done: 'enabled', visits: String(assigned) }));
}

/** `back` (a path this page made) with some query values set on it. */
function employeesHrefFrom(back: string, extra: Record<string, string>): string {
  const [path = '/employees', search = ''] = back.split('?');
  const query = new URLSearchParams(search);
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  return `${path}?${query.toString()}`;
}

function doneMessage(done: string | undefined, visits: string | undefined): string | undefined {
  const count = Number(visits ?? '0');
  if (done === '1') return 'העדכון נשמר.';
  if (done === 'disabled') {
    return count > 0
      ? `העובד הושבת. ${String(count)} ביקורים עתידיים שלו חזרו לממתין לשיבוץ.`
      : 'העובד הושבת.';
  }
  if (done === 'enabled') {
    return count > 0
      ? `העובד הופעל מחדש. ${String(count)} ביקורים בסניפים שהוא הטכנאי הקבוע שלהם חזרו אליו.`
      : 'העובד הופעל מחדש.';
  }
  return undefined;
}

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<{
    role?: string;
    error?: string;
    done?: string;
    visits?: string;
    new?: string;
    edit?: string;
    disable?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const role = isRole(params.role) ? params.role : undefined;
  const actor = await currentActor();
  const self = asEmployee(actor);
  const mayManage = hasRole(actor, ['owner_admin']);

  // The initial password issued a moment ago, if its five-minute cookie is
  // still alive (lib/initial-password.ts). Shown to management alone.
  const issued = mayManage
    ? parseIssuedPassword((await cookies()).get(INITIAL_PASSWORD_COOKIE)?.value)
    : null;

  let employees: EmployeeSummary[];
  let disabledEmployees: EmployeeSummary[];
  let areas: string[] = [];

  try {
    const client = serverApiClient();
    [employees, disabledEmployees, areas] = await Promise.all([
      listEmployees(client, { role }),
      listEmployees(client, { role, status: 'disabled' }),
      mayManage && params.edit !== undefined
        ? listServiceAreas(client).catch(() => [])
        : Promise.resolve([]),
    ]);
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const here = employeesHref(role);
  const editing = mayManage
    ? ([...employees, ...disabledEmployees].find((employee) => employee.id === params.edit) ?? null)
    : null;
  const disabling =
    mayManage && params.disable !== self?.id
      ? (employees.find((employee) => employee.id === params.disable) ?? null)
      : null;

  const columns: readonly Column<EmployeeSummary>[] = [
    { header: 'שם', cell: (employee) => employee.full_name },
    {
      header: 'תפקיד',
      cell: (employee) => EMPLOYEE_ROLE_LABELS[employee.role as EmployeeRole] ?? employee.role,
    },
    { header: 'טלפון', cell: (employee) => <PhoneLink phone={employee.phone} /> },
    { header: 'אזור שירות', cell: (employee) => orDash(employee.territory) },
    ...(mayManage
      ? [
          {
            header: 'שינוי',
            cell: (employee: EmployeeSummary) => (
              <ActionRow>
                <LinkButton
                  href={employeesHref(role, { edit: employee.id })}
                  label="עריכה"
                  tone="secondary"
                  size="sm"
                />
                {employee.id === self?.id ? (
                  <span className="text-xs text-muted">לא ניתן להשבית את עצמך</span>
                ) : (
                  <LinkButton
                    href={employeesHref(role, { disable: employee.id })}
                    label="השבתת עובד"
                    tone="danger"
                    size="sm"
                  />
                )}
              </ActionRow>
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
                <QuickAction
                  action={resetInitialPassword}
                  label="איפוס סיסמה ראשונית"
                  values={{ employee_id: employee.id, full_name: employee.full_name }}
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

  const disabledColumns: readonly Column<EmployeeSummary>[] = [
    { header: 'שם', cell: (employee) => employee.full_name },
    {
      header: 'תפקיד',
      cell: (employee) => EMPLOYEE_ROLE_LABELS[employee.role as EmployeeRole] ?? employee.role,
    },
    { header: 'טלפון', cell: (employee) => <PhoneLink phone={employee.phone} /> },
    { header: 'אזור שירות', cell: (employee) => orDash(employee.territory) },
    ...(mayManage
      ? [
          {
            header: 'שינוי',
            cell: (employee: EmployeeSummary) => (
              <ActionRow>
                <QuickAction
                  action={reactivate}
                  label="הפעלה מחדש"
                  tone="primary"
                  values={{ employee_id: employee.id, back: here }}
                />
                <LinkButton
                  href={employeesHref(role, { edit: employee.id })}
                  label="עריכה"
                  tone="secondary"
                  size="sm"
                />
              </ActionRow>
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
        description="העובדים הפעילים, ומתחתם העובדים שהושבתו. עובד מושבת אינו נמחק ואפשר להפעיל אותו מחדש."
        {...(mayManage && !adding
          ? { actions: <LinkButton href="/employees?new=1" label="הוספת עובד" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={doneMessage(params.done, params.visits)} />

      {params.done === 'initial_password' && issued === null && (
        <Note>
          הסיסמה הראשונית כבר הוצגה, ומטעמי אבטחה אי אפשר להציג אותה שוב. אם היא לא נשמרה — אפשר
          לאפס שוב עם ״איפוס סיסמה ראשונית״.
        </Note>
      )}

      {issued !== null && (
        <Section
          title={`סיסמה ראשונית — ${issued.fullName}`}
          description="הסיסמה מוצגת פעם אחת בלבד ולא תישמר בשום מקום. העבירו אותה לעובד עכשיו; בכניסה הראשונה המערכת תחייב אותו לבחור סיסמה חדשה."
        >
          <div className="space-y-3 rounded-lg border border-line bg-white p-4">
            {issued.username !== '' && (
              <p className="text-sm">
                <span className="text-muted">שם משתמש: </span>
                <span dir="ltr" className="select-all font-mono">
                  {issued.username}
                </span>
              </p>
            )}
            <p className="text-sm">
              <span className="text-muted">סיסמה ראשונית: </span>
              <span dir="ltr" className="select-all rounded-md bg-base p-2 font-mono text-lg">
                {issued.password}
              </span>
            </p>
            <form action={passwordDelivered}>
              <SubmitButton label="העברתי את הסיסמה לעובד" />
            </form>
          </div>
        </Section>
      )}

      {mayManage && adding && (
        <Section
          title="הוספת עובד"
          description="בהזמנה במייל העובד בוחר סיסמה בעצמו. בסיסמה ראשונית המערכת מייצרת סיסמה, מציגה אותה פעם אחת בלבד ואינה שומרת אותה — והעובד מחליף אותה בכניסה הראשונה."
        >
          <FormCard title="הוספת עובד חדש" action={invite}>
            <div className="group space-y-3">
              <TextField name="full_name" label="שם מלא" required />
              <RadioGroupField
                name="mode"
                legend="דרך ההצטרפות"
                defaultValue="invite"
                options={[
                  {
                    value: 'invite',
                    label: 'הזמנה במייל',
                    description: 'נשלח קישור לכתובת הדוא״ל, והעובד בוחר סיסמה בעצמו.',
                  },
                  {
                    value: 'password',
                    label: 'סיסמה ראשונית',
                    description:
                      'לעובד ללא תיבת דואר: המערכת מייצרת סיסמה שתוצג פעם אחת, ולא נשלח שום מייל.',
                  },
                ]}
              />
              {/* The two identifier fields swap with the choice, in CSS alone
                  (the reveal pattern from the set-up wizard) — nothing on
                  this interface runs in the browser. Neither carries
                  `required`: a hidden required field would block the submit
                  invisibly, so the server action validates the visible one. */}
              <div className="hidden group-has-[input[value=invite]:checked]:block">
                <TextField name="email" label="דוא״ל" type="email" />
              </div>
              <div className="hidden group-has-[input[value=password]:checked]:block">
                <TextField
                  name="username"
                  label="שם פרטי באנגלית"
                  hint={`שם המשתמש שייווצר: <השם>@${INITIAL_PASSWORD_DOMAIN} — מזהה לכניסה בלבד, לא נשלח אליו דואר.`}
                />
              </div>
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
              <SubmitButton label="הוספת העובד" />
            </div>
          </FormCard>
          <p className="mt-2 text-sm">
            <a href="/employees" className="text-blue-deep hover:underline">
              ביטול
            </a>
          </p>
        </Section>
      )}

      {editing !== null && (
        <Section title={`עריכת עובד — ${editing.full_name}`}>
          <FormCard
            title="פרטי העובד"
            description="שם ריק נשאר כפי שהוא. טלפון ריק ו״ללא אזור״ מרוקנים את השדה."
            action={saveDetails}
          >
            <HiddenField name="employee_id" value={editing.id} />
            <HiddenField name="back" value={here} />
            <TextField name="full_name" label="שם מלא" defaultValue={editing.full_name} />
            <TextField name="phone" label="טלפון" defaultValue={editing.phone ?? ''} />
            {editing.id === self?.id ? null : (
              <SelectField
                name="role"
                label="תפקיד"
                defaultValue={editing.role}
                options={EMPLOYEE_ROLES.map((value) => ({
                  value,
                  label: EMPLOYEE_ROLE_LABELS[value],
                }))}
              />
            )}
            <ServiceAreaField name="territory" areas={areas} current={editing.territory} />
            <SubmitButton label="שמירת הפרטים" />
          </FormCard>
          {editing.id === self?.id && (
            <div className="mt-2">
              <Note>את התפקיד והמצב של עצמך אי אפשר לשנות; את הפרטים — כן.</Note>
            </div>
          )}
          <CancelLink href={here} />
        </Section>
      )}

      {disabling !== null && (
        <Section title={`השבתת עובד — ${disabling.full_name}`}>
          <FormCard
            title="השבתה"
            description="העובד ינותק מכל המכשירים ומכל החיבורים, והביקורים העתידיים ששובץ אליהם יחזרו ל״ממתין לשיבוץ״. דבר אינו נמחק: העובד יופיע תחת ״מושבתים״, ואפשר להפעיל אותו מחדש."
            action={disable}
          >
            <HiddenField name="employee_id" value={disabling.id} />
            <HiddenField name="back" value={here} />
            <TextAreaField name="status_reason" label="סיבת ההשבתה" required rows={3} />
            <SubmitButton label="השבתת העובד" tone="danger" />
          </FormCard>
          <CancelLink href={here} />
        </Section>
      )}

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={employees}
        rowKey={(employee) => employee.id}
        empty="אין עובדים פעילים בתפקיד הזה."
      />

      <Section
        title="מושבתים"
        description="עובדים שהושבתו: אינם יכולים להתחבר ואינם משובצים לביקורים. דבר מהם לא נמחק."
      >
        <DataTable
          columns={disabledColumns}
          rows={disabledEmployees}
          rowKey={(employee) => employee.id}
          empty="אין עובדים מושבתים."
        />
      </Section>
    </>
  );
}
