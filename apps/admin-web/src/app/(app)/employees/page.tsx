import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import Link from 'next/link';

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
import { EMPLOYEE_ROLES, hebrewCount, isMfaRole } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import { NavRow, NavRows, SearchForm } from '@/components/entity-ui';
import {
  Badge,
  CancelLink,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  PageHeader,
  RadioGroupField,
  Section,
  SelectField,
  ServiceAreaField,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import { asEmployee, currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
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
 * The staff screen, action first (round 2c item 6).
 *
 * Management starts from what they came to do — the details, a reset link,
 * an initial password, removing a second factor, disabling — then picks the
 * person: first the category the roles already form (הנהלה, טכנאים בכירים,
 * משרד, טכנאים; an empty one is not offered), or the one search box across
 * everybody, then the employee, and then the act itself as a step that names
 * them. Nothing on this screen submits without that step any more. The whole
 * flow is query parameters (`?action=…&role=…&emp=…`), because nothing on
 * this interface runs in the browser.
 *
 * Adding somebody starts from the button at the top (owner instruction 7ה,
 * 2026-09-24). Since round 2b (DECISIONS.md §8) it offers two ways in: the
 * e-mailed invitation, and a server-generated initial password shown once —
 * see `invite` below for how the password travels without ever touching a
 * URL. That one-time display, and its labels, are unchanged.
 *
 * A disabled employee is never deleted: they are under "מושבתים", each with
 * "הפעלה מחדש" — its own confirm step now — and their details stay editable.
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

/** The staff actions, in the order they are offered; the danger one is last. */
const ACTIONS = {
  edit: {
    title: 'פרטי עובד',
    explanation: 'עריכת השם, הטלפון, התפקיד ואזור השירות של עובד.',
  },
  reset_link: {
    title: 'שליחת קישור לאיפוס',
    explanation: 'קישור להחלפת סיסמה, אל כתובת הדוא״ל שברשומה של העובד.',
  },
  initial_password: {
    title: 'איפוס עם סיסמה ראשונית',
    explanation: 'לעובד בלי תיבת דואר: סיסמה חדשה שתוצג פעם אחת בלבד.',
  },
  mfa_reset: {
    title: 'איפוס אימות דו-שלבי',
    explanation: 'לעובד הנהלה שאיבד את הטלפון עם אפליקציית האימות.',
  },
  disable: {
    title: 'השבתת עובד',
    explanation: 'ניתוק מכל המכשירים והחזרת הביקורים לשיבוץ. דבר אינו נמחק.',
  },
} as const;

type ActionKey = keyof typeof ACTIONS | 'reactivate';

function isActionKey(value: string | undefined): value is ActionKey {
  return value !== undefined && (value === 'reactivate' || value in ACTIONS);
}

/** The four categories the roles form, in the order the owner names them. */
const CATEGORY_ORDER: readonly EmployeeRole[] = [
  'owner_admin',
  'senior_technician',
  'office_staff',
  'technician',
];

const CATEGORY_LABELS: Readonly<Record<EmployeeRole, string>> = {
  owner_admin: 'הנהלה',
  senior_technician: 'טכנאים בכירים',
  office_staff: 'משרד',
  technician: 'טכנאים',
};

function flowHref(extra: Record<string, string>): string {
  const query = new URLSearchParams(extra);
  const search = query.toString();
  return search === '' ? EMPLOYEES_PATH : `${EMPLOYEES_PATH}?${search}`;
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
 * "איפוס עם סיסמה ראשונית" (owner only, DECISIONS.md §8): the same one-time
 * display as the invitation — the password reaches the next render in the
 * short-lived httpOnly cookie and never a URL.
 */
async function resetInitialPassword(formData: FormData) {
  'use server';

  const employeeId = textField(formData, 'employee_id');
  const fullName = textField(formData, 'full_name');
  let issuedPassword: string | null = null;
  const failure = await runAction(async () => {
    const result = await resetEmployeeInitialPassword(serverApiClient(), employeeId);
    issuedPassword = result.initial_password ?? null;
  });

  if (failure !== null) {
    redirect(withError(flowHref({ action: 'initial_password', emp: employeeId }), failure));
  }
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

  const employeeId = textField(formData, 'employee_id');
  const failure = await runAction(async () => {
    await sendEmployeePasswordReset(serverApiClient(), employeeId);
  });

  if (failure !== null) {
    redirect(withError(flowHref({ action: 'reset_link', emp: employeeId }), failure));
  }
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

  const employeeId = textField(formData, 'employee_id');
  const failure = await runAction(async () => {
    await resetEmployeeMfa(serverApiClient(), employeeId);
  });

  if (failure !== null) {
    redirect(withError(flowHref({ action: 'mfa_reset', emp: employeeId }), failure));
  }
  redirect(withDone('/employees'));
}

/**
 * "פרטי עובד": the name, the telephone, the service area and — for anyone but
 * oneself — the role. An empty name stays as it was; an empty telephone and
 * "ללא אזור" clear theirs.
 */
async function saveDetails(formData: FormData) {
  'use server';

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
    redirect(withError(flowHref({ action: 'edit', emp: id }), failure));
  }
  redirect(withDone('/employees'));
}

/**
 * "השבתת עובד", with its reason: every session and device ends, and the
 * person's future scheduled visits go back to "ממתין לשיבוץ". The reason is
 * required here even though the API would take a disablement without one.
 */
async function disable(formData: FormData) {
  'use server';

  const id = textField(formData, 'employee_id');
  const reason = textField(formData, 'status_reason');
  if (reason === '') {
    redirect(withError(flowHref({ action: 'disable', emp: id }), 'VALIDATION_FAILED'));
  }

  let unassigned = 0;
  const failure = await runAction(async () => {
    const updated = await updateEmployee(serverApiClient(), id, {
      status: 'disabled',
      status_reason: reason,
    });
    unassigned = updated.visits_unassigned ?? 0;
  });

  revalidatePath('/employees');

  if (failure !== null) redirect(withError(flowHref({ action: 'disable', emp: id }), failure));
  redirect(flowHref({ done: 'disabled', visits: String(unassigned) }));
}

/** "הפעלה מחדש": back to active; their regular sites' open visits return to them. */
async function reactivate(formData: FormData) {
  'use server';

  const id = textField(formData, 'employee_id');

  let assigned = 0;
  const failure = await runAction(async () => {
    const updated = await updateEmployee(serverApiClient(), id, { status: 'active' });
    assigned = updated.visits_assigned ?? 0;
  });

  revalidatePath('/employees');

  if (failure !== null) redirect(withError(flowHref({ action: 'reactivate', emp: id }), failure));
  redirect(flowHref({ done: 'enabled', visits: String(assigned) }));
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

/**
 * One employee row: the initial in its circle, the name, the role, the tag.
 * `contact` adds the telephone and the area for the read-only list, where
 * this screen is what the office looks a colleague up on.
 */
function EmployeeRow({
  employee,
  href,
  contact = false,
}: {
  employee: EmployeeSummary;
  href?: string;
  contact?: boolean;
}) {
  const roleLabel = EMPLOYEE_ROLE_LABELS[employee.role as EmployeeRole] ?? employee.role;
  const body = (
    <>
      <span
        aria-hidden="true"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-pill bg-surface font-heading font-bold text-blue-deep"
      >
        {employee.full_name.trim().charAt(0) || 'א'}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-heading text-sm font-bold text-ink">
          {employee.full_name}
        </span>
        <span className="block text-xs text-muted">
          {contact
            ? [
                roleLabel,
                ...(employee.phone == null || employee.phone === '' ? [] : [employee.phone]),
                ...(employee.territory == null || employee.territory === ''
                  ? []
                  : [employee.territory]),
              ].join(' · ')
            : roleLabel}
        </span>
      </span>
      {employee.status === 'disabled' ? (
        <Badge label="מושבת" tone="neutral" />
      ) : (
        <Badge label="פעיל" tone="positive" />
      )}
    </>
  );
  if (href === undefined) {
    return (
      <li className="flex items-center gap-3 rounded-md border border-line bg-white px-3.5 py-2">
        {body}
      </li>
    );
  }
  return (
    <li>
      <Link
        href={href}
        className="flex min-h-[52px] items-center gap-3 rounded-md border border-line bg-white px-3.5 py-2 hover:bg-base"
      >
        {body}
      </Link>
    </li>
  );
}

export default async function EmployeesPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    done?: string;
    visits?: string;
    new?: string;
    action?: string;
    role?: string;
    emp?: string;
    q?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const actor = await currentActor();
  const self = asEmployee(actor);
  const mayManage = hasRole(actor, ['owner_admin']);

  const action = mayManage && isActionKey(params.action) ? params.action : null;
  const role = isRole(params.role) ? params.role : undefined;
  const query = (params.q ?? '').trim();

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
      listEmployees(client),
      listEmployees(client, { status: 'disabled' }),
      mayManage && action === 'edit' && params.emp !== undefined
        ? listServiceAreas(client).catch(() => [])
        : Promise.resolve([]),
    ]);
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  /*
   * Who each action may land on. Disabling and the resets apply to the
   * active; editing reaches the disabled too, and reactivation only them.
   * The second factor applies to the roles that carry one, never oneself;
   * disabling oneself is refused by the API and not offered.
   */
  const candidatesFor = (key: ActionKey): EmployeeSummary[] => {
    if (key === 'edit') return [...employees, ...disabledEmployees];
    if (key === 'reactivate') return disabledEmployees;
    if (key === 'mfa_reset') {
      return employees.filter((employee) => isMfaRole(employee.role) && employee.id !== self?.id);
    }
    if (key === 'disable') return employees.filter((employee) => employee.id !== self?.id);
    return employees;
  };

  const candidates = action === null ? [] : candidatesFor(action);
  const chosen =
    action !== null && params.emp !== undefined
      ? (candidates.find((employee) => employee.id === params.emp) ?? null)
      : null;
  const searched =
    action !== null && query !== ''
      ? candidates.filter(
          (employee) =>
            employee.full_name.includes(query) || (employee.phone ?? '').includes(query),
        )
      : null;

  const actionDef = action !== null && action !== 'reactivate' ? ACTIONS[action] : null;

  return (
    <>
      <PageHeader
        title="צוות ארגמן"
        description={
          mayManage
            ? 'בוחרים פעולה, אחר כך את העובד. עובד מושבת אינו נמחק ואפשר להפעיל אותו מחדש.'
            : 'העובדים הפעילים, ומתחתם העובדים שהושבתו. עובד מושבת אינו נמחק.'
        }
        {...(mayManage && !adding
          ? { actions: <LinkButton href="/employees?new=1" label="הוספת עובד" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={doneMessage(params.done, params.visits)} />

      {params.done === 'initial_password' && issued === null && (
        <Note>
          הסיסמה הראשונית כבר הוצגה, ומטעמי אבטחה אי אפשר להציג אותה שוב. אם היא לא נשמרה — אפשר
          לאפס שוב עם ״איפוס עם סיסמה ראשונית״.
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

      {/* ------------------------------------------------ the action-first flow */}

      {mayManage && action === null && !adding && (
        <Section title="מה רוצים לעשות?">
          <NavRows>
            {(
              Object.entries(ACTIONS) as [
                keyof typeof ACTIONS,
                (typeof ACTIONS)[keyof typeof ACTIONS],
              ][]
            ).map(([key, definition]) => (
              <NavRow
                key={key}
                href={flowHref({ action: key })}
                title={definition.title}
                explanation={definition.explanation}
                danger={key === 'disable'}
              />
            ))}
          </NavRows>
        </Section>
      )}

      {action !== null && chosen === null && (
        <Section
          title={action === 'reactivate' ? 'הפעלה מחדש' : (actionDef?.title ?? '')}
          description={
            action === 'disable'
              ? 'רק עובדים פעילים; דבר אינו נמחק ואפשר להפעיל מחדש.'
              : (actionDef?.explanation ?? 'עובד מושבת חוזר לעבוד דרך ההפעלה מחדש.')
          }
        >
          <div className="mb-3">
            <SearchForm
              action={EMPLOYEES_PATH}
              defaultValue={query}
              placeholder="חיפוש עובד"
              hidden={{ action }}
            />
          </div>

          {searched !== null ? (
            searched.length === 0 ? (
              <Note>אין עובד שעונה על החיפוש.</Note>
            ) : (
              <ul className="space-y-1.5">
                {searched.map((employee) => (
                  <EmployeeRow
                    key={employee.id}
                    employee={employee}
                    href={flowHref({ action, emp: employee.id })}
                  />
                ))}
              </ul>
            )
          ) : role === undefined ? (
            <NavRows>
              {CATEGORY_ORDER.filter((candidate) =>
                candidates.some((employee) => employee.role === candidate),
              ).map((candidate) => (
                <NavRow
                  key={candidate}
                  href={flowHref({ action, role: candidate })}
                  title={CATEGORY_LABELS[candidate]}
                  explanation={hebrewCount(
                    candidates.filter((employee) => employee.role === candidate).length,
                    'עובד אחד',
                    'עובדים',
                  )}
                />
              ))}
            </NavRows>
          ) : (
            <ul className="space-y-1.5">
              {candidates
                .filter((employee) => employee.role === role)
                .map((employee) => (
                  <EmployeeRow
                    key={employee.id}
                    employee={employee}
                    href={flowHref({ action, emp: employee.id })}
                  />
                ))}
            </ul>
          )}
          <CancelLink href={role === undefined ? EMPLOYEES_PATH : flowHref({ action })} />
        </Section>
      )}

      {action === 'edit' && chosen !== null && (
        <Section title={`פרטי עובד — ${chosen.full_name}`}>
          <FormCard
            title="פרטי העובד"
            description="שם ריק נשאר כפי שהוא. טלפון ריק ו״ללא אזור״ מרוקנים את השדה."
            action={saveDetails}
          >
            <HiddenField name="employee_id" value={chosen.id} />
            <TextField name="full_name" label="שם מלא" defaultValue={chosen.full_name} />
            <TextField name="phone" label="טלפון" defaultValue={chosen.phone ?? ''} />
            {chosen.id === self?.id ? null : (
              <SelectField
                name="role"
                label="תפקיד"
                defaultValue={chosen.role}
                options={EMPLOYEE_ROLES.map((value) => ({
                  value,
                  label: EMPLOYEE_ROLE_LABELS[value],
                }))}
              />
            )}
            <ServiceAreaField name="territory" areas={areas} current={chosen.territory} />
            <SubmitButton label="שמירת הפרטים" />
          </FormCard>
          {chosen.id === self?.id && (
            <div className="mt-2">
              <Note>את התפקיד והמצב של עצמך אי אפשר לשנות; את הפרטים — כן.</Note>
            </div>
          )}
          <CancelLink href={flowHref({ action: 'edit' })} />
        </Section>
      )}

      {action === 'reset_link' && chosen !== null && (
        <Section title={`שליחת קישור לאיפוס — ${chosen.full_name}`}>
          <FormCard
            title="אישור השליחה"
            description={`קישור להחלפת הסיסמה יישלח לכתובת הדוא״ל שברשומה של ${chosen.full_name}, ואליה בלבד.`}
            action={resetPassword}
          >
            <HiddenField name="employee_id" value={chosen.id} />
            <SubmitButton label="שליחת הקישור" />
          </FormCard>
          <CancelLink href={flowHref({ action: 'reset_link' })} />
        </Section>
      )}

      {action === 'initial_password' && chosen !== null && (
        <Section title={`איפוס עם סיסמה ראשונית — ${chosen.full_name}`}>
          <FormCard
            title="אישור האיפוס"
            description={`הסיסמה הנוכחית של ${chosen.full_name} תפסיק לעבוד. המערכת תייצר סיסמה חדשה, תציג אותה פעם אחת בלבד ולא תשמור אותה — והעובד יחליף אותה בכניסה הראשונה.`}
            action={resetInitialPassword}
          >
            <HiddenField name="employee_id" value={chosen.id} />
            <HiddenField name="full_name" value={chosen.full_name} />
            <SubmitButton label="איפוס הסיסמה" />
          </FormCard>
          <CancelLink href={flowHref({ action: 'initial_password' })} />
        </Section>
      )}

      {action === 'mfa_reset' && chosen !== null && (
        <Section title={`איפוס אימות דו-שלבי — ${chosen.full_name}`}>
          <FormCard
            title="אישור האיפוס"
            description={`המאמת הנוכחי של ${chosen.full_name} יוסר, ובכניסה הבאה המערכת תרשום אותו מחדש עם הטלפון החדש. הפעולה דורשת שהחשבון שלך ענה על האימות שלו, ונרשמת ביומן הפעולות.`}
            action={resetMfa}
          >
            <HiddenField name="employee_id" value={chosen.id} />
            <SubmitButton label="איפוס האימות" tone="danger" />
          </FormCard>
          <CancelLink href={flowHref({ action: 'mfa_reset' })} />
        </Section>
      )}

      {action === 'disable' && chosen !== null && (
        <Section title={`השבתת עובד — ${chosen.full_name}`}>
          <FormCard
            title="השבתה"
            description="העובד ינותק מכל המכשירים ומכל החיבורים, והביקורים העתידיים ששובץ אליהם יחזרו ל״ממתין לשיבוץ״. דבר אינו נמחק ואפשר להפעיל מחדש: העובד יופיע תחת ״מושבתים״."
            action={disable}
          >
            <HiddenField name="employee_id" value={chosen.id} />
            <TextAreaField name="status_reason" label="סיבת ההשבתה" required rows={3} />
            <SubmitButton label="השבתת העובד" tone="danger" />
          </FormCard>
          <CancelLink href={flowHref({ action: 'disable' })} />
        </Section>
      )}

      {action === 'reactivate' && chosen !== null && (
        <Section title={`הפעלה מחדש — ${chosen.full_name}`}>
          <FormCard
            title="אישור ההפעלה"
            description={`${chosen.full_name} יוכל להתחבר שוב ולהיות משובץ לביקורים, והביקורים הפתוחים בסניפים שהוא הטכנאי הקבוע שלהם יחזרו אליו.`}
            action={reactivate}
          >
            <HiddenField name="employee_id" value={chosen.id} />
            <SubmitButton label="הפעלה מחדש" />
          </FormCard>
          <CancelLink href={EMPLOYEES_PATH} />
        </Section>
      )}

      {/* ---------------------------------------- the lists everyone can read */}

      {!mayManage && (
        <Section title="העובדים הפעילים">
          <ul className="space-y-1.5">
            {employees.map((employee) => (
              <EmployeeRow key={employee.id} employee={employee} contact />
            ))}
          </ul>
          {employees.length === 0 && <Note>אין עובדים פעילים.</Note>}
        </Section>
      )}

      {action === null && !adding && (
        <Section
          title="מושבתים"
          description="עובדים שהושבתו: אינם יכולים להתחבר ואינם משובצים לביקורים. דבר מהם לא נמחק."
        >
          {disabledEmployees.length === 0 ? (
            <Note>אין עובדים מושבתים.</Note>
          ) : (
            <ul className="space-y-1.5">
              {disabledEmployees.map((employee) => (
                <EmployeeRow
                  key={employee.id}
                  employee={employee}
                  {...(mayManage
                    ? { href: flowHref({ action: 'reactivate', emp: employee.id }) }
                    : {})}
                />
              ))}
            </ul>
          )}
          {mayManage && disabledEmployees.length > 0 && (
            <p className="mt-2 text-xs text-muted">
              לחיצה על עובד מושבת פותחת את שלב ״הפעלה מחדש״; את פרטיו עורכים דרך ״פרטי עובד״.
            </p>
          )}
        </Section>
      )}
    </>
  );
}
