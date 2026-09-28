import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { generateRecoveryCodes } from '@argaman/api-client';

import { apiClientWithToken } from '@/lib/api';
import {
  MFA_CHALLENGE_PATH,
  MFA_CODES_PATH,
  MFA_PROBLEM_MESSAGES,
  RECOVERY_CODES_COOKIE,
  SECURITY_SETTINGS_PATH,
  confirmEnrolment,
  groupSecret,
  parseMfaProblem,
  recoveryCodesCookieOptions,
  serializeRecoveryCodes,
  startEnrolment,
} from '@/lib/mfa-flow';
import { signOut } from '@/lib/session-actions';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * Setting up the second factor (Doc 2 §19.2), in three steps on one page:
 *
 *   1. What is about to happen, and a button.
 *   2. `?step=scan` — a new TOTP factor is enrolled at Supabase for this
 *      account and its QR code and secret are shown, once. Rendering the step
 *      is what enrols: the secret is never stored anywhere to be shown later,
 *      so a reload simply starts a new, unconfirmed factor and discards the
 *      previous one (`startEnrolment`). Nothing is gained by opening this
 *      address for somebody else: it acts only on the signed-in account and
 *      shows its secret only to that account's own browser.
 *   3. The first code from the app confirms the factor; the session becomes
 *      `aal2`, ten recovery codes are issued by the API, and the next page
 *      shows them once.
 *
 * Where the deployment requires management to have a factor, the staff
 * screens send an owner without one here and nowhere else.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

async function confirm(formData: FormData) {
  'use server';

  const factorId = field(formData, 'factor_id');
  if (!UUID.test(factorId)) redirect('/auth/mfa/setup');

  const supabase = await createSupabaseServerClient();
  const outcome = await confirmEnrolment(supabase.auth, factorId, field(formData, 'code'));
  if (!outcome.ok) {
    redirect(`/auth/mfa/setup?step=confirm&factor=${factorId}&problem=${outcome.problem}`);
  }

  // The session in the cookie is now the aal2 one; the codes are asked for
  // with it, not with the token this request started with.
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? null;
  let codes: string[] = [];
  if (token !== null) {
    try {
      codes = (await generateRecoveryCodes(apiClientWithToken(token))).codes;
    } catch {
      codes = [];
    }
  }
  if (codes.length === 0) redirect(`${SECURITY_SETTINGS_PATH}?codes=failed`);

  (await cookies()).set(
    RECOVERY_CODES_COOKIE,
    serializeRecoveryCodes(codes),
    recoveryCodesCookieOptions(process.env.NODE_ENV === 'production'),
  );
  redirect(MFA_CODES_PATH);
}

function CodeForm({ factorId }: { factorId: string }) {
  return (
    <form action={confirm} className="space-y-3">
      <input type="hidden" name="factor_id" value={factorId} />
      <label className="block text-sm">
        <span className="mb-1 block">הקוד שמופיע עכשיו באפליקציה</span>
        <input
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          dir="ltr"
          className="w-full rounded-md border border-neutral-300 px-3 py-2 text-center text-lg tracking-widest dark:border-neutral-700 dark:bg-neutral-800"
        />
      </label>
      <button
        type="submit"
        className="w-full rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
      >
        אישור והפעלה
      </button>
    </form>
  );
}

const CARD =
  'w-full max-w-md space-y-4 rounded-lg border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900';

export default async function MfaSetupPage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string; factor?: string; problem?: string; recovered?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const { data: user } = await supabase.auth.getUser();
  if (user.user === null) redirect('/login');

  const { data: levels } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  // A factor exists and this session has not answered it: that comes first.
  if (levels?.nextLevel === 'aal2' && levels.currentLevel !== 'aal2') redirect(MFA_CHALLENGE_PATH);
  // Already set up and answered: the settings page is where it is managed.
  if (levels?.currentLevel === 'aal2' && levels.nextLevel === 'aal2') {
    redirect(SECURITY_SETTINGS_PATH);
  }

  const problem = parseMfaProblem(params.problem);
  const problemBanner =
    problem === null ? null : (
      <p
        role="alert"
        className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
      >
        {MFA_PROBLEM_MESSAGES[problem]}
      </p>
    );

  if (params.step === 'confirm' && UUID.test(params.factor ?? '')) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <div className={CARD}>
          <h1 className="text-xl font-semibold tracking-tight">הגדרת אימות דו-שלבי</h1>
          {problemBanner}
          <CodeForm factorId={params.factor!} />
          <p className="text-sm">
            <Link href="/auth/mfa/setup?step=scan" className="underline">
              לסרוק קוד חדש
            </Link>
          </p>
        </div>
      </main>
    );
  }

  if (params.step === 'scan') {
    const pending = await startEnrolment(supabase.auth);
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <div className={CARD}>
          <h1 className="text-xl font-semibold tracking-tight">סריקת הקוד</h1>
          {pending === null ? (
            <>
              <p
                role="alert"
                className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
              >
                {MFA_PROBLEM_MESSAGES.unexpected}
              </p>
              <Link href="/auth/mfa/setup?step=scan" className="text-sm underline">
                לנסות שוב
              </Link>
            </>
          ) : (
            <>
              <ol className="list-decimal space-y-1 ps-5 text-sm text-neutral-700 dark:text-neutral-300">
                <li>
                  פתחו בטלפון אפליקציית אימות (Google Authenticator, Microsoft Authenticator).
                </li>
                <li>הוסיפו חשבון וסרקו את הקוד.</li>
                <li>הקלידו כאן את שש הספרות שהאפליקציה מציגה.</li>
              </ol>
              {/* A data: URL of the SVG Supabase generated for this factor. */}
              <img
                src={pending.qrCode}
                alt="קוד QR להגדרת אפליקציית האימות"
                width={200}
                height={200}
                className="mx-auto rounded bg-white p-2"
              />
              <details className="text-sm">
                <summary className="cursor-pointer">אי אפשר לסרוק? הקלדה ידנית</summary>
                <p className="mt-2">מפתח להקלדה באפליקציה:</p>
                <p
                  dir="ltr"
                  className="mt-1 select-all rounded bg-neutral-100 p-2 font-mono dark:bg-neutral-800"
                >
                  {groupSecret(pending.secret)}
                </p>
                <p className="mt-2">
                  <a href={pending.uri} className="underline">
                    בטלפון: פתיחה ישירה באפליקציית האימות
                  </a>
                </p>
              </details>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                הקוד והמפתח מוצגים פעם אחת בלבד. רענון העמוד יוצר קוד חדש במקומם.
              </p>
              <CodeForm factorId={pending.factorId} />
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <div className={CARD}>
        <h1 className="text-xl font-semibold tracking-tight">הגדרת אימות דו-שלבי</h1>
        {params.recovered === '1' && (
          <p className="rounded-md bg-green-50 p-2 text-sm text-green-800 dark:bg-green-950 dark:text-green-300">
            קוד השחזור התקבל והאימות הדו-שלבי הקודם הוסר. הגדירו אותו עכשיו מחדש בטלפון.
          </p>
        )}
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          חשבון הנהלה רואה את כל הלקוחות ואת הכספים, ולכן הכניסה אליו דורשת, מלבד הסיסמה, קוד
          מאפליקציית אימות בטלפון. ההגדרה לוקחת כדקה: סורקים קוד, מקלידים את הקוד שהאפליקציה מציגה,
          ושומרים עשרה קודי שחזור למקרה שהטלפון יאבד.
        </p>
        <Link
          href="/auth/mfa/setup?step=scan"
          className="block w-full rounded-md bg-neutral-900 px-3 py-2 text-center text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
        >
          התחלת ההגדרה
        </Link>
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
