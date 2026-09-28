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
      <p className="text-sm text-muted">
        התקלה נרשמה. אפשר לנסות שוב; אם היא חוזרת, פנו למנהל המערכת ומסרו את המזהה שלמטה.
      </p>
      {error.digest === undefined ? null : (
        <p className="text-xs text-muted">מזהה תקלה: {error.digest}</p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={reset}
          className="rounded-md bg-blue-deep px-4 py-2 text-sm text-white"
        >
          ניסיון נוסף
        </button>
        <a href="/" className="rounded-md border border-sand px-4 py-2 text-sm">
          למסך הראשי
        </a>
      </div>
    </main>
  );
}
