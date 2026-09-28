import Link from 'next/link';
import { redirect } from 'next/navigation';

import {
  MFA_PROBLEM_MESSAGES,
  MFA_RECOVERY_PATH,
  answerTotp,
  parseMfaProblem,
} from '@/lib/mfa-flow';
import { signOut } from '@/lib/session-actions';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * The second step of signing in (Doc 2 §19.2): the six digits the
 * authenticator app shows. Until they are typed, the API refuses this
 * session everything but this (`MFA_REQUIRED`); once they are, Supabase raises
 * the session to `aal2` and the root takes the person where they belong.
 *
 * A session with no factor to answer, or one that has already answered, has
 * nothing to do here and is sent on.
 */

async function verifyCode(formData: FormData) {
  'use server';

  const typed = formData.get('code');
  const supabase = await createSupabaseServerClient();
  const outcome = await answerTotp(supabase.auth, typeof typed === 'string' ? typed : '');
  if (!outcome.ok) redirect(`/auth/mfa?problem=${outcome.problem}`);
  redirect('/');
}

export default async function MfaChallengePage({
  searchParams,
}: {
  searchParams: Promise<{ problem?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const { data: user } = await supabase.auth.getUser();
  if (user.user === null) redirect('/login');

  const { data: levels } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (levels?.currentLevel === 'aal2' || levels?.nextLevel !== 'aal2') redirect('/');

  const problem = parseMfaProblem(params.problem);

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900">
        <form action={verifyCode} className="space-y-4">
          <h1 className="text-xl font-semibold tracking-tight">אימות דו-שלבי</h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            פתחו את אפליקציית האימות בטלפון והקלידו את הקוד בן שש הספרות שמופיע בה עבור ארגמן.
          </p>

          {problem !== null && (
            <p
              role="alert"
              className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
            >
              {MFA_PROBLEM_MESSAGES[problem]}
            </p>
          )}

          <label className="block text-sm">
            <span className="mb-1 block">קוד אימות</span>
            <input
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              maxLength={7}
              required
              autoFocus
              dir="ltr"
              className="w-full rounded-md border border-neutral-300 px-3 py-2 text-center text-lg tracking-widest dark:border-neutral-700 dark:bg-neutral-800"
            />
          </label>

          <button
            type="submit"
            className="w-full rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
          >
            אישור
          </button>
        </form>

        <p className="text-center text-sm">
          <Link href={MFA_RECOVERY_PATH} className="underline">
            אין לי גישה לאפליקציית האימות — כניסה עם קוד שחזור
          </Link>
        </p>

        <form action={signOut} className="text-center">
          <button
            type="submit"
            className="text-xs text-neutral-500 underline dark:text-neutral-400"
          >
            יציאה
          </button>
        </form>
      </div>
    </main>
  );
}
