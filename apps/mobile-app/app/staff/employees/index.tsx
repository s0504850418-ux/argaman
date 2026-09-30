import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  listEmployees,
  resetEmployeeInitialPassword,
  sendEmployeePasswordReset,
  updateEmployee,
} from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  ClosedSelect,
  ConfirmDialog,
  Empty,
  ErrorPanel,
  FactsCard,
  Field,
  Note,
  Row,
  SearchField,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { EMPLOYEE_ROLES, EMPLOYEE_ROLE_LABELS, labelFor } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import { IssuedPasswordDialog } from '@/components/issued-password-dialog';
import { PhoneLink } from '@/components/phone-link';
import { ServiceAreaPicker } from '@/components/service-area-picker';
import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette, radii } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The staff, action first (round 2c item 7): the screen offers the acts —
 * the details, the reset link, the owner-only initial password
 * (DECISIONS.md §8), and, last and red, disabling — and each act walks
 * category → employee → execution. The steps are the same screen driven by
 * its params (`action`, `role`, `employee`), so the phone's back walks them
 * in reverse.
 *
 * The categories are derived from the roles actually present — an empty
 * category is not offered — and the search box above them finds a person
 * ACROSS all categories. "השבתת עובד" lists active employees only; a
 * disabled employee wears "מושבת" everywhere else, and "הפעלה מחדש" lives
 * in their detail, same API call as always.
 *
 * Nobody may change their own role or status: each is a check on the person
 * making it, and a check somebody can apply to themselves is not a check.
 * The API refuses it; the screen does not offer it. Adding an employee is
 * its own screen (`/staff/employees/new`), the one separate top action.
 *
 * `listEmployees` answers the whole list with no cursor, so the two lists
 * (active, disabled) are read once and merged here.
 */
export default function StaffEmployeesScreen() {
  return (
    <OwnerOnly>
      <EmployeesFlow />
    </OwnerOnly>
  );
}

type EmployeeAction = 'details' | 'reset_link' | 'initial_password' | 'disable';

const ACTIONS: readonly EmployeeAction[] = ['details', 'reset_link', 'initial_password', 'disable'];

function isAction(value: string | undefined): value is EmployeeAction {
  return value !== undefined && (ACTIONS as readonly string[]).includes(value);
}

function isRole(value: string | undefined): value is EmployeeRole {
  return value !== undefined && (EMPLOYEE_ROLES as readonly string[]).includes(value);
}

/** The step's heading, per action. */
const ACTION_TITLES: Readonly<Record<EmployeeAction, string>> = {
  details: 'פרטי עובד',
  reset_link: 'שליחת קישור לאיפוס',
  initial_password: 'איפוס עם סיסמה ראשונית',
  disable: 'השבתת עובד',
};

/** A role's category name on the category step (round 2c item 7). */
const ROLE_CATEGORY_NAMES: Readonly<Record<EmployeeRole, string>> = {
  owner_admin: 'הנהלה',
  senior_technician: 'טכנאים בכירים',
  office_staff: 'משרד',
  technician: 'טכנאים',
};

interface StaffPool {
  /** Active first, then the disabled, each row carrying its status. */
  everyone: EmployeeSummary[];
}

function EmployeesFlow() {
  const { api } = useSession();

  const load = useCallback(async (): Promise<StaffPool> => {
    const [active, disabled] = await Promise.all([
      listEmployees(api),
      listEmployees(api, { status: 'disabled' }),
    ]);
    return {
      everyone: [
        ...active.map((employee) => ({ ...employee, status: employee.status ?? 'active' })),
        ...disabled.map((employee) => ({ ...employee, status: employee.status ?? 'disabled' })),
      ],
    };
  }, [api]);
  const state = useAsync(load, [api]);

  return (
    <Loaded state={state} notFound="הצוות לא נטען.">
      {(pool) => <EmployeesSteps pool={pool} reload={state.reload} />}
    </Loaded>
  );
}

function EmployeesSteps({ pool, reload }: { pool: StaffPool; reload: () => void }) {
  const router = useRouter();
  const { actor } = useSession();
  const params = useLocalSearchParams<{ action?: string; role?: string; employee?: string }>();
  const action = isAction(params.action) ? params.action : null;
  const role = isRole(params.role) ? params.role : null;
  const employeeId = (params.employee ?? '').trim();

  // "השבתת עובד" acts on active employees only; every other act may also
  // reach a disabled employee (whose detail is where reactivation lives).
  const eligible =
    action === 'disable'
      ? pool.everyone.filter((employee) => employee.status !== 'disabled')
      : pool.everyone;

  if (action === null) {
    return (
      <ActionsStep
        onAdd={() => router.push('/staff/employees/new')}
        onPick={(next) => router.push(`/staff/employees?action=${next}`)}
      />
    );
  }

  const chosen =
    employeeId === ''
      ? null
      : (pool.everyone.find((employee) => employee.id === employeeId) ?? null);

  if (action === 'details' && chosen !== null) {
    return (
      <EmployeeDetailStep employee={chosen} isSelf={chosen.id === actor?.id} reload={reload} />
    );
  }

  return (
    <PickEmployeeStep
      action={action}
      role={role}
      eligible={eligible}
      reload={reload}
      onPickRole={(next) => router.push(`/staff/employees?action=${action}&role=${next}`)}
      onPickEmployee={(employee) =>
        router.push(`/staff/employees?action=details&employee=${employee.id}`)
      }
    />
  );
}

/** Step 1: only the acts, as rows, and the one separate top action. */
function ActionsStep({
  onAdd,
  onPick,
}: {
  onAdd: () => void;
  onPick: (action: EmployeeAction) => void;
}) {
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Heading title="עובדי ארגמן" description="בוחרים פעולה, ואז את העובד שהיא נוגעת לו." />
      <Button label="הוספת עובד" onPress={onAdd} />
      <ActionRow
        title="פרטי עובד"
        explanation="צפייה ועריכה: שם, טלפון, תפקיד ואזור שירות"
        onPress={() => onPick('details')}
      />
      <ActionRow
        title="שליחת קישור לאיפוס"
        explanation="העובד מקבל קישור לבחירת סיסמה חדשה"
        onPress={() => onPick('reset_link')}
      />
      <ActionRow
        title="איפוס עם סיסמה ראשונית"
        explanation="המערכת מייצרת סיסמה ומציגה אותה פעם אחת בלבד"
        onPress={() => onPick('initial_password')}
      />
      <ActionRow
        title="השבתת עובד"
        explanation="סיבה חובה · דבר אינו נמחק ואפשר להפעיל מחדש"
        danger
        onPress={() => onPick('disable')}
      />
    </ScrollView>
  );
}

/**
 * Steps 2–3: the categories present, or — once a category or a search term
 * narrows it — the employees, each row the person in one line. Executing
 * reset/disable happens right here, in the app's own windows; "פרטי עובד"
 * pushes the detail step.
 */
function PickEmployeeStep({
  action,
  role,
  eligible,
  reload,
  onPickRole,
  onPickEmployee,
}: {
  action: EmployeeAction;
  role: EmployeeRole | null;
  eligible: readonly EmployeeSummary[];
  reload: () => void;
  onPickRole: (role: EmployeeRole) => void;
  onPickEmployee: (employee: EmployeeSummary) => void;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim();

  // The search finds a person across ALL the categories, whatever step the
  // params say; a chosen category narrows only while the box is empty.
  const searched =
    needle === '' ? null : eligible.filter((employee) => employee.full_name.includes(needle));
  const listed =
    searched ?? (role === null ? null : eligible.filter((employee) => employee.role === role));

  const categories = EMPLOYEE_ROLES.filter((value) =>
    eligible.some((employee) => employee.role === value),
  );

  const [target, setTarget] = useState<EmployeeSummary | null>(null);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Heading title={ACTION_TITLES[action]} description="חיפוש מוצא עובד בכל הקטגוריות." />
      <SearchField value={query} onChangeText={setQuery} placeholder="חיפוש עובד" />

      {listed === null ? (
        categories.length === 0 ? (
          <Empty label="אין עובדים לפעולה הזו." />
        ) : (
          categories.map((value) => (
            <ActionRow
              key={value}
              title={ROLE_CATEGORY_NAMES[value]}
              explanation="בחירת קטגוריה מציגה את העובדים שבה"
              onPress={() => onPickRole(value)}
            />
          ))
        )
      ) : listed.length === 0 ? (
        <Empty label="אין עובדים שמתאימים לחיפוש הזה." />
      ) : (
        listed.map((employee) => (
          <EmployeeRow
            key={employee.id}
            employee={employee}
            onPress={() => {
              if (action === 'details') onPickEmployee(employee);
              else setTarget(employee);
            }}
          />
        ))
      )}

      {target === null ? null : action === 'reset_link' ? (
        <ResetLinkDialog employee={target} onClose={() => setTarget(null)} />
      ) : action === 'initial_password' ? (
        <InitialPasswordDialog employee={target} onClose={() => setTarget(null)} />
      ) : (
        <DisableDialog
          employee={target}
          onClose={() => setTarget(null)}
          onDisabled={() => {
            setTarget(null);
            reload();
          }}
        />
      )}
    </ScrollView>
  );
}

/** One employee: the initial-letter circle, the name, the role, the state tag. */
function EmployeeRow({ employee, onPress }: { employee: EmployeeSummary; onPress: () => void }) {
  const disabled = employee.status === 'disabled';
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.employeeRow, pressed ? styles.pressed : null]}
    >
      <View style={styles.initialCircle}>
        <Text style={styles.initial}>{employee.full_name.trim().charAt(0)}</Text>
      </View>
      <View style={styles.employeeBody}>
        <Text style={styles.employeeName}>{employee.full_name}</Text>
        <Text style={styles.hint}>{labelFor(EMPLOYEE_ROLE_LABELS, employee.role)}</Text>
      </View>
      <Badge label={disabled ? 'מושבת' : 'פעיל'} tone={disabled ? 'cancelled' : 'done'} />
    </Pressable>
  );
}

/** "שליחת קישור לאיפוס", named for the person, executed on confirmation. */
function ResetLinkDialog({
  employee,
  onClose,
}: {
  employee: EmployeeSummary;
  onClose: () => void;
}) {
  const { api } = useSession();
  const action = useAction();

  const send = () => {
    action.run(async () => {
      await sendEmployeePasswordReset(api, employee.id);
      return 'קישור האיפוס נשלח.';
    });
  };

  return (
    <ConfirmDialog
      visible
      title={`שליחת קישור לאיפוס — ${employee.full_name}`}
      message="העובד יקבל קישור לבחירת סיסמה חדשה; הסיסמה הנוכחית ממשיכה לעבוד עד שיחליף."
      confirmLabel="שליחת הקישור"
      cancelLabel="חזרה לרשימה"
      busy={action.busy}
      confirmDisabled={action.done !== null}
      onConfirm={send}
      onCancel={onClose}
    >
      {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </ConfirmDialog>
  );
}

/**
 * "איפוס עם סיסמה ראשונית": the confirmation, then the one-time display —
 * exactly as before (DECISIONS.md §8). The answer is held only here until
 * the window closes, and stored nowhere.
 */
function InitialPasswordDialog({
  employee,
  onClose,
}: {
  employee: EmployeeSummary;
  onClose: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [issuedPassword, setIssuedPassword] = useState<string | null>(null);

  const run = () => {
    action.run(async () => {
      const result = await resetEmployeeInitialPassword(api, employee.id);
      setIssuedPassword(result.initial_password ?? null);
      return 'נוצרה סיסמה ראשונית.';
    });
  };

  if (issuedPassword !== null) {
    return (
      <IssuedPasswordDialog
        issued={{
          title: `סיסמה ראשונית — ${employee.full_name}`,
          username: null,
          password: issuedPassword,
        }}
        onClose={() => {
          setIssuedPassword(null);
          onClose();
        }}
      />
    );
  }

  return (
    <ConfirmDialog
      visible
      title={`איפוס עם סיסמה ראשונית — ${employee.full_name}`}
      message="המערכת תייצר סיסמה ראשונית ותציג אותה פעם אחת. הסיסמה הנוכחית של העובד תפסיק לעבוד מיד, ובכניסה הבאה הוא יחויב לבחור סיסמה חדשה."
      confirmLabel="איפוס והצגת הסיסמה"
      tone="danger"
      busy={action.busy}
      onConfirm={run}
      onCancel={onClose}
    >
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </ConfirmDialog>
  );
}

/** "השבתת עובד": the reason is required, and nothing is deleted. */
function DisableDialog({
  employee,
  onClose,
  onDisabled,
}: {
  employee: EmployeeSummary;
  onClose: () => void;
  onDisabled: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [reason, setReason] = useState('');

  const run = () => {
    action.run(async () => {
      await updateEmployee(api, employee.id, {
        status: 'disabled',
        status_reason: reason.trim(),
      });
      onDisabled();
    });
  };

  return (
    <ConfirmDialog
      visible
      title={`השבתת ${employee.full_name}`}
      message="העובד ינותק מכל המכשירים, וביקורים עתידיים שלו יחזרו לממתין לשיבוץ. דבר אינו נמחק ואפשר להפעיל מחדש."
      confirmLabel="השבתת העובד"
      cancelLabel="חזרה לרשימה"
      tone="danger"
      busy={action.busy}
      confirmDisabled={reason.trim() === ''}
      onConfirm={run}
      onCancel={onClose}
    >
      <Field
        label="סיבת ההשבתה (חובה)"
        value={reason}
        onChangeText={setReason}
        multiline
        editable={!action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </ConfirmDialog>
  );
}

/**
 * "פרטי עובד" for one person: the facts, the edit sheet, and — for a
 * disabled employee — "הפעלה מחדש", the same call as always, here in the
 * detail where a disabled person is found.
 */
function EmployeeDetailStep({
  employee,
  isSelf,
  reload,
}: {
  employee: EmployeeSummary;
  isSelf: boolean;
  reload: () => void;
}) {
  const { api } = useSession();
  const update = useAction();
  const enable = useAction();
  const [editing, setEditing] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [fullName, setFullName] = useState(employee.full_name);
  const [phone, setPhone] = useState(employee.phone ?? '');
  const [territory, setTerritory] = useState(employee.territory ?? '');
  const [role, setRole] = useState(employee.role);
  const disabled = employee.status === 'disabled';
  const chosenRole = isRole(role) ? role : null;

  const save = () => {
    update.run(async () => {
      await updateEmployee(api, employee.id, {
        // An empty name stays as it was; an empty telephone or "ללא אזור" clears.
        full_name: optional(fullName),
        phone: optional(phone),
        territory: optional(territory),
        // Not offered on one's own record: the API refuses it there.
        ...(isSelf || chosenRole === null ? {} : { role: chosenRole }),
      });
      setEditing(false);
      reload();
    }, 'העדכון נשמר.');
  };

  const confirmEnable = () => {
    enable.run(async () => {
      const updated = await updateEmployee(api, employee.id, { status: 'active' });
      setEnabling(false);
      reload();
      const count = updated.visits_assigned ?? 0;
      return count > 0
        ? `${employee.full_name} הופעל מחדש. ${String(count)} ביקורים בסניפים שהוא הטכנאי הקבוע שלהם חזרו אליו.`
        : `${employee.full_name} הופעל מחדש.`;
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{employee.full_name}</Text>
      <Badge label={disabled ? 'מושבת' : 'פעיל'} tone={disabled ? 'cancelled' : 'done'} />

      <FactsCard>
        <Row label="תפקיד" value={labelFor(EMPLOYEE_ROLE_LABELS, employee.role)} />
        <Row label="טלפון" value={<PhoneLink phone={employee.phone} />} />
        <Row label="אזור שירות" value={orDash(employee.territory)} />
        <Row label="מצב" value={disabled ? 'מושבת' : 'פעיל'} />
      </FactsCard>

      {update.done === null ? null : <Text style={styles.done}>{update.done}</Text>}
      {enable.done === null ? null : <Text style={styles.done}>{enable.done}</Text>}

      <ActionRow
        title="עריכת הפרטים"
        explanation="שם, טלפון, תפקיד ואזור · שם ריק נשאר כפי שהוא"
        onPress={() => {
          update.clear();
          setEditing(true);
        }}
      />
      {isSelf ? <Note>את התפקיד והמצב של עצמך אי אפשר לשנות; את הפרטים — כן.</Note> : null}
      {disabled ? (
        <ActionRow
          title="הפעלה מחדש"
          explanation="העובד יוכל להתחבר שוב ולקבל שיבוצים"
          onPress={() => {
            enable.clear();
            setEnabling(true);
          }}
        />
      ) : null}

      <BottomSheet
        visible={editing}
        title={`עריכת ${employee.full_name}`}
        explanation="שם ריק נשאר כפי שהוא. טלפון ריק ו״ללא אזור״ מרוקנים את השדה."
        submitLabel="שמירת הפרטים"
        cancelLabel="חזרה לעובד"
        busy={update.busy}
        onSubmit={save}
        onClose={() => setEditing(false)}
      >
        <Field label="שם מלא" value={fullName} onChangeText={setFullName} editable={!update.busy} />
        <Field label="טלפון" value={phone} onChangeText={setPhone} editable={!update.busy} />
        {isSelf ? null : (
          <ClosedSelect
            label="תפקיד"
            value={role}
            onChange={setRole}
            disabled={update.busy}
            options={EMPLOYEE_ROLES.map((value) => ({
              value,
              label: EMPLOYEE_ROLE_LABELS[value],
            }))}
          />
        )}
        <ServiceAreaPicker value={territory} onChange={setTerritory} disabled={update.busy} />
        {update.error === null ? null : (
          <ErrorPanel message={update.error} reference={update.reference} />
        )}
      </BottomSheet>

      <ConfirmDialog
        visible={enabling}
        title={`הפעלה מחדש של ${employee.full_name}`}
        message="העובד יוכל להתחבר שוב. ביקורים עתידיים שאיש לא שובץ אליהם, בסניפים שהוא הטכנאי הקבוע שלהם, יחזרו אליו."
        confirmLabel="הפעלה מחדש"
        busy={enable.busy}
        onConfirm={confirmEnable}
        onCancel={() => setEnabling(false)}
      >
        {enable.error === null ? null : (
          <ErrorPanel message={enable.error} reference={enable.reference} />
        )}
      </ConfirmDialog>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  employeeRow: {
    minHeight: 56,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: palette.line,
    backgroundColor: palette.white,
  },
  pressed: { opacity: 0.85 },
  initialCircle: {
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    backgroundColor: palette.sky,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initial: {
    fontSize: T.body,
    fontFamily: nativeFonts.heading.bold,
    color: palette.blueDeep,
  },
  employeeBody: { flex: 1, gap: 2 },
  employeeName: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
