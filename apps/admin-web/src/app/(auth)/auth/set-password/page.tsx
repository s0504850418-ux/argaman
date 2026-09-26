import { redirect } from 'next/navigation';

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
 * Choosing a password: the first one, after an invitation, or a new one after
 * a recovery link. The session comes from `/auth/confirm`; without it there is
 * nobody to set a password for, and the page says so rather than showing a form
 * that cannot work. See `lib/auth-flow.ts`.
 */

type Flow = 'invite' | 'recovery';

function flowFrom(value: unknown): Flow {
  return value === 'invite' ? 'invite' : 'recovery';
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
        className="w-full max-w-sm space-y-4 rounded-lg border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900"
      >
        <h1 className="text-xl font-semibold tracking-tight">
          {flow === 'invite' ? 'ברוכים הבאים — בחירת סיסמה' : 'בחירת סיסמה חדשה'}
        </h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          {flow === 'invite'
            ? 'הוזמנתם למערכת ארגמן. בחרו סיסמה, ובה תתחברו מעכשיו — בדפדפן ובאפליקציה.'
            : 'בחרו סיסמה חדשה לחשבון. הסיסמה הקודמת תפסיק לעבוד.'}
        </p>
        {data.user.email !== undefined && (
          <p className="text-sm">
            <span className="text-neutral-500 dark:text-neutral-400">החשבון: </span>
            <span dir="ltr">{data.user.email}</span>
          </p>
        )}

        {problem !== null && (
          <p
            role="alert"
            className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
          >
            {PASSWORD_PROBLEM_MESSAGES[problem]}
          </p>
        )}

        <input type="hidden" name="flow" value={flow} />

        <label className="block text-sm">
          <span className="mb-1 block">סיסמה חדשה</span>
          <input
            name="password"
            type="password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            autoComplete="new-password"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800"
          />
          <span className="mt-1 block text-xs text-neutral-500 dark:text-neutral-400">
            לפחות {PASSWORD_MIN_LENGTH} תווים.
          </span>
        </label>

        <label className="block text-sm">
          <span className="mb-1 block">אימות הסיסמה</span>
          <input
            name="confirmation"
            type="password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            autoComplete="new-password"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800"
          />
        </label>

        <button
          type="submit"
          className="w-full rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
        >
          שמירת הסיסמה
        </button>
      </form>
    </main>
  );
}
