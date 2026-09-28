import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Lock } from 'lucide-react';

import { PasswordField } from '@/components/ui';
import { SIGN_IN_PROBLEM_MESSAGES, parseSignInProblem, signInProblem } from '@/lib/auth-flow';
import { destinationAfterPassword } from '@/lib/mfa-flow';
import { createSupabaseServerClient } from '@/lib/supabase/server';

/**
 * Sign-in against Supabase Auth, drawn as Login.html: the logo, a welcome,
 * two fields on white with the show-password eye, and the office telephone
 * at the bottom. No self-registration and no third-party sign-in — accounts
 * are opened by the office alone.
 *
 * A server action rather than a client-side call, so the session cookie is
 * set by the server and the access token never has to be held in browser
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
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <div className="flex flex-col items-center gap-4">
        <img src="/argaman-logo.png" alt="ארגמן" className="h-28 w-auto" />
        <div className="text-center">
          <h1 className="font-heading text-2xl font-extrabold text-ink">ברוכים הבאים</h1>
          <p className="mt-1 text-label text-muted">היכנסו עם החשבון שקיבלתם מהמשרד</p>
        </div>
      </div>

      <form action={signIn} className="w-full max-w-sm space-y-4">
        {problem !== null && (
          <p className="rounded-md border border-err-border bg-err-bg p-2.5 text-sm text-err-text">
            {SIGN_IN_PROBLEM_MESSAGES[problem]}
          </p>
        )}

        <label className="block text-sm">
          <span className="mb-1 block font-heading text-sm font-bold text-ink">דוא״ל</span>
          <input
            name="email"
            type="email"
            required
            autoComplete="username"
            dir="ltr"
            className="min-h-field w-full rounded-md border-[1.5px] border-sand bg-white px-3.5 text-right text-sm text-body placeholder:text-placeholder outline-none focus:border-blue focus:ring-3 focus:ring-sky"
          />
        </label>

        <PasswordField
          name="password"
          label="סיסמה"
          autoComplete="current-password"
          trailing={
            <Link
              href="/auth/forgot-password"
              className="font-heading text-sm font-bold text-blue-deep hover:text-blue"
            >
              שכחתי סיסמה
            </Link>
          }
        />

        <button
          type="submit"
          className="inline-flex min-h-14 w-full items-center justify-center rounded-md bg-gradient-button font-heading text-lg font-extrabold text-white shadow-button outline-none focus-visible:ring-3 focus-visible:ring-sky"
        >
          כניסה
        </button>

        <p className="flex items-center gap-2.5 rounded-md border border-line bg-white p-3 text-detail text-muted">
          <Lock aria-hidden="true" size={18} className="shrink-0 text-blue-deep" />
          אין הרשמה עצמית. חשבונות נפתחים על ידי המשרד בלבד.
        </p>
      </form>

      <footer className="flex flex-col items-center gap-1 text-detail text-placeholder">
        <p>
          צריכים עזרה?{' '}
          <a href="tel:0507251439" dir="ltr" className="font-heading font-bold text-blue-deep">
            050-725-1439
          </a>
        </p>
        <p>ארגמן · פתרונות תחזוקה ותיקונים לעסק</p>
      </footer>
    </main>
  );
}
