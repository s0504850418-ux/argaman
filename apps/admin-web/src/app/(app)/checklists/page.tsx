import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createChecklistTemplate,
  listChecklistTemplates,
  updateChecklistTemplate,
} from '@argaman/api-client';
import type { ChecklistItem, ChecklistTemplate } from '@argaman/api-client';

import {
  Badge,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  PageHeader,
  Section,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { booleanField, runAction, textField, withDone, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * Preventive maintenance checklists.
 *
 * The office writes them and the technician fills them in — the API authorises
 * recording a result as the technician assigned to the visit, so there is no
 * way to fill one in from here and no pretence of one. What the office sees is
 * the filled form, on the visit.
 *
 * A template is retired rather than deleted, because a visit that used it
 * still points at it. Retiring keeps the history readable and stops the
 * template being chosen again.
 */

/**
 * Parses the item editor's `key: label` lines.
 *
 * A plain HTML form cannot submit an array of objects, and a checklist item is
 * two fields. One line per item is the smallest thing a person can type
 * without a client-side editor, which this interface deliberately does not
 * have.
 */
function parseItems(text: string): { items: ChecklistItem[]; error: string | null } {
  const items: ChecklistItem[] = [];
  const keys = new Set<string>();

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;

    const separator = trimmed.indexOf(':');
    if (separator <= 0) return { items: [], error: 'VALIDATION_FAILED' };

    const key = trimmed.slice(0, separator).trim();
    const label = trimmed.slice(separator + 1).trim();
    if (key === '' || label === '' || keys.has(key)) {
      return { items: [], error: 'VALIDATION_FAILED' };
    }

    keys.add(key);
    items.push({ key, label });
  }

  return items.length === 0 ? { items: [], error: 'VALIDATION_FAILED' } : { items, error: null };
}

async function create(formData: FormData) {
  'use server';

  const parsed = parseItems(textField(formData, 'items'));
  if (parsed.error !== null) {
    redirect(withError('/checklists', parsed.error));
  }

  const failure = await runAction(async () => {
    await createChecklistTemplate(serverApiClient(), {
      name: textField(formData, 'name'),
      items: parsed.items,
    });
  });

  revalidatePath('/checklists');

  if (failure !== null) redirect(withError('/checklists', failure));
  redirect(withDone('/checklists'));
}

async function update(formData: FormData) {
  'use server';

  const id = textField(formData, 'template_id');

  const failure = await runAction(async () => {
    await updateChecklistTemplate(serverApiClient(), id, {
      name: textField(formData, 'name') === '' ? null : textField(formData, 'name'),
      is_active: booleanField(formData, 'is_active'),
    });
  });

  revalidatePath('/checklists');

  if (failure !== null) redirect(withError('/checklists', failure));
  redirect(withDone('/checklists'));
}

export default async function ChecklistsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();
  const mayEdit = hasRole(actor, ['owner_admin', 'office_staff']);

  let templates: ChecklistTemplate[];

  try {
    templates = await listChecklistTemplates(serverApiClient());
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<ChecklistTemplate>[] = [
    { header: 'שם הרשימה', cell: (template) => template.name },
    { header: 'פריטים', cell: (template) => String(template.items.length), numeric: true },
    {
      header: 'מה נבדק',
      cell: (template) => template.items.map((item) => item.label).join(' · '),
    },
    {
      header: 'מצב',
      cell: (template) =>
        template.is_active ? (
          <Badge label="פעילה" tone="positive" />
        ) : (
          <Badge label="הוצאה משימוש" tone="neutral" />
        ),
    },
    { header: 'נוצרה', cell: (template) => formatInstant(template.created_at) },
    ...(mayEdit
      ? [
          {
            header: 'עדכון',
            cell: (template: ChecklistTemplate) => (
              <form action={update} className="flex flex-wrap items-end gap-2">
                <HiddenField name="template_id" value={template.id} />
                <TextField name="name" label="שם" defaultValue={template.name} />
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="is_active"
                    value="1"
                    defaultChecked={template.is_active}
                  />
                  <span>פעילה</span>
                </label>
                <SubmitButton label="שמירה" />
              </form>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="רשימות בדיקה"
        description="רשימות התחזוקה המונעת שהטכנאים ממלאים בביקור."
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הרשימה נשמרה.' : undefined} />

      <DataTable
        columns={columns}
        rows={templates}
        rowKey={(template) => template.id}
        empty="לא הוגדרו רשימות בדיקה."
      />

      {mayEdit && (
        <Section title="רשימה חדשה">
          <FormCard
            title="הגדרת רשימת בדיקה"
            description="רשימה שהוצאה משימוש נשארת על הביקורים שכבר השתמשו בה, ואינה נבחרת יותר לביקורים חדשים."
            action={create}
          >
            <TextField name="name" label="שם הרשימה" required />
            <TextAreaField name="items" label="פריטי הבדיקה" required rows={6} />
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              פריט אחד בכל שורה, בתבנית <span className="font-mono">מזהה: תיאור</span> — למשל{' '}
              <span className="font-mono">filters: ניקוי מסננים</span>. המזהה נשאר קבוע גם אם התיאור
              ישתנה, וכך תוצאה שנרשמה בעבר אינה מאבדת את הפריט שלה. אין לחזור על אותו מזהה פעמיים.
            </p>
            <SubmitButton label="יצירת רשימה" />
          </FormCard>
        </Section>
      )}

      <Section title="מי ממלא">
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          מילוי רשימת בדיקה מתבצע באפליקציית הטכנאי, על ידי הטכנאי המשובץ לביקור — הוא זה שעמד מול
          הציוד. המשרד רואה את הרשימות שמולאו במסך הביקור. אף מסמך אינו הופך רשימת בדיקה לתנאי
          לסגירת ביקור, ולכן ביקור נסגר גם כשהרשימה חלקית.
        </p>
      </Section>
    </>
  );
}
