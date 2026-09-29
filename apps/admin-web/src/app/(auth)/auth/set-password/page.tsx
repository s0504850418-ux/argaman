import { redirect } from 'next/navigation';

import { confirmPasswordChanged } from '@argaman/api-client';

import { PasswordField } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_PROBLEM_MESSAGES,
  errorPath,
  parsePasswordProblem,
  setNewPassword,
} from '@/lib/auth-flow';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * Choosing a password: the first one, after an invitation; a new one after a
 * recovery link; or — `flow=initial` — the forced replacement of a
 * management-issued initial password (DECISIONS.md §8). The first two arrive
 * with a session from `/auth/confirm`; the third arrives signed in, sent here
 * by the staff shell's detour (`app/(app)/layout.tsx`), and on success tells
 * the API the change happened so `must_change_password` comes down. Without a
 * session there is nobody to set a password for, and the page says so rather
 * than showing a form that cannot work. See `lib/auth-flow.ts`.
 */

type Flow = 'invite' | 'recovery' | 'initial';

function flowFrom(value: unknown): Flow {
  if (value === 'invite') return 'invite';
  if (value === 'initial') return 'initial';
  return 'recovery';
}

/** A password is taken exactly as typed: trimming it would change it. */
function rawField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

async function savePassword(formData: FormData) {
  'use server';

  const flow = flowFrom(formData.get('flow'));
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getUser();
  if (data.user === null) redirect(errorPath('session_missing'));

  const outcome = await setNewPassword(
    supabase.auth,
    rawField(formData, 'password'),
    rawField(formData, 'confirmation'),
  );

  if (!outcome.ok) {
    if (outcome.problem === 'session_missing') redirect(errorPath('session_missing'));
    redirect(`/auth/set-password?flow=${flow}&problem=${outcome.problem}`);
  }

  if (flow === 'initial') {
    /*
     * The password is changed at the provider; now the flag comes down
     * (PATCH /me/preferences, DECISIONS.md §8), or the staff shell's detour
     * would send the person straight back here. If the call fails the flag
     * simply stays up: the detour returns them to this page and they submit
     * again — Supabase then answers `same_password`, which reads oddly but
     * loses nothing. No password travels on this call.
     */
    const cleared = await confirmPasswordChanged(serverApiClient()).then(
      () => true,
      () => false,
    );
    if (!cleared) redirect(`/auth/set-password?flow=initial&problem=unexpected`);
  }

  // The root chooses the portal for a customer and the staff screens for an employee.
  redirect('/');
}

export default async function SetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ flow?: string; problem?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getUser();
  if (data.user === null) redirect(errorPath('session_missing'));

  const flow = flowFrom(params.flow);
  const problem = parsePasswordProblem(params.problem);

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <form
        action={savePassword}
        className="w-full max-w-sm space-y-4 rounded-lg border border-line bg-white p-6"
      >
        <h1 className="text-xl font-semibold tracking-tight">
          {flow === 'invite' ? 'ברוכים הבאים — בחירת סיסמה' : 'בחירת סיסמה חדשה'}
        </h1>
        <p className="text-sm text-muted">
          {flow === 'invite'
            ? 'הוזמנתם למערכת ארגמן. בחרו סיסמה, ובה תתחברו מעכשיו — בדפדפן ובאפליקציה.'
            : flow === 'initial'
              ? 'נכנסתם עם סיסמה ראשונית שקיבלתם מההנהלה. כדי להמשיך יש לבחור עכשיו סיסמה חדשה משלכם — הסיסמה הראשונית תפסיק לעבוד, ואף מסך לא ייפתח לפני כן.'
              : 'בחרו סיסמה חדשה לחשבון. הסיסמה הקודמת תפסיק לעבוד.'}
        </p>
        {data.user.email !== undefined && (
          <p className="text-sm">
            <span className="text-muted">החשבון: </span>
            <span dir="ltr">{data.user.email}</span>
          </p>
        )}

        {problem !== null && (
          <p role="alert" className="rounded-md bg-err-bg p-2 text-sm text-err-text">
            {PASSWORD_PROBLEM_MESSAGES[problem]}
          </p>
        )}

        <input type="hidden" name="flow" value={flow} />

        <PasswordField
          name="password"
          label="סיסמה חדשה"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
          hint={`לפחות ${String(PASSWORD_MIN_LENGTH)} תווים.`}
        />

        <PasswordField
          name="confirmation"
          label="אימות הסיסמה"
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
        />

        <button
          type="submit"
          className="inline-flex min-h-btn-lg w-full items-center justify-center rounded-md bg-gradient-button font-heading text-sm font-bold text-white shadow-button outline-none focus-visible:ring-3 focus-visible:ring-sky"
        >
          שמירת הסיסמה
        </button>
      </form>
    </main>
  );
}
