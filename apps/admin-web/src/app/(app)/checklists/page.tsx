import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createChecklistTemplate,
  listChecklistTemplates,
  updateChecklistTemplate,
} from '@argaman/api-client';
import type { ChecklistTemplate } from '@argaman/api-client';

import {
  Badge,
  CancelLink,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  PageHeader,
  Section,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { parseChecklistItems } from '@/lib/checklist-items';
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

async function create(formData: FormData) {
  'use server';

  // A refusal reopens the form (`new=1`), so the reason is read beside it.
  const parsed = parseChecklistItems(textField(formData, 'items'));
  if (parsed.error !== null) {
    redirect(withError('/checklists?new=1', parsed.error));
  }

  const failure = await runAction(async () => {
    await createChecklistTemplate(serverApiClient(), {
      name: textField(formData, 'name'),
      items: parsed.items,
    });
  });

  revalidatePath('/checklists');

  if (failure !== null) redirect(withError('/checklists?new=1', failure));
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
  searchParams: Promise<{ error?: string; done?: string; new?: string }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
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
        {...(mayEdit && !adding
          ? { actions: <LinkButton href="/checklists?new=1" label="רשימה חדשה" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הרשימה נשמרה.' : undefined} />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {mayEdit && adding && (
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
          <CancelLink href="/checklists" />
        </Section>
      )}

      <DataTable
        columns={columns}
        rows={templates}
        rowKey={(template) => template.id}
        empty="לא הוגדרו רשימות בדיקה."
      />

      <Section title="מי ממלא">
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          מילוי רשימת בדיקה מתבצע באפליקציית הטכנאי, על ידי הטכנאי המשובץ לביקור — הוא זה שעמד מול
          הציוד. המשרד רואה את הרשימות שמולאו במסך הביקור. ביקור נסגר גם אם הרשימה לא מולאה עד הסוף.
        </p>
      </Section>
    </>
  );
}
