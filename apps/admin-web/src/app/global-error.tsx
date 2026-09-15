'use client';

import './globals.css';

/**
 * The last resort: an error in the root layout itself (QA low finding 9).
 *
 * It replaces the root layout, so it carries its own `<html lang="he"
 * dir="rtl">`. Like `error.tsx` it is a client component only because Next
 * requires one, imports nothing from the application, and shows no part of
 * the error but its digest.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="he" dir="rtl">
      <body>
        <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
          <h1 className="text-xl font-semibold">המערכת אינה זמינה כרגע</h1>
          <p className="text-sm text-neutral-600">
            אירעה תקלה בטעינת המערכת. נסו שוב בעוד רגע; אם היא חוזרת, פנו למנהל המערכת.
          </p>
          {error.digest === undefined ? null : (
            <p className="text-xs text-neutral-500">מזהה תקלה: {error.digest}</p>
          )}
          <button
            type="button"
            onClick={reset}
            className="w-fit rounded-md bg-neutral-900 px-4 py-2 text-sm text-white"
          >
            ניסיון נוסף
          </button>
        </main>
      </body>
    </html>
  );
}
