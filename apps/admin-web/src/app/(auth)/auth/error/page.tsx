import Link from 'next/link';

import { AUTH_FAILURE_MESSAGES, parseAuthFailure } from '@/lib/auth-flow';

export const dynamic = 'force-dynamic';

/** Where a link that could not be used ends up: what happened, and what to do next. */
export default async function AuthErrorPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const params = await searchParams;
  const reason = parseAuthFailure(params.reason);

  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-line bg-white p-6">
        <h1 className="text-xl font-semibold tracking-tight">לא ניתן להשתמש בקישור</h1>
        <p role="alert" className="text-sm">
          {AUTH_FAILURE_MESSAGES[reason]}
        </p>
        <div className="flex flex-col gap-2 text-sm">
          <Link
            href="/auth/forgot-password"
            className="rounded-md bg-blue-deep px-3 py-2 text-center font-medium text-white hover:bg-blue-press"
          >
            בקשת קישור חדש לאיפוס סיסמה
          </Link>
          <Link href="/login" className="text-center underline">
            מעבר לדף הכניסה
          </Link>
        </div>
      </div>
    </main>
  );
}
