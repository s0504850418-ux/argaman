import Link from 'next/link';

export const metadata = { title: 'הדף לא נמצא — ARGAMAN' };

/**
 * The page for an address that does not exist (QA low finding 9).
 *
 * Next's default is an English "404 | This page could not be found." in a
 * left-to-right layout, inside a Hebrew right-to-left application. A server
 * component, like the rest of the interface; the root layout already supplies
 * `lang="he"` and `dir="rtl"`.
 */
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">הדף לא נמצא</h1>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        הכתובת אינה קיימת, או שהפריט הוסר. אם הגעתם מקישור במערכת, חזרו למסך הקודם ונסו שוב.
      </p>
      <Link
        href="/"
        className="w-fit rounded-md bg-neutral-900 px-4 py-2 text-sm text-white dark:bg-neutral-100 dark:text-neutral-900"
      >
        למסך הראשי
      </Link>
    </main>
  );
}
