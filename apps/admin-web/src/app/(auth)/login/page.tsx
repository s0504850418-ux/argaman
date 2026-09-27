import Link from 'next/link';
import { redirect } from 'next/navigation';

import { SIGN_IN_PROBLEM_MESSAGES, parseSignInProblem, signInProblem } from '@/lib/auth-flow';
import { destinationAfterPassword } from '@/lib/mfa-flow';
import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * Sign-in against Supabase Auth.
 *
 * A server action rather than a client-side call, so the session cookie is set
 * by the server and the access token never has to be held in browser
 * JavaScript.
 */
/**
 * Reads a text field from a form submission.
 *
 * A form entry is a string or a File, and a File stringifies to nothing
 * useful, so a non-string is treated as absent rather than coerced.
 */
function textField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

async function signIn(formData: FormData) {
  'use server';

  const email = textField(formData, 'email');
  const password = textField(formData, 'password');

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error !== null) {
    // Deliberately not distinguishing an unknown address from a wrong password:
    // the difference tells an attacker which addresses exist. Supabase's own
    // throttle is said as such; it is per source address, not per account.
    redirect(`/login?error=${signInProblem(error)}`);
  }

  // An account with a second factor answers it next (Doc 2 §19.2). Otherwise
  // the root decides where a signed-in person belongs: the portal for a
  // customer, the staff screens for an employee.
  const { data: levels } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  redirect(destinationAfterPassword(levels));
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  const problem = parseSignInProblem(params.error);

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <form
        action={signIn}
        className="w-full max-w-sm space-y-4 rounded-lg border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900"
      >
        <h1 className="text-xl font-semibold tracking-tight">כניסה למערכת</h1>

        {problem !== null && (
          <p className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {SIGN_IN_PROBLEM_MESSAGES[problem]}
          </p>
        )}

        <label className="block text-sm">
          <span className="mb-1 block">דוא״ל</span>
          <input
            name="email"
            type="email"
            required
            autoComplete="username"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800"
          />
        </label>

        <label className="block text-sm">
          <span className="mb-1 block">סיסמה</span>
          <input
            name="password"
            type="password"
            required
            autoComplete="current-password"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800"
          />
        </label>

        <button
          type="submit"
          className="w-full rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
        >
          כניסה
        </button>

        <p className="text-center text-sm">
          <Link href="/auth/forgot-password" className="underline">
            שכחתי סיסמה
          </Link>
        </p>
      </form>
    </main>
  );
}
