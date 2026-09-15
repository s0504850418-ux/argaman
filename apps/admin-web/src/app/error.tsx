'use client';

/**
 * What a screen shows when rendering it threw (QA low finding 9).
 *
 * **The one exception to "no `use client`" in this interface**, together with
 * `global-error.tsx`: Next accepts an error boundary only as a client
 * component. It is kept to what that rule exists to protect. It imports nothing
 * from the application — no API client, no Supabase client, no labels — so no
 * token and no data reach the browser through it; it renders no part of the
 * error except Next's opaque digest, which ties the report to the server log
 * without showing a stack or a message to the person holding the screen.
 *
 * Every screen already catches its own API failures and shows them in Hebrew;
 * this is for what escapes that, which would otherwise be Next's English
 * "Application error" in a left-to-right box.
 */
export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">משהו השתבש בטעינת המסך</h1>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        התקלה נרשמה. אפשר לנסות שוב; אם היא חוזרת, פנו למנהל המערכת ומסרו את המזהה שלמטה.
      </p>
      {error.digest === undefined ? null : (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">מזהה תקלה: {error.digest}</p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={reset}
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900"
        >
          ניסיון נוסף
        </button>
        <a
          href="/"
          className="rounded-md border border-neutral-300 px-4 py-2 text-sm dark:border-neutral-700"
        >
          למסך הראשי
        </a>
      </div>
    </main>
  );
}
