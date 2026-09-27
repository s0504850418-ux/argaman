import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ApiClientError, redeemRecoveryCode } from '@argaman/api-client';

import { serverApiClient } from '@/lib/api';
import {
  MFA_CHALLENGE_PATH,
  MFA_PROBLEM_MESSAGES,
  MFA_SETUP_PATH,
  parseMfaProblem,
} from '@/lib/mfa-flow';
import type { MfaProblem } from '@/lib/mfa-flow';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * The way back in when the phone with the authenticator app is gone (Doc 2
 * §19.2): one of the recovery codes shown at enrolment. The API spends it,
 * removes the account's second factor at Supabase and records it in the
 * audit log; the person then enrols again, on the page this sends them to.
 *
 * Six attempts in fifteen minutes per account, every refusal audited.
 */

function problemFor(error: unknown): MfaProblem {
  if (!(error instanceof ApiClientError)) return 'unexpected';
  if (error.code === 'VALIDATION_FAILED') return 'recovery_refused';
  if (error.code === 'RATE_LIMITED') return 'rate_limited';
  if (error.code === 'NOT_CONFIGURED') return 'not_configured';
  return 'unexpected';
}

async function redeem(formData: FormData) {
  'use server';

  const typed = formData.get('code');
  let problem: MfaProblem | null = null;
  try {
    await redeemRecoveryCode(serverApiClient(), typeof typed === 'string' ? typed : '');
  } catch (error) {
    problem = problemFor(error);
  }
  if (problem !== null) redirect(`/auth/mfa/recovery?problem=${problem}`);
  redirect(`${MFA_SETUP_PATH}?recovered=1`);
}

export default async function MfaRecoveryPage({
  searchParams,
}: {
  searchParams: Promise<{ problem?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getUser();
  if (data.user === null) redirect('/login');

  const problem = parseMfaProblem(params.problem);

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <form
        action={redeem}
        className="w-full max-w-sm space-y-4 rounded-lg border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900"
      >
        <h1 className="text-xl font-semibold tracking-tight">כניסה עם קוד שחזור</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          הקלידו אחד מקודי השחזור שקיבלתם כשהגדרתם את האימות הדו-שלבי. כל קוד עובד פעם אחת. אחרי
          הכניסה האימות הדו-שלבי הקודם יוסר, ותתבקשו להגדיר אותו מחדש בטלפון.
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
          <span className="mb-1 block">קוד שחזור</span>
          <input
            name="code"
            type="text"
            autoComplete="off"
            required
            maxLength={64}
            dir="ltr"
            placeholder="XXXX-XXXX-XXXX"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 text-center font-mono tracking-wider dark:border-neutral-700 dark:bg-neutral-800"
          />
        </label>

        <button
          type="submit"
          className="w-full rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
        >
          כניסה
        </button>

        <p className="text-center text-sm">
          <Link href={MFA_CHALLENGE_PATH} className="underline">
            חזרה לקוד מהאפליקציה
          </Link>
        </p>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          אין קודים וגם אין טלפון? מנהל אחר בהנהלה יכול לאפס את האימות הדו-שלבי שלכם ממסך הצוות.
        </p>
      </form>
    </main>
  );
}
