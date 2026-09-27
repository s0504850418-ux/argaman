import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import {
  MFA_CODES_PATH,
  RECOVERY_CODES_COOKIE,
  SECURITY_SETTINGS_PATH,
  parseRecoveryCodes,
} from '@/lib/mfa-flow';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * The recovery codes, shown once (Doc 2 §19.2).
 *
 * They arrive here in a short-lived, httpOnly cookie scoped to this page
 * (`lib/mfa-flow.ts`), set by the action that received them from the API, and
 * leave with it: "saved them" deletes it, and it expires by itself in five
 * minutes. The API keeps only salted hashes, so after this page nobody —
 * Argaman included — can show them again; new ones can be issued from the
 * security settings, which voids these.
 */

async function done() {
  'use server';

  (await cookies()).delete({ name: RECOVERY_CODES_COOKIE, path: MFA_CODES_PATH });
  redirect(`${SECURITY_SETTINGS_PATH}?done=1`);
}

export default async function RecoveryCodesPage() {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getUser();
  if (data.user === null) redirect('/login');

  const codes = parseRecoveryCodes((await cookies()).get(RECOVERY_CODES_COOKIE)?.value);

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <div className="w-full max-w-md space-y-4 rounded-lg border border-neutral-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900">
        <h1 className="text-xl font-semibold tracking-tight">קודי שחזור</h1>

        {codes.length === 0 ? (
          <>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              הקודים כבר הוצגו, ומטעמי אבטחה אי אפשר להציג אותם שוב. אם לא שמרתם אותם, אפשר ליצור
              קודים חדשים בהגדרות האבטחה — הקודים הקודמים יפסיקו לעבוד.
            </p>
            <Link href={SECURITY_SETTINGS_PATH} className="text-sm underline">
              להגדרות האבטחה
            </Link>
          </>
        ) : (
          <>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              אם הטלפון עם אפליקציית האימות יאבד, כל אחד מהקודים האלה יאפשר כניסה פעם אחת. שמרו אותם
              עכשיו במקום בטוח שאינו הטלפון — מודפסים, או בכספת סיסמאות. הם מוצגים פעם אחת בלבד.
            </p>
            <ul
              dir="ltr"
              className="grid grid-cols-2 gap-2 rounded-md bg-neutral-100 p-3 font-mono text-sm dark:bg-neutral-800"
            >
              {codes.map((code) => (
                <li key={code} className="select-all text-center">
                  {code}
                </li>
              ))}
            </ul>
            <form action={done}>
              <button
                type="submit"
                className="w-full rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
              >
                שמרתי את הקודים
              </button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
