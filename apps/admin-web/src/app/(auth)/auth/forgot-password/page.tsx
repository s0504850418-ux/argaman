import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { RESET_REQUESTED_MESSAGE, requestOrigin, requestPasswordReset } from '@/lib/auth-flow';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * Asking for a password reset link.
 *
 * The answer is the same whether or not the address has an account, whether
 * or not the e-mail went out — see `requestPasswordReset`.
 */

function textField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

async function requestReset(formData: FormData) {
  'use server';

  const requestHeaders = await headers();
  const origin = requestOrigin((name) => requestHeaders.get(name));
  if (origin !== null) {
    const supabase = await createSupabaseServerClient();
    await requestPasswordReset(
      supabase.auth,
      textField(formData, 'email'),
      `${origin}/auth/confirm`,
    );
  }
  redirect('/auth/forgot-password?sent=1');
}

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string }>;
}) {
  const params = await searchParams;
  const sent = params.sent === '1';

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <form
        action={requestReset}
        className="w-full max-w-sm space-y-4 rounded-lg border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900"
      >
        <h1 className="text-xl font-semibold tracking-tight">שכחתי סיסמה</h1>

        {sent ? (
          <p role="status" className="rounded-md bg-neutral-100 p-2 text-sm dark:bg-neutral-800">
            {RESET_REQUESTED_MESSAGE}
          </p>
        ) : (
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            הזינו את כתובת הדוא״ל של החשבון, ונשלח אליה קישור לבחירת סיסמה חדשה.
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

        <button
          type="submit"
          className="w-full rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
        >
          שליחת קישור
        </button>

        <p className="text-center text-sm">
          <Link href="/login" className="underline">
            חזרה לכניסה
          </Link>
        </p>
      </form>
    </main>
  );
}
