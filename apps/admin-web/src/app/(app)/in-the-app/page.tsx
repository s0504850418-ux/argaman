import { Card, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * Where a technician lands on the web (F-04, 2026-09-24).
 *
 * A technician works from the phone app only — DECISIONS.md §19 gives the
 * desktop to management, the office and customers, and the owner confirmed on
 * 2026-09-23 that a technician gets "the work is done in the app" here. So
 * this page is the whole of their web surface: no work screen is built for
 * them in the browser. Their day (today, tomorrow, later) is in the app.
 */
export default function InTheAppPage() {
  return (
    <>
      <PageHeader title="העבודה מתבצעת באפליקציה" />
      <Card>
        <div className="space-y-3 text-sm">
          <p>
            הביקורים, הקריאות, קריאות החירום ורשימות הבדיקה שלך נמצאים באפליקציית ארגמן בטלפון — שם
            רואים את היום, את מחר ואת ההמשך, מצלמים ומסיימים עבודה.
          </p>
          <p className="text-neutral-600 dark:text-neutral-400">
            אין צורך לעבוד מהמחשב. אם האפליקציה לא מותקנת אצלך, או שאינך מצליח להיכנס — פנה למשרד.
          </p>
        </div>
      </Card>
    </>
  );
}
