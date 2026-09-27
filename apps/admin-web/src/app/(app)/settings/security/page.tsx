import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { generateRecoveryCodes, getMyMfa, removeMyMfaFactor } from '@argaman/api-client';
import type { MyMfaStatus } from '@argaman/api-client';

import {
  ErrorPanel,
  FormError,
  FormSuccess,
  LinkButton,
  PageHeader,
  QuickAction,
  Section,
} from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { runAction, textField, withError } from '@/lib/forms';
import {
  MFA_CODES_PATH,
  MFA_SETUP_PATH,
  RECOVERY_CODES_COOKIE,
  SECURITY_SETTINGS_PATH,
  recoveryCodesCookieOptions,
  serializeRecoveryCodes,
} from '@/lib/mfa-flow';

export const dynamic = 'force-dynamic';

/**
 * The account's second factor (Doc 2 §19.2): whether it is on, how many
 * recovery codes are left, new codes, and removing it.
 *
 * Offered to management, the role the API holds to it. Every change here
 * needs a session that has answered the factor (`aal2`) — the API refuses it
 * otherwise — and each one is in the audit log.
 */

async function newCodes() {
  'use server';

  let codes: string[] = [];
  const failure = await runAction(async () => {
    codes = (await generateRecoveryCodes(serverApiClient())).codes;
  });
  if (failure !== null) redirect(withError(SECURITY_SETTINGS_PATH, failure));

  (await cookies()).set(
    RECOVERY_CODES_COOKIE,
    serializeRecoveryCodes(codes),
    recoveryCodesCookieOptions(process.env.NODE_ENV === 'production'),
  );
  redirect(MFA_CODES_PATH);
}

async function removeFactor(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await removeMyMfaFactor(serverApiClient(), textField(formData, 'factor_id'));
  });
  if (failure !== null) redirect(withError(SECURITY_SETTINGS_PATH, failure));
  redirect(`${SECURITY_SETTINGS_PATH}?removed=1`);
}

export default async function SecuritySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; removed?: string; codes?: string }>;
}) {
  const params = await searchParams;

  let status: MyMfaStatus;
  try {
    status = await getMyMfa(serverApiClient());
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  if (!status.applies) {
    return (
      <>
        <PageHeader title="אבטחת החשבון" />
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          אימות דו-שלבי נדרש לחשבונות הנהלה, ואינו מופעל לתפקיד שלך.
        </p>
      </>
    );
  }

  const factor = status.factors[0];

  return (
    <>
      <PageHeader
        title="אבטחת החשבון"
        description="אימות דו-שלבי: מלבד הסיסמה, הכניסה דורשת קוד מאפליקציית אימות בטלפון."
      />

      <FormError code={params.error} />
      <FormSuccess
        message={
          params.done === '1'
            ? 'האימות הדו-שלבי פעיל, והקודים נשמרו אצלך.'
            : params.removed === '1'
              ? 'האימות הדו-שלבי הוסר מהחשבון.'
              : undefined
        }
      />
      {params.codes === 'failed' && (
        <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">
          האימות הדו-שלבי הופעל, אבל יצירת קודי השחזור נכשלה. צרו אותם עכשיו בכפתור שלמטה.
        </p>
      )}

      <Section title="אימות דו-שלבי">
        {factor === undefined ? (
          <div className="space-y-3 text-sm">
            <p>
              {status.required
                ? 'חשבון הנהלה חייב אימות דו-שלבי. הגדירו אותו כדי להמשיך לעבוד.'
                : 'האימות הדו-שלבי אינו מופעל בחשבון.'}
            </p>
            <LinkButton href={MFA_SETUP_PATH} label="הגדרת אימות דו-שלבי" />
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <p>פעיל מאז {formatInstant(factor.created_at)}.</p>
            <QuickAction
              action={removeFactor}
              label="הסרת האימות הדו-שלבי"
              tone="danger"
              values={{ factor_id: factor.id }}
            />
            {status.required && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                אחרי הסרה תתבקשו להגדיר אותו מחדש לפני שתוכלו להמשיך לעבוד.
              </p>
            )}
          </div>
        )}
      </Section>

      {factor !== undefined && (
        <Section
          title="קודי שחזור"
          description="כל קוד מאפשר כניסה אחת אם הטלפון עם אפליקציית האימות אבד. יצירת קודים חדשים מבטלת את הקודמים."
        >
          <div className="space-y-3 text-sm">
            <p>
              נותרו {status.recovery_codes.remaining} קודים
              {status.recovery_codes.generated_at === null
                ? '.'
                : ` (נוצרו ${formatInstant(status.recovery_codes.generated_at)}).`}
            </p>
            <QuickAction action={newCodes} label="יצירת קודי שחזור חדשים" />
          </div>
        </Section>
      )}
    </>
  );
}
