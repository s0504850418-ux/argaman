import { listCustomerUsers, listEmployees } from '@argaman/api-client';
import {
  CUSTOMER_USER_ROLE_LABELS,
  EMPLOYEE_ROLE_LABELS as SHARED_EMPLOYEE_ROLE_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { ProfileCard } from '@/components/profile-card';
import {
  ErrorPanel,
  FormCard,
  PageHeader,
  Section,
  SelectField,
  SubmitButton,
} from '@/components/ui';
import { currentActor } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { startDisplay } from '@/lib/display-actions';
import { EMPLOYEE_ROLE_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The staff shell's "פרופיל" (fix run 2026-10-01, finding 13) — and, for
 * the owner alone, the way into display mode (finding 20): pick a role,
 * then a person, and the whole interface becomes theirs until the bar's
 * "חזרה לבעלים". While displaying, this page belongs to the displayed user
 * like every other, so the section is simply absent — the way back is the
 * constant bar, not a second entry.
 */

const DISPLAY_ROLES = [
  { value: 'technician', user_type: 'employee' },
  { value: 'senior_technician', user_type: 'employee' },
  { value: 'office_staff', user_type: 'employee' },
  { value: 'primary_account_owner', user_type: 'customer_user' },
  { value: 'site_employee', user_type: 'customer_user' },
] as const;

export default async function StaffProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; reset?: string; display_role?: string }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();

  if (actor?.actor_type !== 'employee') {
    return (
      <>
        <PageHeader title="פרופיל" />
        <ErrorPanel error={new Error('לא מזוהה')} />
      </>
    );
  }

  const chosen = DISPLAY_ROLES.find((role) => role.value === params.display_role) ?? null;
  const api = serverApiClient();
  const people =
    actor.role !== 'owner_admin' || chosen === null
      ? []
      : chosen.user_type === 'employee'
        ? (await listEmployees(api, { role: chosen.value }).catch(() => [])).map((person) => ({
            id: person.id,
            label: person.full_name,
          }))
        : (await listCustomerUsers(api).catch(() => []))
            .filter((person) => person.role === chosen.value && person.status === 'active')
            .map((person) => ({
              id: person.id,
              label: `${person.full_name} · ${person.customer_name}`,
            }));

  return (
    <>
      <ProfileCard
        name={actor.full_name}
        roleLabel={EMPLOYEE_ROLE_LABELS[actor.role]}
        back="/profile"
        error={params.error}
        done={params.done === '1'}
        resetSent={params.reset === '1'}
      />

      {actor.role === 'owner_admin' && (
        <Section title="הצגה כ…">
          <p className="mb-3 text-sm text-muted">
            כניסה לממשק של משתמש אחר — תפריט, מסך בית ונתונים — לבדיקת זרימות מקצה לקצה. כל פעולה
            נבדקת מול ההרשאות של המשתמש המוצג ונרשמת ביומן על שמך. היציאה — בפס העליון, בלחיצה אחת.
          </p>
          {/* Step one: the role, through the address bar — no script. */}
          <form method="get" action="/profile" className="mb-3 flex items-end gap-2">
            <SelectField
              name="display_role"
              label="תפקיד"
              defaultValue={chosen?.value ?? ''}
              options={[
                { value: '', label: 'בחירת תפקיד' },
                ...DISPLAY_ROLES.map((role) => ({
                  value: role.value,
                  label: labelFor(
                    role.user_type === 'employee'
                      ? SHARED_EMPLOYEE_ROLE_LABELS
                      : CUSTOMER_USER_ROLE_LABELS,
                    role.value,
                  ),
                })),
              ]}
            />
            <SubmitButton label="להצגת המשתמשים" />
          </form>
          {chosen !== null && (
            <FormCard
              title="בחירת משתמש"
              {...(people.length === 0 ? { description: 'אין משתמשים פעילים בתפקיד הזה.' } : {})}
              action={startDisplay}
            >
              <input type="hidden" name="user_type" value={chosen.user_type} />
              <input type="hidden" name="back" value="/profile" />
              {people.length > 0 && (
                <>
                  <SelectField
                    name="user_id"
                    label="משתמש"
                    options={people.map((person) => ({ value: person.id, label: person.label }))}
                  />
                  <SubmitButton label="כניסה למצב הצגה" />
                </>
              )}
            </FormCard>
          )}
        </Section>
      )}
    </>
  );
}
